// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the range a frame is built with, and for what each pass of the frame hands on of it and
 * of the camera of the stored copy
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { LngLatBounds } from 'maplibre-gl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RBushSpatialIndex } from '../../store/spatial/spatial-index.js';
import { TerrainContext } from '../terrain/context.js';
import { type ViewPassFields, ViewportFilter } from '../viewport.js';
import { type FrameRenderDeps, renderSegment } from './frame-render.js';
import { buildFrameState, type FrameBuildInput, type FrameState } from './frame-state.js';

/** The last argument of each call of the mocked renderLayers */
const passes: Array<ViewPassFields | undefined> = [];

vi.mock('./render.js', () => ({
  renderLayers: (...args: unknown[]) => passes.push(args[16] as ViewPassFields | undefined),
}));

/** The longitude of a camera near the antimeridian, which Float32 cannot hold */
const CENTER = 179.9876543;
/** The view, which expanded by the factor 2 is 169.9 to 190.1 */
const VIEW = new LngLatBounds([174.95, -5], [185.05, 5]);

const GL = {
  enable: () => {},
  disable: () => {},
  isEnabled: () => false,
  depthMask: () => {},
  depthFunc: () => {},
  polygonOffset: () => {},
  activeTexture: () => {},
  bindTexture: () => {},
  blendFuncSeparate: () => {},
} as unknown as WebGL2RenderingContext;

const RENDERERS = {
  shaderInitializer: {
    incrementSdfLineFrame: () => {},
    ensureShaders: () => {},
    setProjectionData: () => {},
    applyOffsetUniforms: () => {},
  },
  boxSelectionRenderer: { ensureShader: () => {}, setOffsetUniforms: () => {} },
  selectionUIRenderer: { extensions: {} },
  batchManager: { getRetainedRenderers: () => undefined },
};

/** A frame of a map across the antimeridian, narrowed down to the view or not */
function frameOf(options: { transition?: number; narrowed?: boolean } = {}): {
  frame: FrameState;
  filter: ViewportFilter;
} {
  const map = {
    getCenter: () => ({ lng: CENTER, lat: 0 }),
    getBounds: () => VIEW,
    getBearing: () => 0,
  } as unknown as MapLibreMap;
  const filter = new ViewportFilter({ map, spatialIndex: new RBushSpatialIndex() });
  // Without `getCopies` and `getRange` the drawing is not narrowed down to the view
  const viewportFilter =
    options.narrowed === false ? { getVisibleIds: () => new Set<string>() } : filter;
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const frame = buildFrameState({
    gl: GL,
    renderers: { ...RENDERERS, viewportFilter },
    map,
    store: {
      getSelection: () => ({ type: 'none' }),
      getLayerOrder: () => ['layer'],
    },
    terrainContext: new TerrainContext(),
    displayList: { inOrder: () => [] },
    drape: {
      planFrame: () => false,
      buildDraws: () => ({
        ready: false,
        tileDraws: [],
        pendingQuads: [],
        cuts: [],
        fallbackQuads: [],
      }),
      tileStore: { entryStarts: new Map(), breaks: [] },
    },
    renderOptions: {
      shaderData: {},
      defaultProjectionData: {
        mainMatrix: identity,
        fallbackMatrix: identity,
        projectionTransition: options.transition ?? 0,
      },
    },
    zoom: 5,
    rawZoom: 5,
    dpr: 1,
    contentDpr: 1,
    terrainState: { active: false },
    drawn: { frameBoxes: () => ({}) },
    overlayRenderers: [],
    segments: [{ from: 0, to: 1 }],
  } as unknown as FrameBuildInput);
  return { frame, filter };
}

/** Draws the one slot of a frame, and gives what each pass was given */
function passesOf(frame: FrameState): Array<ViewPassFields | undefined> {
  renderSegment(
    {
      gl: GL,
      renderers: RENDERERS,
      store: {},
      terrainContext: new TerrainContext(),
      drape: {},
    } as unknown as FrameRenderDeps,
    frame,
    0,
  );
  return passes.slice();
}

beforeEach(() => {
  passes.length = 0;
});

describe('the range a frame is built with', () => {
  it('is what the filter of the view tells, about the center the projection has', () => {
    const { frame, filter } = frameOf();
    expect(Math.fround(CENTER)).not.toBe(CENTER);
    expect(frame.range).toMatchObject({ ...filter.getRange(), mode: 'copies' });
    expect(frame.range?.center).toBe(Math.fround(CENTER));
    expect(frame.range?.center).toBe(frame.baseCopy.offsetUniforms.centerLngLat[0]);
  });

  it('has the box the filter culls with on the globe', () => {
    const { frame, filter } = frameOf({ transition: 1 });
    expect(frame.range?.mode).toBe('once');
    expect(frame.range?.box).toEqual(filter.getBounds());
    // (not the box of the whole world)
    expect(frame.range?.box.maxY).toBeLessThan(90);
  });

  it('is the whole world when the drawing is not narrowed down to the view', () => {
    const { frame } = frameOf({ narrowed: false });
    expect(frame.range).toMatchObject({ west: -180, east: 180, south: -90, north: 90 });
    expect(frame.range?.mode).toBe('once');
    expect(frame.copies).toEqual([frame.baseCopy]);
  });
});

describe('the passes of a frame', () => {
  it('are given the one range of the frame, each with the shift of its copy', () => {
    const { frame } = frameOf();
    const given = passesOf(frame);
    expect(given.map((pass) => pass?.shift)).toEqual([0, 360]);
    expect(frame.range).toBeDefined();
    for (const pass of given) expect(pass?.range).toBe(frame.range);
  });

  it('are given the camera of the stored copy, whichever copy each draws', () => {
    const { frame } = frameOf();
    const { projectionData, offsetUniforms, terrainState } = frame.baseCopy;
    expect(frame.copies).toHaveLength(2);
    expect(frame.copies[1].offsetUniforms).not.toEqual(offsetUniforms);
    const given = passesOf(frame);
    expect(given).toHaveLength(2);
    for (const pass of given) {
      expect(pass?.baseCamera?.projectionData).toBe(projectionData);
      expect(pass?.baseCamera?.offsetUniforms).toBe(offsetUniforms);
      expect(pass?.baseCamera?.terrainState).toBe(terrainState);
    }
  });

  it('are given nothing when the frame has no range', () => {
    const { frame } = frameOf();
    expect(passesOf({ ...frame, range: undefined })).toEqual([undefined, undefined]);
  });
});
