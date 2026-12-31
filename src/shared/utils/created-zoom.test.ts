// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of the zoom the width of a feature is measured at: its own, then that of its layer
 */

import { describe, expect, it } from 'vitest';
import type { FeatureType } from '../../store/types.js';
import { drawPropertyKey } from '../properties.js';
import { resolveCreatedZoom } from './property.js';

describe('the zoom the width of a feature is measured at', () => {
  const KEY = drawPropertyKey('createdZoom');
  const of = (type: FeatureType, own: unknown, ofLayer: unknown): number | undefined =>
    resolveCreatedZoom(
      { type, properties: own === undefined ? {} : { [KEY]: own } },
      { metadata: ofLayer === undefined ? undefined : { [KEY]: ofLayer } },
    );

  it('is that of the feature, then that of its layer, then none', () => {
    expect(of('LineString', 12, 15)).toBe(12);
    expect(of('LineString', 0, 15)).toBe(0);
    expect(of('LineString', undefined, 15)).toBe(15);
    expect(of('LineString', undefined, 0)).toBe(0);
    expect(of('LineString', undefined, undefined)).toBeUndefined();
    expect(resolveCreatedZoom({ type: 'LineString', properties: {} }, undefined)).toBeUndefined();
  });

  it('leaves out what is not a number', () => {
    expect(of('Polygon', '12', 15)).toBe(15);
    for (const wrong of ['15', null, {}, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(of('Polygon', undefined, wrong)).toBeUndefined();
    }
  });

  it.each([
    'LineString',
    'MultiLineString',
    'Freehand',
    'Polygon',
    'MultiPolygon',
    'Circle',
  ] as const)('is that of the layer for a %s', (type) => {
    expect(of(type, undefined, 15)).toBe(15);
  });

  it.each(['Point', 'MultiPoint', 'Image', 'text-annotation'] as const)(
    'is not that of the layer for a %s',
    (type) => {
      expect(of(type, undefined, 15)).toBeUndefined();
      expect(of(type, 12, 15)).toBe(12);
    },
  );
});
