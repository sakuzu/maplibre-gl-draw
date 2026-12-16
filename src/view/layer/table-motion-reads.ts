// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the drawing of the layers in one draw reads of the motion of a set, by the surface of the
 * map, the class of a row and the kind of the operation of the set (6.4)
 *
 * A drawing reads a kind of operation where its picture moved by the program of the rows lies
 * within a pixel of the picture of the rows packed as the sketch draws them: every pixel of either
 * within 16 levels of the colors the other takes at most a pixel away, as
 * `motion-pictures.e2e.test.ts` compares them on the flat map. The rows of a set a drawing does
 * not read are its exceptions, packed as drawn (`table-motion.ts`); `terrain-motion.e2e.test.ts`
 * and `globe-motion.e2e.test.ts` check that they draw as before.
 *
 * - The flat map: every class reads every kind
 * - The terrain, below the band of the drape: none. The points moved lie up to 5 pixels off,
 *   most of them up or down: a point moved samples the elevation where it is moved to from the
 *   terrain the program draws with, which is not quite the elevation the rows as drawn take. The
 *   areas and the Circles lie up to 9 pixels off: the rows as drawn cut their fills along the grid
 *   of the terrain where they are moved to, and the fills moved would keep the cuts of where they
 *   were, crossing the ground. The solid lines lie within a pixel but for one pixel under a
 *   rotation, where the ground hides the line on one path and not on the other
 * - The globe: none. The shapes of the points and the Circles lie within a pixel, but the shades of
 *   their antialiased edges differ by more than 16 levels in tens of pixels; the solid lines and
 *   the areas lie within a pixel but for a few pixels 2 pixels off, near the edge of the globe seen
 *
 * The frames the drape paints read none: the drape paints the rows as drawn. Nor does the drawing
 * by kind, which does not run the program of the rows.
 *
 * @internal
 */

import type { TransformOperation } from '../../shared/types/model.js';
import { deepFreeze } from '../../shared/utils/deep-freeze.js';

/** The surface of the map a frame is drawn on */
export type MotionSurface = 'flat' | 'terrain' | 'globe';

/**
 * The class of a row, as the program of the rows tells them apart: a point, a line, a polygon
 * (its fill and its outline), and a row that keeps its shape (a Circle)
 */
export type MotionRowClass = 'point' | 'line' | 'area' | 'shape';

/** The kinds of the operations */
type OperationKind = TransformOperation['kind'];

const EVERY_KIND: readonly OperationKind[] = Object.freeze(['translate', 'rotate', 'scale']);
const NO_KIND: readonly OperationKind[] = Object.freeze([]);

/** The kinds of operation each class reads, by the surface */
const READS: Readonly<
  Record<MotionSurface, Readonly<Record<MotionRowClass, readonly OperationKind[]>>>
> = deepFreeze({
  flat: { point: EVERY_KIND, line: EVERY_KIND, area: EVERY_KIND, shape: EVERY_KIND },
  terrain: { point: NO_KIND, line: NO_KIND, area: NO_KIND, shape: NO_KIND },
  globe: { point: NO_KIND, line: NO_KIND, area: NO_KIND, shape: NO_KIND },
});

/**
 * Whether the drawing in one draw on a surface reads a kind of operation for a class of rows
 *
 * @internal
 */
export function readsMotion(
  surface: MotionSurface,
  rowClass: MotionRowClass,
  kind: OperationKind,
): boolean {
  return READS[surface][rowClass].includes(kind);
}

/**
 * The class of the rows of a type that does not keep its shape (null for a type the drawing in one
 * draw does not draw: it is drawn at once, from the rows as drawn)
 *
 * @internal
 */
export function rowClassOf(type: string): Exclude<MotionRowClass, 'shape'> | null {
  switch (type) {
    case 'Point':
    case 'MultiPoint':
      return 'point';
    case 'LineString':
    case 'Freehand':
    case 'MultiLineString':
      return 'line';
    case 'Polygon':
    case 'MultiPolygon':
    case 'Circle':
      return 'area';
    default:
      return null;
  }
}

/**
 * The sets of motion the drawing does not read (bit s for set s), by the class of the rows
 *
 * @internal
 */
export interface UnreadSets {
  /** For every row */
  readonly all: number;
  /** For a row that keeps its shape */
  readonly shapes: number;
  /** For a dashed or dotted row that does not keep its shape */
  readonly dashed: number;
  /** For a point, a line and a polygon that do not keep their shapes */
  readonly points: number;
  readonly lines: number;
  readonly areas: number;
}

/**
 * Nothing unread
 *
 * @internal
 */
export const ALL_READ: UnreadSets = Object.freeze({
  all: 0,
  shapes: 0,
  dashed: 0,
  points: 0,
  lines: 0,
  areas: 0,
});

/**
 * The sets the drawing does not read, from the operation of each set (null for none, index 0
 * unused): every set with an operation when the drawing reads none (`fast` false), and otherwise
 * for each class of rows those whose kind of operation it does not read on the surface
 * ({@link readsMotion}), for a row that keeps its shape those of the sets whose Circles are off too
 * (`circlesOff`, bit s for set s: their rings would lie more than half a pixel from the rings
 * written), and for a dashed or dotted row those of the sets whose dashes are off (`dashesOff`:
 * their patterns may slide more than half their shortest dash or gap). A set no class reads is
 * unread for every row
 *
 * @internal
 */
export function unreadSets(
  fast: boolean,
  surface: MotionSurface,
  operations: readonly (TransformOperation | null)[],
  circlesOff = 0,
  dashesOff = 0,
): UnreadSets {
  let all = 0;
  let shapes = 0;
  let dashed = 0;
  let points = 0;
  let lines = 0;
  let areas = 0;
  for (let set = 1; set < operations.length; set++) {
    const operation = operations[set];
    if (operation == null) continue;
    const bit = 1 << set;
    if (!fast) {
      all |= bit;
      continue;
    }
    const { kind } = operation;
    const unread = (rowClass: MotionRowClass) => (readsMotion(surface, rowClass, kind) ? 0 : bit);
    shapes |= unread('shape') | (circlesOff & bit);
    dashed |= dashesOff & bit;
    points |= unread('point');
    lines |= unread('line');
    areas |= unread('area');
    if ((shapes & points & lines & areas & bit) !== 0) all |= bit;
  }
  return all === 0 && shapes === 0 && dashed === 0 && points === 0 && lines === 0 && areas === 0
    ? ALL_READ
    : { all, shapes, dashed, points, lines, areas };
}
