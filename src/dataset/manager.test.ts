// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the manager of the datasets
 *
 * They verify the draw order (belowLayers / aboveLayers and the order of addition) and the
 * front-to-back relations of the hit testing.
 */

import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_FEATURE_STYLE_CONFIG } from '../shared/config/feature-style.js';
import { coordinatesOf } from '../shared/utils/coordinates.js';
import type { BoundingBox, Coordinate, Feature } from '../store/types.js';
import { datasetFrame, datasetPass, drawDatasets } from '../test-support/datasets.js';
import { toRow } from '../test-utils.js';
import { FeatureDrawer } from '../view/renderers/drawer.js';
import type { ImageRenderer } from '../view/renderers/image.js';
import type { RetainedLineBatch } from '../view/renderers/line/line-types.js';
import type { SDFLineRenderer } from '../view/renderers/line/sdf-line.js';
import type { RetainedPointBatch } from '../view/renderers/point/point-instance.js';
import type { PointShapeRenderer } from '../view/renderers/point/point-shape.js';
import type { RetainedPolygonBatch } from '../view/renderers/polygon/sdf-polygon.js';
import type { RetainedRendererSet } from '../view/renderers/retained.js';
import type { DisplayBatchTarget } from './dataset.js';
import { createDatasetManager, type DatasetManager } from './manager.js';
import type { TriangulationScheduler } from './triangulation.js';
import type { DatasetRow } from './types.js';

const WORLD: BoundingBox = { minX: -180, minY: -85, maxX: 180, maxY: 85 };

function createManager(): DatasetManager {
  return createDatasetManager({
    getViewportBounds: () => WORLD,
    getZoom: () => 10,
    onViewportChange: () => () => {},
    requestRepaint: () => {},
  });
}

/** A stub that records the feature ids in the order they were pushed onto the batch */
function createBatchTarget(): { target: DisplayBatchTarget; log: string[] } {
  const log: string[] = [];
  const target: DisplayBatchTarget = {
    beginFrame: (): void => {},
    processFeature: (feature: Feature): boolean => {
      log.push(feature.id);
      return false;
    },
    endFrame: (): void => {},
  };
  return { target, log };
}

function point(id: string, coord: [number, number] = [0, 0]): DatasetRow {
  return toRow({ id, type: 'Point', coordinates: coord });
}

/** A simple test that counts a matching coordinate as a hit */
const exactHit = (feature: Feature, coordinate: Coordinate): boolean => {
  const coord = coordinatesOf(feature) as Coordinate;
  return coord[0] === coordinate[0] && coord[1] === coordinate[1];
};

describe('the draw order of DatasetManager', () => {
  it('it draws each order separately', () => {
    const manager = createManager();
    manager.add({ id: 'below', rows: [point('b1')], order: 'belowLayers' });
    manager.add({ id: 'above', rows: [point('a1')], order: 'aboveLayers' });

    const belowTarget = createBatchTarget();
    drawDatasets(manager, 'belowLayers', belowTarget.target);
    const aboveTarget = createBatchTarget();
    drawDatasets(manager, 'aboveLayers', aboveTarget.target);

    expect(belowTarget.log).toEqual(['b1']);
    expect(aboveTarget.log).toEqual(['a1']);
  });

  it('the default of order is belowLayers', () => {
    const manager = createManager();
    const dataset = manager.add({ id: 'c1', rows: [point('a')] });

    expect(dataset.order).toBe('belowLayers');

    const above = createBatchTarget();
    drawDatasets(manager, 'aboveLayers', above.target);
    expect(above.log).toEqual([]);
  });

  it('datasets with the same order are drawn in the order they were added', () => {
    const manager = createManager();
    manager.add({ id: 'first', rows: [point('f')] });
    manager.add({ id: 'second', rows: [point('s')] });
    manager.add({ id: 'third', rows: [point('t')] });

    const { target, log } = createBatchTarget();
    drawDatasets(manager, 'belowLayers', target);

    expect(log).toEqual(['f', 's', 't']);
  });

  it('the painting of the drape goes on up to a dataset and through it, a hidden one too', () => {
    const manager = createManager();
    manager.add({ id: 'first', rows: [point('f')] });
    manager.add({ id: 'hidden', rows: [point('h')] }).setVisible(false);
    manager.add({ id: 'ordered', rows: [point('o')], order: 'layerOrder' });
    const { target, log } = createBatchTarget();
    const pass = datasetPass(target, {
      sections: {
        of: (id) => {
          const index = 2 * ['first', 'hidden', 'ordered'].indexOf(id);
          return { start: { index }, inside: [{ index: index + 1, before: 0 }] };
        },
        paintThrough: ({ index }) => {
          log.push(`drape ${index}`);
        },
      },
    });
    manager.beginFrame(datasetFrame());
    manager.draw('belowLayers', pass);
    manager.drawOne('ordered', pass);
    manager.drawOne('first', pass);
    expect(log).toEqual([
      'drape 0',
      'f',
      'drape 1',
      'drape 2',
      'drape 3',
      'drape 4',
      'o',
      'drape 5',
    ]);
  });

  it('the viewport is not looked up when there is no dataset', () => {
    const getViewportBounds = vi.fn(() => WORLD);
    const manager = createDatasetManager({
      getViewportBounds,
      getZoom: () => 10,
      onViewportChange: () => () => {},
      requestRepaint: () => {},
    });

    const { target } = createBatchTarget();
    drawDatasets(manager, 'belowLayers', target);

    expect(getViewportBounds).not.toHaveBeenCalled();
  });
});

describe('the hit testing of DatasetManager', () => {
  /** Looks from the front across the sides (aboveLayers → belowLayers) */
  function hitTest(manager: DatasetManager) {
    return (
      manager.hitTestSide('aboveLayers', [1, 1], 0.1, exactHit) ??
      manager.hitTestSide('belowLayers', [1, 1], 0.1, exactHit)
    );
  }

  it('a dataset that is not interactive blocks too (feature is null)', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a', [1, 1])] });

    const hit = hitTest(manager);
    expect(hit?.dataset.id).toBe('c1');
    expect(hit?.feature).toBeNull();
  });

  it('it returns the feature of an interactive dataset', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a', [1, 1])], interactive: true });

    expect(manager.hasAny()).toBe(true);
    const hit = hitTest(manager);
    expect(hit?.feature?.id).toBe('a');
    expect(hit?.dataset.id).toBe('c1');
  });

  it('aboveLayers takes precedence over belowLayers', () => {
    const manager = createManager();
    manager.add({
      id: 'above',
      rows: [point('a', [1, 1])],
      interactive: true,
      order: 'aboveLayers',
    });
    manager.add({ id: 'below', rows: [point('b', [1, 1])], interactive: true });

    expect(hitTest(manager)?.feature?.id).toBe('a');
  });

  it('within the same order, the one added later takes precedence', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('old', [1, 1])], interactive: true });
    manager.add({ id: 'c2', rows: [point('new', [1, 1])], interactive: true });

    expect(hitTest(manager)?.feature?.id).toBe('new');
  });

  it('within a dataset, the back of the draw order (the front) takes precedence', () => {
    const manager = createManager();
    manager.add({
      id: 'c1',
      rows: [point('back', [1, 1]), point('front', [1, 1])],
      interactive: true,
    });

    expect(hitTest(manager)?.feature?.id).toBe('front');
  });

  it('removing it stops it from being hit', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a', [1, 1])], interactive: true });

    manager.remove('c1');

    expect(manager.hasAny()).toBe(false);
    expect(hitTest(manager)).toBeNull();
  });

  it('a feature outside the tolerance is not a candidate', () => {
    const manager = createManager();
    const test = vi.fn(() => true);
    manager.add({ id: 'c1', rows: [point('far', [50, 50])], interactive: true });

    expect(manager.hitTestSide('belowLayers', [1, 1], 0.1, test)).toBeNull();
    // It is dropped by the spatial index, so the precise test is not called
    expect(test).not.toHaveBeenCalled();
  });

  it('it returns the feature carrying the color of the style rule', () => {
    const manager = createManager();
    manager.add({
      id: 'c1',
      rows: [point('a', [1, 1])],
      interactive: true,
      styleRule: { kind: 'single', color: '#ff0000' },
    });

    expect(hitTest(manager)?.feature?.style?.pointColor).toBe('#ff0000');
  });

  it('hasAny does not count hidden datasets', () => {
    const manager = createManager();
    const dataset = manager.add({ id: 'c1', rows: [point('a', [1, 1])] });

    expect(manager.hasAny()).toBe(true);
    dataset.setVisible(false);
    expect(manager.hasAny()).toBe(false);
  });
});

describe('the stacking order of DatasetManager (layerOrder)', () => {
  it('a layerOrder dataset is not drawn by the drawing of a side', () => {
    const manager = createManager();
    manager.add({ id: 'entry', rows: [point('e')], order: 'layerOrder' });
    manager.add({ id: 'below', rows: [point('b')] });
    manager.add({ id: 'above', rows: [point('a')], order: 'aboveLayers' });

    const below = createBatchTarget();
    drawDatasets(manager, 'belowLayers', below.target);
    const above = createBatchTarget();
    drawDatasets(manager, 'aboveLayers', above.target);

    expect(below.log).toEqual(['b']);
    expect(above.log).toEqual(['a']);
  });

  it('drawOne draws only the layerOrder datasets', () => {
    const manager = createManager();
    manager.add({ id: 'entry', rows: [point('e')], order: 'layerOrder' });
    manager.add({ id: 'below', rows: [point('b')] });

    const { target, log } = createBatchTarget();
    manager.beginFrame(datasetFrame());
    expect(manager.drawOne('entry', datasetPass(target))).toBe(true);
    expect(manager.drawOne('below', datasetPass(target))).toBe(false);
    expect(manager.drawOne('missing', datasetPass(target))).toBe(false);

    expect(log).toEqual(['e']);
  });

  it('hitTestEntry looks only at the layerOrder datasets', () => {
    const manager = createManager();
    manager.add({
      id: 'entry',
      rows: [point('e', [1, 1])],
      interactive: true,
      order: 'layerOrder',
    });
    manager.add({ id: 'below', rows: [point('b', [1, 1])], interactive: true });

    expect(manager.hitTestEntry('entry', [1, 1], 0.1, exactHit)?.feature?.id).toBe('e');
    expect(manager.hitTestEntry('below', [1, 1], 0.1, exactHit)).toBeNull();
    expect(manager.hitTestEntry('missing', [1, 1], 0.1, exactHit)).toBeNull();
  });

  it('the scan of a side does not include layerOrder', () => {
    const manager = createManager();
    manager.add({
      id: 'entry',
      rows: [point('e', [1, 1])],
      interactive: true,
      order: 'layerOrder',
    });

    expect(manager.hitTestSide('belowLayers', [1, 1], 0.1, exactHit)).toBeNull();
    expect(manager.hitTestSide('aboveLayers', [1, 1], 0.1, exactHit)).toBeNull();
  });

  it('move can put it on the order and take it off again', () => {
    const manager = createManager();
    const dataset = manager.add({ id: 'c1', rows: [point('a')] });

    expect(manager.move('c1', { order: 'layerOrder' })).toBe(true);
    expect(dataset.order).toBe('layerOrder');
    const inList = createBatchTarget();
    drawDatasets(manager, 'belowLayers', inList.target);
    expect(inList.log).toEqual([]);
    expect(manager.drawOne('c1', datasetPass(createBatchTarget().target))).toBe(true);

    manager.move('c1', { order: 'belowLayers' });
    expect(dataset.order).toBe('belowLayers');
    const back = createBatchTarget();
    drawDatasets(manager, 'belowLayers', back.target);
    expect(back.log).toEqual(['a']);
  });

  it('the order of the sides does not break with a dataset of the order mixed in', () => {
    const manager = createManager();
    manager.add({ id: 'b1', rows: [point('b1')] });
    manager.add({ id: 'e1', rows: [point('e1')], order: 'layerOrder' });
    manager.add({ id: 'b2', rows: [point('b2')] });
    manager.add({ id: 'a1', rows: [point('a1')], order: 'aboveLayers' });
    manager.add({ id: 'e2', rows: [point('e2')], order: 'layerOrder' });
    manager.add({ id: 'a2', rows: [point('a2')], order: 'aboveLayers' });

    const below = createBatchTarget();
    drawDatasets(manager, 'belowLayers', below.target);
    const above = createBatchTarget();
    drawDatasets(manager, 'aboveLayers', above.target);

    expect(below.log).toEqual(['b1', 'b2']);
    expect(above.log).toEqual(['a1', 'a2']);
    expect(manager.list().map((c) => c.id)).toEqual(['b1', 'b2', 'e1', 'e2', 'a1', 'a2']);
  });
});

describe('the lifecycle of DatasetManager', () => {
  it('the displayed range is subscribed to only while a dataset has a provider', () => {
    let subscribed = 0;
    const manager = createDatasetManager({
      getViewportBounds: () => WORLD,
      getZoom: () => 10,
      onViewportChange: () => {
        subscribed++;
        return () => {
          subscribed--;
        };
      },
      requestRepaint: () => {},
    });

    manager.add({ id: 'static', rows: [point('a')] });
    expect(subscribed).toBe(0);

    manager.add({ id: 'dynamic', provider: async () => [] });
    expect(subscribed).toBe(1);

    manager.remove('dynamic');
    expect(subscribed).toBe(0);
  });

  it('destroy disposes every dataset', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a')] });
    manager.add({ id: 'c2', rows: [point('b')], interactive: true });

    manager.destroy();

    expect(manager.list()).toEqual([]);
    expect(manager.hasAny()).toBe(false);
    const { target, log } = createBatchTarget();
    drawDatasets(manager, 'belowLayers', target);
    expect(log).toEqual([]);
  });

  it('list returns the display order (from the back to the front)', () => {
    const manager = createManager();
    manager.add({ id: 'a', rows: [] });
    manager.add({ id: 'b', rows: [] });

    expect(manager.list().map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('list returns the belowLayers group and then the aboveLayers group', () => {
    const manager = createManager();
    manager.add({ id: 'above1', rows: [], order: 'aboveLayers' });
    manager.add({ id: 'below1', rows: [] });
    manager.add({ id: 'above2', rows: [], order: 'aboveLayers' });
    manager.add({ id: 'below2', rows: [] });

    // Regardless of the order of addition, they go from the back (the head of below) to the
    // front (the tail of above)
    expect(manager.list().map((c) => c.id)).toEqual(['below1', 'below2', 'above1', 'above2']);
  });

  it('a dataset removed from list drops out', () => {
    const manager = createManager();
    manager.add({ id: 'a', rows: [] });
    manager.add({ id: 'b', rows: [] });
    manager.add({ id: 'c', rows: [] });

    manager.remove('b');

    expect(manager.list().map((x) => x.id)).toEqual(['a', 'c']);
  });
});

describe('the reordering of DatasetManager', () => {
  /** Takes the draw order of the belowLayers side and of the aboveLayers side */
  function drawnIds(manager: DatasetManager): { below: string[]; above: string[] } {
    const below = createBatchTarget();
    drawDatasets(manager, 'belowLayers', below.target);
    const above = createBatchTarget();
    drawDatasets(manager, 'aboveLayers', above.target);
    return { below: below.log, above: above.log };
  }

  it('an id that does not exist returns false', () => {
    const manager = createManager();

    expect(manager.move('missing', { order: 'aboveLayers' })).toBe(false);
  });

  it('order changes the side and the order property follows it', () => {
    const manager = createManager();
    const dataset = manager.add({ id: 'c1', rows: [point('a')] });

    expect(dataset.order).toBe('belowLayers');
    expect(manager.move('c1', { order: 'aboveLayers' })).toBe(true);

    expect(dataset.order).toBe('aboveLayers');
    expect(drawnIds(manager)).toEqual({ below: [], above: ['a'] });
  });

  it('it can go to the other side and back again', () => {
    const manager = createManager();
    const dataset = manager.add({ id: 'c1', rows: [point('a')] });

    manager.move('c1', { order: 'aboveLayers' });
    manager.move('c1', { order: 'belowLayers' });

    expect(dataset.order).toBe('belowLayers');
    expect(drawnIds(manager)).toEqual({ below: ['a'], above: [] });
  });

  it('giving only the side puts it at the front of the destination', () => {
    const manager = createManager();
    manager.add({ id: 'a1', rows: [point('a1')], order: 'aboveLayers' });
    manager.add({ id: 'a2', rows: [point('a2')], order: 'aboveLayers' });
    manager.add({ id: 'b1', rows: [point('b1')] });

    manager.move('b1', { order: 'aboveLayers' });

    expect(drawnIds(manager).above).toEqual(['a1', 'a2', 'b1']);
  });

  it('index changes the position within the same side (0 is the backmost)', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a')] });
    manager.add({ id: 'c2', rows: [point('b')] });
    manager.add({ id: 'c3', rows: [point('c')] });

    manager.move('c3', { index: 0 });

    expect(drawnIds(manager).below).toEqual(['c', 'a', 'b']);
    expect(manager.list().map((x) => x.id)).toEqual(['c3', 'c1', 'c2']);
  });

  it('omitting index keeps the position within the same side', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a')] });
    manager.add({ id: 'c2', rows: [point('b')] });
    manager.add({ id: 'c3', rows: [point('c')] });

    manager.move('c2', {});
    manager.move('c2', { order: 'belowLayers' });

    expect(drawnIds(manager).below).toEqual(['a', 'b', 'c']);
  });

  it('an out-of-range index is clamped', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a')] });
    manager.add({ id: 'c2', rows: [point('b')] });
    manager.add({ id: 'c3', rows: [point('c')] });

    manager.move('c1', { index: 99 });
    expect(drawnIds(manager).below).toEqual(['b', 'c', 'a']);

    manager.move('c1', { index: -5 });
    expect(drawnIds(manager).below).toEqual(['a', 'b', 'c']);
  });

  it('the side and index can be given together', () => {
    const manager = createManager();
    manager.add({ id: 'a1', rows: [point('a1')], order: 'aboveLayers' });
    manager.add({ id: 'a2', rows: [point('a2')], order: 'aboveLayers' });
    manager.add({ id: 'b1', rows: [point('b1')] });

    manager.move('b1', { order: 'aboveLayers', index: 1 });

    expect(drawnIds(manager)).toEqual({ below: [], above: ['a1', 'b1', 'a2'] });
    expect(manager.list().map((x) => x.id)).toEqual(['a1', 'b1', 'a2']);
  });

  it('the precedence of the hit testing follows the reordering', () => {
    const manager = createManager();
    manager.add({ id: 'c1', rows: [point('a', [1, 1])], interactive: true });
    manager.add({ id: 'c2', rows: [point('b', [1, 1])], interactive: true });
    const topmost = () =>
      manager.hitTestSide('aboveLayers', [1, 1], 0.1, exactHit) ??
      manager.hitTestSide('belowLayers', [1, 1], 0.1, exactHit);

    expect(topmost()?.feature?.id).toBe('b');

    // Bringing it to the front within the same side makes it win
    manager.move('c1', { index: 1 });
    expect(topmost()?.feature?.id).toBe('a');

    // Raising the side makes it win regardless of the order within a side
    manager.move('c2', { order: 'aboveLayers' });
    expect(topmost()?.feature?.id).toBe('b');

    // Lowering it again brings the precedence back
    manager.move('c2', { order: 'belowLayers', index: 0 });
    expect(topmost()?.feature?.id).toBe('a');
  });

  it('the visibility is not affected by the reordering', () => {
    const manager = createManager();
    const dataset = manager.add({
      id: 'c1',
      rows: [point('a', [1, 1])],
      interactive: true,
    });
    dataset.setVisible(false);

    manager.move('c1', { order: 'aboveLayers' });

    expect(dataset.visible).toBe(false);
    expect(drawnIds(manager)).toEqual({ below: [], above: [] });
    expect(manager.hitTestSide('aboveLayers', [1, 1], 0.1, exactHit)).toBeNull();

    dataset.setVisible(true);
    expect(drawnIds(manager).above).toEqual(['a']);
  });

  it('the features held and interactive do not change', () => {
    const manager = createManager();
    const dataset = manager.add({ id: 'c1', rows: [point('a')], interactive: true });
    const before = dataset.getFeatures();

    manager.move('c1', { order: 'aboveLayers', index: 0 });

    expect(dataset.getFeatures()).toBe(before);
    expect(dataset.interactive).toBe(true);
    expect(manager.hasAny()).toBe(true);
  });

  it('the reordering requests a repaint', () => {
    const requestRepaint = vi.fn();
    const manager = createDatasetManager({
      getViewportBounds: () => WORLD,
      getZoom: () => 10,
      onViewportChange: () => () => {},
      requestRepaint,
    });
    manager.add({ id: 'c1', rows: [point('a')] });
    requestRepaint.mockClear();

    manager.move('c1', { order: 'aboveLayers' });

    expect(requestRepaint).toHaveBeenCalled();
  });

  it('the subscription of a provider does not change with the reordering', () => {
    let subscribed = 0;
    const manager = createDatasetManager({
      getViewportBounds: () => WORLD,
      getZoom: () => 10,
      onViewportChange: () => {
        subscribed++;
        return () => {
          subscribed--;
        };
      },
      requestRepaint: () => {},
    });
    manager.add({ id: 'dynamic', provider: async () => [] });

    manager.move('dynamic', { order: 'aboveLayers' });

    expect(subscribed).toBe(1);
  });
});

describe('a destroyed DatasetManager', () => {
  it('refuses to add a dataset, which nothing would release', () => {
    const manager = createManager();
    manager.destroy();
    expect(() => manager.add({ id: 'late', rows: [point('a')] })).toThrow(/destroyed/);
    expect(manager.list()).toHaveLength(0);
  });
});

describe('the add and remove notifications of DatasetManager', () => {
  function createNotifyingManager() {
    const log: string[] = [];
    const manager = createDatasetManager({
      getViewportBounds: () => WORLD,
      getZoom: () => 10,
      onViewportChange: () => () => {},
      requestRepaint: () => {},
      onDatasetAdd: (id) => {
        // The dataset is already listed when the notification arrives
        log.push(`add ${id} ${manager.get(id) === undefined ? 'missing' : 'listed'}`);
      },
      onDatasetRemove: (id) => {
        // ... and no longer listed when the removal arrives
        log.push(`remove ${id} ${manager.get(id) === undefined ? 'gone' : 'listed'}`);
      },
    });
    return { manager, log };
  }

  it('notifies an addition once the dataset is listed', () => {
    const { manager, log } = createNotifyingManager();
    manager.add({ id: 'a', rows: [point('p')] });
    manager.add({ id: 'b', provider: async () => [] });

    expect(log).toEqual(['add a listed', 'add b listed']);
  });

  it('notifies a removal by the manager and by the dataset itself, once each', () => {
    const { manager, log } = createNotifyingManager();
    const a = manager.add({ id: 'a', rows: [] });
    manager.add({ id: 'b', rows: [] });
    log.length = 0;

    manager.remove('b');
    a.remove();
    a.remove();
    manager.remove('b');
    manager.remove('missing');

    expect(log).toEqual(['remove b gone', 'remove a gone']);
  });

  it('notifies neither a refused addition, a move nor a destroy', () => {
    const { manager, log } = createNotifyingManager();
    manager.add({ id: 'a', rows: [] });
    log.length = 0;

    expect(() => manager.add({ id: 'a', rows: [] })).toThrow();
    manager.move('a', { order: 'aboveLayers' });
    manager.destroy();

    expect(log).toEqual([]);
  });

  it('notifies a dataset rebuilt under the same id as a removal and then an addition', () => {
    const { manager, log } = createNotifyingManager();
    const first = manager.add({ id: 'a', rows: [] });
    manager.remove('a');
    const second = manager.add({ id: 'a', rows: [] });

    expect(second).not.toBe(first);
    expect(log).toEqual(['add a listed', 'remove a gone', 'add a listed']);
  });
});

describe('the reorder notification of DatasetManager', () => {
  function createReorderingManager() {
    const orders: string[][] = [];
    const manager = createDatasetManager({
      getViewportBounds: () => WORLD,
      getZoom: () => 10,
      onViewportChange: () => () => {},
      requestRepaint: () => {},
      onDatasetsReorder: (order) => {
        // The list already reflects the move when the notification arrives
        expect(manager.list().map((c) => c.id)).toEqual(order);
        orders.push(order);
      },
    });
    manager.add({ id: 'a', rows: [] });
    manager.add({ id: 'b', rows: [] });
    manager.add({ id: 'c', rows: [] });
    return { manager, orders };
  }

  it('notifies a move within the side with the new order', () => {
    const { manager, orders } = createReorderingManager();

    manager.move('c', { index: 0 });
    manager.move('c', { index: 99 });

    expect(orders).toEqual([
      ['c', 'a', 'b'],
      ['a', 'b', 'c'],
    ]);
  });

  it('notifies a change of side even when the list keeps its sequence', () => {
    const { manager, orders } = createReorderingManager();

    // c is already the last, so the list reads the same, but it now draws above the Store
    manager.move('c', { order: 'aboveLayers' });

    expect(manager.get('c')?.order).toBe('aboveLayers');
    expect(orders).toEqual([['a', 'b', 'c']]);
  });

  it('notifies nothing for a move that leaves everything where it was', () => {
    const { manager, orders } = createReorderingManager();

    manager.move('b', {});
    manager.move('b', { index: 1 });
    manager.move('c', { index: 5 });
    manager.move('a', { order: 'belowLayers', index: 0 });
    manager.move('missing', { index: 0 });

    expect(orders).toEqual([]);
  });

  it('notifies neither an addition nor a removal', () => {
    const { manager, orders } = createReorderingManager();

    manager.add({ id: 'd', rows: [] });
    manager.remove('a');

    expect(orders).toEqual([]);
  });
});

describe('the pending work of DatasetManager', () => {
  /** Renderers without GPU resources (every build succeeds) */
  function createRenderers(): RetainedRendererSet {
    return {
      polygon: {
        buildRetained: () => ({}) as RetainedPolygonBatch,
        drawRetained: (): void => {},
        disposeRetained: (): void => {},
      },
      line: {
        buildRetainedBatch: () => ({}) as RetainedLineBatch,
        drawRetainedBatch: (): void => {},
        disposeRetainedBatch: (): void => {},
      },
      point: {
        buildRetained: () => ({}) as RetainedPointBatch,
        drawRetained: (): void => {},
        disposeRetained: (): void => {},
      },
      styles: new FeatureDrawer({
        gl: {
          createBuffer: (): object => ({}),
          createVertexArray: (): object => ({}),
          bindBuffer: (): void => {},
          bindVertexArray: (): void => {},
          enableVertexAttribArray: (): void => {},
          vertexAttribPointer: (): void => {},
        } as unknown as WebGL2RenderingContext,
        map: {} as never,
        sdfLineRenderer: {} as SDFLineRenderer,
        pointShapeRenderer: {} as PointShapeRenderer,
        imageRenderer: {} as ImageRenderer,
        featureStyle: DEFAULT_FEATURE_STYLE_CONFIG,
      }),
      viewport: (): [number, number] => [1920, 1080],
    };
  }

  /** Points spread so that they fall into several chunks */
  const SPREAD = Array.from({ length: 400 }, (_, i) => point(`p${i}`, [i * 0.1, (i % 20) * 0.1]));

  /** Draws one frame into retained renderers */
  function drawFrame(manager: DatasetManager, renderers: RetainedRendererSet): void {
    const target: DisplayBatchTarget = {
      ...createBatchTarget().target,
      getRetainedRenderers: () => renderers,
    };
    drawDatasets(manager, 'belowLayers', target);
  }

  function managerWith(options: Partial<Parameters<typeof createDatasetManager>[0]> = {}) {
    return createDatasetManager({
      getViewportBounds: () => WORLD,
      getZoom: () => 10,
      onViewportChange: () => () => {},
      requestRepaint: () => {},
      ...options,
    });
  }

  it('the chunks a frame left unbuilt are pending, until a frame builds them', () => {
    // Every look at the clock is past the budget: one chunk per frame
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100));
    try {
      const manager = managerWith();
      const renderers = createRenderers();
      manager.add({ id: 'c1', rows: SPREAD });

      drawFrame(manager, renderers);
      expect(manager.hasPendingWork()).toBe(true);
      for (let frame = 0; frame < 20 && manager.hasPendingWork(); frame++) {
        drawFrame(manager, renderers);
      }
      expect(manager.hasPendingWork()).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('a dataset that is not drawn has no pending work', () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100));
    try {
      const manager = managerWith();
      const renderers = createRenderers();
      const dataset = manager.add({ id: 'c1', rows: SPREAD });
      drawFrame(manager, renderers);
      expect(manager.hasPendingWork()).toBe(true);

      dataset.setVisible(false);
      expect(manager.hasPendingWork()).toBe(false);

      // A frame that does not draw it (another side) leaves nothing of it pending either
      dataset.setVisible(true);
      manager.move('c1', { order: 'aboveLayers' });
      manager.beginFrame(datasetFrame(10));
      expect(manager.hasPendingWork()).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('without time slicing a frame builds every chunk in view', () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100));
    try {
      const manager = managerWith({ timeSlicing: false });
      manager.add({ id: 'c1', rows: SPREAD });
      drawFrame(manager, createRenderers());
      expect(manager.hasPendingWork()).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('a huge polygon being triangulated is pending', () => {
    const scheduler = { pendingCount: 1 } as TriangulationScheduler;
    const manager = managerWith({ triangulationScheduler: scheduler });
    expect(manager.hasPendingWork()).toBe(true);
  });

  it('a provider call waiting for its debounce or its response is pending', async () => {
    vi.useFakeTimers();
    try {
      let resolve: (features: DatasetRow[]) => void = () => {};
      const manager = managerWith({ providerDebounceMs: 50 });
      manager.add({
        id: 'c1',
        provider: () =>
          new Promise((done) => {
            resolve = done;
          }),
      });
      expect(manager.hasPendingWork()).toBe(true);

      vi.advanceTimersByTime(50);
      // The response has not arrived
      expect(manager.hasPendingWork()).toBe(true);

      resolve([point('a')]);
      await vi.runAllTimersAsync();
      expect(manager.hasPendingWork()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
