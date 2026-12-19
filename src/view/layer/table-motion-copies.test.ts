// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motion of the sets of the rows moved (`TableMotion.frame`) when two copies of the world are
 * in view, on the GL that counts its calls: each copy is drawn about the center of its own camera,
 * so the motion of a set is written again for each copy within a frame, and with one copy in view
 * it is written only when it changes, and given to the program once a frame, as before
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { Draw } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createStore } from '../../store/index.js';
import { createCountingGL, createDrawingMapStub } from '../../test-utils.js';
import { MotionUniformValues } from '../renderers/row-motion.js';

/** The ID of the sketch of the select mode that moves the features (it holds set 1) */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

/** A draw of rows a set moves: the center of the camera and the motion its program had */
interface MovedDraw {
  readonly program: unknown;
  readonly center: readonly [number, number];
  readonly rows: Float32Array;
}

/**
 * The counting GL seen through a wrapper that keeps, for each program, the center of the camera
 * (`u_center_lnglat`), the sets read (`u_motion_sets`) and the motion values (`u_motion_rows`) last
 * written to it; it records the draws of a program that reads a set, and the program of each write
 * of the motion values. The programs that draw the boxes of the extents (the frames of the rows, the
 * boxes and the handles) are left out: they read the part of a motion after its last scaling too
 * (`u_after_*`), and work about a point of their own
 */
function motionGL() {
  const draws: MovedDraw[] = [];
  /** The program of each write of the motion values */
  const uploads: unknown[] = [];
  const names = new WeakMap<object, string>();
  /** The programs that draw the boxes of the extents */
  const boxes = new Set<unknown>();
  const programs = new Map<
    unknown,
    { center?: [number, number]; sets: number; rows?: Float32Array }
  >();
  let current: unknown = null;
  const stateOf = (program: unknown) => {
    let state = programs.get(program);
    if (!state) {
      state = { sets: 0 };
      programs.set(program, state);
    }
    return state;
  };
  let wrapped: WebGL2RenderingContext | null = null;
  const wrap = (base: WebGL2RenderingContext): WebGL2RenderingContext => {
    if (wrapped) return wrapped;
    const target = base as unknown as Record<string, unknown>;
    const call = (name: string) => target[name] as (...args: unknown[]) => unknown;
    const tracked: Record<string, (...args: unknown[]) => unknown> = {
      useProgram: (program) => {
        current = program;
        return call('useProgram')(program);
      },
      getUniformLocation: (program, name) => {
        const location = call('getUniformLocation')(program, name);
        if (location && typeof location === 'object') names.set(location, name as string);
        if ((name as string).startsWith('u_after')) boxes.add(program);
        return location;
      },
      uniform2fv: (location, value) => {
        if (names.get(location as object) === 'u_center_lnglat') {
          const v = value as ArrayLike<number>;
          stateOf(current).center = [v[0] as number, v[1] as number];
        }
        return call('uniform2fv')(location, value);
      },
      uniform1i: (location, value) => {
        if (names.get(location as object) === 'u_motion_sets') {
          stateOf(current).sets = value as number;
        }
        return call('uniform1i')(location, value);
      },
      uniform4fv: (location, value) => {
        if (names.get(location as object) === 'u_motion_rows') {
          stateOf(current).rows = Float32Array.from(value as ArrayLike<number>);
          uploads.push(current);
        }
        return call('uniform4fv')(location, value);
      },
    };
    for (const name of ['drawArraysInstanced', 'drawElementsInstanced']) {
      tracked[name] = (...args) => {
        const state = programs.get(current);
        if (boxes.has(current)) return call(name)(...args);
        if (state && (state.sets & 0xff) !== 0 && state.center && state.rows) {
          draws.push({ program: current, center: state.center, rows: state.rows });
        }
        return call(name)(...args);
      };
    }
    wrapped = new Proxy(target, {
      get: (_target, prop) => (typeof prop === 'string' && tracked[prop]) || target[prop as string],
    }) as unknown as WebGL2RenderingContext;
    return wrapped;
  };
  return { wrap, draws, uploads };
}

const instances: Draw[] = [];

afterEach(() => {
  for (const draw of instances.splice(0)) draw.destroy();
});

/**
 * An instance on a map stub that draws on the counting GL seen through `motionGL`, its camera at
 * `center` and zoom 18, its view from `west` to `east`: 20 points just east of the antimeridian,
 * selected and moved east by the sketch of the select mode
 */
function movedPoints(center: [number, number], west: number, east: number) {
  const tracked = motionGL();
  const gl = createCountingGL();
  const map = createDrawingMapStub(tracked.wrap(gl.gl));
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
  Object.assign(map.map as object, {
    getCenter: () => ({ lng: center[0], lat: center[1] }),
    getZoom: () => 18,
    getBounds: () => ({
      getWest: () => west,
      getEast: () => east,
      getSouth: () => -0.002,
      getNorth: () => 0.002,
      getSouthWest: () => ({ lng: west, lat: -0.002 }),
      getNorthEast: () => ({ lng: east, lat: 0.002 }),
    }),
  });
  const ids = (
    draw.features.createMany(
      Array.from({ length: 20 }, (_, i) => ({
        type: 'Point' as const,
        geometry: {
          type: 'Point' as const,
          coordinates: [-179.9999 + i * 1e-6, i * 1e-6] as [number, number],
        },
      })),
    ) ?? []
  ).map((f) => f.id);
  draw.selection.set('feature', ids);
  settle(map, draw);
  engine.sketches.put({
    id: MOVE,
    edit: {
      kind: 'transform',
      target: ids,
      operation: { kind: 'translate', from: [0, 0], to: [2e-6, 0] },
    },
  });
  settle(map, draw);
  return { engine, map, draw, ...tracked };
}

/** Draws frames until the drawing has no work left */
function settle(map: ReturnType<typeof createDrawingMapStub>, draw: Draw): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The motion values of set 1 as the drawing moves it now, written for a center of the camera */
function rowsFor(instance: ReturnType<typeof movedPoints>, center: readonly [number, number]) {
  const of = instance.engine.customLayer.getTableRenderer()?.motion.extentMotionOf(1);
  if (!of) throw new Error('set 1 has no motion');
  const values = new MotionUniformValues();
  values.writeSet(1, of.operation, center, of.fallback, of.under);
  return values.rows;
}

/**
 * The draws of rows moved in the next frame, and the writes of the motion values in it to the
 * programs of those draws (not to the program of the edge pass of the extents, which writes its own)
 */
function nextFrame(instance: ReturnType<typeof movedPoints>) {
  const draws = instance.draws.length;
  const uploads = instance.uploads.length;
  instance.map.render();
  const drawn = instance.draws.slice(draws);
  const programs = new Set(drawn.map((each) => each.program));
  return {
    draws: drawn,
    uploads: instance.uploads.slice(uploads).filter((program) => programs.has(program)).length,
  };
}

describe('the motion of a set with two copies of the world in view', () => {
  it('is written for the center of the camera of each copy, within a frame', () => {
    // The camera just east of the antimeridian, its view across it: the copy west of it is drawn
    // first, about the center moved a turn east
    const instance = movedPoints([-179.99995, 0], -180.002, -179.998);
    for (let frame = 0; frame < 3; frame++) {
      const { draws, uploads } = nextFrame(instance);
      const centers = new Set(draws.map((each) => each.center[0]));
      expect(centers.size, `the centers drawn about in frame ${frame}`).toBe(2);
      for (const each of draws) {
        expect(each.rows, `the motion drawn about ${each.center[0]}`).toEqual(
          rowsFor(instance, each.center),
        );
      }
      // Written again for each copy, given again to the program for each (once a frame with one
      // copy, as below)
      expect(uploads, `the writes of the motion values in frame ${frame}`).toBe(2);
    }
  });

  it('is written only when it changes, and given once a frame, with one copy in view', () => {
    const instance = movedPoints([-179.9998, 0], -179.9999, -179.9997);
    for (let frame = 0; frame < 3; frame++) {
      const { draws, uploads } = nextFrame(instance);
      expect(draws.length, `the draws of rows moved in frame ${frame}`).toBeGreaterThan(0);
      for (const each of draws) {
        expect(each.center[0]).toBe(Math.fround(-179.9998));
        expect(each.rows).toEqual(rowsFor(instance, each.center));
      }
      // A program is given its uniforms again in the first draw of each frame, and only then
      expect(uploads, `the writes of the motion values in frame ${frame}`).toBe(1);
    }
    // A new operation is drawn about the same center from the frame after it
    const ids = instance.draw.features.list().map((f) => f.id);
    instance.engine.sketches.put({
      id: MOVE,
      edit: {
        kind: 'transform',
        target: ids,
        operation: { kind: 'translate', from: [0, 0], to: [3e-6, 0] },
      },
    });
    const { draws, uploads } = nextFrame(instance);
    expect(draws.length).toBeGreaterThan(0);
    expect(new Set(draws.map((each) => each.center[0])).size).toBe(1);
    for (const each of draws) expect(each.rows).toEqual(rowsFor(instance, each.center));
    expect(uploads).toBe(1);
  });
});
