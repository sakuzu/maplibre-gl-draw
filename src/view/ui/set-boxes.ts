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
 * changes seldom: a layer (other than the list of its items, which changes with every feature
 * made or deleted) or a group, the whole document, what this client hides, which rows are framed
 * from their features. The box of a set read from its rows is not read again for a few rows of it
 * written, moved, or come in or gone out of it: those rows alone are read, the box widened by them
 * and the features counted again, as long as none of them is a row that set a side of the box and
 * moved that side in or is no longer drawn (then the whole set is read again). The revision of the rows, which changes with any row of the
 * document, reads no box again: a change of the rows of other features reads nothing. Without the
 * rows (a Store that gives none, or with `rendering.cacheGeometry` off), every box is read again
 * when the document, a sketch or a set changes, from the features of the sets.
 *
 * While a sketch holds a set of motion, the rows it moves are read where the document holds them
 * (the rows as placed), kept apart by their set of motion (`set-box-motion.ts`), whatever the size
 * of the set framed in a color, so that a change of the operation alone reads no row. The box given
 * here is that of the rows there; the box they are drawn in comes from the GPU
 * (`layer/read-aggregates.ts`). A row that takes a set of motion or leaves one is told as its state written
 * (`PlacedRows.onStatesWritten`), and read alone as a row written is. During the write of the
 * sketch (the write after a release), a row a part writes leaves its set of motion: it widens the
 * box of the other rows, and the box of the set of motion is kept as it was, not narrowed, so that
 * a part reads the rows it wrote alone; the set framed in a color is read whole again once, when
 * the sketch is no longer written (it goes).
 *
 * It needs no GL: a box is read before the map draws, as the frames read it in a frame.
 *
 * @internal
 */

import type { DrawnRows } from '../../store/built-in/drawn-rows.js';
import { type DocumentAccess, FEATURES_KEPT } from '../../store/document-access.js';
import { isLocallyHidden } from '../../store/local-visibility.js';
import {
  type FilteredRows,
  filteredRowsChanged,
  hasRowBit,
} from '../../store/memory/row-filters.js';
import type { Feature, StoreChange } from '../../store/types.js';
import type { HighlightSet, HighlightSets } from '../highlight-sets.js';
import type { RowHighlights, SetRowsRead } from '../layer/row-highlights.js';
import type { DrawnShapes, PlacedRows } from '../sketch/drawn-shapes.js';
import { placedOf } from './bulk-frames-motion.js';
import { newRowBoxRead, readRowBox, type SetSides } from './bulk-selection.js';
import { computeBoundingBox, type SelectionExtensionRegistry } from './selection-ui/index.js';
import { SetBoxMotion } from './set-box-motion.js';

/**
 * What the boxes of the sets are read from
 *
 * @internal
 */
export interface SetBoxesDeps {
  readonly sets: HighlightSets;
  readonly store: Pick<
    DocumentAccess,
    | 'getFeature'
    | 'getLayer'
    | 'getGroup'
    | 'isHidden'
    | 'listHidden'
    | 'listFilteredRows'
    | 'subscribe'
  >;
  readonly drawn: Pick<DrawnShapes, 'over' | 'subscribe' | 'subscribeMoves'>;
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
 * The box of a set with its rows of the sets of motion where the document holds them: the box it is
 * drawn in, but while a sketch with a set of motion moves rows of it (`setBoxNow`,
 * `layer/read-aggregates.ts`)
 *
 * @internal
 */
export interface SetBox {
  readonly set: HighlightSet;
  /** `[west, south, east, north]` in degrees, without a margin */
  readonly box: Box;
  /** The features of the set drawn, counted in the box */
  readonly count: number;
  /** The boxes of its rows by what moves them */
  readonly held: readonly SetSides[];
}

/**
 * A set framed in a color as the gathering pass of the extents reads it
 * (`motion-extents/extent-gather.ts`): its rows a set of motion moves, and the box of the others
 *
 * @internal
 */
export interface MovingSet {
  readonly set: HighlightSet;
  /** Advances whenever the rows of the set, or one of them, may have changed */
  readonly changes: number;
  /** Whether a row is of the set */
  has(ref: number): boolean;
  /** The references of the rows of the set that a set of motion moves */
  moved(): Iterable<number>;
  /**
   * The box of the rows of no set of motion, where they are drawn (`[west, south, east, north]` in
   * degrees; null for none). The rows a sketch without a set of motion moves are among them
   */
  readonly others: readonly number[] | null;
  /** The rows of the set drawn, by their set of motion (the index 0: whether there are others) */
  readonly bySet: ArrayLike<number>;
}

/** What is kept of a set */
interface Entry {
  readonly set: HighlightSet;
  /** Advances whenever its rows, or one of them, may have changed (`MovingSet.changes`) */
  changes: number;
  /** Whether it is to be read again */
  stale: boolean;
  /** The rows of the set it was read from (undefined without the rows, or for none read) */
  rows: SetRowsRead | undefined;
  box: Box | null;
  count: number;
  /**
   * The rows of the set counted in the box, when it was read from its rows (null when it was read
   * from its features, or not yet)
   */
  counted: CountedRows | null;
  /** The rows that set the west, south, east and north of the box (-1 for none) */
  readonly edges: Int32Array;
  /** The rows of the set written, moved or come in since the box was read, to be read alone */
  readonly pending: Set<number>;
  /** The rows that move with a set of motion, kept apart from the box (`box` is that of the others) */
  readonly motion: SetBoxMotion;
}

/** The most rows of a set read alone instead of the whole set: an eighth of it, or 64 */
function pendingLimit(rows: number): number {
  return Math.max(64, rows >>> 3);
}

/**
 * The rows of a set counted in its box, as bits from the least reference of the set to the largest
 * (a row outside them is never counted)
 */
class CountedRows {
  readonly #bits: Uint32Array;
  readonly #least: number;

  constructor(refs: Int32Array) {
    let least = refs.length > 0 ? refs[0] : 0;
    let most = least;
    for (let i = 1; i < refs.length; i++) {
      if (refs[i] < least) least = refs[i];
      else if (refs[i] > most) most = refs[i];
    }
    this.#least = least;
    this.#bits = new Uint32Array(refs.length > 0 ? ((most - least) >>> 5) + 1 : 0);
  }

  has(ref: number): boolean {
    const at = ref - this.#least;
    if (at < 0 || at >>> 5 >= this.#bits.length) return false;
    return (this.#bits[at >>> 5] & (1 << (at & 31))) !== 0;
  }

  add(ref: number): void {
    const at = ref - this.#least;
    if (at < 0 || at >>> 5 >= this.#bits.length) return;
    this.#bits[at >>> 5] |= 1 << (at & 31);
  }

  delete(ref: number): void {
    const at = ref - this.#least;
    if (at < 0 || at >>> 5 >= this.#bits.length) return;
    this.#bits[at >>> 5] &= ~(1 << (at & 31));
  }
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
  /** The readings of the whole box of each set, by the ID of the set, counted for the tests */
  readonly readings = new Map<string, number>();
  /**
   * The times the box of each set was kept from the few rows of it read alone, by the ID of the
   * set, counted for the tests
   */
  readonly partReadings = new Map<string, number>();
  /**
   * The times new rows of each set were taken in from the rows deleted the reading of the rows of
   * the sets gave with them, without the rows being compared, by the ID of the set, counted for
   * the tests
   */
  readonly quickTakes = new Map<string, number>();
  readonly #deps: SetBoxesDeps;
  #entries = new Map<HighlightSet, Entry>();
  /** Whether every box is to be read again */
  #allStale = false;
  /** Whether each layer was shown when the rows of a box were last read, by its ID */
  readonly #layersShown = new Map<string, boolean>();
  /** What this client hides, as last read */
  #hidden: ReadonlySet<string> = new Set();
  /** The rows the filters of the layers hide, as last read */
  #filtered: FilteredRows = new Map();
  #classification: string | null = null;
  /** The reader of the rows whose writes are followed (null for none) */
  #followed: DrawnRows | null = null;
  readonly #detach: Array<() => void> = [];
  #detachRows: Array<() => void> = [];

  constructor(deps: SetBoxesDeps) {
    this.#deps = deps;
    this.#detach.push(deps.store.subscribe((change) => this.#storeChanged(change)));
    // Without the rows, the features are read as they are drawn: a change of the operation of a
    // set alone moves them too
    const stale = () => {
      if (!this.#followed) this.#allStale = true;
    };
    this.#detach.push(deps.drawn.subscribe(stale), deps.drawn.subscribeMoves(stale));
  }

  /** The box of the set of an ID (null for no set of it, or none drawn) */
  boxOf(id: string): SetBox | null {
    this.#takeIn();
    for (const entry of this.#entries.values()) {
      if (entry.set.id !== id) continue;
      this.#readIfStale(entry);
      return boxHeldOf(entry);
    }
    return null;
  }

  /**
   * The boxes of the sets a box is drawn around now, in the order of the sets: of each set with
   * two features drawn or more, or one of a set without frames
   */
  drawn(): SetBox[] {
    this.#takeIn();
    const out: SetBox[] = [];
    for (const entry of this.#entries.values()) {
      this.#readIfStale(entry);
      const { count, set } = entry;
      const held = count >= 2 || (!set.frames && count >= 1) ? boxHeldOf(entry) : null;
      if (held) out.push(held);
    }
    return out;
  }

  /**
   * The sets with rows as the gathering pass of the extents reads them, in their order (none
   * without the rows as placed)
   */
  moving(): MovingSet[] {
    this.#takeIn();
    const placed = this.#followed && placedOf(this.#followed);
    if (!placed) return [];
    const out: MovingSet[] = [];
    for (const entry of this.#entries.values()) {
      const { set, rows, motion } = entry;
      if (!rows) continue;
      this.#readIfStale(entry);
      out.push({
        set,
        changes: entry.changes,
        has: (ref) => rows.bits.has(ref),
        // The rows of a small set are read from their features, which are not told by their rows
        moved: () =>
          entry.counted ? motion.rows : rows.refs.filter((ref) => placed.motionOfRow(ref) !== 0),
        others: entry.box,
        bySet: [entry.box ? 1 : 0, ...Array.from(motion.bySet).slice(1)],
      });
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
    // The items of a layer change with every feature made or deleted: the rows tell those
    const same =
      !change.layers ||
      (this.#followed && onlyItemsChanged(change.layers) && this.#sameShown(change.layers));
    if (change.layers) this.#keepShown(change.layers);
    if (change.reset || change.groups || !same) {
      this.#allStale = true;
      return;
    }
    // Without the rows, a change of the features reads every box again
    if (!this.#followed && change.features) this.#allStale = true;
  }

  /**
   * Whether the layers updated are shown as they were when the rows of the boxes were read: the
   * values before a change from elsewhere may already be the new ones
   */
  #sameShown(layers: NonNullable<StoreChange['layers']>): boolean {
    for (const { id, layer } of layers.updated ?? []) {
      const shown = this.#layersShown.get(id);
      if (shown !== undefined && shown !== (layer.visible !== false)) return false;
    }
    return true;
  }

  /**
   * Keeps the layers a change updated or made as they are shown now, and forgets those it deleted,
   * so that a layer the boxes no longer read is compared with what it is
   */
  #keepShown(layers: NonNullable<StoreChange['layers']>): void {
    for (const { id, layer } of layers.updated ?? []) {
      this.#layersShown.set(id, layer.visible !== false);
    }
    for (const layer of layers.created ?? [])
      this.#layersShown.set(layer.id, layer.visible !== false);
    for (const layer of layers.deleted ?? []) this.#layersShown.delete(layer.id);
  }

  /**
   * Keeps a layer as a box read it: shown otherwise than kept, it was changed after the boxes read
   * before were read (from elsewhere, read before the change is told), and every box is read again
   */
  #noteShown(layerId: string, visible: boolean): void {
    const kept = this.#layersShown.get(layerId);
    if (kept !== undefined && kept !== visible) this.#allStale = true;
    this.#layersShown.set(layerId, visible);
  }

  /** Whether a row written may change a box (a set whose box is not to be read again already) */
  #followsRows(): boolean {
    for (const entry of this.#entries.values()) if (!entry.stale) return true;
    return false;
  }

  /**
   * Keeps the rows written of each set read from its rows to be read alone, and marks the boxes of
   * the other sets that hold one of them
   */
  #rowsTouched(refs: readonly number[]): void {
    if (refs.length === 0) return;
    for (const entry of this.#entries.values()) {
      if (entry.stale) continue;
      const rows = entry.rows;
      // More rows told than the set has: reading it again costs less than looking them up
      if (!rows || refs.length > rows.refs.length) {
        markStale(entry);
        continue;
      }
      const limit = entry.counted ? pendingLimit(rows.refs.length) : -1;
      for (const ref of refs) {
        if (!rows.bits.has(ref)) continue;
        if (limit < 0) {
          markStale(entry);
          break;
        }
        entry.pending.add(ref);
        entry.changes++;
        if (entry.pending.size > limit) {
          markStale(entry);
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
    const filtered = deps.store.listFilteredRows();
    if (filtered !== this.#filtered) {
      // The rows hidden or shown are read alone, as rows written are
      if (!this.#followed) this.#allStale = true;
      else this.#rowsTouched([...filteredRowsChanged(this.#filtered, filtered)]);
      this.#filtered = filtered;
    }
    const all = this.#allStale;
    this.#allStale = false;
    const next = new Map<HighlightSet, Entry>();
    for (const set of deps.sets.list()) {
      let entry = this.#entries.get(set);
      if (!entry) entry = newEntry(set);
      if (all) markStale(entry);
      const now = rows?.lit.rowsOf(set);
      if (now !== entry.rows) {
        entry.changes++;
        const took = now ? takeNewRows(entry, now) : null;
        if (!took) {
          entry.rows = now;
          markStale(entry);
        } else if (took === 'gone') {
          this.quickTakes.set(set.id, (this.quickTakes.get(set.id) ?? 0) + 1);
        }
      }
      next.set(set, entry);
    }
    for (const set of this.#entries.keys()) {
      if (next.has(set)) continue;
      this.readings.delete(set.id);
      this.partReadings.delete(set.id);
      this.quickTakes.delete(set.id);
    }
    this.#entries = next;
  }

  /** Follows the writes of the rows of a reader (none for null) */
  #follow(reader: DrawnRows | null): void {
    if (reader === this.#followed) return;
    for (const detach of this.#detachRows.splice(0)) detach();
    this.#followed = reader;
    this.#allStale = true;
    if (!reader) return;
    const placed = placedOf(reader);
    if (placed) {
      this.#detachRows.push(
        placed.onStatesWritten((refs) => {
          if (this.#followsRows()) this.#rowsTouched(refs);
        }),
      );
    }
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
    // Rows left a set while its sketch was written: read whole once the sketch is no longer written
    if (entry.motion.left !== 0 && !this.#stillWritten(entry.motion.left)) markStale(entry);
    if (!entry.stale && entry.pending.size > 0 && !this.#readPending(entry)) markStale(entry);
    entry.pending.clear();
    if (!entry.stale) return;
    entry.stale = false;
    this.readings.set(entry.set.id, (this.readings.get(entry.set.id) ?? 0) + 1);
    const extent = newExtent();
    const reader = this.#followed;
    const rows = entry.rows;
    let count = 0;
    entry.edges.fill(-1);
    entry.counted = null;
    const { motion } = entry;
    motion.clear();
    if (reader && rows && rows.refs.length > FEATURES_KEPT) {
      const counted = new CountedRows(rows.refs);
      const read = this.#rowReading(reader);
      for (let i = 0; i < rows.refs.length; i++) {
        const ref = rows.refs[i];
        if (!read(ref)) continue;
        counted.add(ref);
        if (read.motion !== 0) motion.add(read.motion, ref, read.box);
        else widenBy(extent, entry.edges, ref, read.box);
        count++;
      }
      entry.counted = counted;
    } else {
      const ids = reader && rows ? idsOfRows(reader, rows.refs) : entry.set.ids.iterate();
      count = this.#readFeatures(ids, extent, reader && placedOf(reader), motion);
    }
    entry.count = count;
    entry.box = boxOfExtent(extent, count - motion.count);
  }

  /** Whether the sketches of the sets of a mask (a bit by set) still hold them, being written */
  #stillWritten(sets: number): boolean {
    const placed = this.#followed && placedOf(this.#followed);
    for (let set = 1; sets >> set !== 0; set++) {
      if ((sets & (1 << set)) !== 0 && !placed?.setMotionOf(set)?.written) return false;
    }
    return true;
  }

  /**
   * Reads the rows kept of a set read from its rows alone, and widens its box by them and counts
   * them again; false when the whole set is to be read again (a row that set a side of the box
   * moved it in or is no longer drawn)
   */
  #readPending(entry: Entry): boolean {
    const reader = this.#followed;
    const rows = entry.rows;
    const counted = entry.counted;
    if (!reader || !rows || !counted) return false;
    const { edges, motion } = entry;
    const extent = extentOfBox(entry.box);
    const read = this.#rowReading(reader);
    const placed = placedOf(reader);
    let count = entry.count;
    for (const ref of entry.pending) {
      if (!rows.bits.has(ref)) continue;
      const drawn = read(ref);
      const was = counted.has(ref);
      const before = was ? motion.setOf(ref) : 0;
      const now = drawn ? read.motion : 0;
      // A row that leaves the rows of a set of motion, or the other rows. One written by a part
      // of the write of the sketch of its set widens the box, and the box of the set is kept (6.8)
      if (before !== 0 && before !== now) {
        if (drawn && now === 0 && placed?.setMotionOf(before)?.written) motion.leave(ref);
        else if (!motion.remove(ref)) return false;
      }
      if (was && before === 0 && (!drawn || now !== 0) && isEdge(edges, ref)) return false;
      if (!drawn) {
        if (was) {
          counted.delete(ref);
          count--;
        }
        continue;
      }
      if (!was) {
        counted.add(ref);
        count++;
      }
      if (now !== 0) {
        if (!motion.add(now, ref, read.box)) return false;
        continue;
      }
      if (movesSideIn(extent, edges, ref, read.box)) return false;
      widenBy(extent, edges, ref, read.box);
    }
    entry.count = count;
    entry.box = boxOfExtent(extent, count - motion.count);
    this.partReadings.set(entry.set.id, (this.partReadings.get(entry.set.id) ?? 0) + 1);
    return true;
  }

  /**
   * Widens an extent by the features of IDs drawn, as they are drawn, those of the rows of a set of
   * motion (read from the rows as placed) counted apart as the document holds them; the features
   * counted
   */
  #readFeatures(
    ids: Iterable<string>,
    extent: Extent,
    placed: PlacedRows | null,
    motion: SetBoxMotion,
  ): number {
    const { store, drawn, extensions } = this.#deps;
    const box = new Float64Array(4);
    let count = 0;
    for (const id of ids) {
      const held = store.getFeature(id);
      if (!held) continue;
      // The layers read are kept as shown then, as the rows read keep them (`#sameShown`)
      this.#noteShown(held.layerId, store.getLayer(held.layerId)?.visible !== false);
      // A feature the document hides is drawn by no sketch; a patch drawn over it may hide it
      if (!shown(held, store)) continue;
      const set = placed ? setOfFeature(placed, id) : 0;
      const feature = set !== 0 ? held : drawn.over(held);
      if (feature.visible === false) continue;
      const bbox = computeBoundingBox(feature, extensions);
      if (!bbox) continue;
      box.set([Infinity, Infinity, -Infinity, -Infinity]);
      for (const [x, y] of [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]) {
        box.set([
          Math.min(box[0], x),
          Math.min(box[1], y),
          Math.max(box[2], x),
          Math.max(box[3], y),
        ]);
      }
      if (set !== 0) motion.add(set, -1, box);
      else widen(extent, box[0], box[1], box[2], box[3]);
      count++;
    }
    return count;
  }

  /**
   * A reading of the rows drawn, one at a time: true when the row of a reference is drawn, with its
   * box as it is drawn in `box` (`[west, south, east, north]`), false when it is not (gone, not
   * drawn, without a geometry, or hidden in the document or on this client)
   */
  #rowReading(
    reader: DrawnRows,
  ): ((ref: number) => boolean) & { readonly box: Float64Array; readonly motion: number } {
    const deps = this.#deps;
    const placed = placedOf(reader);
    const { store } = deps;
    const hidden = this.#hidden;
    const filtered = this.#filtered;
    const layers = new Map<string, boolean>();
    const layerShown = (layerId: string): boolean => {
      let value = layers.get(layerId);
      if (value === undefined) {
        const visible = store.getLayer(layerId)?.visible !== false;
        this.#noteShown(layerId, visible);
        value = visible && !hidden.has(layerId);
        layers.set(layerId, value);
      }
      return value;
    };
    const box = new Float64Array(4);
    const rowBox = new Float64Array(4);
    const read = newRowBoxRead();
    const rows = {
      boxedByFeature: (type: string) => deps.boxedByFeature(type),
      featureOf: (id: string) => deps.drawn.over(store.getFeature(id)),
      extensions: deps.extensions,
    };
    // A row of a set of motion is read as the document holds it, that of its feature too
    const documentRows = { ...rows, featureOf: (id: string) => store.getFeature(id) };
    const out = { box, motion: 0 };
    const reading = (ref: number): boolean => {
      out.motion = 0;
      const place = reader.placeOf(ref);
      if (!place) return false;
      const { group, row, layerId } = place;
      if (reader.notDrawn(group, row) || !reader.hasGeometry(group, row)) return false;
      if (!layerShown(layerId) || hasRowBit(filtered.get(layerId), ref)) return false;
      if (hidden.size > 0) {
        const id = reader.idOf(ref);
        const groupId = reader.groupIdOf(group, row);
        if (id !== undefined && hidden.has(id)) return false;
        if (groupId !== undefined && hidden.has(groupId)) return false;
      }
      out.motion = placed ? placed.motionOf(group, row) : 0;
      readRowBox(reader, group, row, out.motion === 0 ? rows : documentRows, rowBox, read);
      const bbox = read.feature;
      if (bbox) {
        box[0] = Number.POSITIVE_INFINITY;
        box[1] = Number.POSITIVE_INFINITY;
        box[2] = Number.NEGATIVE_INFINITY;
        box[3] = Number.NEGATIVE_INFINITY;
        for (const [x, y] of [bbox.topLeft, bbox.topRight, bbox.bottomRight, bbox.bottomLeft]) {
          if (x < box[0]) box[0] = x;
          if (y < box[1]) box[1] = y;
          if (x > box[2]) box[2] = x;
          if (y > box[3]) box[3] = y;
        }
        return true;
      }
      if (!read.row) return false;
      box.set(rowBox);
      return true;
    };
    return Object.defineProperties(reading, {
      box: { get: () => out.box },
      motion: { get: () => out.motion },
    }) as typeof reading & { readonly box: Float64Array; readonly motion: number };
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

/** The set of motion of the row of the feature of an ID, read from the rows as placed (0: none) */
function setOfFeature(placed: PlacedRows, id: string): number {
  const ref = placed.refOfId(id);
  const place = ref === undefined ? undefined : placed.placeOf(ref);
  return place ? placed.motionOf(place.group, place.row) : 0;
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

/** The box of a set as it is kept: of its other rows and of those of the sets of motion (null: none) */
function boxHeldOf({ set, box, count, motion }: Entry): SetBox | null {
  const held = motion.held;
  if (box) held.push({ set: 0, keeps: false, sides: box });
  const extent = newExtent();
  for (const { sides } of held) widen(extent, sides[0], sides[1], sides[2], sides[3]);
  const whole = boxOfExtent(extent, held.length);
  return whole && { set, box: whole, count, held };
}

/** A set as first kept: to be read */
function newEntry(set: HighlightSet): Entry {
  return {
    set,
    changes: 0,
    stale: true,
    rows: undefined,
    box: null,
    count: 0,
    counted: null,
    edges: new Int32Array([-1, -1, -1, -1]),
    pending: new Set(),
    motion: new SetBoxMotion(),
  };
}

/** Marks a set to be read again whole, with nothing kept to read alone */
function markStale(entry: Entry): void {
  entry.stale = true;
  entry.changes++;
  entry.pending.clear();
}

/**
 * Takes in new rows of a set read from its rows that differ from the rows it was read from by a few
 * rows: the rows gone are counted out (null when one of them set a side of the box: the set is to
 * be read whole), the rows come in are kept to be read alone; null too when too many rows differ.
 * New rows read from the rows taken in with rows deleted only give the rows gone with them
 * (`'gone'`): the two lists are not compared then
 */
function takeNewRows(entry: Entry, now: SetRowsRead): 'gone' | 'compared' | null {
  const before = entry.rows;
  const counted = entry.counted;
  // The rows of a set of motion are not counted out one by one: the set is read whole
  if (entry.stale || !before || !counted || entry.motion.count > 0) return null;
  if (before.refs.length <= FEATURES_KEPT || now.refs.length <= FEATURES_KEPT) return null;
  const limit = pendingLimit(now.refs.length);
  if (now.previous === before && now.gone) {
    return takeRowsGone(entry, counted, now, now.gone, limit) ? 'gone' : null;
  }
  const gone: number[] = [];
  for (let i = 0; i < before.refs.length; i++) {
    if (now.bits.has(before.refs[i])) continue;
    gone.push(before.refs[i]);
    if (gone.length > limit) return null;
  }
  const come: number[] = [];
  for (let i = 0; i < now.refs.length; i++) {
    if (before.bits.has(now.refs[i])) continue;
    come.push(now.refs[i]);
    if (gone.length + come.length + entry.pending.size > limit) return null;
  }
  for (const ref of gone) if (isEdge(entry.edges, ref) && counted.has(ref)) return null;
  const next = new CountedRows(now.refs);
  let count = entry.count;
  for (const ref of gone) if (counted.has(ref)) count--;
  for (let i = 0; i < now.refs.length; i++) if (counted.has(now.refs[i])) next.add(now.refs[i]);
  // Only rows of the set now are read alone, and counted
  for (const ref of entry.pending) if (!now.bits.has(ref)) entry.pending.delete(ref);
  for (const ref of come) entry.pending.add(ref);
  entry.rows = now;
  entry.counted = next;
  entry.count = count;
  if (count === 0) {
    entry.box = null;
    entry.edges.fill(-1);
  }
  return 'compared';
}

/**
 * Takes in new rows that are the rows taken in without the rows gone: those counted are counted
 * out of the rows counted as they are (false when one of them set a side of the box, or too many
 * are gone); the rows not counted (not drawn when the box was read) change no count
 */
function takeRowsGone(
  entry: Entry,
  counted: CountedRows,
  now: SetRowsRead,
  gone: Int32Array,
  limit: number,
): boolean {
  if (gone.length > limit) return false;
  for (let i = 0; i < gone.length; i++) {
    if (isEdge(entry.edges, gone[i]) && counted.has(gone[i])) return false;
  }
  let count = entry.count;
  for (let i = 0; i < gone.length; i++) {
    if (!counted.has(gone[i])) continue;
    counted.delete(gone[i]);
    count--;
  }
  // Only rows of the set now are read alone
  for (const ref of entry.pending) if (!now.bits.has(ref)) entry.pending.delete(ref);
  entry.rows = now;
  entry.count = count;
  if (count === 0) {
    entry.box = null;
    entry.edges.fill(-1);
  }
  return true;
}

/**
 * Whether a change of the layers changed only the lists of their items: no layer made or deleted,
 * no change of their order, and every other value of each layer updated the same (`metadata` and
 * the style compared by reference)
 */
function onlyItemsChanged(layers: NonNullable<StoreChange['layers']>): boolean {
  if (layers.created?.length || layers.deleted?.length || layers.orderChanged) return false;
  for (const { layer, previous } of layers.updated ?? []) {
    const now = layer as unknown as Record<string, unknown>;
    const before = previous as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.keys(now), ...Object.keys(before)])) {
      if (key !== 'items' && now[key] !== before[key]) return false;
    }
  }
  return true;
}

/** Whether a row set a side of a box */
function isEdge(edges: Int32Array, ref: number): boolean {
  return edges[0] === ref || edges[1] === ref || edges[2] === ref || edges[3] === ref;
}

/** Whether a row that set a side of an extent moved that side in, with its box now */
function movesSideIn(extent: Extent, edges: Int32Array, ref: number, box: Float64Array): boolean {
  return (
    (edges[0] === ref && box[0] > extent.minX) ||
    (edges[1] === ref && box[1] > extent.minY) ||
    (edges[2] === ref && box[2] < extent.maxX) ||
    (edges[3] === ref && box[3] < extent.maxY)
  );
}

/** Widens an extent by the box of a row, and takes the row for each side it moved out */
function widenBy(extent: Extent, edges: Int32Array, ref: number, box: Float64Array): void {
  if (box[0] < extent.minX) {
    extent.minX = box[0];
    edges[0] = ref;
  }
  if (box[1] < extent.minY) {
    extent.minY = box[1];
    edges[1] = ref;
  }
  if (box[2] > extent.maxX) {
    extent.maxX = box[2];
    edges[2] = ref;
  }
  if (box[3] > extent.maxY) {
    extent.maxY = box[3];
    edges[3] = ref;
  }
}

/** The extent of a box kept (an empty extent for none) */
function extentOfBox(box: Box | null): Extent {
  if (!box) return newExtent();
  return { minX: box[0], minY: box[1], maxX: box[2], maxY: box[3] };
}

/** The box of an extent widened by features counted (null for none) */
function boxOfExtent(extent: Extent, count: number): Box | null {
  return count > 0 && Number.isFinite(extent.minX)
    ? [extent.minX, extent.minY, extent.maxX, extent.maxY]
    : null;
}
