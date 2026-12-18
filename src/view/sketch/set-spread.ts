// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What is read of the rows of the target of a set of motion once, when the set is first asked for
 * that target (`SetMotion`): the center of their box as the document holds them, the point the
 * motion falls back to near a pole, and the spread of their Circles, from which the drawing
 * bounds how far the rings it places about their centers moved lie from the rings the write draws
 * (`renderers/row-motion-ring.ts`)
 *
 * @internal
 */

import { drawPropertyKey } from '../../shared/properties.js';
import type { DrawnRows } from '../../store/built-in/drawn-rows.js';

/** The key of the radius of a Circle in the attributes of a row */
const RADIUS_KEY = drawPropertyKey('radiusMeters');

/**
 * The Circles of the rows of a set: the largest radius, and the box of their centers
 *
 * @internal
 */
export interface CircleSpread {
  /** In meters */
  readonly radius: number;
  /** West, south, east, north (degrees) */
  readonly box: readonly [number, number, number, number];
}

/**
 * What is read of the rows of the target of a set
 *
 * @internal
 */
export interface RowsSpread {
  /** The center of the box of the rows as the document holds them ([0, 0] for none) */
  readonly center: [number, number];
  /** The spread of their Circles (null for none) */
  readonly circles: CircleSpread | null;
}

/**
 * Reads the rows of a target once: the box of each, and the radius of a Circle
 *
 * @internal
 */
export function spreadOfRows(reader: DrawnRows, refs: Int32Array): RowsSpread {
  const box = new Float64Array(4);
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  let radius = 0;
  const circles = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < refs.length; i++) {
    const place = reader.placeOf(refs[i] as number);
    if (!place || !reader.boxOf(place.group, place.row, box)) continue;
    minX = Math.min(minX, box[0] as number);
    minY = Math.min(minY, box[1] as number);
    maxX = Math.max(maxX, box[2] as number);
    maxY = Math.max(maxY, box[3] as number);
    if (reader.typeOf(place.group, place.row) !== 'Circle') continue;
    const r = reader.numberOf(place.group, place.row, RADIUS_KEY);
    if (r === undefined || !(r > 0)) continue;
    // The box of the row of a Circle is the one of its center
    radius = Math.max(radius, r);
    circles[0] = Math.min(circles[0] as number, box[0] as number);
    circles[1] = Math.min(circles[1] as number, box[1] as number);
    circles[2] = Math.max(circles[2] as number, box[2] as number);
    circles[3] = Math.max(circles[3] as number, box[3] as number);
  }
  return {
    center: minX <= maxX ? [(minX + maxX) / 2, (minY + maxY) / 2] : [0, 0],
    circles: radius > 0 ? { radius, box: circles as [number, number, number, number] } : null,
  };
}
