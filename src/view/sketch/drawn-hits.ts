// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The index of the shapes as they are drawn: what the hits, the box selection, the snapping and
 * the features drawn one at a time query, in place of the spatial index of the document, so that
 * a feature a sketch draws elsewhere is found where it is drawn and not where the document holds
 * it
 *
 * Its queries (`findInBounds`, `findNear`, `feature`) keep no state: each is answered from the
 * spatial index of the document, with each feature once in the candidates. Only the points of the
 * hit on the ground (`shownPoints`) are kept, as they are drawn, until a change.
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
 *    sketch names is a candidate
 *
 * The test of a candidate is that of what queries it, on the feature as it is drawn (`feature`).
 * The points of the hit on the ground are read as they are drawn too (`shownPoints`): made once
 * for each change of the sketches, of the document and of the points the document shows, and kept.
 *
 * @internal
 */

import type { FieldsReader, FieldsResolver } from '../../shared/transform-fields.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type {
  DocumentBoxes,
  DocumentPlaces,
  DocumentReads,
  DocumentTables,
  ShownPoints,
} from '../../store/document-access.js';
import { ROW_FREE } from '../../store/document-access.js';
import type { SpatialIndex } from '../../store/spatial/spatial-index.js';
import type { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { BoundingBox, Coordinate, Feature, TransformOperation } from '../../store/types.js';
import { inverseRegion, movedFeatures, regionMeets } from './drawn-inverse.js';
import { type DrawnShapes, SKETCH_DRAWS_ELSEWHERE, SKETCH_HIDES } from './drawn-shapes.js';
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
  /** The work of the index, counted for the tests: how many times the points shown were made */
  readonly work: { readonly pointsMade: number };
}

/**
 * What the index of the shapes as they are drawn reads
 *
 * @internal
 */
export interface DrawnIndexDeps {
  /** The spatial index of the document */
  readonly index: Pick<StoreSpatialIndex, 'findInBounds' | 'boxOfFeature'>;
  readonly sketches: Sketches;
  readonly drawn: Pick<
    DrawnShapes,
    'over' | 'drawsElsewhereRow' | 'hidesRow' | 'sketchedRow' | 'subscribe'
  >;
  /**
   * The reads of the document: its features, its points shown, its rows and their locks (read at
   * once for many rows)
   */
  readonly document: Pick<DocumentReads, 'getFeature'> &
    Pick<DocumentBoxes, 'listShownPoints'> &
    Pick<DocumentPlaces, 'layerRunsOf' | 'lockedRowsOf'> &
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
 */
function variantsOf(operation: TransformOperation): readonly (boolean | null)[] {
  if (operation.kind !== 'scale') return [null];
  const { eastFactor, northFactor, sizeFactor } = operation;
  return eastFactor === sizeFactor && northFactor === sizeFactor ? [null] : [false, true];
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
    const reader = drawnRowsOf(document.getTables());
    const scratch = new Float64Array(4);
    for (const uniform of variantsOf(operation)) {
      const region = inverseRegion(operation, box, uniform === true);
      const found = region ? region.rects.flatMap((rect) => index.findInBounds(rect)) : null;
      for (const id of found ?? targetsOf(at)) {
        if (seen.has(id) || shaped.has(id)) continue;
        const ref = rowOf(id);
        if (ref === undefined || sketches.atRow(ref).transform?.id !== sketch.id) continue;
        if (!drawn.drawsElsewhereRow(ref) || drawn.hidesRow(ref)) continue;
        if (uniform !== null && keepsShape(id, ref) !== uniform) continue;
        const place = region && reader?.placeOf(ref);
        if (place && reader) {
          if (!reader.indexedBox(place.group, place.row, scratch)) continue;
          if (!regionMeets(region, scratch)) continue;
        }
        seen.add(id);
        out.push(id);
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
    const featureOfRow = (ref: number): unknown => {
      asked = true;
      const id = document.getTables().getRowId(ref);
      return id === undefined ? undefined : document.getFeature(id);
    };
    return (type, ref, k, points) => {
      const known = byType.get(type);
      if (known !== undefined) return known;
      const reader = deps.fieldsReader;
      if (!reader) return fieldsOf(type, points.idOf(k)).uniform;
      asked = false;
      const uniform = reader(type, featureOfRow, ref).uniform;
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
      const { update, places, transform } = sketches.atRow(points.refOf(k));
      if (transform?.edit.kind === 'transform' && !update && !places) {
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
  /** How many times the points as they are drawn were made, for the tests */
  const work = { pointsMade: 0 };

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
