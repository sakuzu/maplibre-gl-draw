// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns the parts of a row are packed on (`table-collect.ts`)
 *
 * A part of a row (a point, a line, a polygon with its holes) is packed on the turn that brings the
 * middle of its longitudes nearest to the origin of the chunk, whole: its positions are offsets
 * from the origin moved back by as many turns. Rows on both sides of the antimeridian are so held
 * near one origin, and as finely.
 */

import type { BBox } from '../../geometry/types.js';
import { turnOf } from '../../shared/math/longitude.js';
import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { Coordinate } from '../../store/types.js';
import type { RowsDraft } from './rows-draft.js';

/** The turns a tag holds (`rows-format.ts`) */
const FIRST_TURN = -4;
const LAST_TURN = 3;

/** The coordinates of the parts, as the reader of a geometry has them */
interface PartCoords {
  readonly coords: ArrayLike<number>;
  readonly stride: number;
}

/**
 * Starts a part of a row in a draft, on the turn nearest to the origin
 *
 * @param box The box of the part at its stored longitudes; it is moved onto the turn
 * @param origin The origin of the chunk, rounded to Float32 as the chunk holds it
 * @returns The origin the coordinates of the part are offsets from
 * @internal
 */
export function startPart(
  draft: Pick<RowsDraft, 'part'>,
  box: BBox,
  origin: readonly [number, number],
): readonly [number, number] {
  const middle = (box[0] + box[2]) / 2;
  // A box that is not finite widens nothing, as it does not widen the extent of the chunk
  if (!Number.isFinite(middle)) {
    draft.part(0, null);
    return origin;
  }
  const k = Math.min(Math.max(turnOf(middle, origin[0]), FIRST_TURN), LAST_TURN);
  box[0] += 360 * k;
  box[2] += 360 * k;
  draft.part(k, box);
  return k === 0 ? origin : [origin[0] - 360 * k, origin[1]];
}

/** The box of nothing yet */
function emptyBox(): BBox {
  return [Infinity, Infinity, -Infinity, -Infinity];
}

/** Widens a box by a position */
function widen(box: BBox, x: number, y: number): void {
  if (x < box[0]) box[0] = x;
  if (y < box[1]) box[1] = y;
  if (x > box[2]) box[2] = x;
  if (y > box[3]) box[3] = y;
}

/** The box of the coordinates `[from, to)` of a geometry */
export function coordsBox({ coords, stride }: PartCoords, from: number, to: number): BBox {
  const box = emptyBox();
  for (let v = from; v < to; v++) widen(box, coords[v * stride], coords[v * stride + 1]);
  return box;
}

/** The box of the positions of a ring */
export function ringBox(ring: readonly Coordinate[]): BBox {
  const box = emptyBox();
  for (const position of ring) widen(box, position[0], position[1]);
  return box;
}

/**
 * The box of the part of a row of one part, as the reader of the rows holds it (that of its
 * coordinates when it holds none)
 */
export function rowPartBox(
  rows: Pick<DrawnRows, 'boxOf'>,
  group: RowGroup,
  row: number,
  part: PartCoords,
  from: number,
  to: number,
): BBox {
  const held = new Float64Array(4);
  return rows.boxOf(group, row, held)
    ? [held[0], held[1], held[2], held[3]]
    : coordsBox(part, from, to);
}
