// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rectangles a box covers across the antimeridian: what the box selection queries the spatial
 * index with, and what the shapes as they are drawn query it with for a box they write back
 *
 * @internal
 */

import type { Coordinate } from '../types/model.js';

/** A rectangle in degrees */
type Rect = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * The rectangles, in longitudes within [-180, 180], that a box drawn on the screen covers
 *
 * The corners come from the map unprojected as they are, so a box drawn across the
 * antimeridian has a longitude beyond ±180 at one side. It is brought back into [-180, 180]
 * and split at the line into two rectangles, and the box as drawn is kept as well; a box as
 * wide as the world covers every longitude.
 *
 * @internal
 */
export function boxRects(start: Coordinate, end: Coordinate): Rect[] {
  const minY = Math.min(start[1], end[1]);
  const maxY = Math.max(start[1], end[1]);
  let minX = Math.min(start[0], end[0]);
  let maxX = Math.max(start[0], end[0]);

  if (maxX - minX >= 360) return [{ minX: -180, minY, maxX: 180, maxY }];

  // Features whose coordinates were stored beyond ±180 are still found by the box as drawn
  const drawn: Rect = { minX, minY, maxX, maxY };

  // Shift whole turns so that the west side is within [-180, 180)
  const turns = Math.floor((minX + 180) / 360);
  minX -= turns * 360;
  maxX -= turns * 360;
  const parts: Rect[] =
    maxX <= 180
      ? [{ minX, minY, maxX, maxY }]
      : [
          { minX, minY, maxX: 180, maxY },
          { minX: -180, minY, maxX: maxX - 360, maxY },
        ];
  return turns === 0 && parts.length === 1 ? parts : [...parts, drawn];
}
