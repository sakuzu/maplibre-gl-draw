// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests that the range of the frame reaches the drawing of the rows of the datasets
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { datasetFrame, datasetPass } from '../test-support/datasets.js';
import { toRow } from '../test-utils.js';
import { onceRangeOf } from '../view/viewport.js';
import type { DisplayBatchTarget } from './dataset.js';
import { createDatasetManager } from './manager.js';
import { DatasetRowsDrawing } from './rows-drawing.js';

const BOUNDS = { minX: -10, minY: -10, maxX: 10, maxY: 10 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the range of the frame', () => {
  it('reaches the rows of a dataset below the layers, and of one in the order of the layers', () => {
    const draw = vi.spyOn(DatasetRowsDrawing.prototype, 'draw').mockImplementation(() => {});
    const manager = createDatasetManager({
      getViewportBounds: () => BOUNDS,
      getZoom: () => 10,
      onViewportChange: () => () => {},
      requestRepaint: () => {},
    });
    const rows = [toRow({ id: 'a', type: 'Point', coordinates: [0, 0] })];
    manager.add({ id: 'below', rows });
    manager.add({ id: 'entry', rows, order: 'layerOrder' });
    // A target with the renderers of the retained batches, so that the rows are drawn from the GPU
    const target = {
      beginFrame: () => {},
      processFeature: () => false,
      endFrame: () => {},
      getRetainedRenderers: () => ({}),
    } as unknown as DisplayBatchTarget;

    const range = onceRangeOf(BOUNDS, 0);
    const pass = datasetPass(target, { bounds: BOUNDS, range });
    manager.beginFrame(datasetFrame());
    manager.draw('belowLayers', pass);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw.mock.calls[0][0].range).toBe(range);

    manager.drawOne('entry', pass);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(draw.mock.calls[1][0].range).toBe(range);
  });
});
