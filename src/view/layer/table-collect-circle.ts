// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the packing of the rows (`table-collect.ts`) adds to a row beside its shape: its style, the
 * center of a Circle, and the lengths the dashes are cut by
 *
 * A Circle is packed as the ring of its radius about its center. Its center is packed too, as one
 * more coordinate of its row, whose number plus 1 the fourth number of the style of the row holds
 * (`rows-format.ts`): the program of the rows moves a Circle of a set of motion by moving its
 * center and placing its ring about the center moved, the ring not turned and sized by
 * `sizeFactor` and the ratio of the Mercator scales of the latitudes of the center
 * (`row-motion.ts`), as the write draws the ring again about the center it moves. One coordinate
 * of 8 bytes per Circle, in the chunks that hold one only.
 *
 * @internal
 */

import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import { ROWS_ROW_STYLE_FLOATS } from '../renderers/rows/rows-format.js';

/** The degrees of the Web Mercator world per CSS px at zoom 0 (the 512 px tiles of maplibre) */
const CSS_PX_PER_DEGREE = 512 / 360;

/** The radians of a degree */
const RADIANS = Math.PI / 180;

/**
 * The length of a segment as the dashes cut on the CPU measure it, in CSS px at zoom 0
 *
 * @internal
 */
export function dashSegmentLength(lng0: number, lat0: number, lng1: number, lat1: number): number {
  const latitude = (lat0 + lat1) / 2;
  const cosLatitude = Math.max(Math.cos(latitude * RADIANS), 1e-6);
  const x = (lng1 - lng0) * CSS_PX_PER_DEGREE;
  const y = ((lat1 - lat0) * CSS_PX_PER_DEGREE) / cosLatitude;
  return Math.hypot(x, y);
}

/** What the center of a Circle is packed into */
interface CenterDraft {
  coord(x: number, y: number): number;
  readonly rowStyles: Float32Array;
}

/**
 * Packs the center of the row of a Circle (its position, read from the same reader as its ring)
 * as a coordinate of its row, and its number into the style of the row
 *
 * @param styleAt Where the style of the row starts in the styles of the rows
 * @param origin The origin the coordinates are offsets from
 * @internal
 */
export function packCircleCenter(
  rows: Pick<DrawnRows, 'geometryOf'>,
  group: RowGroup,
  row: number,
  draft: CenterDraft,
  styleAt: number,
  origin: readonly [number, number],
): void {
  const geometry = rows.geometryOf(group, row);
  if (geometry?.reader.type !== 'Point') return;
  const center = geometry.reader.position(geometry.reader.vertexStart(geometry.at));
  const index = draft.coord((center[0] as number) - origin[0], (center[1] as number) - origin[1]);
  draft.rowStyles[styleAt + 3] = index + 1;
}

/** What the style of a row is written into */
interface StyleDraft {
  setRowStyle(row: number, style: number): void;
  readonly rowStyles: Float32Array;
}

/**
 * Writes the style of a row: the number of its style, its created zoom and whether it has one
 *
 * @param at Where the style of the row starts in the styles of the rows
 * @internal
 */
export function writeRowStyle(
  draft: StyleDraft,
  at: number,
  style: number,
  createdZoom: number | undefined,
): void {
  draft.setRowStyle(at / ROWS_ROW_STYLE_FLOATS, style);
  draft.rowStyles[at] = style;
  draft.rowStyles[at + 1] = createdZoom ?? 0;
  draft.rowStyles[at + 2] = createdZoom === undefined ? 0 : 1;
}
