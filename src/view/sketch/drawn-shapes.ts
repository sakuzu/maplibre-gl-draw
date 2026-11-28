// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes as they are drawn: the document with the sketches applied over it
 *
 * What is drawn reads the shapes here, and nowhere else: the rows drawn from the tables through
 * the reader of the rows as drawn (`rows`), the features drawn one at a time and the box and the
 * handles of the selection through the features as drawn (`over`). A feature a sketch names is
 * drawn moved by the operation of the sketch with the built-in computation, the same function the
 * write of a move calls when none is set, so that the shape drawn while a drag goes on is the
 * shape written when it is let go of. What writes reads the document.
 *
 * When a sketch changes, the features whose drawing changed are told once (`subscribe`); the
 * reader of the rows as drawn tells them to the listeners of the rows written in place, as rows
 * whose positions were written, so that the drawing takes them on the path of the rows the
 * document writes in place. Nothing is told per kind of drag. The chunks of the groups of a next
 * version are built before it is swapped in: once it is, the rows of them a sketch draws are told
 * again, as the tables tell again the rows written in place of those groups meanwhile.
 *
 * @internal
 */

import { applyBuiltInTransform } from '../../shared/math/enu-transform.js';
import {
  type DrawnRows,
  type GroupVersion,
  type InPlaceRowWrite,
  movedRowGeometry,
  ROW_WRITE_GEOMETRY,
  type RowGeometryAt,
  type RowGroup,
} from '../../store/built-in/drawn-rows.js';
import type { Feature, TransformOperation } from '../../store/types.js';
import type { Sketches } from './sketches.js';

/**
 * The shapes as they are drawn, for one instance
 *
 * @internal
 */
export interface DrawnShapes {
  /**
   * The reader of the rows as they are drawn, over the reader of the rows of the document: the
   * geometry and the box of a row as the sketches draw it, and the rows whose drawing a sketch
   * changed told with the rows written in place. Every other member is that of `reader`
   */
  rows(reader: DrawnRows): DrawnRows;
  /** A feature as it is drawn (the same object when no sketch moves it) */
  over<F extends Feature | undefined>(feature: F): F;
  /** Tells `listener` the features whose drawing a sketch changed */
  subscribe(listener: (features: Iterable<string>) => void): () => void;
}

/**
 * What the shapes as they are drawn read
 *
 * @internal
 */
export interface DrawnShapesDeps {
  readonly sketches: Sketches;
}

/** The keys of the attributes of a row whose positions a sketch moved: none */
const NO_KEYS: readonly string[] = Object.freeze([]);

/** Moves the positions of `coords` (`stride` values each) by an operation, in place */
function movePositions(operation: TransformOperation, coords: Float64Array, stride: number): void {
  const count = coords.length / stride;
  applyBuiltInTransform(
    operation,
    {
      operationId: 0,
      featureCount: 1,
      coordinates: coords.slice(),
      valuesPerPosition: stride,
      positionStarts: Int32Array.of(0, count),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: null,
    },
    { coordinates: coords, rotationDegrees: null, bearingDegrees: null, size: null },
  );
}

/** The nested arrays of the positions of a geometry (a position: an array of numbers) */
type Positions = readonly number[] | readonly Positions[];

/** Calls `visit` with every position of nested positions, in order */
function forEachPosition(positions: Positions, visit: (position: readonly number[]) => void): void {
  if (typeof positions[0] === 'number') visit(positions as readonly number[]);
  else for (const child of positions as readonly Positions[]) forEachPosition(child, visit);
}

/** Nested positions with each position given by `map`, in order */
function mapPositions(
  positions: Positions,
  map: (position: readonly number[]) => number[],
): Positions {
  if (typeof positions[0] === 'number') return map(positions as readonly number[]);
  return (positions as readonly Positions[]).map((child) => mapPositions(child, map));
}

/**
 * A feature moved by an operation: its geometry, each position moved as a row of it is (its
 * longitude and its latitude; the values past them kept)
 */
function movedFeature(feature: Feature, operation: TransformOperation): Feature {
  const positions = (feature.geometry as { coordinates?: Positions }).coordinates;
  if (!Array.isArray(positions)) return feature;
  let count = 0;
  forEachPosition(positions, () => {
    count++;
  });
  const coords = new Float64Array(count * 2);
  let at = 0;
  forEachPosition(positions, (position) => {
    coords[at++] = position[0];
    coords[at++] = position[1];
  });
  movePositions(operation, coords, 2);
  at = 0;
  const moved = mapPositions(positions, (position) => {
    const out = position.slice();
    out[0] = coords[at++];
    out[1] = coords[at++];
    return out;
  });
  return {
    ...feature,
    geometry: { ...feature.geometry, coordinates: moved } as Feature['geometry'],
  };
}

/** The number of positions of a row */
function positionCount({ reader, at }: RowGeometryAt): number {
  return reader.depth === 0 ? 1 : reader.vertexStart(at + 1) - reader.vertexStart(at);
}

/** Writes the box of the positions of a geometry to `out` (false for none) */
function boxOfGeometry({ reader, at }: RowGeometryAt, out: Float64Array): boolean {
  const first = reader.vertexStart(at);
  const end = first + positionCount({ reader, at });
  if (end <= first) return false;
  const { coords, stride } = reader;
  out[0] = Number.POSITIVE_INFINITY;
  out[1] = Number.POSITIVE_INFINITY;
  out[2] = Number.NEGATIVE_INFINITY;
  out[3] = Number.NEGATIVE_INFINITY;
  for (let v = first; v < end; v++) {
    const x = coords[v * stride];
    const y = coords[v * stride + 1];
    if (x < out[0]) out[0] = x;
    if (y < out[1]) out[1] = y;
    if (x > out[2]) out[2] = x;
    if (y > out[3]) out[3] = y;
  }
  return true;
}

/**
 * Makes the shapes as they are drawn of an instance
 *
 * @internal
 */
export function createDrawnShapes(deps: DrawnShapesDeps): DrawnShapes {
  const { sketches } = deps;
  /** The features as drawn, kept while the sketches draw as they did */
  const drawnFeatures = new WeakMap<Feature, { revision: number; feature: Feature }>();
  /** The readers of the rows as drawn, one per reader of the rows */
  const readers = new WeakMap<DrawnRows, DrawnRows>();

  /** The operation a row is drawn with (null for none) */
  const operationOfRow = (
    reader: DrawnRows,
    group: RowGroup,
    row: number,
  ): TransformOperation | null => {
    if (sketches.empty) return null;
    const id = reader.idOf(reader.refOf(group, row));
    return id === undefined ? null : sketches.transformOf(id);
  };

  /** A row as one whose positions were written (null for a row without a geometry) */
  const rowWriteOf = (reader: DrawnRows, group: RowGroup, row: number): InPlaceRowWrite | null => {
    const geometry = reader.geometryOf(group, row);
    if (!geometry) return null;
    return {
      group: group.handle,
      row,
      handle: reader.refOf(group, row),
      what: ROW_WRITE_GEOMETRY,
      sameShape: true,
      from: 0,
      to: positionCount(geometry),
      keys: NO_KEYS,
    };
  };

  /**
   * The rows of features as rows whose positions were written, by the layer of their tables: the
   * rows of those read in `groups` only, when it is given
   */
  const rowWritesOf = (
    reader: DrawnRows,
    features: Iterable<string>,
    groups?: ReadonlySet<RowGroup>,
  ): Map<string, InPlaceRowWrite[]> => {
    const out = new Map<string, InPlaceRowWrite[]>();
    for (const id of features) {
      const ref = reader.refOfId(id);
      const place = ref === undefined ? undefined : reader.placeOf(ref);
      if (!place || (groups && !groups.has(place.group))) continue;
      const write = rowWriteOf(reader, place.group, place.row);
      if (!write) continue;
      let writes = out.get(place.layerId);
      if (!writes) {
        writes = [];
        out.set(place.layerId, writes);
      }
      writes.push(write);
    }
    return out;
  };

  /**
   * The rows a sketch draws of the groups a next version put in, as rows whose positions were
   * written: the drawing built their chunks before it was swapped in, with the sketches as they
   * were then. Read from the features the sketches name, not from the rows of the groups
   */
  const sketchedRowsOf = (reader: DrawnRows, version: GroupVersion) =>
    rowWritesOf(reader, drawnTargets(), new Set(version.groups ?? []));

  /** The features the sketches name that are drawn moved */
  function* drawnTargets(): IterableIterator<string> {
    for (const id of sketches.targets()) if (sketches.transformOf(id)) yield id;
  }

  const rowsAsDrawn = (reader: DrawnRows): DrawnRows => {
    const drawn = Object.create(reader) as DrawnRows;
    /** The listeners of the rows written in place, told the rows whose drawing a sketch changed */
    const listeners = new Set<Parameters<DrawnRows['onRowsWritten']>[0]>();
    let stopSketches: (() => void) | null = null;
    const tell = (writes: Map<string, InPlaceRowWrite[]>): void => {
      for (const [layerId, rows] of writes) {
        if (rows.length === 0) continue;
        for (const listener of listeners) listener(layerId, rows);
      }
    };
    const overrides: Pick<
      DrawnRows,
      'geometryOf' | 'boxOf' | 'indexedBox' | 'onRowsWritten' | 'attachReceiver'
    > = {
      geometryOf(group, row) {
        const geometry = reader.geometryOf(group, row);
        const operation = geometry ? operationOfRow(reader, group, row) : null;
        if (!geometry || !operation) return geometry;
        return movedRowGeometry(geometry, (coords, stride) =>
          movePositions(operation, coords, stride),
        );
      },
      boxOf(group, row, out) {
        if (!operationOfRow(reader, group, row)) return reader.boxOf(group, row, out);
        const geometry = drawn.geometryOf(group, row);
        return geometry !== undefined && boxOfGeometry(geometry, out);
      },
      // The box of the index moved as the row is: the box of its four corners moved, so that a
      // row compared with a view by its box is compared where it is drawn
      indexedBox(group, row, out) {
        if (!reader.indexedBox(group, row, out)) return false;
        const operation = operationOfRow(reader, group, row);
        if (!operation) return true;
        const corners = Float64Array.of(
          out[0],
          out[1],
          out[2],
          out[1],
          out[2],
          out[3],
          out[0],
          out[3],
        );
        movePositions(operation, corners, 2);
        out[0] = Math.min(corners[0], corners[2], corners[4], corners[6]);
        out[1] = Math.min(corners[1], corners[3], corners[5], corners[7]);
        out[2] = Math.max(corners[0], corners[2], corners[4], corners[6]);
        out[3] = Math.max(corners[1], corners[3], corners[5], corners[7]);
        return true;
      },
      onRowsWritten(listener) {
        const stopWrites = reader.onRowsWritten(listener);
        listeners.add(listener);
        stopSketches ??= sketches.subscribe((features) => tell(rowWritesOf(reader, features)));
        return () => {
          stopWrites();
          listeners.delete(listener);
          if (listeners.size > 0) return;
          stopSketches?.();
          stopSketches = null;
        };
      },
      // The groups of a next version are drawn from chunks built before it is swapped in: the
      // rows of them a sketch draws are told again once it is, as the tables tell again the rows
      // written in place of its groups since it started
      attachReceiver(receiver) {
        return reader.attachReceiver({
          uploaded: (version) => receiver.uploaded(version),
          swapped: (version) => {
            receiver.swapped(version);
            if (!sketches.empty) tell(sketchedRowsOf(reader, version));
          },
          dropped: (version) => receiver.dropped(version),
        });
      },
    };
    // Changes with every change of the rows drawn: of the document, or of what the sketches draw
    Object.defineProperty(drawn, 'revision', {
      get: () => reader.revision + sketches.revision,
    });
    return Object.assign(drawn, overrides);
  };

  return {
    rows(reader) {
      let drawn = readers.get(reader);
      if (!drawn) {
        drawn = rowsAsDrawn(reader);
        readers.set(reader, drawn);
      }
      return drawn;
    },
    over<F extends Feature | undefined>(feature: F): F {
      if (!feature || sketches.empty) return feature;
      const operation = sketches.transformOf(feature.id);
      if (!operation) return feature;
      const kept = drawnFeatures.get(feature);
      if (kept?.revision === sketches.revision) return kept.feature as F;
      const moved = movedFeature(feature, operation);
      drawnFeatures.set(feature, { revision: sketches.revision, feature: moved });
      return moved as F;
    },
    subscribe: (listener) => sketches.subscribe(listener),
  };
}
