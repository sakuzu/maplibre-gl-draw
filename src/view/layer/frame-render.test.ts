// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TerrainContext } from '../terrain/context.js';
import type { QuadDrapeFrame } from '../terrain/drape/quad.js';
import type { TerrainRenderState } from '../terrain/state.js';
import type { ViewPassFields } from '../viewport.js';
import { newDrapeCursor } from './drape-sections.js';
import { drapeRangeOf, type FrameRenderDeps, renderSegment } from './frame-render.js';
import type { FrameState } from './frame-state.js';

/** The GL state the layer rendering starts in, recorded by the mocked renderLayers */
const atLayers: GlState[] = [];

/** What the layers were given to go on with the painting of the drape, if anything */
const given: Array<ViewPassFields | undefined> = [];
/** What the mocked renderLayers does */
let layers: (pass: ViewPassFields | undefined) => void = () => {};

vi.mock('./render.js', () => ({
  renderLayers: (...args: unknown[]) => {
    const pass = args[16] as ViewPassFields | undefined;
    given.push(pass);
    layers(pass);
    atLayers.push({ ...(args[0] as { gl: RecordingGl }).gl.state });
  },
}));

const DEPTH_TEST = 2929;
const POLYGON_OFFSET_FILL = 32823;
const LESS = 513;
const LEQUAL = 515;

interface GlState {
  depthTest: boolean;
  depthMask: boolean;
  depthFunc: number;
  polygonOffsetFill: boolean;
  polygonOffset: [number, number];
}

type RecordingGl = WebGL2RenderingContext & { state: GlState };

/** A GL that keeps the state the layer switches (maplibre hands over LEQUAL and writes on) */
function createGl(): RecordingGl {
  const state: GlState = {
    depthTest: true,
    depthMask: true,
    depthFunc: LEQUAL,
    polygonOffsetFill: false,
    polygonOffset: [0, 0],
  };
  const flag = (cap: number, on: boolean) => {
    if (cap === DEPTH_TEST) state.depthTest = on;
    if (cap === POLYGON_OFFSET_FILL) state.polygonOffsetFill = on;
  };
  return {
    state,
    DEPTH_TEST,
    POLYGON_OFFSET_FILL,
    LESS,
    LEQUAL,
    TEXTURE0: 33984,
    TEXTURE_2D: 3553,
    BLEND: 3042,
    enable: (cap: number) => flag(cap, true),
    disable: (cap: number) => flag(cap, false),
    isEnabled: (cap: number) => (cap === DEPTH_TEST ? state.depthTest : false),
    depthMask: (on: boolean) => {
      state.depthMask = on;
    },
    depthFunc: (func: number) => {
      state.depthFunc = func;
    },
    polygonOffset: (factor: number, units: number) => {
      state.polygonOffset = [factor, units];
    },
    activeTexture: () => {},
    bindTexture: () => {},
    blendFuncSeparate: () => {},
  } as unknown as RecordingGl;
}

const TERRAIN = { active: true, atlasTexture: null } as unknown as TerrainRenderState;

/** One slot of a frame on terrain, with or without the drape */
function setup(drapeUsable: boolean, wideFallback = false) {
  const gl = createGl();
  const atDrape: GlState[] = [];
  const terrainContext = new TerrainContext();
  terrainContext.renderState = TERRAIN;
  const copy = {
    projectionData: {},
    offsetUniforms: {},
    terrainState: TERRAIN,
    features: [],
    customRendererContext: {},
    view: null,
  };
  const frame = {
    terrainState: TERRAIN,
    drapeLight: { direction: [0, 0, 1], strength: 0.45 },
    drapeUsable,
    drapeReady: drapeUsable,
    wideFallback,
    quadDrapeFrame: null,
    restoreBlendState: () => {},
    segments: [{ from: 0, to: 1 }],
    layerOrder: ['layer'],
    lastIndex: -1,
    drapeEntryStarts: new Map([['layer', { elements: 0, at: 0 }]]),
    drapeAboveStoreStart: { elements: 1, at: 1 },
    drapeEnd: { elements: 1, at: 1 },
    drapeBreaks: [],
    drapeCuts: [],
    drapeCursors: [newDrapeCursor()],
    drapeTileDraws: [{ wrap: 0, elements: Uint32Array.of(0), draw: {}, projection: {} }],
    pendingQuads: [],
    copies: [copy],
    baseCopy: copy,
    selectedIdSet: new Set(),
    zoom: 13,
    dpr: 1,
    layerAwareRenderers: [],
    useRetained: false,
  } as unknown as FrameState;
  const deps = {
    gl,
    // renderLayers receives the renderers first; the mock reads the GL from them
    renderers: {
      gl,
      shaderInitializer: { setProjectionData: () => {}, applyOffsetUniforms: () => {} },
    },
    store: {},
    terrainContext,
    drape: {
      renderer: { drawTile: () => atDrape.push({ ...gl.state }) },
      sourceFactors: new Float32Array(4),
      hasSelection: false,
    },
    customRenderers: new Map(),
    featureCompanions: {},
    selectionScope: {},
  } as unknown as FrameRenderDeps;
  return { gl, frame, deps, atDrape };
}

beforeEach(() => {
  atLayers.length = 0;
  given.length = 0;
  layers = () => {};
});

describe('the depth state of the layer rendering', () => {
  it('is the same whether or not the drape was drawn before it', () => {
    const withDrape = setup(true);
    renderSegment(withDrape.deps, withDrape.frame, 0);
    const withoutDrape = setup(false);
    renderSegment(withoutDrape.deps, withoutDrape.frame, 0);

    // The drape itself: LEQUAL and no offset
    expect(withDrape.atDrape).toHaveLength(1);
    expect(withDrape.atDrape[0]).toMatchObject({ depthTest: true, polygonOffsetFill: false });

    // What the drape cannot paint (dashed lines, the geometry being drawn, the features of
    // extensions, the datasets not handed over to it) is hidden by the terrain after the
    // drape as well
    expect(atLayers).toHaveLength(2);
    expect(atLayers[0]).toEqual(atLayers[1]);
    expect(atLayers[0]).toMatchObject({
      depthTest: true,
      depthMask: false,
      depthFunc: LEQUAL,
      polygonOffsetFill: true,
    });
    expect(atLayers[0].polygonOffset[0]).toBeLessThan(0);
  });

  it('has no depth test in the zoomed-out fallback', () => {
    const { deps, frame } = setup(false, true);
    renderSegment(deps, frame, 0);
    expect(atLayers[0]).toMatchObject({ depthTest: false, polygonOffsetFill: false });
  });
});

describe('the range of a slot', () => {
  const mark = (elements: number) => ({ elements, at: elements });
  /** The ranges of the slots of an order whose segments `|` parts, of a pack of A, B and C */
  const rangesOf = (order: string): string[] => {
    const layerOrder = [...order.replaceAll('|', '')];
    let from = 0;
    const segments = order.split('|').map((part) => {
      const segment = { from, to: from + part.length };
      from = segment.to;
      return segment;
    });
    const f = {
      segments,
      layerOrder,
      drapeEntryStarts: new Map([
        ['A', mark(1)],
        ['B', mark(3)],
        ['C', mark(5)],
      ]),
      drapeAboveStoreStart: mark(7),
      drapeEnd: mark(9),
    };
    return segments.map((_, i) => {
      const { from: start, to: end } = drapeRangeOf(f, i);
      return `${start.elements}-${end.elements}`;
    });
  };

  it('ends where the first entry of the next one starts', () => {
    expect(rangesOf('A|B|C')).toEqual(['0-3', '3-5', '5-9']);
    expect(rangesOf('ABC|')).toEqual(['0-7', '7-9']);
  });

  it('passes over an entry the pack does not have, wherever it is', () => {
    expect(rangesOf('NA|B|C')).toEqual(['0-3', '3-5', '5-9']);
    expect(rangesOf('A|NB|C')).toEqual(['0-3', '3-5', '5-9']);
    expect(rangesOf('A|B|NC')).toEqual(['0-3', '3-5', '5-9']);
    expect(rangesOf('A|N|C')).toEqual(['0-5', '5-5', '5-9']);
    expect(rangesOf('ABC|N')).toEqual(['0-7', '7-9']);
  });
});

describe('the painting of the drape among the layers', () => {
  /** A frame of a point under two areas, whose painting is cut between them, on some copies */
  function cutFrame(lngShifts: readonly number[] = [0]) {
    const { gl, frame, deps } = setup(true);
    const log: string[] = [];
    const states: GlState[] = [];
    /** Whether an image that cannot be painted onto the ground is drawn whole */
    const whole: boolean[] = [];
    const copies = lngShifts.map((lngShift) => ({
      ...frame.baseCopy,
      lngShift,
      projectionData: { lngShift },
    }));
    const image = { id: 'image', layerId: 'areas' };
    const quadDrapeFrame: Partial<QuadDrapeFrame> = {};
    const drawn = {
      ...frame,
      copies,
      baseCopy: copies[0],
      defaultProjectionData: 'stored',
      quadDrapeFrame,
      layerOrder: ['points', 'areas'],
      segments: [{ from: 0, to: 2 }],
      drapeEntryStarts: new Map(),
      drapeEnd: { elements: 3, at: 4 },
      drapeBreaks: [
        { kind: 'entry', afterElements: 0 },
        { kind: 'entry', afterElements: 1 },
        { kind: 'image', afterElements: 2 },
      ],
      drapeCuts: [{ at: 1, entry: 'areas', cut: null }],
      drapeCursors: copies.map(newDrapeCursor),
      drapeTileDraws: [0, 1, 2].map((wrap) => ({
        wrap,
        elements: Uint32Array.of(0, 1, 2),
        draw: { wrap },
        projection: {},
      })),
      pendingQuads: [{ at: 2, order: 2, feature: image }],
    } as unknown as FrameState;
    const { shaderInitializer } = deps.renderers;
    shaderInitializer.setProjectionData = (data) =>
      log.push(`copy ${(data as unknown as { lngShift: number }).lngShift}`);
    Object.assign(deps.renderers, {
      featureDrawer: {
        drawFeature: (feature: { id: string }, projection: string) => {
          const tiles = [0, 1, 2].filter(
            (wrap) => quadDrapeFrame.drawsTile?.({ wrap } as never) !== false,
          );
          log.push(`${feature.id} ${projection} ${tiles}`);
          whole.push(quadDrapeFrame.groundOnly !== true);
        },
      },
    });
    Object.assign(deps, { store: { getLayer: () => null } });
    Object.assign(deps.drape, {
      hasSelection: true,
      renderer: {
        drawTile: (draw: { wrap: number }, ...rest: unknown[]) => {
          const { paintFrom, paintTo, emitSelection } = rest[6] as Record<string, number>;
          log.push(`${draw.wrap}: ${paintFrom}-${paintTo}${emitSelection ? '!' : ''}`);
          states.push({ ...gl.state });
        },
      },
    });
    layers = (pass) => {
      log.push('points');
      const start = pass?.sections?.of('areas')?.start;
      if (start) pass?.sections?.paintThrough(start);
      log.push('areas');
    };
    return { deps, frame: drawn, log, states, whole, quadDrapeFrame };
  }

  it('is given to the layers only in a slot that is cut', () => {
    const { deps, frame, log } = cutFrame();
    renderSegment(deps, frame, 0);
    expect(given[0]?.sections).toBeDefined();

    const whole = { ...frame, drapeCuts: [], drapeCursors: [newDrapeCursor()] };
    log.length = 0;
    renderSegment(deps, whole, 0);
    expect(given[1]?.sections).toBeUndefined();
    const painted = log.filter((each) => !each.startsWith('copy'));
    expect(painted.slice(-2)).toEqual(['points', 'areas']);
    expect(painted.filter((each) => each.includes(':'))).toHaveLength(6);
  });

  it('composes the highlight of the selection only when something is selected', () => {
    const { deps, frame, log } = cutFrame();
    Object.assign(deps.drape, { hasSelection: false });
    renderSegment(deps, frame, 0);
    expect(log).toContain('0: 2-3');
    expect(log.some((each) => each.endsWith('!'))).toBe(false);
  });

  it('paints a section on the tiles with something of it, and the highlight on every tile', () => {
    const { deps, frame, log } = cutFrame();
    const [left, middle, right] = frame.drapeTileDraws;
    const drapeTileDraws = [
      { ...left, elements: Uint32Array.of(0) },
      { ...middle, elements: Uint32Array.of(1) },
      { ...right, elements: new Uint32Array(0) },
    ];
    renderSegment(deps, { ...frame, drapeTileDraws }, 0);
    expect(log.filter((each) => each.includes(':'))).toEqual([
      '0: 0-1',
      '1: 1-2',
      '0: 2-3!',
      '1: 2-3!',
      '2: 2-3!',
    ]);
  });

  it('paints each tile once, before the layers over it, and leaves them in their state', () => {
    const { deps, frame, log, states } = cutFrame();
    renderSegment(deps, frame, 0);
    expect(log.filter((each) => !each.startsWith('copy'))).toEqual([
      '0: 0-1',
      '1: 0-1',
      '2: 0-1',
      'points',
      '0: 1-2',
      '1: 1-2',
      '2: 1-2',
      'image stored 0,1,2',
      '0: 2-3!',
      '1: 2-3!',
      '2: 2-3!',
      'areas',
    ]);
    // Each section in the state of the drape, and the layers in theirs after the last one
    for (const state of states) {
      expect(state).toMatchObject({ depthTest: true, polygonOffsetFill: false });
    }
    expect(atLayers[0]).toMatchObject({ depthMask: false, polygonOffsetFill: true });
  });

  it('paints the tiles of each copy of the world with it, on the stored one', () => {
    const { deps, frame, log, whole, quadDrapeFrame } = cutFrame([0, 360]);
    renderSegment(deps, frame, 0);
    // The tile of neither copy (wrap 2) goes with the first one
    expect(log.slice(log.indexOf('0: 0-1'))).toEqual([
      '0: 0-1',
      '2: 0-1',
      'points',
      '0: 1-2',
      '2: 1-2',
      'image stored 0,2',
      '0: 2-3!',
      '2: 2-3!',
      'areas',
      'copy 360',
      'copy 0',
      '1: 0-1',
      'copy 360',
      'points',
      'copy 0',
      '1: 1-2',
      'image stored 1',
      '1: 2-3!',
      'copy 360',
      'areas',
      'copy 0',
    ]);
    // The layers, and with them the sketch and the overlays, are drawn once on each
    expect(given).toHaveLength(2);
    expect(quadDrapeFrame.drawsTile).toBeUndefined();
    // An image the ground cannot take is drawn once
    expect(whole).toEqual([true, false]);
    expect(quadDrapeFrame.groundOnly).toBeUndefined();
  });
});
