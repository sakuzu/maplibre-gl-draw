// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The index of the shapes as they are drawn: what the hits, the box selection, the snapping and
 * the features drawn one at a time query, in place of the spatial index of the document, so that
 * a feature a sketch draws elsewhere is found where it is drawn and not where the document holds
 * it
 *
 * It keeps no state: each query is answered from the spatial index of the document, with each
 * feature once in the candidates.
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
 * The points of the hit on the ground are read as they are drawn too (`shownPoints`).
 *
 * @internal
 */

import type { FieldsResolver } from '../../shared/transform-fields.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type {
  DocumentBoxes,
  DocumentReads,
  DocumentTables,
  ShownPoints,
} from '../../store/document-access.js';
import type { SpatialIndex } from '../../store/spatial/spatial-index.js';
import type { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { BoundingBox, Coordinate, Feature, TransformOperation } from '../../store/types.js';
import { inverseRegion, movedPositions, regionMeets } from './drawn-inverse.js';
import type { DrawnShapes } from './drawn-shapes.js';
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
  /** The points shown, as they are drawn (`DocumentBoxes.listShownPoints`) */
  shownPoints(): ShownPoints;
  /** Whether a sketch draws the feature of a row elsewhere, or in another shape (no ID read) */
  drawsElsewhereRow(ref: number): boolean;
  /** Whether the patch of a sketch hides the feature of a row (no ID read) */
  hidesRow(ref: number): boolean;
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
  readonly drawn: Pick<DrawnShapes, 'over' | 'drawsElsewhereRow' | 'hidesRow'>;
  /** The reads of the document: its features, its points shown and its rows */
  readonly document: Pick<DocumentReads, 'getFeature'> &
    Pick<DocumentBoxes, 'listShownPoints'> &
    DocumentTables;
  /** The fields of the features, by their types (whether they keep their shape) */
  readonly fieldsOf: FieldsResolver;
}

/** Whether two boxes meet (closed) */
function meets(a: BoundingBox, b: BoundingBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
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

  /** Writes the positions of point `k` as it is drawn to `out` */
  const drawnPoint = (points: ShownPoints, k: number, out: Float64Array): void => {
    const { update, places, transform } = sketches.atRow(points.refOf(k));
    if (transform?.edit.kind === 'transform' && !update && !places) {
      const { operation } = transform.edit;
      const uniform =
        operation.kind === 'scale' && fieldsOf(points.types[k], points.idOf(k)).uniform;
      out.set(movedPositions(operation, out.slice(), uniform));
      return;
    }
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

  const shownPoints = (): ShownPoints => {
    const points = document.listShownPoints();
    if (sketches.empty) return points;
    let coordinates: Float64Array | null = null;
    for (let k = 0; k < points.types.length; k++) {
      const ref = points.refOf(k);
      const hidden = drawn.hidesRow(ref);
      if (!hidden && !drawn.drawsElsewhereRow(ref)) continue;
      coordinates ??= points.coordinates.slice();
      const own = coordinates.subarray(points.starts[k] * 2, points.starts[k + 1] * 2);
      // A point hidden has no position: nothing projects it
      if (hidden) own.fill(Number.NaN);
      else drawnPoint(points, k, own);
    }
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
    shownPoints,
    drawsElsewhereRow: (ref) => drawn.drawsElsewhereRow(ref),
    hidesRow: (ref) => drawn.hidesRow(ref),
  };
}
