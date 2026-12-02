// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Vertices of a geometry put at other positions, or added, and the geometries read as the flat
 * arrays the following of vertices compares (`vertex-changes.ts`)
 *
 * A placement names a vertex by its part, its ring and its index (`VertexRef`) and gives a
 * position. It is put on the geometry as it is when it is put: only the vertices named move, and
 * the others stay where that geometry has them.
 *
 * - A vertex placed takes the longitude and the latitude of the position; the values of its
 *   position past them (a height, a measure) are kept. A vertex that is not there is left out.
 * - The first and the last positions of a closed ring of a polygon are one vertex: placing one of
 *   them places the other.
 * - A placement `added` puts a new vertex at the position, just before the vertex it names (the
 *   vertex after the segment it is added in); a placement whose ring has no vertex at that index,
 *   nor one just before it, is left out. A Point and the members of a MultiPoint take none (they
 *   have no segment). The values of its position past the longitude and the latitude (a height, a
 *   measure) are the means of those of the two vertices of the segment (`putAddedVertex`); at an
 *   end of a line, where it has one vertex next to it, those of that vertex.
 * - The vertices named are those of the geometry before any placement is put: the vertices
 *   placed are put first, then the vertices added, from the last to the first.
 *
 * The geometry is built with copy-on-write: only the arrays that hold a vertex placed or added
 * (the top-level array, the parts and the rings they are in) are new; the other parts, rings and
 * positions are those of the input, which is not changed. The drag of the vertices of the select
 * mode draws its vertices with this (`view/sketch/drawn-shapes.ts`) and writes them with this, so
 * that what is written when it is let go of is what was drawn.
 *
 * @internal
 */

import type { Geometry, Position } from 'geojson';
import type { VertexRef } from '../types/model.js';
import { compareRings, followVertex, type VertexGeometry } from './vertex-changes.js';
import { getVertexPart } from './vertex-ref.js';

/**
 * A vertex put at another position, or a vertex added: the vertex and the position
 *
 * @internal
 */
export interface VertexPlace {
  /** The vertex put at the position; for one added, the vertex the new vertex goes just before */
  readonly vertex: VertexRef;
  /** The position, as `[longitude, latitude]` in degrees */
  readonly position: readonly number[];
  /** True for a vertex added */
  readonly added?: boolean;
}

/**
 * A vertex of a feature put at another position, or added (`SketchEdit` of the kind
 * `placeVertices`): the public type, which the drag events carry
 */
export type { VertexPlacement } from '../../api/sketches.js';

/** Whether a ring of a polygon is closed: its last position is its first */
function isClosed(ring: readonly Position[]): boolean {
  if (ring.length < 2) return false;
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}

/** A position with the longitude and the latitude of another, the values past them kept */
function placedAt(position: Position, at: readonly number[]): Position {
  const out = position.slice();
  out[0] = at[0];
  out[1] = at[1];
  return out;
}

/**
 * Puts the values of a vertex added at `out[at]` onwards: the longitude and the latitude of its
 * position, then, for each value past them up to `count` (a height, a measure), the mean of those
 * of the vertices before and after it, read at `before[beforeAt]` and `after[afterAt]` onwards.
 * Where it has one vertex next to it (an end of a line), that one value is put; `undefined` stands
 * for a vertex that is not there.
 *
 * The vertices added to a GeoJSON geometry (`placeVertices`) and to a row (`placedRowGeometry` of
 * `store/built-in/drawn-rows.ts`) are put with this, so that the shape drawn with a sketch of
 * vertices and the geometry written when the drag is let go of have the same values.
 *
 * @internal
 */
export function putAddedVertex(
  position: readonly number[],
  out: number[] | Float64Array,
  at: number,
  count: number,
  before: ArrayLike<number> | undefined,
  beforeAt: number,
  after: ArrayLike<number> | undefined,
  afterAt: number,
): void {
  out[at] = position[0];
  out[at + 1] = position[1];
  for (let k = 2; k < count; k++) {
    if (!before) out[at + k] = (after as ArrayLike<number>)[afterAt + k];
    else if (!after) out[at + k] = before[beforeAt + k];
    else out[at + k] = (before[beforeAt + k] + after[afterAt + k]) / 2;
  }
}

/**
 * The position of a vertex added to a ring (or a line) just before its vertex at `index`: the
 * values of the two vertices next to it (`putAddedVertex`), as many as both have
 */
function addedPosition(
  ring: readonly Position[],
  index: number,
  position: readonly number[],
): Position {
  const before: Position | undefined = ring[index - 1];
  const after: Position | undefined = ring[index];
  const count =
    before && after
      ? Math.min(before.length, after.length)
      : (before?.length ?? after?.length ?? 2);
  const out = new Array<number>(Math.max(count, 2));
  putAddedVertex(position, out, 0, count, before, 0, after, 0);
  return out;
}

/**
 * A ring (or a line) with the placements of its vertices put, or the ring itself when none is
 * there
 */
function placeRing(
  ring: readonly Position[],
  places: readonly VertexPlace[],
  closedRing: boolean,
  addable: boolean,
): readonly Position[] {
  let out: Position[] | null = null;
  const closed = closedRing && isClosed(ring);
  const last = ring.length - 1;
  for (const place of places) {
    if (place.added) continue;
    const { index } = place.vertex;
    if (index < 0 || index > last) continue;
    out ??= ring.slice();
    out[index] = placedAt(ring[index], place.position);
    if (closed && (index === 0 || index === last)) {
      const other = index === 0 ? last : 0;
      out[other] = placedAt(ring[other], place.position);
    }
  }
  if (addable) {
    const added = places
      .filter(
        (place) => place.added && place.vertex.index >= 0 && place.vertex.index <= ring.length,
      )
      .sort((a, b) => b.vertex.index - a.vertex.index);
    for (const place of added) {
      out ??= ring.slice();
      out.splice(place.vertex.index, 0, addedPosition(ring, place.vertex.index, place.position));
    }
  }
  return out ?? ring;
}

/** The placements of each ring of each part, by the part and the ring */
function placesByRing(places: readonly VertexPlace[]): Map<number, Map<number, VertexPlace[]>> {
  const out = new Map<number, Map<number, VertexPlace[]>>();
  for (const place of places) {
    const part = getVertexPart(place.vertex);
    let rings = out.get(part);
    if (!rings) {
      rings = new Map();
      out.set(part, rings);
    }
    const list = rings.get(place.vertex.ring);
    if (list) list.push(place);
    else rings.set(place.vertex.ring, [place]);
  }
  return out;
}

/** Rings with the placements of the rings of one part put (the rings themselves for none) */
function placeRings(
  rings: readonly (readonly Position[])[],
  places: Map<number, VertexPlace[]> | undefined,
  closedRings: boolean,
): readonly (readonly Position[])[] {
  if (!places) return rings;
  let out: (readonly Position[])[] | null = null;
  for (const [ring, list] of places) {
    if (ring < 0 || ring >= rings.length) continue;
    const placed = placeRing(rings[ring], list, closedRings, true);
    if (placed === rings[ring]) continue;
    out ??= rings.slice();
    out[ring] = placed;
  }
  return out ?? rings;
}

/**
 * A geometry with vertices placed: each vertex named put at its position, and each vertex added
 * put just before the vertex it names (see the rules of the module)
 *
 * @returns The geometry with the vertices placed, or the geometry itself when no placement is
 *   there
 * @internal
 */
export function placeVertices(geometry: Geometry, places: readonly VertexPlace[]): Geometry {
  if (places.length === 0) return geometry;
  const byRing = placesByRing(places);
  switch (geometry.type) {
    case 'Point': {
      const place = byRing
        .get(0)
        ?.get(0)
        ?.find((p) => !p.added && p.vertex.index === 0);
      if (!place) return geometry;
      return { ...geometry, coordinates: placedAt(geometry.coordinates, place.position) };
    }
    case 'LineString': {
      const line = byRing.get(0)?.get(0);
      const placed = line ? placeRing(geometry.coordinates, line, false, true) : null;
      if (!placed || placed === geometry.coordinates) return geometry;
      return { ...geometry, coordinates: placed as Position[] };
    }
    case 'Polygon': {
      const placed = placeRings(geometry.coordinates, byRing.get(0), true);
      if (placed === geometry.coordinates) return geometry;
      return { ...geometry, coordinates: placed as Position[][] };
    }
    case 'MultiPoint': {
      let out: Position[] | null = null;
      const points = geometry.coordinates;
      for (const [part, rings] of byRing) {
        if (part < 0 || part >= points.length) continue;
        const place = rings.get(0)?.find((p) => !p.added && p.vertex.index === 0);
        if (!place) continue;
        out ??= points.slice();
        out[part] = placedAt(points[part], place.position);
      }
      return out ? { ...geometry, coordinates: out } : geometry;
    }
    case 'MultiLineString': {
      let out: Position[][] | null = null;
      const lines = geometry.coordinates;
      for (const [part, rings] of byRing) {
        const list = rings.get(0);
        if (!list || part < 0 || part >= lines.length) continue;
        const placed = placeRing(lines[part], list, false, true);
        if (placed === lines[part]) continue;
        out ??= lines.slice();
        out[part] = placed as Position[];
      }
      return out ? { ...geometry, coordinates: out } : geometry;
    }
    case 'MultiPolygon': {
      let out: Position[][][] | null = null;
      const polygons = geometry.coordinates;
      for (const [part, rings] of byRing) {
        if (part < 0 || part >= polygons.length) continue;
        const placed = placeRings(polygons[part], rings, true);
        if (placed === polygons[part]) continue;
        out ??= polygons.slice();
        out[part] = placed as Position[][];
      }
      return out ? { ...geometry, coordinates: out } : geometry;
    }
    default:
      return geometry;
  }
}

/**
 * The position of a vertex of a geometry, as `[longitude, latitude]` (undefined for a vertex that
 * is not there)
 *
 * @internal
 */
export function vertexPositionOf(
  geometry: Geometry,
  vertex: VertexRef,
): [number, number] | undefined {
  const rings = partsOf(geometry)[getVertexPart(vertex)];
  const position = rings?.[vertex.ring]?.[vertex.index];
  return position ? [position[0], position[1]] : undefined;
}

/** The rings of each part of a geometry, as `VertexGeometry` holds them */
function partsOf(geometry: Geometry): readonly (readonly (readonly Position[])[])[] {
  switch (geometry.type) {
    case 'Point':
      return [[[geometry.coordinates]]];
    case 'LineString':
      return [[geometry.coordinates]];
    case 'Polygon':
      return [geometry.coordinates];
    case 'MultiPoint':
      return geometry.coordinates.map((point) => [[point]]);
    case 'MultiLineString':
      return geometry.coordinates.map((line) => [line]);
    case 'MultiPolygon':
      return geometry.coordinates;
    default:
      return [];
  }
}

/**
 * A geometry as the flat arrays the following of vertices compares: its parts made of rings made
 * of positions (a Point one part of one ring of one position, a MultiPoint one part per point, a
 * MultiLineString one ring per part), with as many values per position as its longest position
 * (a value it does not have is NaN). The part, the ring and the index of a vertex there are those
 * of its `VertexRef`.
 *
 * @internal
 */
export function vertexGeometryOf(geometry: Geometry): VertexGeometry {
  const parts = partsOf(geometry);
  let rings = 0;
  let positions = 0;
  let valuesPerPosition = 2;
  for (const part of parts) {
    rings += part.length;
    for (const ring of part) {
      positions += ring.length;
      for (const position of ring) {
        if (position.length > valuesPerPosition) valuesPerPosition = Math.min(position.length, 4);
      }
    }
  }
  const ringStarts = new Int32Array(parts.length + 1);
  const positionStarts = new Int32Array(rings + 1);
  const coordinates = new Float64Array(positions * valuesPerPosition).fill(Number.NaN);
  let r = 0;
  let v = 0;
  for (let p = 0; p < parts.length; p++) {
    ringStarts[p] = r;
    for (const ring of parts[p]) {
      positionStarts[r++] = v;
      for (const position of ring) {
        const at = v++ * valuesPerPosition;
        for (let k = 0; k < valuesPerPosition && k < position.length; k++) {
          coordinates[at + k] = position[k];
        }
      }
    }
  }
  ringStarts[parts.length] = r;
  positionStarts[rings] = v;
  return {
    coordinates,
    valuesPerPosition,
    ringStarts,
    positionStarts,
    closedRings: geometry.type === 'Polygon' || geometry.type === 'MultiPolygon',
    type: geometry.type,
  };
}

/** The number of positions of a ring of a geometry (-1 for a ring that is not there) */
function ringLengthOf(g: VertexGeometry, part: number, ring: number): number {
  const parts = g.ringStarts.length - 1;
  if (part < 0 || part >= parts) return -1;
  const r = g.ringStarts[part] + ring;
  if (ring < 0 || r >= g.ringStarts[part + 1]) return -1;
  return g.positionStarts[r + 1] - g.positionStarts[r];
}

/** Whether a ring of a geometry is closed (its last position is its first) */
function isClosedAt(g: VertexGeometry, part: number, ring: number): boolean {
  const length = ringLengthOf(g, part, ring);
  if (!g.closedRings || length < 2) return false;
  const n = g.valuesPerPosition;
  const first = g.positionStarts[g.ringStarts[part] + ring] * n;
  const last = first + (length - 1) * n;
  for (let k = 0; k < n; k++) {
    const a = g.coordinates[first + k];
    const b = g.coordinates[last + k];
    if (a !== b && !(Number.isNaN(a) && Number.isNaN(b))) return false;
  }
  return true;
}

/**
 * How the vertices of a geometry are followed across a change of it, by the rule of `VertexRef`
 * (`vertex-changes.ts`): the vertex a vertex before the change is after it, or null when it
 * cannot be followed.
 *
 * The closing position of a closed ring is its first vertex, and is followed as it; a vertex added
 * just before it (the vertex of the last segment of the ring) names the closing position, so for
 * it (`added`) the closing position stays the closing position of the ring after.
 *
 * @internal
 */
export function vertexFollower(
  before: Geometry,
  after: Geometry,
): (vertex: VertexRef, added?: boolean) => VertexRef | null {
  const was = vertexGeometryOf(before);
  const now = vertexGeometryOf(after);
  const spans = compareRings(was, now);
  return (vertex, added) => {
    const followed = followVertex(spans, vertex);
    if (!followed || !added || followed.index !== 0) return followed;
    const part = getVertexPart(vertex);
    const closing = ringLengthOf(was, part, vertex.ring) - 1;
    if (vertex.index !== closing || !isClosedAt(was, part, vertex.ring)) return followed;
    if (!isClosedAt(now, part, vertex.ring)) return null;
    return { ...followed, index: ringLengthOf(now, part, vertex.ring) - 1 };
  };
}
