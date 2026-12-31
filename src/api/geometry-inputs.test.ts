// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The functions of the entry `/geometry` on the features of the drawing */

import { describe, expect, it } from 'vitest';
import { area, union } from '../geometry/index.js';
import type { Feature } from './model.js';

const square = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

describe('the entry of the geometry', () => {
  it('takes the features of the drawing, whatever their type', () => {
    const feature: Feature = {
      id: 'a',
      type: 'Freehand',
      geometry: { type: 'Polygon', coordinates: [square] },
      layerId: 'layer',
      groupId: undefined,
      properties: {},
      style: {},
      visible: true,
      locked: false,
    };
    expect(area(feature)).toBe(area(feature.geometry as never));
    expect(union([feature, feature])).toMatchObject({ type: 'Polygon' });
  });
});
