// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames the datasets are drawn in by the tests, on a GL that only counts its calls. Its
 * programs are not made, so the rows are drawn by kind: with the renderers of the target
 */

import type { ProjectionData } from 'maplibre-gl';
import type { DatasetManager } from '../dataset/manager.js';
import type {
  DatasetFrame,
  DatasetOrder,
  DatasetPass,
  DisplayBatchTarget,
} from '../dataset/types.js';
import { createCountingGL } from '../test-utils.js';
import { GpuLedger } from '../view/gpu-ledger.js';
import { RowsRenderer } from '../view/renderers/rows/rows-renderer.js';
import { TerrainContext } from '../view/terrain/context.js';

const { gl } = createCountingGL();
const ledger = new GpuLedger();
const rows = new RowsRenderer(gl, ledger, new TerrainContext());

/** A frame drawn at a zoom, with the camera still */
export function datasetFrame(zoom = 10, more: Partial<DatasetFrame> = {}): DatasetFrame {
  return { gl, ledger, rows, zoom, settled: true, ...more };
}

/** A pass on a flat map (over the range of the manager, without bounds of its own) */
export function datasetPass(
  target: DisplayBatchTarget,
  more: Partial<DatasetPass> = {},
): DatasetPass {
  return {
    target,
    projectionData: {} as ProjectionData,
    bounds: undefined,
    surface: { kind: 'flat', draped: false },
    ...more,
  };
}

/** Draws a frame of one side of the datasets */
export function drawDatasets(
  manager: DatasetManager,
  order: DatasetOrder,
  target: DisplayBatchTarget,
  zoom = 10,
): void {
  manager.beginFrame(datasetFrame(zoom));
  manager.draw(order, datasetPass(target));
}
