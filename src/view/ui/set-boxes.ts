// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the sets of features framed in a color (`draw.highlights`)
 *
 * The box of a set is that of its features drawn, where they are drawn (a drag included): a
 * feature not drawn is left out (deleted, hidden by itself, by its group or by its layer, or on
 * this client). The box of a set of as many rows as the layer keeps features of
 * (`FEATURES_KEPT`) or fewer is read from its features as they are drawn, as that of a few features
 * selected; the box of a larger set is read from its rows, without a feature made per row, as that
 * of many features selected (`bulk-selection.ts`). The features counted with the box tell whether
 * the box is drawn: for two features drawn or more, or for one of a set without frames.
 *
 * A box is read again only when something it was read from may have changed: the set (set or
 * replaced), its rows (read again by the reading of the rows of the sets, `row-highlights.ts`), a
 * row of it written in place or moved in or out of a part of the delta of its layer (which is how
 * the rows a sketch draws are told too, so a box follows a drag), and, for every set at once, what
 * changes seldom: a layer or a group, the whole document, what this client hides, which rows are
 * framed from their features. The revision of the rows, which changes with any row of the
 * document, reads no box again: a change of the rows of other features reads nothing. Without the
 * rows (a Store that gives none, or with `rendering.cacheGeometry` off), every box is read again
 * when the document, a sketch or a set changes, from the features of the sets.
 *
 * It needs no GL: a box is read before the map draws, as the frames read it in a frame.
 *
 * @internal
 */

import type { DrawnRows } from '../../store/built-in/drawn-rows.js';
import { type DocumentAccess, FEATURES_KEPT } from '../../store/document-access.js';
import { isLocallyHidden } from '../../store/local-visibility.js';
import type { Feature, StoreChange } from '../../store/types.js';
import type { HighlightSet, HighlightSets } from '../highlight-sets.js';
import type { RowBits, RowHighlights } from '../layer/row-highlights.js';
import type { DrawnShapes } from '../sketch/drawn-shapes.js';
import { newRowBoxRead, readRowBox } from './bulk-selection.js';
import { computeBoundingBox, type SelectionExtensionRegistry } from './selection-ui/index.js';

/**
 * What the boxes of the sets are read from
 *
 * @internal
 */
export interface SetBoxesDeps {
  readonly sets: HighlightSets;
  readonly store: Pick<
    DocumentAccess,
    'getFeature' | 'getLayer' | 'getGroup' | 'isHidden' | 'listHidden' | 'subscribe'
  >;
  readonly drawn: Pick<DrawnShapes, 'over' | 'subscribe'>;
  /**
   * The rows as they are drawn and the reading of the rows of the sets (null without the rows: a
   * Store that gives none, or with `rendering.cacheGeometry` off), asked whenever a box is read
   */
  rows(): { readonly reader: DrawnRows; readonly lit: RowHighlights } | null;
  /** The registrations of the selection UI (the boxes of the custom types) */
  readonly extensions: SelectionExtensionRegistry;
  /** Whether the box of a row of a type is that of its feature (not that of its row) */
  boxedByFeature(type: string): boolean;
  /** Changes whenever the rows are classified again (which rows are framed from their features) */
  classification(): string;
}

/**
 * The box of a set as it is drawn now
 *
 * @internal
 */
export interface SetBox {
  readonly set: HighlightSet;
  /** `[west, south, east, north]` in degrees, without a margin */
  readonly box: Box;
  /** The features of the set drawn, counted in the box */
  readonly count: number;
}

/** What is kept of a set */
interface Entry {
  readonly set: HighlightSet;
  /** Whether it is to be read again */
  stale: boolean;
  /** The rows of the set it was read from (undefined without the rows, or for none read) */
  rows: Readonly<{ refs: Int32Array; bits: RowBits }> | undefined;
  box: Box | null;
  count: number;
}

/** A box as `[west, south, east, north]` in degrees */
type Box = [number, number, number, number];

/** An extent being widened, in degrees */
interface Extent {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * The boxes of the sets of an instance, each read again when something it was read from may have
 * changed
 *
 * @internal
 */
export class SetBoxes {
  /** The readings of the box of each set, by the ID of the set, counted for the tests */
  readonly readings = new Map<string, number>();
  readonly #deps: SetBoxesDeps;
  #entries = new Map<HighlightSet, Entry>();
  /** Whether every box is to be read again */
  #allStale = false;
  /** What this client hides, as last read */
  #hidden: ReadonlySet<string> = new Set();
  #classification: string | null = null;
  /** The reader of the rows whose writes are followed (null for none) */
  #followed: DrawnRows | null = null;
  readonly #detach: Array<() => void> = [];
  #detachRows: Array<() => void> = [];

  constructor(deps: SetBoxesDeps) {
    this.#deps = deps;
    this.#detach.push(deps.store.subscribe((change) => this.#storeChanged(change)));
    this.#detach.push(
      deps.drawn.subscribe(() => {
        if (!this.#followed) this.#allStale = true;
      }),
    );
  }

  /** The box of the set of an ID as it is drawn now (null for no set of it, or none drawn) */
  boxOf(id: string): Box | null {
    this.#takeIn();
    for (const entry of this.#entries.values()) {
      if (entry.set.id !== id) continue;
      this.#readIfStale(entry);
      // A copy: the box kept is the one drawn
      return entry.box ? [...entry.box] : null;
    }
    return null;
  }

  /**
   * The boxes drawn now, in the order of the sets: of each set with two features drawn or more,
   * or one of a set without frames
   */
  drawn(): SetBox[] {
    this.#takeIn();
    const out: SetBox[] = [];
    for (const entry of this.#entries.values()) {
      this.#readIfStale(entry);
      const { box, count, set } = entry;
      if (box && (count >= 2 || (!set.frames && count >= 1))) out.push({ set, box, count });
    }
    return out;
  }

  /** Stops following the document (the instance goes) */
  dispose(): void {
    for (const detach of [...this.#detach.splice(0), ...this.#detachRows.splice(0)]) detach();
    this.#followed = null;
    this.#entries.clear();
  }

  /** Marks the boxes a change of the document may have changed */
  #storeChanged(change: StoreChange): void {
    if (change.reset || change.layers || change.groups) {
      this.#allStale = true;
      return;
    }
    // Without the rows, a change of the features reads every box again
    if (!this.#followed && change.features) this.#allStale = true;
  }

  /** Whether a row written may change a box (a set whose box is not to be read again already) */
  #followsRows(): boolean {
    for (const entry of this.#entries.values()) if (!entry.stale) return true;
    return false;
  }

  /** Marks the boxes of the sets that hold one of the rows written */
  #rowsTouched(refs: readonly number[]): void {
    if (refs.length === 0) return;
    for (const entry of this.#entries.values()) {
      if (entry.stale) continue;
      const rows = entry.rows;
      // More rows told than the set has: reading it again costs less than looking them up
      if (!rows || refs.length > rows.refs.length) {
        entry.stale = true;
        continue;
      }
      for (const ref of refs) {
        if (rows.bits.has(ref)) {
          entry.stale = true;
          break;
        }
      }
    }
  }

  /** Takes in the sets as they are, the rows of the sets, and what marks every box */
  #takeIn(): void {
    const deps = this.#deps;
    const rows = deps.rows();
    this.#follow(rows?.reader ?? null);
    rows?.lit.refresh();
    const classification = deps.classification();
    if (classification !== this.#classification) {
      this.#classification = classification;
      this.#allStale = true;
    }
    const hidden = deps.store.listHidden();
    if (!sameSet(hidden, this.#hidden)) {
      this.#hidden = new Set(hidden);
      this.#allStale = true;
    }
    const all = this.#allStale;
    this.#allStale = false;
    const next = new Map<HighlightSet, Entry>();
    for (const set of deps.sets.list()) {
      let entry = this.#entries.get(set);
      if (!entry) entry = { set, stale: true, rows: undefined, box: null, count: 0 };
      if (all) entry.stale = true;
      const now = rows?.lit.rowsOf(set);
      if (now !== entry.rows) {
        entry.rows = now;
        entry.stale = true;
      }
      next.set(set, entry);
    }
    for (const set of this.#entries.keys()) if (!next.has(set)) this.readings.delete(set.id);
    this.#entries = next;
  }

  /** Follows the writes of the rows of a reader (none for null) */
  #follow(reader: DrawnRows | null): void {
    if (reader === this.#followed) return;
    for (const detach of this.#detachRows.splice(0)) detach();
    this.#followed = reader;
    this.#allStale = true;
    if (!reader) return;
    this.#detachRows.push(
      reader.onRowsWritten((_layerId, writes) => {
        if (this.#followsRows()) this.#rowsTouched(writes.map((write) => write.handle));
      }),
      reader.onDeltaChanged((_layerId, change) => {
        if (!this.#followsRows()) return;
        this.#rowsTouched([...change.leaving, ...change.coming.map((row) => row.handle)]);
      }),
    );
  }

  #readIfStale(entry: Entry): void {
    if (!entry.stale) return;
    entry.stale = false;
    this.readings.set(entry.set.id, (this.readings.get(entry.set.id) ?? 0) + 1);
    const extent = newExtent();
    const reader = this.#followed;
    const rows = entry.rows;
    let count = 0;
    if (reader && rows && rows.refs.length > FEATURES_KEPT) {
      count = this.#readRows(reader, rows.refs, extent);
    } else {
      const ids = reader && rows ? idsOfRows(reader, rows.refs) : entry.set.ids.iterate();
      count = this.#readFeatures(ids, extent);
    }
    entry.count = count;
    entry.box =
      count > 0 && Number.isFinite(extent.minX)
        ? [extent.minX, extent.minY, extent.maxX, extent.maxY]
        : null;
  }

  /** Widens an extent by the features of IDs drawn, as they are drawn; the features counted */
  #readFeatures(ids: Iterable<string>, extent: Extent): number {
    const { store, drawn, extensions } = this.#deps;
    let count = 0;
    for (const id of ids) {
      const feature = drawn.over(store.getFeature(id));
      if (!feature || !shown(feature, store)) continue;
      const bbox = computeBoundingBox(feature, extensions);
      if (!bbox) continue;
      for (const [x, y] of [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]) {
        widen(extent, x, y, x, y);
      }
      count++;
    }
    return count;
  }

  /** Widens an extent by the rows drawn of references, as they are drawn; the rows counted */
  #readRows(reader: DrawnRows, refs: Int32Array, extent: Extent): number {
    const deps = this.#deps;
    const { store } = deps;
    const hidden = this.#hidden;
    const layers = new Map<string, boolean>();
    const layerShown = (layerId: string): boolean => {
      let value = layers.get(layerId);
      if (value === undefined) {
        value = store.getLayer(layerId)?.visible !== false && !hidden.has(layerId);
        layers.set(layerId, value);
      }
      return value;
    };
    const box = new Float64Array(4);
    const read = newRowBoxRead();
    const rows = {
      boxedByFeature: (type: string) => deps.boxedByFeature(type),
      featureOf: (id: string) => deps.drawn.over(store.getFeature(id)),
      extensions: deps.extensions,
    };
    let count = 0;
    for (let i = 0; i < refs.length; i++) {
      const place = reader.placeOf(refs[i]);
      if (!place) continue;
      const { group, row, layerId } = place;
      if (reader.notDrawn(group, row) || !reader.hasGeometry(group, row)) continue;
      if (!layerShown(layerId)) continue;
      if (hidden.size > 0) {
        const id = reader.idOf(refs[i]);
        const groupId = reader.groupIdOf(group, row);
        if (id !== undefined && hidden.has(id)) continue;
        if (groupId !== undefined && hidden.has(groupId)) continue;
      }
      readRowBox(reader, group, row, rows, box, read);
      const bbox = read.feature;
      if (bbox) {
        for (const [x, y] of [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]) {
          widen(extent, x, y, x, y);
        }
      } else if (read.row) {
        widen(extent, box[0], box[1], box[2], box[3]);
      } else {
        continue;
      }
      count++;
    }
    return count;
  }
}

/**
 * Whether a feature is drawn: neither it, its group nor its layer is hidden, in the document or on
 * this client
 */
function shown(
  feature: Feature,
  store: Pick<DocumentAccess, 'getLayer' | 'getGroup' | 'isHidden'>,
): boolean {
  if (feature.visible === false || isLocallyHidden(feature, store)) return false;
  if (store.getLayer(feature.layerId)?.visible === false) return false;
  if (feature.groupId === undefined) return true;
  return store.getGroup(feature.groupId)?.visible !== false;
}

/** The IDs of the features of rows */
function* idsOfRows(reader: DrawnRows, refs: Int32Array): IterableIterator<string> {
  for (let i = 0; i < refs.length; i++) {
    const id = reader.idOf(refs[i]);
    if (id !== undefined) yield id;
  }
}

function newExtent(): Extent {
  return {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
}

function widen(extent: Extent, x0: number, y0: number, x1: number, y1: number): void {
  if (x0 < extent.minX) extent.minX = x0;
  if (y0 < extent.minY) extent.minY = y0;
  if (x1 > extent.maxX) extent.maxX = x1;
  if (y1 > extent.maxY) extent.maxY = y1;
}

/** Whether two sets hold the same values */
function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}
