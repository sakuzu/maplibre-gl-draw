// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests that the range of the frame reaches the retained chunks of the datasets
 */

import type { ProjectionData } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toRow } from '../test-utils.js';
import { onceRangeOf } from '../view/viewport.js';
import { DisplayChunkSet } from './chunk-set.js';
import type { DisplayBatchTarget } from './dataset.js';
import { createDatasetManager } from './manager.js';

const BOUNDS = { minX: -10, minY: -10, maxX: 10, maxY: 10 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the range of the frame', () => {
  it('reaches the chunks of a dataset below the layers, and of one in the order of the layers', () => {
    const chunks = vi.spyOn(DisplayChunkSet.prototype, 'draw').mockImplementation(() => {});
    const manager = createDatasetManager({
      getViewportBounds: () => BOUNDS,
      getZoom: () => 10,
      onViewportChange: () => () => {},
      requestRepaint: () => {},
    });
    const rows = [toRow({ id: 'a', type: 'Point', coordinates: [0, 0] })];
    manager.add({ id: 'below', rows });
    manager.add({ id: 'entry', rows, order: 'layerOrder' });
    // A target with the renderers of the retained batches, so that the chunks are drawn
    const target = {
      beginFrame: () => {},
      processFeature: () => false,
      endFrame: () => {},
      getRetainedRenderers: () => ({}),
    } as unknown as DisplayBatchTarget;

    const range = onceRangeOf(BOUNDS, 0);
    manager.draw('belowLayers', target, {} as ProjectionData, 10, BOUNDS, range);
    expect(chunks).toHaveBeenCalledTimes(1);
    expect(chunks.mock.calls[0][0].range).toBe(range);

    manager.drawOne('entry', target, {} as ProjectionData, 10, BOUNDS, range);
    expect(chunks).toHaveBeenCalledTimes(2);
    expect(chunks.mock.calls[1][0].range).toBe(range);
  });
});
