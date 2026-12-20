// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The segments the sides of the frames of the rows are cut into on the terrain and on the globe
 */

import { getSurfaceTessellationStep } from '../globe-subdivision.js';
import type { BulkFramesView } from './bulk-frames.js';

/**
 * The most segments a side of a frame is cut into on the terrain and on the globe
 *
 * Every instance of a group draws the vertices of as many segments a side as the largest box of
 * the group needs, up to this many; a longer side is drawn in this many segments.
 */
export const MAX_SEGMENTS = 64;

/**
 * The longest segment of a side of a frame in a view, in Mercator units (0 on a flat map: a side is
 * one segment): no longer than a cell of the step of the surface (the terrain, the cells of the
 * globe), and on the globe short enough for the chord of a segment to keep within a pixel of the
 * sphere (the sagitta `R (1 - cos(a / 2))` of an arc `a` on a sphere of `R` px)
 *
 * @internal
 */
export function segmentLengthOf(view: Pick<BulkFramesView, 'terrain' | 'projectionData' | 'zoom'>) {
  let length = Number.POSITIVE_INFINITY;
  const step = getSurfaceTessellationStep(view.terrain, 'line');
  if (step && step.grid > 0) length = step.grid;
  if ((view.projectionData.projectionTransition ?? 0) > 0) {
    const radius = (512 * 2 ** view.zoom) / (2 * Math.PI);
    const arc = 2 * Math.acos(Math.max(-1, 1 - 1 / radius));
    length = Math.min(length, arc / (2 * Math.PI));
  }
  return Number.isFinite(length) ? length : 0;
}

/**
 * The segments a side of the frames of a group is cut into: as many as its largest box needs for
 * the segments of the view (with the margin), from 1 to {@link MAX_SEGMENTS}
 *
 * @internal
 */
export function segmentsOfGroup(
  longest: number,
  segmentLength: number,
  view: Pick<BulkFramesView, 'config' | 'zoom'>,
): number {
  if (!(segmentLength > 0) || !(longest > 0)) return 1;
  const margin = (2 * view.config.boundingBox.margin) / (512 * 2 ** view.zoom);
  return Math.max(1, Math.min(MAX_SEGMENTS, Math.ceil((longest + margin) / segmentLength)));
}
