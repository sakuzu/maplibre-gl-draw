// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the values a row of points is packed with, which the palette of the rows reads by their
 * places
 */

import { describe, expect, it } from 'vitest';
import { toPackedPointStyle } from './batch-manager.js';

describe('the packed style of a point', () => {
  const style = {
    shape: 'circle',
    size: 12,
    fillColor: [0.5, 0.25, 0.125, 1],
    fillOpacity: 0.5,
    strokeColor: [0.75, 1, 0, 0.5],
    strokeWidth: 2,
    strokeOpacity: 0.5,
  } as const;

  it('is the fill, the stroke, the radius of the fill and the stroke width', () => {
    const packed = Array.from(
      toPackedPointStyle({
        ...style,
        fillColor: [...style.fillColor],
        strokeColor: [...style.strokeColor],
      }),
    );
    expect(packed.slice(0, 8)).toEqual([0.5, 0.25, 0.125, 0.5, 0.75, 1, 0, 0.25]);
    expect(packed.slice(8)).toEqual([6, 2]);
  });
});
