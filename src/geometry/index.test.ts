// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The entry of the geometry gives the functions of `@sakuzu/geo-shapes`, whose own tests check
 * them, and those take the features of the drawing
 */

import * as shapes from '@sakuzu/geo-shapes';
import { describe, expect, it } from 'vitest';
import type { Feature } from '../api/model.js';
import * as geometry from './index.js';

const square = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

describe('the entry of the geometry', () => {
  it('gives every function and constant of the package, and nothing else', () => {
    expect({ ...geometry }).toEqual({ ...shapes });
  });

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
    expect(geometry.area(feature)).toBe(geometry.area(feature.geometry as never));
    expect(geometry.union([feature, feature])).toMatchObject({ type: 'Polygon' });
  });
});
