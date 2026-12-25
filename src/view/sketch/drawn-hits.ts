// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The index of the shapes as they are drawn: what the hits, the box selection, the snapping and
 * the features drawn one at a time query, in place of the spatial index of the document, so that
 * a feature a sketch draws elsewhere is found where it is drawn and not where the document holds
 * it
 *
 * Its queries (`findInBounds`, `findNear`, `feature`) are answered from the spatial index of the
 * document, with each feature once in the candidates. What they keep is the sizes of the features
 * of each sketch that moves them (`drawn-bend.ts`, `drawn-sizes.ts`), until the next change of the
 * document is told: counted at the first query after the sketch is added, after its target changes,
 * after a change of the document created rows, and after the spatial index makes the boxes of the
 * types again (`StoreSpatialIndex.boxEpoch`); brought up to date at the first query after a change
 * that only updated rows, by reading the rows it updated alone (`Sketches.updates`; a part of a
 * write while a drag started again goes on reads the rows of that part, not the target); not when
 * its edit alone changes, nor when it leaves other features out (they are counted among its
 * target), nor for a change that only deletes rows. So a query counts them at most once per change,
 * not per query. While the instance wrote what is not told
 * yet (inside a transaction of the instance, whose change is told only once it ends, or after a
 * write made while a change is told), they are counted again at the first query after each write
 * of the instance the Store applied (any write, of rows or not). Besides, the points of the hit
 * on the ground (`shownPoints`) are kept, as they are drawn, until a change.
 *
 * 1. The features the index of the document finds, but those a sketch draws elsewhere, or in
 *    another shape (`DrawnShapes.drawsElsewhereRow`), and those the patch of a sketch hides
 *    (`hidesRow`)
 * 2. The features a sketch of vertices or a sketch of a patch names that a sketch draws elsewhere
 *    (as many as those sketches name, few), when the box of the index of the feature as it is
 *    drawn meets the query: the features drawn by sketches of several kinds are among them
 * 3. For each sketch that moves features, the features the index of the document finds in the
 *    query written back by the inverse of its move (`drawn-inverse.ts`), whose box meets the
 *    region written back, that the sketch moves (its move is the one applied to them) and that are
 *    not of 2. A scaling is written back twice when its factors differ: by the factors along the
 *    east and the north, for the features that do not keep their shape, and by `sizeFactor` along
 *    both, for those that do. Where the query written back comes near a pole, every feature the
 *    sketch names is a candidate. The edges of a feature are drawn straight between its vertices
 *    moved, and a long one, written back, bends out of the box of the feature: the region is
 *    widened for each size of the features by the bound of that bend (`drawn-bend.ts`). The index
 *    of the document is queried once, in the region widened for the largest size the sketch moves,
 *    and each feature found is kept when its box meets the region widened for its own size, as its
 *    box is now. Every feature of a size whose bend has no bound for the query is a candidate (the
 *    sizes keep the rows of each)
 *
 * The test of a candidate is that of what queries it, on the feature as it is drawn (`feature`).
 * The points of the hit on the ground are read as they are drawn too (`shownPoints`): made once
 * for each change of the sketches, of the document and of the points the document shows, and kept.
 *
 * @internal
 */

import { type FeatureSample, sampleOf } from '../../shared/feature-sample.js';
import { pixelsToDegreesLng } from '../../shared/math/distance.js';
import { drawPropertyKey } from '../../shared/properties.js';
import type { FieldsReader, FieldsResolver } from '../../shared/transform-fields.js';
import { boxRects } from '../../shared/utils/box-rects.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import { IMAGE_BOX_DEFAULTS } from '../../shared/utils/feature-bbox.js';
import { type DrawnRows, drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type {
  DocumentBoxes,
  DocumentOperations,
  DocumentPlaces,
  DocumentReads,
  DocumentTables,
  ShownPoints,
} from '../../store/document-access.js';
import { ROW_FREE } from '../../store/document-access.js';
import type { SpatialIndex } from '../../store/spatial/spatial-index.js';
import type { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { BoundingBox, Coordinate, Feature, TransformOperation } from '../../store/types.js';
import {
  circleSizeOf,
  imageSizeOf,
  SIZE_COUNT,
  SIZE_NONE,
  SIZE_UNBOUNDED,
  sizeOf,
  widthOf as widthOfSize,
} from './drawn-bend.js';
import { type InverseRegion, inverseRegion, movedFeatures, regionMeets } from './drawn-inverse.js';
import { type DrawnShapes, SKETCH_DRAWS_ELSEWHERE, SKETCH_HIDES } from './drawn-shapes.js';
import { TargetSizes } from './drawn-sizes.js';
import type { Sketch, Sketches } from './sketches.js';

/**
 * The index of the shapes as they are drawn, for one instance
 *
 * @internal
 */
export interface DrawnIndex extends SpatialIndex {
  /**
   * A feature as it is drawn: undefined for none, and for a feature hidden by itself or by the
   * patch of a sketch (the visibility of its group, of its layer and of this client is read by
   * what queries, as it reads it of the document)
   */
  feature(id: string): Feature | undefined;
  /**
   * A feature of the document already read, as it is drawn (`DrawnShapes.over`, as the layer draws
   * its companions): moved, reshaped, its properties or its look patched, and the look of a sketch
   * put over it, for a row a sketch applies to that is not locked; undefined when the patch of a
   * sketch hides it. The same object when no sketch is shown or none names its row (nothing is
   * read then), and when it is locked. Its own visibility is not read (what reads it reads that of
   * the document)
   */
  drawnOf(held: Feature): Feature | undefined;
  /** Whether any sketch is shown: with none, every feature is drawn as the document holds it */
  sketched(): boolean;
  /** The points shown, as they are drawn (`DocumentBoxes.listShownPoints`) */
  shownPoints(): ShownPoints;
  /** Whether a sketch draws the feature of a row elsewhere, or in another shape (no ID read) */
  drawsElsewhereRow(ref: number): boolean;
  /** Whether the patch of a sketch hides the feature of a row (no ID read) */
  hidesRow(ref: number): boolean;
  /**
   * The work of the index, counted for the tests: how many times the points shown were made, how
   * many times the sizes of the features of a sketch that moves them were counted (or brought up to
   * date after a change), and the rows whose sizes were read doing so
   */
  readonly work: {
    readonly pointsMade: number;
    readonly sizesCounted: number;
    readonly sizeRowsRead: number;
  };
}

/**
 * What the index of the shapes as they are drawn reads
 *
 * @internal
 */
export interface DrawnIndexDeps {
  /** The spatial index of the document */
  readonly index: Pick<
    StoreSpatialIndex,
    'findInBounds' | 'boxOfFeature' | 'boxSourceOf' | 'tileSize' | 'boxEpoch'
  >;
  readonly sketches: Sketches;
  readonly drawn: Pick<
    DrawnShapes,
    'over' | 'drawsElsewhereRow' | 'hidesRow' | 'sketchedRow' | 'subscribe'
  >;
  /**
   * The reads of the document: its features, its points shown, its rows and their locks (read at
   * once for many rows), how many writes of the instance the Store applied, and how many of them
   * are not told yet
   */
  readonly document: Pick<DocumentReads, 'getFeature'> &
    Pick<DocumentBoxes, 'listShownPoints'> &
    Pick<DocumentPlaces, 'layerRunsOf' | 'lockedRowsOf'> &
    Pick<DocumentOperations, 'writesApplied' | 'writesUntold'> &
    DocumentTables;
  /** The fields of the features, by their types (whether they keep their shape) */
  readonly fieldsOf: FieldsResolver;
  /**
   * The fields of the features read from their types, the feature given to `appliesTo` read only
   * when a type asks for it: the points as they are drawn read the ID of a row only then. An
   * instance passes it; without it, the ID of each point a scaling moves is read
   */
  readonly fieldsReader?: FieldsReader;
}

/** Whether the feature of point `k` of `points`, of a type and a row, keeps its shape */
type KeepsShape = (type: string, ref: number, k: number, points: ShownPoints) => boolean;

/** Whether two boxes meet (closed), the first shifted east by `shift` degrees */
function meetsAt(a: BoundingBox, b: BoundingBox, shift: number): boolean {
  return (
    a.minX + shift <= b.maxX && a.maxX + shift >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
  );
}

/**
 * Whether two boxes meet (closed), the first also tried a turn east and a turn west: a feature
 * drawn beyond ±180 degrees (a rotation near the antimeridian) meets a query within them
 */
function meets(a: BoundingBox, b: BoundingBox): boolean {
  return meetsAt(a, b, 0) || meetsAt(a, b, 360) || meetsAt(a, b, -360);
}

/**
 * The ways a move is written back: once for every feature (null), or, for a scaling whose factors
 * differ from `sizeFactor`, once for those that do not keep their shape and once for those that do
 *
 * @internal
 */
export function variantsOf(operation: TransformOperation): readonly (boolean | null)[] {
  if (operation.kind !== 'scale') return [null];
  const { eastFactor, northFactor, sizeFactor } = operation;
  return eastFactor === sizeFactor && northFactor === sizeFactor ? [null] : [false, true];
}

/** A query written back by the inverse of an operation */
interface Stage {
  readonly operation: TransformOperation;
  /** The query written back */
  readonly query: BoundingBox;
  /** Where it was written back to */
  readonly region: InverseRegion;
}

/** The key of the radius of a circle */
const RADIUS_KEY = drawPropertyKey('radiusMeters');
/** The keys of the size of an image, in pixels, its scale and the zoom it was made at */
const IMAGE_WIDTH_KEY = drawPropertyKey('imageWidth');
const IMAGE_HEIGHT_KEY = drawPropertyKey('imageHeight');
const IMAGE_SCALE_KEY = drawPropertyKey('scale');
const IMAGE_ZOOM_KEY = drawPropertyKey('createdZoom');

/**
 * The sizes of the rows of the target of a sketch that moves features (`drawn-sizes.ts`), brought
 * up to date for the rows of its target `held` (`Sketches.targetRows`), while the spatial index
 * made the boxes of the types `epoch` times, after the Store applied `writes` writes of the
 * instance, and the changes up to `mark` (`Sketches.updates`)
 */
interface Sizes {
  readonly sizes: TargetSizes;
  held: object;
  readonly epoch: number;
  writes: number;
  mark: number;
}

/**
 * Makes the index of the shapes as they are drawn of an instance
 *
 * @internal
 */
export function createDrawnIndex(deps: DrawnIndexDeps): DrawnIndex {
  const { index, sketches, drawn, document, fieldsOf } = deps;
  const rowOf = (id: string): number | undefined => document.getTables().getRowRef(id);

  const feature = (id: string): Feature | undefined => {
    const held = document.getFeature(id);
    if (!held || held.visible === false) return undefined;
    const shown = drawn.over(held);
    return shown.visible === false ? undefined : shown;
  };

  const drawnOf = (held: Feature): Feature | undefined => {
    if (sketches.empty) return held;
    // A row no sketch names, or none applies to (its write wrote it), is told without a read
    const ref = rowOf(held.id);
    if (ref === undefined || !sketches.namesRow(ref)) return held;
    const { update, transform, places } = sketches.atRow(ref);
    if (!update && !transform && !places) return held;
    // As the layer draws it: moved, reshaped, its properties or its look patched, the look of the
    // sketch over it; the same object when it is locked (its lock read once, by `over`)
    const shown = drawn.over(held);
    if (shown === held) return held;
    return shown.visible === false ? undefined : shown;
  };

  /** The features a sketch of vertices or of a patch names */
  const shapedIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const { edit } of sketches.list()) {
      if (edit.kind === 'update') ids.add(edit.featureId);
      else if (edit.kind === 'placeVertices')
        for (const { featureId } of edit.vertices) ids.add(featureId);
    }
    return ids;
  };

  /** Every feature a sketch names (its target, but those it leaves out or wrote) */
  function* targetsOf(at: number): IterableIterator<string> {
    const { set, except } = sketches.held()[at];
    for (const id of set.iterate()) if (!except?.has(id)) yield id;
  }

  /** Whether the feature of a row keeps its shape when it is scaled */
  const keepsShape = (id: string, ref: number): boolean => {
    const reader = drawnRowsOf(document.getTables());
    const place = reader?.placeOf(ref);
    const type = place ? reader?.typeOf(place.group, place.row) : document.getFeature(id)?.type;
    return type !== undefined && fieldsOf(type, id).uniform;
  };

  /**
   * How far the box of the image of a row may reach from its position, in degrees of longitude
   * (`imageSizeOf`): half its width and its height in pixels added, times its scale, at the zoom it
   * was made at, read from its row (no ID read). A value the row holds no number for is read as its
   * box reads it (`IMAGE_BOX_DEFAULTS`)
   */
  const imageReachOf = (
    reader: DrawnRows,
    group: Parameters<DrawnRows['typeOf']>[0],
    row: number,
  ) => {
    const number = (key: string) => reader.numberOf(group, row, key);
    const width = number(IMAGE_WIDTH_KEY) || IMAGE_BOX_DEFAULTS.pixels;
    const height = number(IMAGE_HEIGHT_KEY) || IMAGE_BOX_DEFAULTS.pixels;
    const scale = Math.abs(number(IMAGE_SCALE_KEY) ?? IMAGE_BOX_DEFAULTS.scale);
    const zoom = number(IMAGE_ZOOM_KEY) ?? IMAGE_BOX_DEFAULTS.zoom;
    const pixels = ((Math.abs(width) + Math.abs(height)) / 2) * scale;
    return pixelsToDegreesLng(pixels, 0, zoom, index.tileSize);
  };

  /**
   * The size of the feature of a row (`drawn-bend.ts`), its box written to `box` when it is read:
   * by its type for a type whose box is not that of its positions, whose box is read only when
   * `read` is true (reading it makes its feature, and reads its ID); by the box of its positions
   * otherwise. A Circle is put by its radius and an Image by its size in pixels (read from its
   * row), and a type of a calculator has no bound
   *
   * @returns The size, or -1 for a row without a box when its box is to be read
   */
  const sizeOfRow = (
    reader: DrawnRows | undefined,
    ref: number,
    box: Float64Array,
    read: boolean,
  ): number => {
    const place = reader?.placeOf(ref);
    // No rows of a built-in Store (no instance has another): all targets, IDs read per query
    if (!reader || !place) return SIZE_UNBOUNDED;
    const type = reader.typeOf(place.group, place.row);
    const source = index.boxSourceOf(type);
    if (source === 'calculator') return SIZE_UNBOUNDED;
    if (source === 'sized') {
      if (read && !reader.indexedBox(place.group, place.row, box)) return -1;
      if (type === 'Circle')
        return circleSizeOf(reader.numberOf(place.group, place.row, RADIUS_KEY));
      return type === 'Image'
        ? imageSizeOf(imageReachOf(reader, place.group, place.row))
        : SIZE_UNBOUNDED;
    }
    if (!reader.indexedBox(place.group, place.row, box)) return read ? -1 : SIZE_NONE;
    return sizeOf(box);
  };

  /** The sizes of the features of each sketch that moves them, by the set of its target */
  const sizesKept = new WeakMap<object, Sizes>();
  /**
   * How many times the sizes of a sketch were counted or brought up to date, and the rows whose
   * sizes were read doing so, for the tests
   */
  const work = { pointsMade: 0, sizesCounted: 0, sizeRowsRead: 0 };

  /**
   * The rows of the target of a sketch that moves features, by sizes: counted once for a state of
   * the document, of its target and of the boxes of the spatial index (no ID read). After a change
   * told that only updated rows (`Sketches.updates`), the rows it updated alone are read again. While
   * the instance wrote what is not told yet (inside a transaction of the instance, or after a write
   * made while a change is told), what it wrote is in the document, but its change, which gives
   * another object of the rows of the target, is not told: the sizes kept hold then only when the
   * Store applied no write of the instance since they were counted, or none since the last write
   * told; they are counted again whole otherwise. A count leaves out the rows of a target deleted
   * since its rows were read (another object then). Null for a sketch without rows
   */
  const sizesOf = (sketch: Sketch): TargetSizes | null => {
    const held = sketches.targetRows(sketch.id);
    const target = sketches.targetSetOf(sketch.id);
    if (!held || !target) return null;
    const epoch = index.boxEpoch;
    const writes = document.writesApplied();
    const told = document.writesUntold() === 0;
    const kept = sizesKept.get(target);
    const reader = drawnRowsOf(document.getTables());
    const box = new Float64Array(4);
    const sizeRead = (ref: number): number => sizeOfRow(reader, ref, box, false);
    if (kept?.epoch === epoch) {
      if (kept.held === held && (kept.writes === writes || told)) return kept.sizes;
      // The rows updated since, alone, once the changes are told
      const updated = told && kept.held !== held ? sketches.updates.since(kept.mark) : null;
      if (updated) {
        work.sizesCounted++;
        for (const refs of updated) {
          for (const ref of refs) if (kept.sizes.update(ref, sizeRead)) work.sizeRowsRead++;
        }
        kept.held = held;
        kept.writes = writes;
        kept.mark = sketches.updates.mark;
        return kept.sizes;
      }
    }
    work.sizesCounted++;
    const rows = sketches.targetRows(sketch.id, true) ?? held;
    const sizes = new TargetSizes(rows.refs, sizeRead);
    work.sizeRowsRead += rows.refs.length;
    sizesKept.set(target, { sizes, held: rows, epoch, writes, mark: sketches.updates.mark });
    return sizes;
  };

  /**
   * How far the region of a query is widened for each size of a sketch, in degrees (NaN for a size
   * whose bend has no bound for the query), worked out when it is first asked
   */
  const widthsOf = (stages: readonly Stage[], uniform: boolean): ((size: number) => number) => {
    const widths = new Float64Array(SIZE_COUNT).fill(-1);
    return (size) => {
      if (widths[size] < 0) {
        let width = 0;
        for (const { operation, query, region } of stages) {
          width += widthOfSize(operation, query, region.box, uniform, size) ?? Number.NaN;
        }
        widths[size] = width;
      }
      return widths[size];
    };
  };

  /**
   * The region a query is written back to by the inverse of an operation, then by the inverses of
   * the operations stacked under it, last first (null when one does not settle, near a pole):
   * each stage with the query it wrote back
   */
  const stagesOf = (
    operation: TransformOperation,
    under: readonly TransformOperation[],
    box: BoundingBox,
    uniform: boolean,
  ): Stage[] | null => {
    const stages: Stage[] = [];
    let query = box;
    for (let k = under.length; k >= 0; k--) {
      const each = k === under.length ? operation : under[k];
      const region = inverseRegion(each, query, uniform);
      if (!region) return null;
      stages.push({ operation: each, query, region });
      query = region.box;
    }
    return stages;
  };

  /**
   * The variants of the operation of a sketch a query is written back for, each with the
   * operations stacked under it on some of its rows (none first; `StackedMoves.operationsBelow`)
   */
  const chainsOf = (
    sketch: Sketch,
    operation: TransformOperation,
  ): Array<[boolean | null, readonly TransformOperation[]]> => {
    const out: Array<[boolean | null, readonly TransformOperation[]]> = [];
    const below = sketches.stacks.operationsBelow(sketch.id);
    for (let mask = 0; mask < 1 << below.length; mask++) {
      const chain = below.filter((_, k) => ((mask >> k) & 1) !== 0);
      const variants = new Set<boolean | null>(variantsOf(operation));
      for (const each of chain) for (const variant of variantsOf(each)) variants.add(variant);
      if (variants.size > 1) variants.delete(null);
      for (const uniform of variants) out.push([uniform, chain]);
    }
    return out;
  };

  /**
   * The features a sketch that moves them draws in a box (3. of the module), pushed to `out`, but
   * those of `shaped` and those already there (`seen`)
   */
  const movedIn = (
    box: BoundingBox,
    sketch: Sketch,
    at: number,
    shaped: ReadonlySet<string>,
    seen: Set<string>,
    out: string[],
  ): void => {
    if (sketch.edit.kind !== 'transform') return;
    const { operation } = sketch.edit;
    const tables = document.getTables();
    const reader = drawnRowsOf(tables);
    const scratch = new Float64Array(4);
    /** The operations stacked under its move on the rows read (`chain`) */
    let chain: readonly TransformOperation[] = [];
    /** Whether the sketch draws the feature of a row elsewhere with its move over `chain` */
    const movesRow = (ref: number): boolean => {
      const { transform, under } = sketches.atRow(ref);
      if (transform?.id !== sketch.id || under.length !== chain.length) return false;
      for (let k = 0; k < chain.length; k++) {
        if ((under[k].edit as { operation?: unknown }).operation !== chain[k]) return false;
      }
      return drawn.drawsElsewhereRow(ref) && !drawn.hidesRow(ref);
    };
    /** Whether a feature is of the features a variant is written back for */
    const ofVariant = (id: string, ref: number, uniform: boolean | null): boolean =>
      uniform === null || keepsShape(id, ref) === uniform;
    const take = (id: string): void => {
      seen.add(id);
      out.push(id);
    };
    /** The sizes, asked once for the query */
    let sizesNow: TargetSizes | null | undefined;
    for (const [uniform, stacked] of chainsOf(sketch, operation)) {
      chain = stacked;
      const stages = stagesOf(operation, stacked, box, uniform === true);
      const region = stages?.at(-1)?.region;
      if (!stages || !region) {
        // Near a pole: every feature the sketch names
        for (const id of targetsOf(at)) {
          if (seen.has(id) || shaped.has(id)) continue;
          const ref = rowOf(id);
          if (ref !== undefined && movesRow(ref) && ofVariant(id, ref, uniform)) take(id);
        }
        continue;
      }
      if (sizesNow === undefined) sizesNow = sizesOf(sketch);
      const counts = sizesNow?.counts;
      const widthOf = widthsOf(stages, uniform === true);
      /** A row of a size whose bend has no bound: a candidate */
      const takeRow = (ref: number): void => {
        const id = tables.getRowId(ref);
        if (id === undefined || seen.has(id) || shaped.has(id)) return;
        if (ofVariant(id, ref, uniform)) take(id);
      };
      // The sizes whose bend has no bound: every feature of them; the others widen the query
      let widest = 0;
      for (let size = 0; size < SIZE_COUNT && sizesNow; size++) {
        if (counts?.[size] === 0) continue;
        const width = widthOf(size);
        if (!Number.isNaN(width)) {
          widest = Math.max(widest, width);
          continue;
        }
        for (const ref of sizesNow.rowsOf(size)) if (movesRow(ref)) takeRow(ref);
      }
      const { minX, minY, maxX, maxY } = region.box;
      const rects = boxRects([minX - widest, minY - widest], [maxX + widest, maxY + widest]);
      for (const id of rects.flatMap((rect) => index.findInBounds(rect))) {
        if (seen.has(id) || shaped.has(id)) continue;
        const ref = rowOf(id);
        if (ref === undefined || !movesRow(ref) || !ofVariant(id, ref, uniform)) continue;
        // Its box meets the region widened for its size (every feature of a size without a bound)
        const size = sizeOfRow(reader, ref, scratch, true);
        if (size < 0) continue;
        const width = widthOf(size);
        if (!Number.isNaN(width) && !regionMeets(region, scratch, width)) continue;
        take(id);
      }
    }
  };

  const findInBounds = (box: BoundingBox): string[] => {
    const found = index.findInBounds(box);
    if (sketches.empty) return found;
    // 1. Where the document holds them, but those drawn elsewhere and those hidden
    const out: string[] = [];
    for (const id of found) {
      const ref = rowOf(id);
      if (ref === undefined || !(drawn.drawsElsewhereRow(ref) || drawn.hidesRow(ref))) out.push(id);
    }
    // 2. Those a sketch of vertices or of a patch names, where they are drawn
    const shaped = shapedIds();
    for (const id of shaped) {
      const ref = rowOf(id);
      if (ref === undefined || !drawn.drawsElsewhereRow(ref)) continue;
      const shown = feature(id);
      if (shown && meets(index.boxOfFeature(shown), box)) out.push(id);
    }
    // 3. Those a sketch moves, found where the document holds them
    const seen = new Set<string>();
    const list = sketches.list();
    for (let at = 0; at < list.length; at++) movedIn(box, list[at], at, shaped, seen, out);
    return out;
  };

  /**
   * Whether the feature of a row of a type keeps its shape when it is scaled, by its type: the
   * answer of a type is kept for the points read at once, unless the type asks for the feature
   * (a definition that overrides a built-in type, declares its fields and takes some of its
   * features, `appliesTo`), whose ID is read then
   */
  const keepsShapeOf = (): KeepsShape => {
    const byType = new Map<string, boolean>();
    let asked = false;
    const sampleOfRow = (ref: number): FeatureSample | undefined => {
      asked = true;
      const id = document.getTables().getRowId(ref);
      const feature = id === undefined ? undefined : document.getFeature(id);
      return feature && sampleOf(feature);
    };
    return (type, ref, k, points) => {
      const known = byType.get(type);
      if (known !== undefined) return known;
      const reader = deps.fieldsReader;
      if (!reader) return fieldsOf(type, points.idOf(k)).uniform;
      asked = false;
      const uniform = reader(type, sampleOfRow, ref).uniform;
      if (!asked) byType.set(type, uniform);
      return uniform;
    };
  };

  /**
   * Moves the points of `at` (indices of `points`) by one operation, in one computation, and writes
   * where they land to `out` (the positions of `points`, copied)
   */
  const moveTogether = (
    points: ShownPoints,
    operation: TransformOperation,
    at: readonly number[],
    out: Float64Array,
  ): void => {
    const { starts } = points;
    const positionStarts = new Int32Array(at.length + 1);
    for (let i = 0; i < at.length; i++)
      positionStarts[i + 1] = positionStarts[i] + starts[at[i] + 1] - starts[at[i]];
    const positions = new Float64Array(positionStarts[at.length] * 2);
    // Which keep their shape matters only to a scaling whose factors differ
    const uniform = variantsOf(operation).length > 1 ? new Uint8Array(at.length) : null;
    const keeps = uniform ? keepsShapeOf() : null;
    for (let i = 0; i < at.length; i++) {
      const k = at[i];
      positions.set(out.subarray(starts[k] * 2, starts[k + 1] * 2), positionStarts[i] * 2);
      if (uniform && keeps?.(points.types[k], points.refOf(k), k, points)) uniform[i] = 1;
    }
    const moved = movedFeatures(operation, positions, positionStarts, uniform);
    for (let i = 0; i < at.length; i++) {
      const from = positionStarts[i] * 2;
      out.set(moved.subarray(from, positionStarts[i + 1] * 2), starts[at[i]] * 2);
    }
  };

  /** Writes the positions of point `k` as its feature is drawn to `out` (its own positions) */
  const placeAsDrawn = (points: ShownPoints, k: number, out: Float64Array): void => {
    const shown = feature(points.idOf(k));
    const coordinates = shown ? coordinatesOf(shown) : [];
    const positions = (
      typeof coordinates[0] === 'number' ? [coordinates] : coordinates
    ) as Coordinate[];
    for (let p = 0; p < out.length / 2 && p < positions.length; p++) {
      out[p * 2] = positions[p][0];
      out[p * 2 + 1] = positions[p][1];
    }
  };

  /**
   * The points of `points` a sketch draws otherwise, as the sketches say, and what it does to each
   * (`SKETCH_DRAWS_ELSEWHERE`, `SKETCH_HIDES`), those of locked rows left out: the locks of all of
   * them read at once, by runs of rows of one layer, without an ID read
   */
  const sketchedPoints = (points: ShownPoints): { at: number[]; what: number[] } => {
    const at: number[] = [];
    const what: number[] = [];
    const both = SKETCH_DRAWS_ELSEWHERE | SKETCH_HIDES;
    for (let k = 0; k < points.types.length; k++) {
      const sketched = drawn.sketchedRow(points.refOf(k), both);
      if (sketched === 0) continue;
      at.push(k);
      what.push(sketched);
    }
    if (at.length === 0) return { at, what };
    const refs = Int32Array.from(at, (k) => points.refOf(k));
    const locks = document.lockedRowsOf(document.layerRunsOf(refs));
    // Those of locked rows taken out in place (the runs keep the order of the rows given)
    let i = 0;
    let free = 0;
    for (const run of locks) {
      for (let r = 0; r < run.length; r++, i++) {
        if (run[r] !== ROW_FREE) continue;
        at[free] = at[i];
        what[free] = what[i];
        free++;
      }
    }
    at.length = what.length = free;
    return { at, what };
  };

  /**
   * The positions of the points shown as they are drawn (null when no sketch draws one
   * otherwise): one copy of the positions, no ID read but for the points a sketch of a patch or of
   * vertices names (few, as those sketches name features one by one) and those a type asks for
   * (`keepsShapeOf`). The points moved by a move alone are moved together, one computation for
   * each sketch
   */
  const drawnCoordinates = (points: ShownPoints): Float64Array | null => {
    const sketched = sketchedPoints(points);
    if (sketched.at.length === 0) return null;
    const coordinates = points.coordinates.slice();
    const { starts } = points;
    const moved = new Map<TransformOperation, number[]>();
    const named: number[] = [];
    for (let i = 0; i < sketched.at.length; i++) {
      const k = sketched.at[i];
      // A point hidden has no position: nothing projects it
      if ((sketched.what[i] & SKETCH_HIDES) !== 0) {
        coordinates.fill(Number.NaN, starts[k] * 2, starts[k + 1] * 2);
        continue;
      }
      const { update, places, transform, under } = sketches.atRow(points.refOf(k));
      // A point with moves stacked under the move is placed as it is drawn, one by one
      if (transform?.edit.kind === 'transform' && !update && !places && under.length === 0) {
        const { operation } = transform.edit;
        const together = moved.get(operation);
        if (together) together.push(k);
        else moved.set(operation, [k]);
      } else named.push(k);
    }
    for (const [operation, together] of moved)
      moveTogether(points, operation, together, coordinates);
    for (const k of named) {
      placeAsDrawn(points, k, coordinates.subarray(starts[k] * 2, starts[k + 1] * 2));
    }
    return coordinates;
  };

  /** Whether two listings of the points shown hold the same points, in the same order */
  const samePoints = (a: ShownPoints, b: ShownPoints): boolean => {
    const count = a.types.length;
    if (b.types.length !== count || a.coordinates.length !== b.coordinates.length) return false;
    for (let k = 0; k < count; k++) {
      if (a.types[k] !== b.types[k] || a.refOf(k) !== b.refOf(k)) return false;
    }
    for (let k = 0; k <= count; k++) if (a.starts[k] !== b.starts[k]) return false;
    for (let i = 0; i < a.coordinates.length; i++) {
      if (a.coordinates[i] !== b.coordinates[i]) return false;
    }
    return true;
  };

  /**
   * The points as they are drawn, kept: made again when the sketches change (their revision), when
   * the drawing of what they name changes (a lock of a group or of a layer, which the points shown
   * do not hold, `DrawnShapes.subscribe`), and when the points the document shows are not those
   * they were made from (a point written, created or deleted, and what this client hides)
   */
  let drawnChanges = 0;
  drawn.subscribe(() => {
    drawnChanges++;
  });
  let kept: {
    readonly revision: number;
    readonly changes: number;
    readonly base: ShownPoints;
    readonly coordinates: Float64Array | null;
  } | null = null;

  const shownPoints = (): ShownPoints => {
    const points = document.listShownPoints();
    if (sketches.empty) {
      kept = null;
      return points;
    }
    if (
      !kept ||
      kept.revision !== sketches.revision ||
      kept.changes !== drawnChanges ||
      !samePoints(kept.base, points)
    ) {
      work.pointsMade++;
      kept = {
        revision: sketches.revision,
        changes: drawnChanges,
        base: points,
        coordinates: drawnCoordinates(points),
      };
    }
    const { coordinates } = kept;
    if (!coordinates) return points;
    return {
      types: points.types,
      starts: points.starts,
      coordinates,
      idOf: (k) => points.idOf(k),
      refOf: (k) => points.refOf(k),
    };
  };

  return {
    findNear: ([lng, lat], tolerance) =>
      findInBounds({
        minX: lng - tolerance,
        minY: lat - tolerance,
        maxX: lng + tolerance,
        maxY: lat + tolerance,
      }),
    findInBounds,
    feature,
    drawnOf,
    sketched: () => !sketches.empty,
    shownPoints,
    work,
    drawsElsewhereRow: (ref) => drawn.drawsElsewhereRow(ref),
    hidesRow: (ref) => drawn.hidesRow(ref),
  };
}
