// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the drawing in one draw reads of the motion of a set, by the surface, the class of a row and
 * the kind of operation (`table-motion-reads.ts`)
 *
 * - The flat map reads every kind for every class
 * - The terrain reads none
 * - The globe reads every kind for the points and the Circles, none for the lines and the areas
 * - The sets a drawing reads none of (`fast` false) are unread for every row; a set no class reads
 *   on a surface is unread for every row too, and the off Circles and dashes add their sets
 */

import { describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../shared/types/model.js';
import {
  ALL_READ,
  type MotionRowClass,
  readsMotion,
  rowClassOf,
  unreadSets,
} from './table-motion-reads.js';

const TRANSLATE: TransformOperation = { kind: 'translate', from: [0, 0], to: [1, 1] };
const ROTATE: TransformOperation = { kind: 'rotate', center: [0, 0], counterclockwiseDegrees: 8 };
const SCALE: TransformOperation = {
  kind: 'scale',
  center: [0, 0],
  eastFactor: 1.25,
  northFactor: 1.25,
  sizeFactor: 1.25,
};
const KINDS = ['translate', 'rotate', 'scale'] as const;
const CLASSES: readonly MotionRowClass[] = ['point', 'line', 'area', 'shape'];

describe('what the drawing in one draw reads of a set of motion', () => {
  it('reads every kind for every class on the flat map, none on the terrain', () => {
    for (const rowClass of CLASSES) {
      for (const kind of KINDS) {
        expect(readsMotion('flat', rowClass, kind)).toBe(true);
        expect(readsMotion('terrain', rowClass, kind)).toBe(false);
      }
    }
  });

  it('reads on the globe every kind for the points and the Circles, none for the others', () => {
    for (const kind of KINDS) {
      expect(readsMotion('globe', 'point', kind)).toBe(true);
      expect(readsMotion('globe', 'shape', kind)).toBe(true);
      expect(readsMotion('globe', 'line', kind)).toBe(false);
      expect(readsMotion('globe', 'area', kind)).toBe(false);
    }
  });

  it('tells the class of a row by its type', () => {
    expect(rowClassOf('Point')).toBe('point');
    expect(rowClassOf('MultiPoint')).toBe('point');
    expect(rowClassOf('LineString')).toBe('line');
    expect(rowClassOf('Freehand')).toBe('line');
    expect(rowClassOf('MultiLineString')).toBe('line');
    expect(rowClassOf('Polygon')).toBe('area');
    expect(rowClassOf('MultiPolygon')).toBe('area');
    expect(rowClassOf('Circle')).toBe('area');
    expect(rowClassOf('MotionMark')).toBe(null);
  });

  it('leaves every set read on the flat map', () => {
    expect(unreadSets(true, 'flat', [null, TRANSLATE, ROTATE, SCALE])).toBe(ALL_READ);
  });

  it('leaves every set unread for every row on the terrain', () => {
    const unread = unreadSets(true, 'terrain', [null, TRANSLATE, null, SCALE]);
    expect(unread.all).toBe(0b1010);
  });

  it('leaves the sets of the lines and the areas unread on the globe', () => {
    const unread = unreadSets(true, 'globe', [null, TRANSLATE, ROTATE, SCALE]);
    expect(unread).toEqual({
      all: 0,
      shapes: 0,
      dashed: 0,
      points: 0,
      lines: 0b1110,
      areas: 0b1110,
    });
  });

  it('leaves every set with an operation unread for every row when the drawing reads none', () => {
    for (const surface of ['flat', 'terrain', 'globe'] as const) {
      expect(unreadSets(false, surface, [null, TRANSLATE, null, ROTATE]).all).toBe(0b1010);
    }
    expect(unreadSets(false, 'flat', [null, null])).toBe(ALL_READ);
  });

  it('adds the sets whose Circles or dashes are off', () => {
    const unread = unreadSets(true, 'flat', [null, TRANSLATE, ROTATE], 0b10, 0b100);
    expect(unread).toEqual({
      all: 0,
      shapes: 0b10,
      dashed: 0b100,
      points: 0,
      lines: 0,
      areas: 0,
    });
  });
});
