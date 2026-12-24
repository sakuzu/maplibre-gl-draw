// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the declaration of a "fixed line width" in a dataset
 *
 * A row without a `createdZoom` wants a constant width on screen. The style of the rows holds both
 * widths of a line or an outline: the one that follows the zoom, and the fixed one, negative (the
 * shader reads a negative value as a zoom-independent width), which alone takes the factor of the
 * rendering pixel ratio (renderScale; "the two ratios" in shared/utils/pixel-ratio.ts). Each row
 * tells which of them it is drawn with.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURE_STYLE_CONFIG } from '../shared/config/feature-style.js';
import { createCountingGL, type TestRowInput, toRows } from '../test-utils.js';
import { RowsDraft } from '../view/layer/rows-draft.js';
import { collectRow, RowStyleSlots, RowsStyles } from '../view/layer/table-collect.js';
import { FeatureDrawer } from '../view/renderers/drawer.js';
import {
  ROWS_ROW_STYLE_FLOATS,
  ROWS_STYLE_FLOATS,
  RowsPalette,
} from '../view/renderers/rows/rows-format.js';
import { DatasetRows } from './rows.js';
import { FeatureArraySource } from './source.js';
import { DisplayFeatureStyler } from './style.js';
import { normalizeDisplayFeature } from './types.js';

/** The ratio of what is fixed on screen (1.5), and of what follows the zoom (2) */
const RATIO = { resolve: () => 1.5, getScaleFactor: () => 0.75 };

/** The widths of the style a row is packed with, from `at`, and the one it is drawn with */
function widthOf(input: TestRowInput, at: number) {
  const { gl } = createCountingGL();
  const resolver = new FeatureDrawer({
    gl,
    map: {} as never,
    sdfLineRenderer: {} as never,
    pointShapeRenderer: {} as never,
    imageRenderer: {} as never,
    featureStyle: DEFAULT_FEATURE_STYLE_CONFIG,
  });
  const source = new FeatureArraySource(toRows([input]).map(normalizeDisplayFeature));
  const rows = new DatasetRows(source, 'data', () => false);
  const styler = new DisplayFeatureStyler(undefined, undefined);
  const slots = new RowStyleSlots(resolver, rows, undefined, (own, color, channel) =>
    styler.effectiveStyle(own, color, channel),
  );
  const palette = new RowsPalette();
  const rowsStyles = new RowsStyles(slots, palette, RATIO, rows);
  const draft = new RowsDraft(1, 0, undefined, palette);
  collectRow(rows.segments[0], 0, 0, draft, [0, 0], { rows, slots, rowsStyles, surface: null });
  const { rowStyles } = draft.finish([0, 0], palette);
  expect(rowStyles).toHaveLength(ROWS_ROW_STYLE_FLOATS);
  const [style, createdZoom, follows] = rowStyles;
  const from = style * ROWS_STYLE_FLOATS + at;
  const [zoomed, fixed] = palette.values.subarray(from, from + 2);
  return follows > 0.5 ? { width: zoomed, createdZoom } : { width: fixed };
}

const LINE = {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [1, 1],
  ],
  style: { strokeWidth: 3 },
} satisfies TestRowInput;

const POLYGON = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ],
  ],
  style: { strokeWidth: 5 },
} satisfies TestRowInput;

/** Where the widths of the style of a line and of a polygon are */
const [OF_LINE, OF_POLYGON] = [4, 8];

const createdAt = (zoom: number) => ({ 'maplibre-gl-draw:createdZoom': zoom });

describe('the declaration of a fixed line width (the negative convention)', () => {
  it('a line without createdZoom is packed with a negative width', () => {
    expect(widthOf(LINE, OF_LINE)).toEqual({ width: -4.5 });
  });

  it('a line with createdZoom is packed with a positive width', () => {
    const line = { ...LINE, properties: createdAt(12) };
    expect(widthOf(line, OF_LINE)).toEqual({ width: 6, createdZoom: 12 });
  });

  it('the outline of a polygon without createdZoom is packed with a negative width', () => {
    expect(widthOf(POLYGON, OF_POLYGON)).toEqual({ width: -7.5 });
  });

  it('the outline of a polygon with createdZoom is packed with a positive width', () => {
    const polygon = { ...POLYGON, properties: createdAt(10) };
    expect(widthOf(polygon, OF_POLYGON)).toEqual({ width: 10, createdZoom: 10 });
  });
});
