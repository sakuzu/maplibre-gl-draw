// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Following vertices across a change of their feature
 *
 * The rule is the one `VertexRef` states. A vertex is kept by its index. When the geometry of its
 * feature changes, each ring is compared before and after, the rings matched by their part and
 * ring numbers: the vertices equal from the start of the ring and those equal from its end are
 * found, and what lies between them is the span that changed.
 *
 * - A vertex before the span keeps its index.
 * - A vertex after the span moves its index by the difference of the lengths of the ring.
 * - A vertex inside the span goes to the index where its position is now, when the span holds that
 *   position once before and once after (several places changed at once, a ring turned around).
 * - The others are read between two vertices followed so (or an end of the span and one of them,
 *   or its two ends): when as many are between the two now as before, they were moved, and go to
 *   those in their order. When there are more or fewer, or one of them was followed there from
 *   elsewhere, they cannot be followed.
 * - When the ring kept its length and none of its vertices is where it was, the shape may have been
 *   moved as a whole: every vertex keeps its index, unless more are found by their positions than
 *   cannot be followed ({@link matchSpan}).
 * - The rings are matched only while there are as many as before: when the geometry has another
 *   type or another number of parts, no vertex can be followed, and when a part has another
 *   number of rings, no vertex of that part can be.
 *
 * Two vertices are equal when every value of their positions is equal (the height and the
 * measure included). The closing position of a ring of a polygon (the last one, equal to the
 * first) counts as the first vertex, so moving the first vertex is one vertex moved.
 *
 * What a change did, vertex by vertex, is read from the same comparison (`vertex-diffs.ts`).
 *
 * The geometries are flat arrays, the shape of `GeometryColumn` for one geometry, so that the
 * comparison makes no object per vertex. A geometry of a column is read in place: its
 * `ringStarts` are the entries of the parts of its row (`subarray`), and its `positionStarts` and
 * `coordinates` the arrays of the column.
 *
 * These functions are internal, and no entry exports them.
 */

import type { PositionAxes, VertexRef } from '../types/model.js';
import { HEIGHT_AT, isSamePosition } from './position-axes.js';

/**
 * One geometry as flat arrays: parts made of rings made of positions, as `GeometryColumn` holds
 * them (a Point is one part of one ring of one position, a LineString one part of one ring, a
 * Polygon one part of its rings, a Multi geometry one part per member).
 */
export interface VertexGeometry {
  /** The positions, `valuesPerPosition` numbers each (NaN for a value that is not there) */
  readonly coordinates: ArrayLike<number>;
  /**
   * The number of values of a position: 2, 3 or 4. That of the rows the geometry was read with:
   * two geometries of the same axes may hold their positions with other numbers of values
   */
  readonly valuesPerPosition: number;
  /**
   * What the heights and the measures are, for a geometry whose vertices are taken back
   * ({@link revertVertexDiff}); left out for none
   */
  readonly axes?: PositionAxes;
  /**
   * Where the rings of each part start, as indices into `positionStarts` (one more entry than
   * there are parts)
   */
  readonly ringStarts: ArrayLike<number>;
  /**
   * Where the positions of each ring start, as indices of positions into `coordinates` (one more
   * entry than the last ring `ringStarts` reaches)
   */
  readonly positionStarts: ArrayLike<number>;
  /**
   * Whether the rings are those of a polygon: a ring whose last position is equal to its first
   * is closed, and its last position counts as the first vertex
   */
  readonly closedRings: boolean;
  /**
   * The type of the geometry, when it is known: two geometries of different types have no ring
   * matched (left out, the types are not compared)
   */
  readonly type?: string | number;
}

/**
 * How two geometries compare ring by ring: the spans that changed. Each change of the geometry
 * of a feature makes one, and every vertex kept across the change is followed with it
 * ({@link followVertexIndex}, `followVertexDiff`).
 */
export interface RingSpans {
  /** The number of parts before */
  readonly partCountBefore: number;
  /** The number of parts after */
  readonly partCountAfter: number;
  /** The number of rings of each part before */
  readonly ringCountsBefore: Int32Array;
  /** The number of rings of each part after */
  readonly ringCountsAfter: Int32Array;
  /**
   * Where the matched rings of each part start, in matched rings (one more entry than there are
   * parts in both). A ring is matched when its part and its ring number are there before and
   * after.
   */
  readonly matchedRingStarts: Int32Array;
  /**
   * {@link SPAN_FIELDS} numbers per matched ring: the number of vertices before and after (the
   * closing position not counted), where the span starts, where it ends before and where it ends
   * after (the ends not included), the flags ({@link CLOSED_BEFORE}, {@link CLOSED_AFTER}), and
   * where its entries start in {@link RingSpans.remap} (-1 for none)
   */
  readonly spans: Int32Array;
  /**
   * For a span whose vertices do not all keep their index, or are not all gone, the index each goes
   * to (-1 for one that cannot be followed), one entry per vertex of the span from its start
   */
  readonly remap: Int32Array;
  /** Whether every vertex keeps its index: vertices were moved only, or none was changed */
  readonly keepsIndices: boolean;
  /**
   * Whether the two have the same number of parts and the same number of rings in each part.
   * When they do not, the spans are those of the matched rings only, and the change is one of the
   * whole geometry for the caller.
   */
  readonly sameStructure: boolean;
}

/** The numbers of a matched ring in {@link RingSpans.spans}. */
export const SPAN_FIELDS = 7;
/** The flag of a ring closed before the change. */
export const CLOSED_BEFORE = 1;
/** The flag of a ring closed after the change. */
export const CLOSED_AFTER = 2;

export function partCountOf(g: VertexGeometry): number {
  return g.ringStarts.length > 0 ? g.ringStarts.length - 1 : 0;
}

export function ringCountOf(g: VertexGeometry, part: number): number {
  return g.ringStarts[part + 1] - g.ringStarts[part];
}

/** Whether position `a` of `ga` and position `b` of `gb` have every value the same */
export function samePosition(
  ga: VertexGeometry,
  a: number,
  gb: VertexGeometry,
  b: number,
): boolean {
  const n = ga.valuesPerPosition;
  const m = gb.valuesPerPosition;
  return isSamePosition(ga.coordinates, a * n, n, gb.coordinates, b * m, m);
}

/** Whether a ring (its positions from `first` to `end`, the end not included) is closed */
export function isClosed(g: VertexGeometry, first: number, end: number): boolean {
  return g.closedRings && end - first >= 2 && samePosition(g, first, g, end - 1);
}

/**
 * Compares two geometries ring by ring.
 *
 * @param before - The geometry before the change
 * @param after - The geometry after it
 * @returns The spans that changed
 */
export function compareRings(before: VertexGeometry, after: VertexGeometry): RingSpans {
  const partCountBefore = partCountOf(before);
  const partCountAfter = partCountOf(after);
  const ringCountsBefore = new Int32Array(partCountBefore);
  const ringCountsAfter = new Int32Array(partCountAfter);
  for (let p = 0; p < partCountBefore; p++) ringCountsBefore[p] = ringCountOf(before, p);
  for (let p = 0; p < partCountAfter; p++) ringCountsAfter[p] = ringCountOf(after, p);

  const sameType =
    before.type === undefined || after.type === undefined || before.type === after.type;
  // Another type or another number of parts: no ring is matched
  const sameParts = sameType && partCountBefore === partCountAfter;
  const matchedParts = sameParts ? partCountBefore : 0;
  const matchedRingStarts = new Int32Array(matchedParts + 1);
  let sameStructure = sameParts;
  for (let p = 0; p < matchedParts; p++) {
    // A part with another number of rings: none of its rings is matched
    const sameRings = ringCountsBefore[p] === ringCountsAfter[p];
    if (!sameRings) sameStructure = false;
    matchedRingStarts[p + 1] = matchedRingStarts[p] + (sameRings ? ringCountsBefore[p] : 0);
  }

  const spans = new Int32Array(matchedRingStarts[matchedParts] * SPAN_FIELDS);
  const remap: number[] = [];
  let keepsIndices = sameStructure;
  for (let p = 0; p < matchedParts; p++) {
    const count = matchedRingStarts[p + 1] - matchedRingStarts[p];
    for (let r = 0; r < count; r++) {
      const rb = before.ringStarts[p] + r;
      const ra = after.ringStarts[p] + r;
      const firstB = before.positionStarts[rb];
      const endB = before.positionStarts[rb + 1];
      const firstA = after.positionStarts[ra];
      const endA = after.positionStarts[ra + 1];
      const closedB = isClosed(before, firstB, endB);
      const closedA = isClosed(after, firstA, endA);
      const lengthB = endB - firstB - (closedB ? 1 : 0);
      const lengthA = endA - firstA - (closedA ? 1 : 0);
      const shorter = Math.min(lengthB, lengthA);

      let start = 0;
      while (start < shorter && samePosition(before, firstB + start, after, firstA + start)) {
        start++;
      }
      let tail = 0;
      while (
        tail < shorter - start &&
        samePosition(before, firstB + lengthB - 1 - tail, after, firstA + lengthA - 1 - tail)
      ) {
        tail++;
      }

      const o = (matchedRingStarts[p] + r) * SPAN_FIELDS;
      spans[o] = lengthB;
      spans[o + 1] = lengthA;
      spans[o + 2] = start;
      spans[o + 3] = lengthB - tail;
      spans[o + 4] = lengthA - tail;
      spans[o + 5] = (closedB ? CLOSED_BEFORE : 0) | (closedA ? CLOSED_AFTER : 0);
      spans[o + 6] = matchSpan(
        { geometry: before, first: firstB, start, end: lengthB - tail },
        { geometry: after, first: firstA, start, end: lengthA - tail },
        lengthB === lengthA && start === 0 && tail === 0,
        remap,
      );
      if (lengthB !== lengthA || spans[o + 6] >= 0) keepsIndices = false;
    }
  }

  return {
    partCountBefore,
    partCountAfter,
    ringCountsBefore,
    ringCountsAfter,
    matchedRingStarts,
    spans,
    remap: Int32Array.from(remap),
    keepsIndices,
    sameStructure,
  };
}

/** The key of a position: every value of it that is there, with its place */
export function keyOf(g: VertexGeometry, at: number): string {
  const n = g.valuesPerPosition;
  let key = `${g.coordinates[at * n]},${g.coordinates[at * n + 1]}`;
  for (let k = HEIGHT_AT; k < n; k++) {
    const value = g.coordinates[at * n + k];
    if (!Number.isNaN(value)) key += `,${k}:${value}`;
  }
  return key;
}

/** The span of a ring that changed, in one of the two geometries compared */
interface Span {
  readonly geometry: VertexGeometry;
  /** Where the ring starts in the positions */
  readonly first: number;
  /** The indices of the ring the span starts and ends at, the end not included */
  readonly start: number;
  readonly end: number;
}

/**
 * Where the vertices of a span go: to the vertex at their position, when one vertex before and one
 * after are at it (in a span that kept its length, one whose position is the one it had stays), and
 * the others as {@link followRuns} says.
 *
 * A shape moved as a whole may put a corner exactly where another one was, on a grid or a snapped
 * point, which would let go of all the others. So in a ring that kept its length, and of which no
 * vertex is where it was, the positions are believed only when they find more vertices than they
 * lose. While something of the ring is still in its place, equal positions are taken for the same
 * vertex. Two vertices moved so that the first lands exactly where the second was give the same two
 * rings as the first deleted and another one added after the second: the second reading is taken,
 * since it needs no exact landing.
 *
 * @param isWhole - Whether the span is the whole of a ring that kept its length
 * @returns Where the entries of the span start in `remap`, or -1 for none: each vertex keeps its
 *   index in a span that kept its length (nothing matched, or the shape was moved as a whole), and
 *   none can be followed in another
 */
function matchSpan(before: Span, after: Span, isWhole: boolean, remap: number[]): number {
  const { start } = before;
  const count = before.end - start;
  const keepsLength = before.end === after.end;
  if (count === 0 || after.end === start || (keepsLength && count < 2)) return -1;
  const stays = (i: number): boolean =>
    keepsLength && samePosition(before.geometry, before.first + i, after.geometry, after.first + i);
  // Equal positions have equal marks. Only a mark there before and after is worth a key: a shape
  // moved by hand has next to none
  const markOf = ({ geometry: g, first }: Span, i: number): number => {
    const at = (first + i) * g.valuesPerPosition;
    return g.coordinates[at] + g.coordinates[at + 1] * Math.E;
  };
  const marks = new Set<number>();
  let isMovedWhole = isWhole;
  for (let i = start; i < before.end; i++) {
    if (stays(i)) isMovedWhole = false;
    else marks.add(markOf(before, i));
  }
  // The indices after the change, by position (-1 for a position held twice or more)
  const where = new Map<string, number>();
  const shared = new Set<number>();
  for (let i = start; i < after.end; i++) {
    const mark = markOf(after, i);
    if (!marks.has(mark) || stays(i)) continue;
    shared.add(mark);
    const key = keyOf(after.geometry, after.first + i);
    where.set(key, where.has(key) ? -1 : i);
  }
  if (where.size === 0) return -1;
  const from = new Map<string, number>();
  const targets = new Int32Array(count).fill(-1);
  for (let i = start; i < before.end; i++) {
    if (stays(i)) {
      targets[i - start] = i;
      continue;
    }
    if (!shared.has(markOf(before, i))) continue;
    const key = keyOf(before.geometry, before.first + i);
    if ((where.get(key) ?? -1) >= 0) from.set(key, from.has(key) ? -1 : i);
  }
  let found = 0;
  for (const [key, i] of from) {
    if (i < 0) continue;
    targets[i - start] = where.get(key) as number;
    found++;
  }
  if (found === 0) return -1;
  followRuns(targets, start, after.end);
  if (isMovedWhole && targets.reduce((n, to) => n + (to < 0 ? 1 : 0), 0) >= found) return -1;
  const at = remap.length;
  for (const to of targets) remap.push(to);
  return at;
}

/**
 * Follows the vertices of a span no position matched: a run of them between two matched vertices
 * (the vertices beside the span are matched too) goes to the vertices between the two after the
 * change, in their order, when there are as many and none of them is matched. The order is the other
 * way when the two are (a ring turned around)
 *
 * @param targets - Where each vertex of the span goes (-1 for none), written to
 * @param start - The index the span starts at, before and after
 * @param end - The index it ends at after
 */
function followRuns(targets: Int32Array, start: number, end: number): void {
  const isTaken = new Uint8Array(end - start);
  for (const to of targets) if (to >= 0) isTaken[to - start] = 1;
  const count = targets.length;
  let left = -1;
  for (let k = 0; k <= count; k++) {
    if (k < count && targets[k] < 0) continue;
    const from = left < 0 ? start - 1 : targets[left];
    const to = k < count ? targets[k] : end;
    const run = k - left - 1;
    const step = to > from ? 1 : -1;
    let isRun = run > 0 && (to - from) * step === run + 1;
    for (let j = 1; isRun && j <= run; j++) isRun = isTaken[from + j * step - start] === 0;
    for (let j = 1; isRun && j <= run; j++) targets[left + j] = from + j * step;
    left = k;
  }
}

/** Where the numbers of a matched ring start in `spans`, or -1 when the ring is not matched */
export function spanOffset(spans: RingSpans, part: number, ring: number): number {
  if (part < 0 || ring < 0 || part >= spans.matchedRingStarts.length - 1) return -1;
  const first = spans.matchedRingStarts[part];
  if (ring >= spans.matchedRingStarts[part + 1] - first) return -1;
  return (first + ring) * SPAN_FIELDS;
}

/** Follows an index of a vertex in the matched ring at `o` of `spans`; -1 when it cannot be */
export function followAt(spans: RingSpans, o: number, index: number): number {
  const s = spans.spans;
  const lengthB = s[o];
  const lengthA = s[o + 1];
  const start = s[o + 2];
  const endB = s[o + 3];
  if (index < start) return index;
  if (index >= endB) return index + (lengthA - lengthB);
  const remapAt = s[o + 6];
  if (remapAt >= 0) return spans.remap[remapAt + index - start];
  return lengthA === lengthB ? index : -1;
}

/**
 * Follows a vertex across a change: its index after the change.
 *
 * @param spans - The spans of the change ({@link compareRings})
 * @param part - The part of the vertex (0 for a geometry that is not Multi)
 * @param ring - The ring of the vertex
 * @param index - The index of the vertex before the change; the closing position of a closed
 *   ring is the first vertex
 * @returns The index after the change, or -1 when the vertex cannot be followed (it is not in
 *   the geometry before, nothing tells where it went, or its ring is not there after)
 */
export function followVertexIndex(
  spans: RingSpans,
  part: number,
  ring: number,
  index: number,
): number {
  const o = spanOffset(spans, part, ring);
  if (o < 0) return -1;
  const s = spans.spans;
  let i = index;
  if (i === s[o] && (s[o + 5] & CLOSED_BEFORE) !== 0) i = 0;
  if (i < 0 || i >= s[o]) return -1;
  return followAt(spans, o, i);
}

/**
 * Follows a vertex reference across a change ({@link followVertexIndex}).
 *
 * @param spans - The spans of the change ({@link compareRings})
 * @param ref - The vertex before the change
 * @returns The vertex after the change (its `part` left out when `ref` leaves it out), or `null`
 *   when it cannot be followed
 */
export function followVertex(spans: RingSpans, ref: VertexRef): VertexRef | null {
  const index = followVertexIndex(spans, ref.part ?? 0, ref.ring, ref.index);
  if (index < 0) return null;
  return ref.part === undefined
    ? { ring: ref.ring, index }
    : { part: ref.part, ring: ref.ring, index };
}

/**
 * Follows where deleted vertices go: before a vertex, or at the end of the ring. The end is that of
 * the ring after while something of the ring is left: in a ring of another length drawn anew, it is
 * none. One of the same length reads as a ring whose vertices all moved, which keeps its end
 */
export function followPlace(spans: RingSpans, o: number, place: number): number {
  const s = spans.spans;
  if (place === s[o]) {
    const isLeft = s[o] === s[o + 1] || s[o + 2] > 0 || s[o + 3] < s[o] || s[o + 6] >= 0;
    return isLeft ? s[o + 1] : -1;
  }
  if (place < 0 || place > s[o]) return -1;
  return followAt(spans, o, place);
}
