// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A style rule that came from outside: `sanitizeStyleRule`, and a document in the native format
 *
 * - A rule that is valid is given as it is, and the usable part of another is one `layers.update`
 *   takes
 * - A rule that cannot be evaluated is left out, so that the drawing does not throw on it
 */

import { describe, expect, it } from 'vitest';
import type { DocumentLayer, StyleRule } from '../index.js';
import { createCountedInstance } from '../test-utils.js';
import { sanitizeStyleRule } from './index.js';

const CLASSES = { kind: 'graduated', property: 'n', other: '#999999' };
const VALUES = { kind: 'categorical', property: 'n', other: '#999999' };

const VALID: StyleRule[] = [
  { kind: 'single', color: '#111111' },
  { kind: 'categorical', property: 'n', map: { a: '#111111' }, other: '#999999' },
  { kind: 'graduated', property: 'n', breaks: [1], colors: ['#111111', '#222222'], other: 'red' },
  { kind: 'continuous', property: 'n', min: 0, max: 1, ramp: ['#111111', 'blue'], other: 'red' },
];

const UNUSABLE: unknown[] = [
  undefined,
  null,
  'red',
  [],
  {},
  { kind: 'later', color: '#111111' },
  { kind: 'single' },
  CLASSES,
  { ...CLASSES, breaks: [1] },
  { ...CLASSES, breaks: ['1'], colors: ['#111111', '#222222'] },
  { ...CLASSES, breaks: [1, null], colors: ['#111111', '#222222'] },
  { ...VALUES },
  { ...VALUES, map: {}, property: 3 },
  { kind: 'continuous', property: 'n', min: 0, max: 1, ramp: ['#111111'], other: 'red' },
  {
    kind: 'continuous',
    property: 'n',
    min: 0,
    max: Number.NaN,
    ramp: ['red', 'red'],
    other: 'red',
  },
];

describe('sanitizeStyleRule', () => {
  it.each(VALID)('gives a valid rule as it is: $kind', (rule) => {
    expect(sanitizeStyleRule(rule)).toBe(rule);
  });

  it('gives nothing for a rule that cannot be evaluated', () => {
    for (const value of UNUSABLE) {
      expect(sanitizeStyleRule(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it('leaves out a value whose color is not a string', () => {
    const map = { a: '#111111', b: 2, c: null };
    expect(sanitizeStyleRule({ ...VALUES, map })).toEqual({ ...VALUES, map: { a: '#111111' } });
  });

  it('gives a gray for an other that is missing, and takes the first two colors of a ramp', () => {
    const { other: _, ...rest } = VALUES;
    expect(sanitizeStyleRule({ ...rest, map: {} })).toEqual({ ...rest, map: {}, other: '#9aa0a6' });
    const ramp = ['#111111', '#222222', '#333333'];
    const continuous = { kind: 'continuous', property: 'n', min: 0, max: 1, other: 'red' };
    expect(sanitizeStyleRule({ ...continuous, ramp })).toEqual({
      ...continuous,
      ramp: ['#111111', '#222222'],
    });
  });

  it('brings the colors to one more than the breaks', () => {
    const colorsOf = (breaks: number[], colors: unknown[]) =>
      (sanitizeStyleRule({ ...CLASSES, breaks, colors }) as { colors: string[] }).colors;
    expect(colorsOf([1], ['#111111', '#222222', '#333333'])).toEqual(['#111111', '#222222']);
    expect(colorsOf([1, 2], ['#111111', 5])).toEqual(['#111111', '#999999', '#999999']);
  });
});

describe('a style rule in the native format', () => {
  const load = async (styleRule: unknown) => {
    const instance = createCountedInstance({ initDefaultLayer: false });
    instance.draw.layers.create({ id: 'a' });
    const data = instance.draw.document.toJSON();
    const layers = data.layers?.map((layer) => ({ ...layer, styleRule }) as DocumentLayer);
    await instance.draw.document.load({ ...data, layers });
    const rule = instance.draw.layers.get('a')?.styleRule;
    instance.draw.destroy();
    return rule;
  };

  it('is read, brought to its usable part, or left out', async () => {
    expect(await load(VALID[1])).toEqual(VALID[1]);
    expect(await load({ ...VALUES, map: { a: 1 } })).toEqual({ ...VALUES, map: {} });
    expect(await load(CLASSES)).toBeUndefined();
  });

  it('refuses the document when it is not an object', async () => {
    await expect(load('red')).rejects.toMatchObject({ code: 'invalidInput' });
  });
});
