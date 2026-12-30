// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What `appliesTo` of a definition that overrides a built-in type is given, and when it is asked
 *
 * - It is given the type, the style and the attributes read by key, and nothing else of the feature
 *   (no `id`, no `geometry`), wherever it is asked: the drawing, the hits, the snapping, the fields
 *   of a rotation, `getTransformFields`
 * - A write of the style or of an attribute asks it again, and the feature is drawn by what takes it
 *   from then on
 * - The rows are cut without a feature made for each, at 1,000 as at 10,000 features
 * - A sketch that changes its answer changes what draws the feature while it is shown, and no longer
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { countsOf, createCountedInstance, gridPoints, workDuring } from '../../test-utils.js';
import type { FeatureCandidate } from '../extension/feature-type.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

function rowsRendererOf(instance: Instance) {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** Overrides the points by a definition that takes those `appliesTo` accepts */
function overridePoints(instance: Instance, appliesTo: (feature: FeatureCandidate) => boolean) {
  const asked = vi.fn(appliesTo);
  const drawn: string[] = [];
  instance.draw.extensions.featureTypes.override({
    type: 'Point',
    geometry: 'Point',
    appliesTo: asked,
    transformFields: { bearingDegreesKey: 'facing' },
    hitTest: () => null,
    renderer: {
      onAdd() {},
      draw: (feature) => {
        drawn.push(feature.id);
      },
      onRemove() {},
    },
  });
  return {
    asked,
    /** The features the definition draws in a frame */
    drawnInFrame(): string[] {
      settle(instance);
      drawn.length = 0;
      instance.map.render();
      return [...new Set(drawn)].sort();
    },
  };
}

/** The IDs of the features drawn at once in the last frame, and not from the rows of a chunk */
function atOnce(instance: Instance): string[] {
  const ids = new Set<string>();
  rowsRendererOf(instance).forEachDrawnAtOnce((feature) => ids.add(feature.id));
  return [...ids].sort();
}

/** Points of which one in `every` has the attribute `kind: 'special'` */
function pointsIn(instance: Instance, size: number, every: number): string[] {
  const inputs = gridPoints(size).map((each, i) => ({
    ...each,
    properties: i % every === 0 ? { kind: 'special', facing: 10 } : { facing: 10 },
  }));
  const made = instance.draw.features.createMany(inputs as never);
  return (made as unknown as Array<{ id: string }>).map((feature) => feature.id);
}

const isSpecial = (feature: FeatureCandidate) => feature.getProperty('kind') === 'special';

describe('what appliesTo is given', () => {
  it('is the type, the layer, the style and the attributes alone, wherever it is asked', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = pointsIn(instance, 20, 4);
    const { asked } = overridePoints(instance, isSpecial);
    const givenBy = async (ask: () => unknown) => {
      asked.mockClear();
      await ask();
      expect(asked).toHaveBeenCalled();
      for (const [given] of asked.mock.calls) {
        expect(Object.keys(given).sort()).toEqual(['getProperty', 'layerId', 'style', 'type']);
        expect(given.type).toBe('Point');
        expect(given.style).toBeTypeOf('object');
      }
    };
    await givenBy(() => settle(instance));
    await givenBy(() => draw.features.rotate(ids, { center: [0, 0], counterclockwiseDegrees: 5 }));
    await givenBy(() => {
      draw.selection.set('feature', [ids[0]]);
      settle(instance);
    });
    const whole = draw.features.get(ids[0]);
    if (!whole) throw new Error('not there');
    await givenBy(() =>
      draw.extensions.featureTypes.getTransformFields({
        ...whole,
        getProperty: (key: string) => whole.properties[key],
      } as FeatureCandidate),
    );
  });
});

describe('when appliesTo is asked', () => {
  it('is after a write of an attribute or of the style', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = pointsIn(instance, 20, 100);
    const { drawnInFrame } = overridePoints(
      instance,
      (feature) => isSpecial(feature) || feature.style.pointColor === '#ff0000',
    );
    expect(drawnInFrame()).toEqual([ids[0]]);
    draw.features.update(ids[3], { properties: { kind: 'special' } });
    expect(drawnInFrame()).toEqual([ids[0], ids[3]].sort());
    draw.features.update(ids[5], { style: { pointColor: '#ff0000' } });
    expect(drawnInFrame()).toEqual([ids[0], ids[3], ids[5]].sort());
    draw.features.update(ids[3], { properties: { kind: 'plain' } });
    draw.features.update(ids[5], { style: { pointColor: '#00ff00' } });
    expect(drawnInFrame()).toEqual([ids[0]]);
  });

  it('makes no feature to cut the rows, at 1,000 as at 10,000 features', () => {
    for (const size of [1_000, 10_000]) {
      const instance = instanceOf();
      pointsIn(instance, size, 2);
      // It refuses every one, so that no row is drawn at once
      const { asked } = overridePoints(instance, (feature) => feature.getProperty('kind') === 0);
      const work = workDuring(countsOf(instance.draw.getStore()), () => settle(instance));
      expect(work.objectsCreated).toBe(0);
      expect(asked.mock.calls.length).toBeGreaterThanOrEqual(size);
      expect(rowsRendererOf(instance).stats.featuresMade).toBe(0);
    }
  });
});

describe('a sketch that changes the answer of appliesTo', () => {
  const CASES = [
    ['takes', 1, { kind: 'special' }, true],
    ['gives back', 0, { kind: 'plain' }, false],
  ] as const;
  for (const [what, at, properties, taken] of CASES) {
    it(`${what} the feature while it is shown, and no longer`, () => {
      const instance = instanceOf();
      const ids = pointsIn(instance, 20, 100);
      const { drawnInFrame } = overridePoints(instance, isSpecial);
      expect(drawnInFrame()).toEqual([ids[0]]);
      const before = atOnce(instance);
      const id = ids[at];
      instance.draw.sketches.add({
        id: 'patch',
        edit: { kind: 'update', featureId: id, patch: { properties } },
      });
      expect(drawnInFrame().includes(id)).toBe(taken);
      expect(atOnce(instance).includes(id)).toBe(taken);
      instance.draw.sketches.remove('patch');
      expect(drawnInFrame()).toEqual([ids[0]]);
      expect(atOnce(instance)).toEqual(before);
    });
  }

  it('leaves what draws a feature that is moved only', () => {
    const instance = instanceOf();
    const ids = pointsIn(instance, 20, 100);
    const { drawnInFrame } = overridePoints(instance, isSpecial);
    expect(drawnInFrame()).toEqual([ids[0]]);
    instance.draw.sketches.add({
      id: 'move',
      edit: {
        kind: 'transform',
        target: [ids[0], ids[1]],
        operation: { kind: 'translate', from: [0, 0], to: [0.001, 0.001] },
      },
    });
    expect(drawnInFrame()).toEqual([ids[0]]);
    expect(atOnce(instance)).toEqual([ids[0]]);
  });
});
