// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The edge pass of the extents of the rows moved (`extent-pass.ts`) on the GL that counts its
 * calls: when it runs (once a frame, in `prerender` or at the start of the first render, on the
 * changes of 6.6 and on the move of A, not on a pan, a zoom, a change of the selection only or a
 * chunk of rows no sketch moves), the GL state it gives back (the framebuffer the layer goes on
 * drawing into, the depth range and the textures, seen through a GL that keeps them), the
 * targets it holds in the ledger (only for the groups with a row framed), the limits of their size,
 * the far chunks (not drawn: the origin more than 180 degrees from A, or the range more than 180
 * degrees wide, whichever copy A is on, its origin swapped by builds that take more than a frame
 * without a run; drawn at the zooms that show the world), the run on a chunk built again about a new origin (near A, or making it far or
 * near), the split of a stack of operations
 * it moves the rows by, the mark of the chunks whose fills stand for their positions, and the work
 * of a frame of a drag
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { Draw } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createStore } from '../../store/index.js';
import {
  createCountingGL,
  createDrawingMapStub,
  expectNotProportional,
  gridPoints,
  renderInput,
  WORK_SCENES,
} from '../../test-utils.js';
import { RowsDraft } from '../layer/rows-draft.js';
import { ROWS_KIND, type RowsKind, RowsPalette } from '../renderers/rows/rows-format.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import { invalidateChunk, type RetainedChunkState } from '../retained/chunk-scheduler.js';
import { stackParts } from '../sketch/drawn-inverse.js';
import { FLOATS_PER_ROW } from '../ui/bulk-frames-instances.js';
import { EXTENT_ROWS_PER_LINE } from './extent-targets.js';

/** The ID of the sketch of the select mode that moves the features (it holds set 1) */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

/**
 * An instance over a Store of its own on a map stub that draws on a counting GL (seen through
 * `wrap`, when given)
 */
function instanceOf(
  parameters?: Readonly<Record<string, unknown>>,
  wrap?: (gl: WebGL2RenderingContext) => WebGL2RenderingContext,
) {
  const gl = createCountingGL({ parameters });
  const map = createDrawingMapStub(wrap ? wrap(gl.gl) : gl.gl);
  const options = { store: createStore() };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  instances.push(draw);
  return { gl, map, engine, draw };
}

type Instance = ReturnType<typeof instanceOf>;

const instances: Draw[] = [];

afterEach(() => {
  for (const draw of instances.splice(0)) draw.destroy();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** `count` points of the grid, created and selected, the drawing settled */
function selectedPoints(instance: Instance, count: number): string[] {
  const ids = (instance.draw.features.createMany(gridPoints(count)) ?? []).map((f) => f.id);
  instance.draw.selection.set('feature', ids);
  settle(instance);
  return ids;
}

function extentsOf(instance: Instance) {
  const extents = instance.engine.customLayer.getRowExtents();
  if (!extents) throw new Error('the instance draws no rows');
  return extents;
}

/** The runs of the edge pass so far */
function runs(instance: Instance): number {
  return extentsOf(instance).passRuns.edge;
}

/** The bytes the ledger holds under `motionExtents` */
function extentBytes(instance: Instance): number {
  return instance.engine.customLayer.getGpuLedger().snapshot().byPart.motionExtents ?? 0;
}

/** The bytes of the target of a group of `rows` rows */
function targetBytes(rows: number): number {
  return Math.ceil(rows / EXTENT_ROWS_PER_LINE) * EXTENT_ROWS_PER_LINE * 16;
}

/** The bytes of the instances the gathering pass reads of rows moved of a selection of a few */
function instanceBytes(rows: number): number {
  return rows * FLOATS_PER_ROW * 4;
}

/** Moves features with the sketch of the select mode */
function move(instance: Instance, ids: string[], to: [number, number]): void {
  instance.engine.sketches.put({
    id: MOVE,
    edit: { kind: 'transform', target: ids, operation: { kind: 'translate', from: [0, 0], to } },
  });
}

/** Points the camera of the map stub at a center and a zoom from now on */
function camera(instance: Instance, center: [number, number], zoom: number): void {
  Object.assign(instance.map.map as object, {
    getCenter: () => ({ lng: center[0], lat: center[1] }),
    getZoom: () => zoom,
  });
}

/** A draw call seen by the GL that tracks its state */
interface TrackedDraw {
  readonly name: string;
  /** Whether it drew points (the draws of the edge pass) */
  readonly points: boolean;
  /** Whether a framebuffer the instance made was bound to draw into */
  readonly intoMade: boolean;
  /** The depth range set when it drew */
  readonly range: readonly [number, number];
}

/**
 * The counting GL seen through a wrapper that keeps the state a pass takes and gives back: the
 * framebuffers bound to read and to draw, the active texture unit and the texture bound to each
 * unit, and the depth range, answered by `getParameter` as a real GL answers; and the draw calls,
 * with whether a framebuffer the instance made was bound and the depth range then
 */
function trackedGL() {
  const draws: TrackedDraw[] = [];
  /** The clears into a framebuffer the instance made */
  const clears: unknown[] = [];
  const made = new Set<unknown>();
  const state = {
    draw: null as unknown,
    read: null as unknown,
    active: 0,
    textures: new Map<number, unknown>(),
    range: [0, 1] as [number, number],
  };
  let wrapped: WebGL2RenderingContext | null = null;
  /** The counting GL seen through the wrapper (one wrapper, made the first time) */
  const wrap = (base: WebGL2RenderingContext): WebGL2RenderingContext => {
    if (wrapped) return wrapped;
    const target = base as unknown as Record<string, unknown>;
    const call = (name: string) => target[name] as (...args: unknown[]) => unknown;
    const tracked: Record<string, (...args: unknown[]) => unknown> = {
      createFramebuffer: () => {
        const framebuffer = call('createFramebuffer')();
        made.add(framebuffer);
        return framebuffer;
      },
      bindFramebuffer: (kind, framebuffer) => {
        if (kind !== base.READ_FRAMEBUFFER) state.draw = framebuffer;
        if (kind !== base.DRAW_FRAMEBUFFER) state.read = framebuffer;
        return call('bindFramebuffer')(kind, framebuffer);
      },
      activeTexture: (unit) => {
        state.active = (unit as number) - base.TEXTURE0;
        return call('activeTexture')(unit);
      },
      bindTexture: (kind, texture) => {
        if (kind === base.TEXTURE_2D) state.textures.set(state.active, texture);
        return call('bindTexture')(kind, texture);
      },
      clear: (mask) => {
        if (made.has(state.draw)) clears.push(state.draw);
        return call('clear')(mask);
      },
      depthRange: (near, far) => {
        state.range = [near as number, far as number];
        return call('depthRange')(near, far);
      },
      getParameter: (name) => {
        if (name === base.DRAW_FRAMEBUFFER_BINDING || name === base.FRAMEBUFFER_BINDING) {
          return state.draw;
        }
        if (name === base.READ_FRAMEBUFFER_BINDING) return state.read;
        if (name === base.ACTIVE_TEXTURE) return base.TEXTURE0 + state.active;
        if (name === base.TEXTURE_BINDING_2D) return state.textures.get(state.active) ?? null;
        if (name === base.DEPTH_RANGE) return Float32Array.of(...state.range);
        return call('getParameter')(name);
      },
    };
    for (const name of [
      'drawArrays',
      'drawArraysInstanced',
      'drawElements',
      'drawElementsInstanced',
    ]) {
      tracked[name] = (...args) => {
        draws.push({
          name,
          points: args[0] === base.POINTS,
          intoMade: made.has(state.draw),
          range: [...state.range],
        });
        return call(name)(...args);
      };
    }
    wrapped = new Proxy(target, {
      get: (_target, prop) => (typeof prop === 'string' && tracked[prop]) || target[prop as string],
    }) as unknown as WebGL2RenderingContext;
    return wrapped;
  };
  return { wrap, draws, clears, state };
}

/** Points the camera at a longitude on the equator, with a view from west to east */
function look(instance: Instance, center: number, [west, east]: [number, number], zoom = 18): void {
  camera(instance, [center, 0], zoom);
  Object.assign(instance.map.map as object, {
    getBounds: () => ({
      getWest: () => west,
      getEast: () => east,
      getSouth: () => -0.002,
      getNorth: () => 0.002,
      getSouthWest: () => ({ lng: west, lat: -0.002 }),
      getNorthEast: () => ({ lng: east, lat: 0.002 }),
    }),
  });
}

/** The longitude of the origin of the batches of the chunk the edge pass reads now */
function originOf(instance: Instance): number {
  let origin = Number.NaN;
  const table = instance.engine.customLayer.getTableRenderer();
  table?.motion.forEachExtentChunk(0b10, (_layerId, _group, _framed, chunk) => {
    origin = chunk.data.origin[0];
  });
  return origin;
}

/** The runs of the edge pass in one frame */
function runsOfFrame(instance: Instance): number {
  const before = runs(instance);
  instance.map.render();
  return runs(instance) - before;
}

describe('the edge pass runs once a frame', () => {
  it('in prerender, and not again in the render of the same frame', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    for (const x of [0.1, 0.2, 0.3]) {
      move(instance, ids, [x, 0]);
      expect(runsOfFrame(instance), `the runs of the frame moved to ${x}`).toBe(1);
    }
    // A change between prerender and render waits for the next frame, which is asked for
    const layer = instance.engine.customLayer;
    const repaint = (
      instance.map.map as unknown as { triggerRepaint: { mock: { calls: unknown[] } } }
    ).triggerRepaint;
    const before = runs(instance);
    const asked = repaint.mock.calls.length;
    layer.prerender?.(instance.gl.gl, renderInput());
    move(instance, ids, [0.4, 0]);
    layer.render(instance.gl.gl, renderInput());
    expect(runs(instance) - before).toBe(0);
    expect(repaint.mock.calls.length).toBeGreaterThan(asked);
    expect(runsOfFrame(instance)).toBe(1);
  });

  it('at the start of the first render of a frame prerender did not come before', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    const layer = instance.engine.customLayer;
    for (const x of [0.1, 0.2]) {
      move(instance, ids, [x, 0]);
      const before = runs(instance);
      layer.render(instance.gl.gl, renderInput());
      expect(runs(instance) - before, `the runs of the frame moved to ${x}`).toBe(1);
    }
    // A frame without a change: no run
    const before = runs(instance);
    layer.render(instance.gl.gl, renderInput());
    expect(runs(instance) - before).toBe(0);
  });
});

describe('the edge pass gives the GL state back as it was', () => {
  it('in a render prerender did not come before: the layer goes on drawing where it drew', () => {
    const tracked = trackedGL();
    const instance = instanceOf(undefined, tracked.wrap);
    const ids = selectedPoints(instance, 200);
    const layer = instance.engine.customLayer;
    // The first target is made in the render: maplibre has its own framebuffer bound then
    move(instance, ids, [0.1, 0]);
    tracked.state.draw = null;
    tracked.state.read = null;
    tracked.draws.length = 0;
    const before = runs(instance);
    layer.render(tracked.wrap(instance.gl.gl), renderInput());
    expect(runs(instance) - before).toBe(1);
    const pass = tracked.draws.filter((draw) => draw.points && draw.intoMade);
    const rest = tracked.draws.filter((draw) => !(draw.points && draw.intoMade));
    expect(pass.length).toBeGreaterThan(0);
    expect(rest.length).toBeGreaterThan(0);
    // The aggregates are packed to be read back, into a target of their own; the layer draws into none
    const { compact } = extentsOf(instance).passDraws;
    expect(compact).toBe(1);
    expect(rest.filter((draw) => draw.intoMade)).toHaveLength(compact);
    expect(tracked.state.draw).toBeNull();
    expect(tracked.state.read).toBeNull();
  });

  it('writes over the whole depth range, and gives back the range and the textures it found', () => {
    const tracked = trackedGL();
    const instance = instanceOf(undefined, tracked.wrap);
    const ids = selectedPoints(instance, 200);
    const extents = extentsOf(instance);
    const table = instance.engine.customLayer.getTableRenderer();
    if (!table) throw new Error('the instance draws no rows');
    move(instance, ids, [0.1, 0]);
    settle(instance);
    // What a render leaves before the pass: a framebuffer, a range narrowed for a layer, and a
    // texture on an active unit the pass does not bind to
    const gl = tracked.wrap(instance.gl.gl);
    const framebuffer = gl.createFramebuffer();
    const texture = gl.createTexture();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.depthRange(0, 0.75);
    gl.activeTexture(gl.TEXTURE0 + 5);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    tracked.draws.length = 0;
    // A is to move to the center of the camera: the pass runs
    expect(extents.run(table.motion, { center: [10, 0], zoom: 14, pixelRatio: 1 })).toBe(true);
    const pass = tracked.draws.filter((draw) => draw.points && draw.intoMade);
    expect(pass.length).toBeGreaterThan(0);
    for (const draw of pass) expect(draw.range).toEqual([0, 1]);
    expect(tracked.state.range).toEqual([0, 0.75]);
    expect(tracked.state.draw).toBe(framebuffer);
    expect(tracked.state.read).toBe(framebuffer);
    expect(tracked.state.active).toBe(5);
    expect(tracked.state.textures.get(5)).toBe(texture);
  });
});

describe('the edge pass runs on what changes the extents', () => {
  it('runs when the operation of the set changes, and not while it holds still', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    move(instance, ids, [0.1, 0]);
    expect(runsOfFrame(instance)).toBe(1);
    expect(runsOfFrame(instance)).toBe(0);
    expect(extentsOf(instance).passDraws.edge).toBeGreaterThan(0);
  });

  it('runs when the rows of the set change', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    move(instance, ids.slice(0, 100), [0.1, 0]);
    let total = 0;
    for (let frame = 0; frame < 3; frame++) total += runsOfFrame(instance);
    expect(total).toBeGreaterThan(0);
    expect(runsOfFrame(instance)).toBe(0);
  });

  it('runs when a chunk of rows moved is made again', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    const before = runs(instance);
    // A feature added to the layer: its chunk is packed again
    instance.draw.features.createMany(gridPoints(1));
    settle(instance);
    expect(runs(instance)).toBeGreaterThan(before);
    expect(runsOfFrame(instance)).toBe(0);
  });

  it('runs when a row moved is hidden', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    const before = runs(instance);
    instance.draw.hidden.add(ids[0] as string);
    settle(instance);
    expect(runs(instance)).toBeGreaterThan(before);
    expect(runsOfFrame(instance)).toBe(0);
  });

  it('runs once when A is to move to the center of the camera, and not on a pan or a zoom', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    expect(extentsOf(instance).anchor).toEqual([0, 0]);
    // A pan and a zoom within the step: the step at 10 degrees from A is 8e-5 degrees, a quarter
    // of a pixel at zoom 10 is 1.7e-4 degrees
    camera(instance, [10, 0], 10);
    expect(runsOfFrame(instance)).toBe(0);
    camera(instance, [10, 0], 8);
    expect(runsOfFrame(instance)).toBe(0);
    // At zoom 14 a quarter of a pixel is 1.1e-5 degrees: A moves, once
    camera(instance, [10, 0], 14);
    expect(runsOfFrame(instance)).toBe(1);
    expect(extentsOf(instance).anchor).toEqual([10, 0]);
    expect(runsOfFrame(instance)).toBe(0);
  });

  // The box of the selection the frames hold: of many features, from their rows (more than
  // `FEATURES_KEPT`); of a few, from their frames
  for (const [selection, count] of [
    ['many', FEATURES_KEPT + 1],
    ['a few', 200],
  ] as const) {
    it(`puts A on the copy of the center of the camera nearest the rows moved: ${selection} selected`, () => {
      const instance = instanceOf();
      // Points just west of the antimeridian (178 to 180 degrees), selected and moved
      const ids = (
        instance.draw.features.createMany(
          gridPoints(count).map((point) => ({
            ...point,
            geometry: {
              type: 'Point' as const,
              coordinates: [point.geometry.coordinates[0] + 179, point.geometry.coordinates[1]] as [
                number,
                number,
              ],
            },
          })),
        ) ?? []
      ).map((f) => f.id);
      instance.draw.selection.set('feature', ids);
      settle(instance);
      move(instance, ids, [0.1, 0]);
      // The camera just east of the antimeridian: maplibre gives its longitude wrapped
      camera(instance, [-179.5, 0], 14);
      settle(instance);
      const anchor = extentsOf(instance).anchor;
      expect(anchor?.[0]).toBeCloseTo(180.5, 9);
      expect(anchor?.[1]).toBe(0);
      // Held still: A is where the camera is on that copy, and the pass does not run again
      expect(runsOfFrame(instance)).toBe(0);
      // The camera moves to the copy of the rows: A stays, the center being the same place
      camera(instance, [180.5, 0], 14);
      expect(runsOfFrame(instance)).toBe(0);
    });
  }

  it('does not run on a change of the selection only', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    const before = runs(instance);
    instance.draw.selection.set('feature', ids.slice(0, 50));
    settle(instance);
    expect(runs(instance)).toBe(before);
  });

  it('does not run on a chunk of rows no sketch moves, made as the view takes them in', () => {
    const instance = instanceOf();
    const bounds = (west: number, east: number) =>
      Object.assign(instance.map.map as object, {
        getBounds: () => ({
          getWest: () => west,
          getEast: () => east,
          getSouth: () => -2,
          getNorth: () => 2,
          getSouthWest: () => ({ lng: west, lat: -2 }),
          getNorthEast: () => ({ lng: east, lat: 2 }),
        }),
      });
    bounds(-2, 2);
    const ids = selectedPoints(instance, 200);
    // A layer of points out of the view, which no sketch moves
    instance.draw.layers.create({ id: 'other', name: 'other' });
    instance.draw.features.createMany(
      gridPoints(50).map((point) => ({
        ...point,
        layerId: 'other',
        geometry: {
          type: 'Point' as const,
          coordinates: [point.geometry.coordinates[0] + 40, point.geometry.coordinates[1]] as [
            number,
            number,
          ],
        },
      })),
    );
    settle(instance);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    const before = runs(instance);
    const draws = extentsOf(instance).passDraws.edge;
    const uploads = instance.engine.customLayer.getTableRenderer()?.stats.chunksBuilt ?? 0;
    // The view takes in the other layer: its chunk is made
    bounds(-2, 45);
    settle(instance);
    expect(instance.engine.customLayer.getTableRenderer()?.stats.chunksBuilt).toBeGreaterThan(
      uploads,
    );
    expect(runs(instance)).toBe(before);
    expect(extentsOf(instance).passDraws.edge).toBe(draws);
  });

  it('takes a chunk made inside a render in the next frame, without another change', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    // Points far out of the view, selected with the others: no chunk is made for them
    instance.draw.layers.create({ id: 'far', name: 'far' });
    const far = (
      instance.draw.features.createMany(
        gridPoints(16).map((point) => ({
          ...point,
          layerId: 'far',
          geometry: {
            type: 'Point' as const,
            coordinates: [point.geometry.coordinates[0] + 40, point.geometry.coordinates[1]] as [
              number,
              number,
            ],
          },
        })),
      ) ?? []
    ).map((f) => f.id);
    Object.assign(instance.map.map as object, {
      getBounds: () => ({
        getWest: () => -2,
        getEast: () => 2,
        getSouth: () => -2,
        getNorth: () => 2,
        getSouthWest: () => ({ lng: -2, lat: -2 }),
        getNorthEast: () => ({ lng: 2, lat: 2 }),
      }),
    });
    instance.draw.selection.set('feature', [...ids, ...far]);
    settle(instance);
    const groupsBefore = extentBytes(instance);
    // The set moves the far points into the view: their chunk is made in the render of the frame
    instance.engine.sketches.put({
      id: MOVE,
      edit: {
        kind: 'transform',
        target: [...ids, ...far],
        operation: { kind: 'translate', from: [40, 0], to: [0, 0] },
      },
    });
    settle(instance);
    expect(extentBytes(instance)).toBeGreaterThan(groupsBefore);
    const draws = extentsOf(instance).passDraws.edge;
    expect(runsOfFrame(instance)).toBe(0);
    expect(extentsOf(instance).passDraws.edge).toBe(draws);
  });
});

describe('the edge pass on a chunk with rows on both copies of the world in view', () => {
  /**
   * Points just west and just east of the antimeridian in one layer (one chunk), selected and moved
   * by the sketch of the select mode, the camera on the antimeridian at zoom 18: the chunk meets the
   * view of both copies, each copy finds its origin far (`rebasedRetainedOrigin`) and builds it again
   * about its own part, two builds in every frame. The range of the chunk is more than 180 degrees
   * wide: the pass does not draw it, whichever copy A is on (6.5, the far chunks)
   */
  function acrossTheAntimeridian(
    wrap?: (gl: WebGL2RenderingContext) => WebGL2RenderingContext,
    count = 40,
    step = 1e-6,
  ): Instance {
    const instance = instanceOf(undefined, wrap);
    const ids = (
      instance.draw.features.createMany(
        Array.from({ length: count }, (_, i) => ({
          type: 'Point' as const,
          geometry: {
            type: 'Point' as const,
            coordinates: [
              (i % 2 === 0 ? 179.9999 : -179.9998) + (i >> 1) * step,
              (i >> 1) * step,
            ] as [number, number],
          },
        })),
      ) ?? []
    ).map((f) => f.id);
    instance.draw.selection.set('feature', ids);
    settle(instance);
    look(instance, -180, [-180.002, -179.998]);
    move(instance, ids, [1e-6, 0]);
    return instance;
  }

  /** The draws of a frame into a framebuffer the instance made: points (the pass) and clears */
  function passFrame(instance: Instance, tracked: ReturnType<typeof trackedGL>) {
    tracked.draws.length = 0;
    tracked.clears.length = 0;
    const { passRuns, passDraws } = extentsOf(instance);
    const before = { runs: { ...passRuns }, draws: { ...passDraws } };
    instance.map.render();
    // Those of the gathering pass, which draws points into a target made too, are left out
    const points = tracked.draws.filter((draw) => draw.intoMade && draw.points).length;
    return {
      runs: passRuns.edge - before.runs.edge,
      draws: passDraws.edge - before.draws.edge,
      points: points - (passDraws.gather - before.draws.gather),
      clears: tracked.clears.length - (passRuns.gather - before.runs.gather),
    };
  }

  /** A new operation of the sketch of the select mode, for the features of the scene */
  function moveAll(instance: Instance, to: [number, number]): void {
    move(
      instance,
      instance.draw.features.list().map((f) => f.id),
      to,
    );
  }

  /** The chunks built so far */
  function built(instance: Instance): number {
    return instance.engine.customLayer.getTableRenderer()?.stats.chunksBuilt ?? 0;
  }

  /** The state of the chunk the edge pass draws (the one of the layer) */
  function heldChunk(instance: Instance): RetainedChunkState<RowsChunk> {
    const table = instance.engine.customLayer.getTableRenderer();
    let held: { readonly content: number } | null = null;
    table?.motion.forEachExtentChunk(0b10, (_layerId, _group, _framed, _chunk, _state, of) => {
      held = of;
    });
    if (!held) throw new Error('no chunk of the rows moved');
    return held as RetainedChunkState<RowsChunk>;
  }

  it('does not run again on the builds for a new origin only, and the drawing finishes', () => {
    const instance = acrossTheAntimeridian();
    settle(instance);
    for (let frame = 0; frame < 5; frame++) {
      const before = built(instance);
      expect(runsOfFrame(instance), `the runs of frame ${frame}`).toBe(0);
      // The chunk is built again for each copy of the world all the same
      expect(built(instance) - before, `the builds of frame ${frame}`).toBe(2);
      expect(instance.draw.hasPendingWork()).toBe(false);
    }
  });

  it('runs again when the chunk is made to build again for a change', () => {
    const instance = acrossTheAntimeridian();
    settle(instance);
    const held = heldChunk(instance);
    const content = held.content;
    const before = runs(instance);
    invalidateChunk(held, { disposeBatches: () => {} }, true);
    expect(held.content).toBeGreaterThan(content);
    settle(instance);
    expect(runs(instance)).toBeGreaterThan(before);
    expect(runsOfFrame(instance)).toBe(0);
  });

  it('runs again when a row of the chunk is written in place', () => {
    const instance = acrossTheAntimeridian();
    settle(instance);
    const held = heldChunk(instance);
    const content = held.content;
    const before = runs(instance);
    const [first] = instance.draw.features.list();
    if (!first) throw new Error('no feature');
    instance.draw.features.update(first.id, {
      geometry: { type: 'Point', coordinates: [179.99991, 0] },
    });
    settle(instance);
    expect(heldChunk(instance)).toBe(held);
    expect(held.content).toBeGreaterThan(content);
    expect(runs(instance)).toBeGreaterThan(before);
    expect(runsOfFrame(instance)).toBe(0);
  });

  it('does not draw the chunk wider than 180 degrees, its origin a whole turn from A', () => {
    // The camera just west of the antimeridian, two copies in view: the chunk is built last for the
    // copy east of it, its origin a whole turn from A, which is on the copy of the camera
    const tracked = trackedGL();
    const instance = acrossTheAntimeridian(tracked.wrap);
    look(instance, 179.99995, [179.998, 180.002]);
    settle(instance);
    const extents = extentsOf(instance);
    expect(extents.anchor?.[0]).toBe(179.99995);
    expect(Math.abs(originOf(instance) - 179.99995)).toBeGreaterThan(180);
    // A new operation runs the pass: the target of the group is cleared and nothing is drawn into
    // it, so that the texels of its rows are left at 0 (rows without extents)
    moveAll(instance, [2e-6, 0]);
    expect(passFrame(instance, tracked)).toEqual({ runs: 1, draws: 0, points: 0, clears: 1 });
    expect(extentBytes(instance)).toBe(targetBytes(40) + instanceBytes(40));
    expect(extents.extentSets).toBe(0b10);
  });

  it('does not draw the chunk wider than 180 degrees from the copy east of it either', () => {
    // The camera just east of the antimeridian: A and the origin are on the same copy, and the
    // chunk is still left out
    const tracked = trackedGL();
    const instance = acrossTheAntimeridian(tracked.wrap);
    look(instance, -179.99995, [-180.002, -179.998]);
    settle(instance);
    expect(extentsOf(instance).anchor?.[0]).toBe(-179.99995);
    expect(Math.abs(originOf(instance) + 179.99995)).toBeLessThanOrEqual(180);
    moveAll(instance, [2e-6, 0]);
    expect(passFrame(instance, tracked)).toEqual({ runs: 1, draws: 0, points: 0, clears: 1 });
    expect(extentsOf(instance).extentSets).toBe(0b10);
  });

  it('does not run on a new origin only of the chunk wider than 180 degrees, near A or not', () => {
    const tracked = trackedGL();
    const instance = acrossTheAntimeridian(tracked.wrap);
    // The origin a whole turn from A: the camera just west of the antimeridian, two copies in view
    look(instance, 179.99995, [179.998, 180.002]);
    settle(instance);
    expect(passFrame(instance, tracked)).toMatchObject({ runs: 0 });
    // The view (expanded twice, `getViewportCopies`) keeps only the copy west of the antimeridian,
    // the camera moved by much less than A moves for: the chunk is built again about the rows west
    // of it, near A, and is still left out
    look(instance, 179.999905, [179.99988, 179.99993]);
    const near = [passFrame(instance, tracked), passFrame(instance, tracked)];
    expect(extentsOf(instance).anchor?.[0]).toBe(179.99995);
    expect(Math.abs(originOf(instance) - 179.99995)).toBeLessThanOrEqual(180);
    expect(near.reduce((sum, frame) => sum + frame.runs + frame.draws, 0)).toBe(0);
    // Two copies again: built last for the copy east of it, a whole turn from A
    look(instance, 179.99995, [179.998, 180.002]);
    const far = [passFrame(instance, tracked), passFrame(instance, tracked)];
    expect(Math.abs(originOf(instance) - 179.99995)).toBeGreaterThan(180);
    expect(far.reduce((sum, frame) => sum + frame.runs + frame.draws, 0)).toBe(0);
    for (let frame = 0; frame < 5; frame++) {
      expect(passFrame(instance, tracked), `frame ${frame}`).toMatchObject({ runs: 0 });
    }
  });

  it('does not run while builds that take more than a frame swap the origin between copies', () => {
    // 1,500 points: with a clock that moves 20 ms at every look, a build takes a few frames, the
    // build started for one copy goes on in the call of the other, and the origin the pass reads at
    // the end of a frame swaps between the copies every few frames
    const instance = acrossTheAntimeridian(undefined, 1500, 1e-8);
    look(instance, 179.99995, [179.998, 180.002]);
    settle(instance);
    const extents = extentsOf(instance);
    const draws = extents.passDraws.edge;
    let now = 1e6;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      now += 20;
      return now;
    });
    const origins = new Set<number>();
    try {
      for (let frame = 0; frame < 20; frame++) {
        expect(runsOfFrame(instance), `the runs of frame ${frame}`).toBe(0);
        origins.add(Math.sign(originOf(instance)));
      }
    } finally {
      clock.mockRestore();
    }
    expect([...origins].sort()).toEqual([-1, 1]);
    expect(extents.anchor?.[0]).toBe(179.99995);
    expect(extents.passDraws.edge).toBe(draws);
  });

  it('draws the chunk wider than 180 degrees at a zoom that shows the world, and runs once', () => {
    const tracked = trackedGL();
    const instance = acrossTheAntimeridian(tracked.wrap);
    look(instance, 179.99995, [0, 360], 3);
    settle(instance);
    const extents = extentsOf(instance);
    expect(extents.anchor?.[0]).toBe(179.99995);
    moveAll(instance, [2e-6, 0]);
    expect(passFrame(instance, tracked)).toEqual({ runs: 1, draws: 1, points: 1, clears: 1 });
    for (let frame = 0; frame < 5; frame++) {
      expect(passFrame(instance, tracked), `frame ${frame}`).toMatchObject({ runs: 0 });
    }
  });
});

describe('the edge pass on the far chunks no wider than 180 degrees', () => {
  /**
   * Points just west of the antimeridian in the first layer and just east of it in a second (a
   * chunk each, each narrow), all selected and moved by the sketch of the select mode, the camera on
   * one side with two copies in view: the box of the selection is wider than 180 degrees, A is on
   * the copy of the camera, and the chunk of the other side has its origin a whole turn from A
   */
  function twoLayers(center: number, view: [number, number]): Instance {
    const tracked = trackedGL();
    const instance = instanceOf(undefined, tracked.wrap);
    instance.draw.layers.create({ id: 'east', name: 'east' });
    const ids: string[] = [];
    for (const [layerId, lng] of [
      [undefined, 179.9999],
      ['east', -179.9998],
    ] as const) {
      const features = Array.from({ length: 20 }, (_, i) => ({
        type: 'Point' as const,
        ...(layerId ? { layerId } : {}),
        geometry: {
          type: 'Point' as const,
          coordinates: [lng + i * 1e-6, i * 1e-6] as [number, number],
        },
      }));
      ids.push(...(instance.draw.features.createMany(features) ?? []).map((f) => f.id));
    }
    instance.draw.selection.set('feature', ids);
    settle(instance);
    look(instance, center, view);
    move(instance, ids, [1e-6, 0]);
    settle(instance);
    return instance;
  }

  /** The longitudes of the origins of the chunks the edge pass reads now, in the order read */
  function origins(instance: Instance): number[] {
    const table = instance.engine.customLayer.getTableRenderer();
    const of: number[] = [];
    table?.motion.forEachExtentChunk(0b10, (_layerId, _group, _framed, chunk) => {
      of.push(chunk.data.origin[0]);
    });
    return of;
  }

  for (const [side, center, view] of [
    ['west', 179.99995, [179.998, 180.002]],
    ['east', -179.99995, [-180.002, -179.998]],
  ] as const) {
    it(`draws the chunk on the copy of A only, seen from the ${side} of the antimeridian`, () => {
      const instance = twoLayers(center, [...view]);
      const extents = extentsOf(instance);
      expect(extents.anchor?.[0]).toBe(center);
      const near = origins(instance).filter((origin) => Math.abs(origin - center) <= 180);
      expect(origins(instance)).toHaveLength(2);
      expect(near).toHaveLength(1);
      const draws = extents.passDraws.edge;
      move(
        instance,
        instance.draw.features.list().map((f) => f.id),
        [2e-6, 0],
      );
      expect(runsOfFrame(instance)).toBe(1);
      expect(extents.passDraws.edge - draws).toBe(1);
    });
  }

  /**
   * Points at −90, −50 and 90 degrees in one layer (one chunk, its range `[-90, 90]`, or wider by
   * `wider` degrees to the east), selected, the camera at −50 at zoom 18: the chunk is built about
   * −50, and moved by the sketch of the select mode
   */
  function halfTurn(wider = 0): Instance {
    const instance = instanceOf();
    const ids = (
      instance.draw.features.createMany(
        [-90, -50, 90 + wider].map((lng) => ({
          type: 'Point' as const,
          geometry: { type: 'Point' as const, coordinates: [lng, 0] as [number, number] },
        })),
      ) ?? []
    ).map((f) => f.id);
    instance.draw.selection.set('feature', ids);
    look(instance, -50, [-50.002, -49.998]);
    settle(instance);
    move(instance, ids, [1e-6, 0]);
    settle(instance);
    return instance;
  }

  it('tells the chunk exactly 180 degrees wide by its origin, and runs as it turns far or near', () => {
    const instance = halfTurn();
    const extents = extentsOf(instance);
    expect(extents.anchor?.[0]).toBe(-50);
    expect(originOf(instance)).toBe(-50);
    const drawn = extents.passDraws.edge;
    expect(drawn).toBeGreaterThan(0);
    // The camera at the antimeridian: the box of the selection is 180 degrees wide, A is on the
    // copy of the camera nearest its middle (179.99995), and the chunk out of the view keeps its
    // origin, more than 180 degrees from A
    look(instance, 179.99995, [179.998, 180.002]);
    move(
      instance,
      instance.draw.features.list().map((f) => f.id),
      [2e-6, 0],
    );
    settle(instance);
    expect(extents.anchor?.[0]).toBe(179.99995);
    expect(originOf(instance)).toBe(-50);
    expect(extents.passDraws.edge).toBe(drawn);
    // The view takes in the point at 90 degrees, the camera held: the chunk is built again about it,
    // near A, and the pass runs once to draw it
    look(instance, 179.99995, [89.998, 90.002]);
    const near = [runsOfFrame(instance), runsOfFrame(instance)];
    expect(Math.abs(originOf(instance) - 90)).toBeLessThan(0.01);
    expect(near[0] + near[1]).toBe(1);
    expect(extents.passDraws.edge).toBe(drawn + 1);
    // And again about −50, far: once to leave it out, then not while the view holds
    look(instance, 179.99995, [-50.002, -49.998]);
    const far = [runsOfFrame(instance), runsOfFrame(instance)];
    expect(Math.abs(originOf(instance) + 50)).toBeLessThan(0.01);
    expect(far[0] + far[1]).toBe(1);
    expect(extents.passDraws.edge).toBe(drawn + 1);
    for (let frame = 0; frame < 5; frame++) expect(runsOfFrame(instance), `frame ${frame}`).toBe(0);
    expect(extents.anchor?.[0]).toBe(179.99995);
  });

  it('does not draw the chunk wider than 180 degrees, its origin at A', () => {
    const instance = halfTurn(0.0001);
    const extents = extentsOf(instance);
    expect(extents.anchor?.[0]).toBe(-50);
    expect(originOf(instance)).toBe(-50);
    expect(extents.passRuns.edge).toBeGreaterThan(0);
    expect(extents.passDraws.edge).toBe(0);
  });

  it('runs once as the zoom passes the one up to which the far chunks are drawn, either way', () => {
    const instance = halfTurn(0.0001);
    const extents = extentsOf(instance);
    const view: [number, number] = [-50.002, -49.998];
    look(instance, -50, view, 5);
    expect([runsOfFrame(instance), runsOfFrame(instance)]).toEqual([0, 0]);
    expect(extents.passDraws.edge).toBe(0);
    look(instance, -50, view, 4.9);
    expect([runsOfFrame(instance), runsOfFrame(instance)]).toEqual([1, 0]);
    expect(extents.passDraws.edge).toBe(1);
    // A zoom on the same side does not run it
    look(instance, -50, view, 2);
    expect([runsOfFrame(instance), runsOfFrame(instance)]).toEqual([0, 0]);
    // Zoomed in, the target is cleared and the chunk is left out again
    look(instance, -50, view, 5);
    expect([runsOfFrame(instance), runsOfFrame(instance)]).toEqual([1, 0]);
    expect(extents.passDraws.edge).toBe(1);
  });
});

describe('the edge pass on a chunk built again about a new origin', () => {
  /**
   * Points at 0 and at 10 degrees in one layer (one chunk), selected, the camera at 0.001 degrees
   * at zoom 18 with a view over both: the chunk is built about the middle of its extent (5
   * degrees), which no origin halves the error of, and moved by the sketch of the select mode
   */
  function twoClusters(): Instance {
    const instance = instanceOf();
    const ids = (
      instance.draw.features.createMany(
        Array.from({ length: 40 }, (_, i) => ({
          type: 'Point' as const,
          geometry: {
            type: 'Point' as const,
            coordinates: [(i % 2 === 0 ? 0 : 10) + (i >> 1) * 1e-6, (i >> 1) * 1e-6] as [
              number,
              number,
            ],
          },
        })),
      ) ?? []
    ).map((f) => f.id);
    instance.draw.selection.set('feature', ids);
    look(instance, 0.001, [-1, 11]);
    settle(instance);
    move(instance, ids, [1e-6, 0]);
    settle(instance);
    return instance;
  }

  it('runs once when the view brings a chunk near A to be built about a new origin only', () => {
    const instance = twoClusters();
    let chunks = 0;
    instance.engine.customLayer.getTableRenderer()?.motion.forEachExtentChunk(0b10, () => chunks++);
    expect(chunks).toBe(1);
    expect(originOf(instance)).toBeCloseTo(5, 3);
    expect(extentsOf(instance).anchor?.[0]).toBe(0.001);
    expect(runsOfFrame(instance)).toBe(0);
    // The view keeps the points at 0 only, the camera held: the chunk is built again about them,
    // the same rows, the same A, a new origin
    look(instance, 0.001, [-0.002, 0.002]);
    const frames = [runsOfFrame(instance), runsOfFrame(instance)];
    expect(Math.abs(originOf(instance))).toBeLessThan(0.01);
    expect(extentsOf(instance).anchor?.[0]).toBe(0.001);
    expect(frames[0] + frames[1]).toBe(1);
    for (let frame = 0; frame < 5; frame++) {
      expect(runsOfFrame(instance), `frame ${frame}`).toBe(0);
    }
    expect(instance.draw.hasPendingWork()).toBe(false);
  });
});

describe('the targets of the extents in the ledger', () => {
  it('hold a texel of 4 bytes for each side of each row while a sketch moves rows selected', () => {
    const instance = instanceOf();
    const before = extentBytes(instance);
    const ids = selectedPoints(instance, 200);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    expect(extentBytes(instance)).toBe(before + targetBytes(200) + instanceBytes(200));
    instance.engine.sketches.remove(MOVE);
    settle(instance);
    expect(extentBytes(instance)).toBe(before);
  });

  it('are not made for a sketch that moves no row selected or framed in a color', () => {
    const instance = instanceOf();
    const ids = (instance.draw.features.createMany(gridPoints(200)) ?? []).map((f) => f.id);
    settle(instance);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    expect(extentBytes(instance)).toBe(0);
    expect(extentsOf(instance).passDraws.edge).toBe(0);
  });

  it('are made only for the groups with a row selected, and for one once a row of it is', () => {
    const instance = instanceOf();
    const ids = (instance.draw.features.createMany(gridPoints(200)) ?? []).map((f) => f.id);
    // One feature of another layer is selected; the sketch moves the rows of the first layer
    instance.draw.layers.create({ id: 'other', name: 'other' });
    const other = (
      instance.draw.features.createMany(
        gridPoints(1).map((point) => ({ ...point, layerId: 'other' })),
      ) ?? []
    ).map((f) => f.id);
    instance.draw.selection.set('feature', other);
    settle(instance);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    expect(extentBytes(instance)).toBe(0);
    expect(extentsOf(instance).passDraws.edge).toBe(0);
    // A row of the layer moved is selected: its group is framed, and its target is made
    instance.draw.selection.set('feature', [...other, ids[0] as string]);
    settle(instance);
    // With the instance of the one row of it selected
    expect(extentBytes(instance)).toBe(targetBytes(200) + instanceBytes(1));
    expect(extentsOf(instance).passDraws.edge).toBeGreaterThan(0);
  });

  it('are not made for a group past the lines a viewport lets a target have', () => {
    // One line of a viewport: a group of up to 128 rows fits, one of 200 does not
    const small = instanceOf({ MAX_VIEWPORT_DIMS: Int32Array.of(4096, 1) });
    move(small, selectedPoints(small, 100), [0.1, 0]);
    settle(small);
    expect(extentBytes(small)).toBe(targetBytes(100) + instanceBytes(100));
    const large = instanceOf({ MAX_VIEWPORT_DIMS: Int32Array.of(4096, 1) });
    move(large, selectedPoints(large, 200), [0.1, 0]);
    settle(large);
    // The aggregates are gathered from the boxes of the instances then
    expect(extentBytes(large)).toBe(instanceBytes(200));
  });

  it('are not made when the width of a target does not fit a texture', () => {
    const instance = instanceOf({ MAX_TEXTURE_SIZE: 256 });
    move(instance, selectedPoints(instance, 100), [0.1, 0]);
    settle(instance);
    expect(extentBytes(instance)).toBe(instanceBytes(100));
  });
});

describe('the split of a stack of operations', () => {
  const translate: TransformOperation = { kind: 'translate', from: [0, 0], to: [1, 0] };
  const scale: TransformOperation = {
    kind: 'scale',
    center: [0, 0],
    factors: [2, 2],
    sizeFactor: 2,
  } as unknown as TransformOperation;
  const rotate: TransformOperation = {
    kind: 'rotate',
    center: [0, 0],
    angle: 30,
  } as unknown as TransformOperation;

  it('takes a stack that does not turn whole as the part before', () => {
    const stack = [scale, translate];
    expect(stackParts(stack)).toEqual({ before: stack, after: [], turns: false });
  });

  it('takes what follows the last scaling of a stack that turns as the part after', () => {
    const stack = [translate, scale, rotate, translate];
    expect(stackParts(stack)).toEqual({
      before: [translate, scale],
      after: [rotate, translate],
      turns: true,
    });
  });
});

describe('the mark of the chunks whose fills stand for their positions', () => {
  /** Packs the instances of rows of kinds, one row after another */
  function finished(rows: ReadonlyArray<readonly number[]>): boolean {
    const draft = new RowsDraft(rows.length, 0);
    rows.forEach((kinds, row) => {
      for (const kind of kinds) draft.instance(kind as RowsKind, row, 0, 0, 0, 0);
    });
    return draft.finish([0, 0], new RowsPalette()).fillsWithoutOutline === true;
  }

  it('is set by a row with fills and no outline', () => {
    expect(finished([[ROWS_KIND.fill, ROWS_KIND.fill]])).toBe(true);
    expect(finished([[ROWS_KIND.fill, ROWS_KIND.outline], [ROWS_KIND.point]])).toBe(false);
    expect(finished([[ROWS_KIND.fill, ROWS_KIND.dashedOutline], [ROWS_KIND.fill]])).toBe(true);
  });
});

describe(WORK_SCENES.dragFrame, () => {
  /** The calls to the GL of the run of the edge pass in a frame of a drag of a layer selected */
  function passCalls(size: number): number {
    const instance = instanceOf();
    const ids = (instance.draw.features.createMany(gridPoints(size)) ?? []).map((f) => f.id);
    instance.draw.selection.set('layer', [instance.draw.layers.list()[0]?.id as string]);
    settle(instance);
    move(instance, ids, [0.1, 0]);
    settle(instance);
    move(instance, ids, [0.2, 0]);
    const extents = extentsOf(instance);
    const run = extents.run.bind(extents);
    let calls = 0;
    extents.run = (...args) => {
      const before = instance.gl.total();
      const ran = run(...args);
      calls += instance.gl.total() - before;
      return ran;
    };
    instance.map.render();
    return calls;
  }

  it('makes about as many calls to the GL at 1,000 and 10,000 features', () => {
    const comparison = expectNotProportional(passCalls, 'the calls of the edge pass');
    if (process.env.RECORD_WORK) process.stdout.write(`${JSON.stringify(comparison)}\n`);
  });
});
