// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of a sketch added again with its ID, its operation alone changed, as a move that goes
 * on adds it once per frame: on an instance, with a target of a set of features (the set the
 * selection gives) and of `{ layerIds }`
 *
 * What the sketches and the shapes as they are drawn read of the document (the IDs of rows, the
 * types of rows, the features) and the sets of features they make, over 100 adds, are the same
 * for 1,000 and 10,000 features: none of it grows with the features of the target. The rows the
 * drawing writes again are not counted here. A target of `{ layerIds }` reads the rows of the
 * layers once, when it is first added, with no array of IDs.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IdSet, SketchEdit } from '../../index.js';
import { createCountedInstance, gridPoints, testTimeout } from '../../test-utils.js';

/** What was read and made */
interface Work {
  ids: number;
  rows: number;
  features: number;
  sets: number;
}

/** The work of 100 adds of a sketch of a target, on a layer of `size` points */
function workOfAdds(size: number, target: 'a set' | 'layers'): { first: Work; again: Work } {
  const instance = createCountedInstance();
  const { draw, storeWork } = instance;
  try {
    draw.features.createMany(gridPoints(size));
    const layerId = draw.layers.list()[0].id;
    instance.map.render();
    draw.selection.set('layer', [layerId]);
    // The set the selection of the layer gives: the rows of the layer
    let ids: IdSet | null = null;
    if (target === 'a set') {
      draw.selection.set(
        'feature',
        draw.features.list().map((feature) => feature.id),
      );
      ids = draw.selection.get().ids;
    }
    const store = instance.engine.context.store;
    const edit = (x: number): SketchEdit => ({
      kind: 'transform',
      target: ids ?? { layerIds: [layerId] },
      operation: { kind: 'translate', from: [0, 0], to: [x, 0] },
    });
    const measure = (fn: () => void): Work => {
      const sets = ['featureSetOfRows', 'featureSetOf', 'shownFeatureSetOf'].map((name) =>
        vi.spyOn(store as unknown as Record<string, () => unknown>, name),
      );
      const features = [
        'getFeature',
        'listFeatures',
        'listFeaturesInOrder',
        'iterateFeatures',
        'featuresMatchingSample',
      ].map((name) => vi.spyOn(store as unknown as Record<string, () => unknown>, name));
      const count = (name: string) => storeWork.calls.get(name) ?? 0;
      const before = { ids: count('getRowId'), rows: count('getRowType') };
      fn();
      const calls = (list: { mock: { calls: unknown[] } }[]) =>
        list.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      const work = {
        ids: count('getRowId') - before.ids,
        rows: count('getRowType') - before.rows,
        features: calls(features),
        sets: calls(sets),
      };
      vi.restoreAllMocks();
      return work;
    };
    const first = measure(() => draw.sketches.add({ id: 's', edit: edit(0) }));
    const again = measure(() => {
      for (let i = 1; i <= 100; i++) draw.sketches.add({ id: 's', edit: edit(i / 1000) });
    });
    return { first, again };
  } finally {
    instance.draw.destroy();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a sketch added again with its operation alone changed', () => {
  for (const target of ['a set', 'layers'] as const) {
    it(`does work that does not grow with the features of ${target}`, {
      timeout: testTimeout(60_000),
    }, () => {
      const small = workOfAdds(1_000, target);
      const large = workOfAdds(10_000, target);
      expect(large.again).toEqual(small.again);
      expect(large.again).toEqual({ ids: 0, rows: 0, features: 0, sets: 0 });
      // The rows of the layers are read once, into one set, with no ID read
      expect(large.first).toEqual({
        ids: 0,
        rows: 0,
        features: 0,
        sets: target === 'layers' ? 1 : 0,
      });
    });
  }
});
