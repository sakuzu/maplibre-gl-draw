// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A radius of 0 is the size it says, as it is for the rows of a dataset: a point drawn at the
 * default size is one whose radius is left out, or is no size
 */

import { describe, expect, it } from 'vitest';
import type { FeatureStyle } from '../../../shared/types/model.js';
import type { PointStyle } from '../../../shared/types/style.js';
import { pointMarkerReachPx, resolvePointStyle } from './point-style.js';

const DEFAULTS = {
  shape: 'circle',
  size: 12,
  strokeWidth: 2,
  fillOpacity: 1,
  strokeOpacity: 1,
  fillColor: [0, 0, 0, 1],
  strokeColor: [1, 1, 1, 1],
} as unknown as PointStyle;

describe('the radius of a point', () => {
  it.each([
    [undefined, 12],
    [0, 0],
    [4, 8],
    [-1, 12],
    [Number.NaN, 12],
  ])('%s is drawn %i px wide, and is hit as wide', (pointRadius, size) => {
    const style: FeatureStyle = pointRadius === undefined ? {} : { pointRadius };
    expect(resolvePointStyle(style, DEFAULTS).size).toBe(size);
    expect(pointMarkerReachPx(style, DEFAULTS)).toBe(size / 2 + 2);
  });
});
