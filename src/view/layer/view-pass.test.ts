// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for what a pass over the layers hands to their drawing of the frame it belongs to
 */

import type { ProjectionData } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import type { DatasetManager } from '../../dataset/manager.js';
import type { DatasetPass } from '../../dataset/types.js';
import type { FrameDrawContext } from '../../extension/index.js';
import type { DocumentAccess } from '../../store/document-access.js';
import { createFeatureCompanionRegistry } from '../feature-companion.js';
import { frameRangeOf, type ViewPassFields } from '../viewport.js';
import { renderLayers } from './render.js';
import type { Renderers } from './renderers.js';
import type { TableLayerFrame } from './table-draw-types.js';
import type { TableLayerRenderer } from './table-retained.js';

const BOUNDS = { minX: -190, minY: -10, maxX: -170, maxY: 10 };

/** What the layer drawn from its rows and the datasets are given in one pass */
function drawnWith(pass?: ViewPassFields) {
  const frames: TableLayerFrame[] = [];
  const datasets: unknown[][] = [];
  renderLayers(
    {
      batchManager: { getRetainedRenderers: () => ({}) },
      tentativeRenderer: { drawGeometry: () => {} },
    } as unknown as Renderers,
    {
      getLayerOrder: () => ['layer', 'dataset'],
      getLayer: (id: string) => (id === 'layer' ? { id, opacity: 1 } : undefined),
      getTentative: () => null,
    } as unknown as DocumentAccess,
    [],
    new Set<string>(),
    {} as unknown as ProjectionData,
    14,
    new Map(),
    {} as unknown as FrameDrawContext,
    createFeatureCompanionRegistry(),
    [],
    {
      draw: (order: string, given: DatasetPass) =>
        datasets.push([order, given.bounds, given.range]),
      drawOne: (id: string, given: DatasetPass) => datasets.push([id, given.bounds, given.range]),
    } as unknown as DatasetManager,
    undefined,
    undefined,
    undefined,
    { bounds: BOUNDS },
    {
      drawLayer: (_id: string, _layer: unknown, frame: TableLayerFrame) => frames.push(frame),
    } as unknown as TableLayerRenderer,
    pass,
  );
  return { frame: frames[0], datasets };
}

describe('the range of the frame in a pass', () => {
  it('reaches the layers drawn from their rows, with the shift of the copy, and the datasets', () => {
    const range = frameRangeOf({ west: 170, east: 190, south: -10, north: 10 }, 180, 0, BOUNDS);
    const { frame, datasets } = drawnWith({ range, shift: 360 });
    expect(frame.range).toBe(range);
    expect(frame.shift).toBe(360);
    // The view of the copy is given as before
    expect(frame.bounds).toEqual([-190, -10, -170, 10]);
    expect(datasets).toEqual([
      ['belowLayers', BOUNDS, range],
      ['dataset', BOUNDS, range],
      ['aboveLayers', BOUNDS, range],
    ]);
  });

  it('is left out when the pass has none', () => {
    const { frame, datasets } = drawnWith();
    expect(frame).not.toHaveProperty('range');
    expect(frame).not.toHaveProperty('shift');
    expect(datasets.map((given) => given[2])).toEqual([undefined, undefined, undefined]);
  });
});
