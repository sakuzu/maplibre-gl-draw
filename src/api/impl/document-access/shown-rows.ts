// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The reads of the rows that are shown and that can be selected, read as columns */

import type { FeatureRowField } from '../../../store/built-in/types.js';
import type { BoundingBox } from '../../../store/types.js';

/** The types of the features whose marker is drawn at their positions (`listShownPoints`) */
export const SCREEN_POINT_TYPES: ReadonlySet<string> = new Set(['Point', 'MultiPoint']);

/** The fields of a row the size of the marker of a point is read from (`largestPointMarker`) */
export const MARKER_FIELDS: readonly FeatureRowField[] = [
  'type',
  'style:pointRadius',
  'style:pointStrokeWidth',
];

/** The state of an iterator under way: the rows deleted meanwhile, which it skips */
export interface IteratorState {
  readonly gone: Set<number>;
}

/** Whether a box `[west, south, east, north]` lies wholly inside one of the boxes */
export function insideOne(
  box: readonly [number, number, number, number] | null,
  boxes: readonly BoundingBox[],
): boolean {
  if (!box) return false;
  for (const outer of boxes) {
    if (
      box[0] >= outer.minX &&
      box[1] >= outer.minY &&
      box[2] <= outer.maxX &&
      box[3] <= outer.maxY
    ) {
      return true;
    }
  }
  return false;
}
