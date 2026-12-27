// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The changes of a geometry vertex by vertex: read from the geometries before and after, followed
 * along the later changes, and taken back
 *
 * A change is read from the comparison of the geometries before and after (`vertex-changes.ts`): a
 * vertex followed whose position changed was moved (with its position before), one that cannot be
 * followed was deleted (with its position), and a vertex after that none went to was added. When
 * the vertices of a span changed their order, all those of the span were moved, or deleted and
 * added, by their indices. Of two equal vertices side by side, deleting one is read as deleting
 * the second: the geometry is the same either way.
 *
 * A vertex whose ring was taken away, or that was deleted, cannot be followed. When it comes back
 * where it was (its deletion was taken back), it is followed again: a diff followed along the
 * changes ({@link followVertexDiff}) keeps what it lost, with the geometry it was last seen in, and
 * looks for it among the vertices each change adds. When the diff is taken back, what is still
 * lost is the vertex at its position, if there is one. Without it, two changes taken back in a
 * row would not give back a vertex deleted before the one after it was deleted too.
 *
 * These functions are internal, and no entry exports them.
 */

import type { PositionAxes } from '../types/model.js';
import { axesField, isSameAxes } from './position-axes.js';
import {
  compareRings,
  followAt,
  followPlace,
  isClosed,
  keyOf,
  partCountOf,
  type RingSpans,
  ringCountOf,
  SPAN_FIELDS,
  samePosition,
  spanOffset,
  type VertexGeometry,
} from './vertex-changes.js';

/**
 * Vertices of a geometry, one entry per vertex in flat arrays: the part, the ring and the index
 * (or the place) of each, and their positions when they are kept.
 */
export interface VertexEntries {
  /** The part of each vertex */
  readonly parts: Int32Array;
  /** The ring of each vertex */
  readonly rings: Int32Array;
  /** The index of each vertex, or where it goes (see {@link VertexDiff.deleted}) */
  readonly indices: Int32Array;
  /**
   * The positions of the vertices, `valuesPerPosition` numbers each (empty for the vertices of
   * {@link VertexDiff.added}, whose positions are not needed)
   */
  readonly positions: Float64Array;
}

/**
 * What a change did to a geometry, vertex by vertex. The entries are in the order of their parts,
 * their rings and their indices, and their indices are those of the geometry as it is now: after
 * the change, then moved along every later change ({@link followVertexDiff}).
 */
export interface VertexDiff {
  /** The number of values of the positions kept */
  readonly valuesPerPosition: number;
  /** The axes of the geometry when the change was made (left out for none) */
  readonly axes?: PositionAxes;
  /** The vertices moved, with their positions before the change */
  readonly moved: VertexEntries;
  /**
   * The vertices deleted, with their positions before the change. The index of an entry is the
   * vertex the deleted vertex was before (the next one the change did not delete), or the number of
   * vertices of the ring when there is none
   */
  readonly deleted: VertexEntries;
  /** The vertices added */
  readonly added: VertexEntries;
  /** The vertices that could not be followed along the later changes, and were left out */
  readonly skippedVertexCount: number;
  /**
   * What {@link skippedVertexCount} counts, to be followed again once it is back, those lost last
   * first (none when left out)
   */
  readonly lost?: readonly LostVertices[];
}

/** The vertices of a diff, by what the change did to them */
type DiffVertices = Pick<VertexDiff, 'moved' | 'deleted' | 'added'>;

/** The vertices of a diff that one later change took away */
interface LostVertices extends DiffVertices {
  /** The geometry before that change: the indices of the vertices are those in it */
  readonly geometry: VertexGeometry;
}

/**
 * The geometry diffs are followed to ({@link followVertexDiff}). What is read of it is read once,
 * however many diffs ask
 */
export interface FollowTarget {
  readonly geometry: VertexGeometry;
  /** Compares a geometry before with it */
  compare(before: VertexGeometry): RingSpans;
  /** The vertices added by the change of a geometry before to it */
  addedSince(before: VertexGeometry): AddedVertices;
  /** The indices of the vertices of a ring of a geometry by position (-1 for one held twice) */
  placesIn(geometry: VertexGeometry, ringAt: number): ReadonlyMap<string, number>;
}

/** The vertices a change added to a geometry */
interface AddedVertices {
  /** The first values of their positions */
  readonly firstValues: ReadonlySet<number>;
  /** Whether a vertex of the geometry after the change is one of them */
  has(part: number, ring: number, index: number): boolean;
}

/** The result of {@link revertVertexDiff}. */
export interface RevertedGeometry {
  /** The geometry with the change taken back (its starts begin at 0) */
  readonly geometry: VertexGeometry;
  /**
   * The vertices left as they are: those the diff could not follow along the later changes,
   * those that are not in the geometry, and all of them when its axes are others
   */
  readonly skippedVertexCount: number;
}
/** Entries being made, grown as needed */
class EntryBuilder {
  parts: Int32Array;
  rings: Int32Array;
  indices: Int32Array;
  positions: Float64Array;
  count = 0;

  constructor(
    private readonly valuesPerPosition: number,
    private readonly keepsPositions: boolean,
    size = 8,
  ) {
    this.parts = new Int32Array(size);
    this.rings = new Int32Array(size);
    this.indices = new Int32Array(size);
    this.positions = new Float64Array(keepsPositions ? size * valuesPerPosition : 0);
  }

  push(part: number, ring: number, index: number, from: ArrayLike<number>, at: number): void {
    if (this.count === this.parts.length) this.grow();
    const c = this.count++;
    this.parts[c] = part;
    this.rings[c] = ring;
    this.indices[c] = index;
    if (this.keepsPositions) {
      const n = this.valuesPerPosition;
      for (let k = 0; k < n; k++) this.positions[c * n + k] = from[at * n + k];
    }
  }

  private grow(): void {
    const size = Math.max(this.parts.length * 2, 8);
    const parts = new Int32Array(size);
    parts.set(this.parts);
    this.parts = parts;
    const rings = new Int32Array(size);
    rings.set(this.rings);
    this.rings = rings;
    const indices = new Int32Array(size);
    indices.set(this.indices);
    this.indices = indices;
    if (this.keepsPositions) {
      const positions = new Float64Array(size * this.valuesPerPosition);
      positions.set(this.positions);
      this.positions = positions;
    }
  }

  build(): VertexEntries {
    const n = this.count;
    return {
      parts: this.parts.slice(0, n),
      rings: this.rings.slice(0, n),
      indices: this.indices.slice(0, n),
      positions: this.keepsPositions
        ? this.positions.slice(0, n * this.valuesPerPosition)
        : new Float64Array(0),
    };
  }
}

/**
 * Reads what a change did to a geometry, vertex by vertex, from the geometries before and after.
 * Only the matched rings are read: whether the change is one of the whole geometry (a move, a
 * rotation, a scaling, a geometry given whole, a change of the number of rings) is for the
 * caller to say ({@link RingSpans.sameStructure} tells the number of rings).
 *
 * @param before - The geometry before the change
 * @param after - The geometry after it
 * @param spans - The spans of the change, when they were compared already
 * @returns The vertices moved, deleted and added, as indices of the geometry after the change
 */
export function diffVertices(
  before: VertexGeometry,
  after: VertexGeometry,
  spans: RingSpans = compareRings(before, after),
): VertexDiff {
  const n = before.valuesPerPosition;
  const moved = new EntryBuilder(n, true);
  const deleted = new EntryBuilder(n, true);
  const added = new EntryBuilder(n, false);
  const s = spans.spans;
  const matchedParts = spans.matchedRingStarts.length - 1;
  for (let p = 0; p < matchedParts; p++) {
    const count = spans.matchedRingStarts[p + 1] - spans.matchedRingStarts[p];
    for (let r = 0; r < count; r++) {
      const o = (spans.matchedRingStarts[p] + r) * SPAN_FIELDS;
      const first = before.positionStarts[before.ringStarts[p] + r];
      const firstA = after.positionStarts[after.ringStarts[p] + r];
      const start = s[o + 2];
      const endB = s[o + 3];
      const endA = s[o + 4];
      const kept = keptInOrder(spans, o);
      if (kept) {
        const places = new Int32Array(kept.length);
        const isKept = new Uint8Array(endA - start);
        let next = endA;
        for (let k = kept.length - 1; k >= 0; k--) {
          if (kept[k] >= 0) {
            next = kept[k];
            isKept[next - start] = 1;
          }
          places[k] = next;
        }
        for (let k = 0; k < kept.length; k++) {
          const i = first + start + k;
          if (kept[k] < 0) deleted.push(p, r, places[k], before.coordinates, i);
          else if (!samePosition(before, i, after, firstA + kept[k])) {
            moved.push(p, r, kept[k], before.coordinates, i);
          }
        }
        for (let i = start; i < endA; i++) {
          if (isKept[i - start] === 0) added.push(p, r, i, before.coordinates, 0);
        }
      } else if (s[o] === s[o + 1]) {
        for (let i = start; i < endB; i++) {
          // A vertex whose position is the one it had is not moved
          if (samePosition(before, first + i, after, firstA + i)) continue;
          moved.push(p, r, i, before.coordinates, first + i);
        }
      } else {
        for (let i = start; i < endB; i++) {
          deleted.push(p, r, endA, before.coordinates, first + i);
        }
        for (let i = start; i < endA; i++) {
          added.push(p, r, i, before.coordinates, 0);
        }
      }
    }
  }
  return {
    valuesPerPosition: n,
    ...axesField(before.axes),
    moved: moved.build(),
    deleted: deleted.build(),
    added: added.build(),
    skippedVertexCount: 0,
  };
}

/**
 * The indices the vertices of a span go to when some are matched and all are in the order they were
 * in; null for any other span
 */
function keptInOrder(spans: RingSpans, o: number): Int32Array | null {
  const s = spans.spans;
  const at = s[o + 6];
  if (at < 0) return null;
  const kept = spans.remap.subarray(at, at + s[o + 3] - s[o + 2]);
  let last = -1;
  for (const to of kept) {
    if (to < 0) continue;
    if (to < last) return null;
    last = to;
  }
  return kept;
}

/** What entries hold: their positions or not, and vertices or the places of deleted ones */
interface EntryKind {
  readonly keepsPositions: boolean;
  readonly places: boolean;
}

const MOVED = { keepsPositions: true, places: false } as const;
const DELETED = { keepsPositions: true, places: true } as const;
const ADDED = { keepsPositions: false, places: false } as const;

/** Entries of a diff followed across a change, and those that cannot be, as they were */
interface FollowedEntries {
  readonly entries: VertexEntries;
  readonly lost: VertexEntries;
}

/** Follows entries across a change */
function followEntries(
  entries: VertexEntries,
  spans: RingSpans,
  valuesPerPosition: number,
  { keepsPositions, places }: EntryKind,
): FollowedEntries {
  const out = new EntryBuilder(valuesPerPosition, keepsPositions);
  const lost = new EntryBuilder(valuesPerPosition, keepsPositions, 0);
  const s = spans.spans;
  let sorted = true;
  for (let e = 0; e < entries.indices.length; e++) {
    const part = entries.parts[e];
    const ring = entries.rings[e];
    const o = spanOffset(spans, part, ring);
    const index =
      o < 0
        ? -1
        : places
          ? followPlace(spans, o, entries.indices[e])
          : entries.indices[e] >= 0 && entries.indices[e] < s[o]
            ? followAt(spans, o, entries.indices[e])
            : -1;
    if (index < 0) {
      lost.push(part, ring, entries.indices[e], entries.positions, e);
      continue;
    }
    const c = out.count;
    if (
      c > 0 &&
      out.parts[c - 1] === part &&
      out.rings[c - 1] === ring &&
      out.indices[c - 1] > index
    ) {
      sorted = false;
    }
    out.push(part, ring, index, entries.positions, e);
  }
  const built = out.build();
  // Vertices that went to other indices of their ring are put back in the order of their indices
  return {
    entries: sorted ? built : sortEntries(built, valuesPerPosition),
    lost: lost.build(),
  };
}

/** Applies a way of following entries to the three lists of a diff */
function followVertices(
  diff: DiffVertices,
  follow: (entries: VertexEntries, kind: EntryKind) => FollowedEntries,
): { readonly followed: DiffVertices; readonly lost: DiffVertices } {
  const moved = follow(diff.moved, MOVED);
  const deleted = follow(diff.deleted, DELETED);
  const added = follow(diff.added, ADDED);
  return {
    followed: { moved: moved.entries, deleted: deleted.entries, added: added.entries },
    lost: { moved: moved.lost, deleted: deleted.lost, added: added.lost },
  };
}

const countOf = ({ moved, deleted, added }: DiffVertices): number =>
  moved.indices.length + deleted.indices.length + added.indices.length;

/** Makes the target of the diffs followed to a geometry */
export function followTargetOf(geometry: VertexGeometry): FollowTarget {
  const compared = new Map<VertexGeometry, RingSpans>();
  const added = new Map<VertexGeometry, AddedVertices>();
  const places = new Map<VertexGeometry, Map<number, ReadonlyMap<string, number>>>();
  const target: FollowTarget = {
    geometry,
    compare: (before) => madeOnce(compared, before, () => compareRings(before, geometry)),
    addedSince: (before) =>
      madeOnce(added, before, () => addedVertices(target.compare(before), geometry)),
    placesIn: (of, ringAt) =>
      madeOnce(
        madeOnce(places, of, () => new Map<number, ReadonlyMap<string, number>>()),
        ringAt,
        () => placesByPosition(of, ringAt),
      ),
  };
  return target;
}

/** The value of a key, made when it is not there */
function madeOnce<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
}

/**
 * The vertices a change added: those that no vertex before went to, and all of the rings not
 * matched. A vertex moved is none, wherever it went
 */
function addedVertices(spans: RingSpans, after: VertexGeometry): AddedVertices {
  const { spans: s } = spans;
  /** The vertices of a span others went to, by the place of its ring in the spans */
  const kept = new Map<number, ReadonlySet<number>>();
  const isAdded = (o: number, index: number): boolean => {
    if (o < 0) return true;
    if (index < s[o + 2] || index >= s[o + 4]) return false;
    const at = s[o + 6];
    if (at < 0) return s[o] !== s[o + 1];
    const of = (): ReadonlySet<number> =>
      new Set(spans.remap.subarray(at, at + s[o + 3] - s[o + 2]));
    return !madeOnce(kept, o, of).has(index);
  };
  const firstValues = new Set<number>();
  for (let p = 0; !spans.keepsIndices && p < partCountOf(after); p++) {
    for (let r = 0; r < ringCountOf(after, p); r++) {
      const ringAt = ringAtOf(after, p, r);
      const o = spanOffset(spans, p, r);
      const [start, end] = o < 0 ? [0, ringLengthOf(after, ringAt)] : [s[o + 2], s[o + 4]];
      for (let i = start; i < end; i++) {
        if (!isAdded(o, i)) continue;
        firstValues.add(
          after.coordinates[(after.positionStarts[ringAt] + i) * after.valuesPerPosition],
        );
      }
    }
  }
  return { firstValues, has: (part, ring, index) => isAdded(spanOffset(spans, part, ring), index) };
}

/** Where a ring is in {@link VertexGeometry.positionStarts}, or -1 when it is not there */
function ringAtOf(g: VertexGeometry, part: number, ring: number): number {
  return part < partCountOf(g) && ring < ringCountOf(g, part) ? g.ringStarts[part] + ring : -1;
}

/** The number of vertices of a ring (the closing position not counted) */
function ringLengthOf(g: VertexGeometry, ringAt: number): number {
  const first = g.positionStarts[ringAt];
  const end = g.positionStarts[ringAt + 1];
  return end - first - (isClosed(g, first, end) ? 1 : 0);
}

/** The indices of the vertices of a ring by their positions (-1 for a position held twice) */
function placesByPosition(g: VertexGeometry, ringAt: number): ReadonlyMap<string, number> {
  const places = new Map<string, number>();
  const first = g.positionStarts[ringAt];
  const length = ringLengthOf(g, ringAt);
  for (let i = 0; i < length; i++) {
    const key = keyOf(g, first + i);
    places.set(key, places.has(key) ? -1 : i);
  }
  return places;
}

/**
 * Follows a diff across a later change of the same geometry: its vertices as the geometry is
 * after that change. A vertex that cannot be followed is counted, and kept with the geometry it
 * was last seen in ({@link VertexDiff.lost}): it is followed again once a change adds a vertex
 * that is the same one ({@link findAgain}). Until then a change costs nothing for it but a look at
 * the vertices the change added
 *
 * Each change is to be followed on its own. Across two at once, a vertex that was deleted and one
 * that came back may read as one moved.
 *
 * @param diff - The diff, as the geometry was before the later change
 * @param last - The geometry before the later change
 * @param target - The geometry after it
 * @returns The diff as the geometry is after the later change
 */
export function followVertexDiff(
  diff: VertexDiff,
  last: VertexGeometry,
  target: FollowTarget,
): VertexDiff {
  const n = diff.valuesPerPosition;
  const spans = target.compare(last);
  if (spans.keepsIndices) return diff;
  const step = followVertices(diff, (entries, kind) => followEntries(entries, spans, n, kind));
  const lost = diff.lost ?? [];
  const added = lost.length > 0 ? target.addedSince(last) : null;
  const found =
    added && added.firstValues.size > 0
      ? findLost(step.followed, lost, { target, among: added, taken: new Set() }, n)
      : { followed: step.followed, lost };
  const all =
    countOf(step.lost) > 0 ? [{ geometry: last, ...step.lost }, ...found.lost] : found.lost;
  return diffOf(diff, found.followed, all);
}

/** A diff with other vertices */
function diffOf(
  { valuesPerPosition, axes }: VertexDiff,
  followed: DiffVertices,
  lost: readonly LostVertices[],
): VertexDiff {
  return {
    valuesPerPosition,
    ...axesField(axes),
    ...followed,
    skippedVertexCount: lost.reduce((count, vertices) => count + countOf(vertices), 0),
    ...(lost.length > 0 && { lost }),
  };
}

/** Where lost vertices are looked for */
interface Search {
  readonly target: FollowTarget;
  /** The vertices that may be one (any when null) */
  readonly among: AddedVertices | null;
  /** The vertices that are one already, by their places in the positions */
  readonly taken: Set<number>;
}

/** Finds what vertices that are back were lost, and adds them to those followed */
function findLost(
  followed: DiffVertices,
  lost: readonly LostVertices[],
  search: Search,
  n: number,
): { readonly followed: DiffVertices; readonly lost: LostVertices[] } {
  let all = followed;
  const left: LostVertices[] = [];
  // The one lost last comes first: it is the one a vertex that came back was
  for (const before of lost) {
    const { geometry } = before;
    const back = followVertices(before, (entries, kind) =>
      findAgain(entries, geometry, search, n, kind),
    );
    all = {
      moved: joinEntries(all.moved, back.followed.moved, n),
      deleted: joinEntries(all.deleted, back.followed.deleted, n),
      added: joinEntries(all.added, back.followed.added, n),
    };
    if (countOf(back.lost) > 0) left.push({ geometry, ...back.lost });
  }
  return { followed: all, lost: left };
}

/**
 * The diff on the geometry it was followed to, with what is still lost at the vertices that are at
 * its positions, if there are: a change may have put a vertex back in a way that read as another
 * one moved there
 */
function withVerticesInPlace(diff: VertexDiff, current: VertexGeometry): VertexDiff {
  if (!diff.lost) return diff;
  const taken = new Set<number>();
  for (const { parts, rings, indices } of [diff.moved, diff.added]) {
    indices.forEach((index, e) => {
      const ringAt = ringAtOf(current, parts[e], rings[e]);
      if (ringAt >= 0) taken.add(current.positionStarts[ringAt] + index);
    });
  }
  const search = { target: followTargetOf(current), among: null, taken };
  const found = findLost(diff, diff.lost, search, diff.valuesPerPosition);
  return diffOf(diff, found.followed, found.lost);
}

/**
 * Finds lost vertices among those of a geometry: a vertex is back when one of them, in its ring, is
 * the same one ({@link sameVertexNow}). The place of a deleted vertex is back when
 * the vertex it was before is, or, at the end of the ring, the vertex it was after
 *
 * @param before - The geometry the vertices were last seen in
 */
function findAgain(
  entries: VertexEntries,
  before: VertexGeometry,
  { target, among, taken }: Search,
  n: number,
  { keepsPositions, places }: EntryKind,
): FollowedEntries {
  const out = new EntryBuilder(n, keepsPositions, 0);
  const lost = new EntryBuilder(n, keepsPositions, 0);
  const now = target.geometry;
  for (let e = 0; e < entries.indices.length; e++) {
    const part = entries.parts[e];
    const ring = entries.rings[e];
    const index = entries.indices[e];
    const ringAt = ringAtOf(before, part, ring);
    const first = before.positionStarts[ringAt];
    const isAtEnd = places && index === ringLengthOf(before, ringAt);
    const vertex = isAtEnd ? index - 1 : index;
    // Most changes add no vertex near a lost one: the first value of its position tells
    const value = before.coordinates[(first + vertex) * before.valuesPerPosition];
    const mayBeBack = vertex >= 0 && (among === null || among.firstValues.has(value));
    const to = mayBeBack ? sameVertexNow(before, target, part, ring, vertex) : -1;
    const at = to < 0 ? -1 : now.positionStarts[ringAtOf(now, part, ring)] + to;
    const isFound = to >= 0 && (among === null || among.has(part, ring, to));
    if (!isFound || (!places && taken.has(at))) {
      lost.push(part, ring, index, entries.positions, e);
      continue;
    }
    if (!places) taken.add(at);
    out.push(part, ring, isAtEnd ? to + 1 : to, entries.positions, e);
  }
  return { entries: out.build(), lost: lost.build() };
}

/**
 * The index now of a vertex of a geometry before, or -1: the vertex at its position that the
 * comparison of the two leads to, or the only one there when it is the only one before too. None in
 * a ring that is not matched
 */
function sameVertexNow(
  before: VertexGeometry,
  target: FollowTarget,
  part: number,
  ring: number,
  index: number,
): number {
  const now = target.geometry;
  const spans = target.compare(before);
  const o = spanOffset(spans, part, ring);
  if (o < 0) return -1;
  const ringAt = ringAtOf(before, part, ring);
  const ringAtNow = ringAtOf(now, part, ring);
  const at = before.positionStarts[ringAt] + index;
  const to = followAt(spans, o, index);
  if (to >= 0 && samePosition(before, at, now, now.positionStarts[ringAtNow] + to)) return to;
  const key = keyOf(before, at);
  if (target.placesIn(before, ringAt).get(key) !== index) return -1;
  return target.placesIn(now, ringAtNow).get(key) ?? -1;
}

/** Two lists of entries as one, in the order of their parts, rings and indices */
function joinEntries(a: VertexEntries, b: VertexEntries, valuesPerPosition: number): VertexEntries {
  if (b.indices.length === 0) return a;
  if (a.indices.length === 0) return b;
  const entries = {
    parts: joined(Int32Array, a.parts, b.parts),
    rings: joined(Int32Array, a.rings, b.rings),
    indices: joined(Int32Array, a.indices, b.indices),
    positions: joined(Float64Array, a.positions, b.positions),
  };
  return sortEntries(entries, valuesPerPosition);
}

/** The numbers of two arrays in one */
function joined<T extends Int32Array | Float64Array>(
  type: new (length: number) => T,
  a: T,
  b: T,
): T {
  const out = new type(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Entries in the order of their parts, rings and indices */
function sortEntries(entries: VertexEntries, valuesPerPosition: number): VertexEntries {
  const count = entries.indices.length;
  const order = Array.from({ length: count }, (_, i) => i);
  order.sort(
    (a, b) =>
      entries.parts[a] - entries.parts[b] ||
      entries.rings[a] - entries.rings[b] ||
      entries.indices[a] - entries.indices[b],
  );
  const n = valuesPerPosition;
  const keeps = entries.positions.length > 0;
  const positions = new Float64Array(keeps ? count * n : 0);
  if (keeps) {
    order.forEach((from, to) => {
      for (let k = 0; k < n; k++) positions[to * n + k] = entries.positions[from * n + k];
    });
  }
  return {
    parts: Int32Array.from(order, (i) => entries.parts[i]),
    rings: Int32Array.from(order, (i) => entries.rings[i]),
    indices: Int32Array.from(order, (i) => entries.indices[i]),
    positions,
  };
}

/** A cursor over entries in the order of their parts, rings and indices */
interface Cursor {
  readonly entries: VertexEntries;
  at: number;
}

/** Moves a cursor past the entries before a ring, counting them */
function skipBefore(c: Cursor, part: number, ring: number): number {
  let skipped = 0;
  const { parts, rings } = c.entries;
  while (
    c.at < parts.length &&
    (parts[c.at] < part || (parts[c.at] === part && rings[c.at] < ring))
  ) {
    c.at++;
    skipped++;
  }
  return skipped;
}

/** Whether the entry at the cursor is in the ring */
function inRing(c: Cursor, part: number, ring: number): boolean {
  return (
    c.at < c.entries.parts.length &&
    c.entries.parts[c.at] === part &&
    c.entries.rings[c.at] === ring
  );
}

/**
 * Takes a change back on the geometry as it is now: the vertices moved go back to their
 * positions before, the vertices added are deleted and the vertices deleted come back where they
 * were. Every other vertex is left as it is.
 *
 * The diff is the one of the change, followed along every change since ({@link followVertexDiff}),
 * so that its indices are those of `current`.
 *
 * When the geometry has other axes than when the change was made (another name of an axis alone
 * included), no vertex is taken back: a height before would be written where heights are measured
 * from something else now.
 *
 * @param current - The geometry now
 * @param followed - The diff of the change, as the geometry is now
 * @returns The geometry with the change taken back, and the number of vertices left as they are
 */
export function revertVertexDiff(current: VertexGeometry, followed: VertexDiff): RevertedGeometry {
  const diff = withVerticesInPlace(followed, current);
  const total = diff.moved.indices.length + diff.deleted.indices.length + diff.added.indices.length;
  // The values of the geometry now and those kept may be held with other numbers of values
  const currentValues = current.valuesPerPosition;
  const keptValues = diff.valuesPerPosition;
  const n = Math.max(currentValues, keptValues);
  if (!isSameAxes(current.axes, diff.axes)) {
    return { geometry: current, skippedVertexCount: diff.skippedVertexCount + total };
  }

  const partCount = partCountOf(current);
  const firstRing = partCount > 0 ? current.ringStarts[0] : 0;
  const ringCount = partCount > 0 ? current.ringStarts[partCount] - firstRing : 0;
  const firstPosition = ringCount > 0 ? current.positionStarts[firstRing] : 0;
  const positionCount =
    ringCount > 0 ? current.positionStarts[firstRing + ringCount] - firstPosition : 0;

  const coordinates = new Float64Array(
    (positionCount + diff.deleted.indices.length + ringCount) * n,
  );
  const ringStarts = new Int32Array(partCount + 1);
  for (let p = 0; p <= partCount; p++) ringStarts[p] = current.ringStarts[p] - firstRing;
  const positionStarts = new Int32Array(ringCount + 1);

  const moved: Cursor = { entries: diff.moved, at: 0 };
  const deleted: Cursor = { entries: diff.deleted, at: 0 };
  const added: Cursor = { entries: diff.added, at: 0 };
  const src = current.coordinates;
  let skipped = diff.skippedVertexCount;
  let written = 0;

  const put = (from: ArrayLike<number>, at: number, values: number): void => {
    for (let k = 0; k < n; k++) {
      coordinates[written * n + k] = k < values ? from[at * values + k] : Number.NaN;
    }
    written++;
  };

  for (let p = 0; p < partCount; p++) {
    const rings = ringCountOf(current, p);
    for (let r = 0; r < rings; r++) {
      skipped += skipBefore(moved, p, r) + skipBefore(deleted, p, r) + skipBefore(added, p, r);
      const ringIndex = current.ringStarts[p] + r;
      const first = current.positionStarts[ringIndex];
      const end = current.positionStarts[ringIndex + 1];
      const closed = isClosed(current, first, end);
      const length = end - first - (closed ? 1 : 0);
      const ringFirstWritten = written;

      for (let i = 0; i <= length; i++) {
        while (inRing(deleted, p, r) && diff.deleted.indices[deleted.at] <= i) {
          if (diff.deleted.indices[deleted.at] === i) {
            put(diff.deleted.positions, deleted.at, keptValues);
          } else skipped++;
          deleted.at++;
        }
        if (i === length) break;
        let isAdded = false;
        while (inRing(added, p, r) && diff.added.indices[added.at] <= i) {
          if (diff.added.indices[added.at] === i) isAdded = true;
          else skipped++;
          added.at++;
        }
        let movedAt = -1;
        while (inRing(moved, p, r) && diff.moved.indices[moved.at] <= i) {
          if (diff.moved.indices[moved.at] === i) movedAt = moved.at;
          else skipped++;
          moved.at++;
        }
        if (isAdded) {
          if (movedAt >= 0) skipped++;
          continue;
        }
        if (movedAt >= 0) put(diff.moved.positions, movedAt, keptValues);
        else put(src, first + i, currentValues);
      }
      // Entries past the end of the ring are not in the geometry
      while (inRing(deleted, p, r)) {
        skipped++;
        deleted.at++;
      }
      while (inRing(added, p, r)) {
        skipped++;
        added.at++;
      }
      while (inRing(moved, p, r)) {
        skipped++;
        moved.at++;
      }

      const closes = current.closedRings && (closed || end === first);
      if (closes && written > ringFirstWritten) {
        for (let k = 0; k < n; k++)
          coordinates[written * n + k] = coordinates[ringFirstWritten * n + k];
        written++;
      }
      positionStarts[ringIndex - firstRing + 1] = written;
    }
  }
  skipped +=
    diff.moved.indices.length -
    moved.at +
    (diff.deleted.indices.length - deleted.at) +
    (diff.added.indices.length - added.at);

  return {
    geometry: {
      coordinates: coordinates.slice(0, written * n),
      valuesPerPosition: n,
      ...axesField(current.axes),
      ringStarts,
      positionStarts,
      closedRings: current.closedRings,
    },
    skippedVertexCount: skipped,
  };
}
