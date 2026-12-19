// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The motion of the sets of the rows moved (`TableMotion.frame`) when two copies of the world are
 * in view, on the GL that counts its calls: each copy is drawn about the center of its own camera,
 * so the motion of a set is written again for each copy within a frame, and with one copy in view
 * it is written only when it changes, and given to the program once a frame, as before
 *
 * The program of the frames of the rows works about another center: C, the copy of the point the
 * extents were written about (A) nearest the center of the camera of the copy drawn, to which it
 * adds C less that center. Its motions are those of C, on each copy
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { Draw, TransformOperation } from '../../index.js';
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

/** The values of the motions of the sets a program is given */
type MotionValues = Readonly<Record<'rows' | 'from' | 'to', Float32Array>>;

/**
 * A draw of the frames of rows a set moves: the center of the camera, C less that center with the
 * turns from C to A (`u_extent_shift`), and the motions its program had
 */
interface FramedDraw extends MotionValues {
  readonly center: readonly [number, number];
  readonly shift: readonly number[];
}

/**
 * The counting GL seen through a wrapper that keeps, for each program, the center of the camera
 * (`u_center_lnglat`), the sets read (`u_motion_sets`) and the motion values (`u_motion_rows`) last
 * written to it; it records the draws of a program that reads a set, and the program of each write
 * of the motion values. The programs that draw the boxes of the extents (the frames of the rows, the
 * boxes and the handles) are left out: they read the part of a motion after its last scaling too
 * (`u_after_*`), and work about a point of their own; the draws of the frames of the rows among
 * them, which read `u_extent_shift`, are recorded apart
 */
function motionGL() {
  const draws: MovedDraw[] = [];
  const framed: FramedDraw[] = [];
  /** The program of each write of the motion values */
  const uploads: unknown[] = [];
  const names = new WeakMap<object, string>();
  /** The programs that draw the boxes of the extents */
  const boxes = new Set<unknown>();
  const programs = new Map<
    unknown,
    {
      center?: [number, number];
      sets: number;
      rows?: Float32Array;
      from?: Float32Array;
      to?: Float32Array;
      shift?: number[];
    }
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
      uniform3f: (location, ...values) => {
        if (names.get(location as object) === 'u_extent_shift') {
          stateOf(current).shift = values as number[];
        }
        return call('uniform3f')(location, ...values);
      },
      uniform4fv: (location, value) => {
        const name = names.get(location as object);
        const values = () => Float32Array.from(value as ArrayLike<number>);
        if (name === 'u_motion_rows') {
          stateOf(current).rows = values();
          uploads.push(current);
        }
        if (name === 'u_motion_from') stateOf(current).from = values();
        if (name === 'u_motion_to') stateOf(current).to = values();
        return call('uniform4fv')(location, value);
      },
    };
    for (const name of ['drawArraysInstanced', 'drawElementsInstanced']) {
      tracked[name] = (...args) => {
        const state = programs.get(current);
        if (boxes.has(current)) {
          const { sets = 0, center, shift, rows, from, to } = state ?? {};
          if ((sets & 0xff) !== 0 && center && shift && rows && from && to) {
            framed.push({ center, shift, rows, from, to });
          }
          return call(name)(...args);
        }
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
  return { wrap, draws, framed, uploads };
}

const instances: Draw[] = [];

afterEach(() => {
  for (const draw of instances.splice(0)) draw.destroy();
});

/**
 * An instance on a map stub that draws on the counting GL seen through `motionGL`, its camera at
 * `center` and zoom 18, its view from `west` to `east`: 20 points just east of the antimeridian,
 * selected and moved by the sketch of the select mode (east when no operation is given)
 */
function movedPoints(
  center: [number, number],
  west: number,
  east: number,
  operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [2e-6, 0] },
) {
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
  const look = (center: [number, number], west: number, east: number): void => {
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
  };
  look(center, west, east);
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
    edit: { kind: 'transform', target: ids, operation },
  });
  settle(map, draw);
  return { engine, map, draw, look, ...tracked };
}

/** Draws frames until the drawing has no work left */
function settle(map: ReturnType<typeof createDrawingMapStub>, draw: Draw): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The motion values of set 1 as the drawing moves it now, written for a center */
function valuesFor(
  instance: ReturnType<typeof movedPoints>,
  center: readonly [number, number],
): MotionUniformValues {
  const of = instance.engine.customLayer.getTableRenderer()?.motion.extentMotionOf(1);
  if (!of) throw new Error('set 1 has no motion');
  const values = new MotionUniformValues();
  values.writeSet(1, of.operation, center, of.fallback, of.under);
  return values;
}

/** The motion values of the rows for a center of the camera */
const rowsFor = (instance: ReturnType<typeof movedPoints>, center: readonly [number, number]) =>
  valuesFor(instance, center).rows;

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

  it('is written for the frames of the rows about the copy of A nearest the camera of each', () => {
    // Scaled about a point some way off, so that the motions of two centers are told apart
    const operation: TransformOperation = {
      kind: 'scale',
      center: [-179.9, 0.02],
      eastFactor: 1.001,
      northFactor: 0.999,
      sizeFactor: 1,
    };
    const instance = movedPoints([-179.99995, 0], -180.002, -179.998, operation);
    const anchor = instance.engine.customLayer.getRowExtents()?.anchor;
    if (!anchor) throw new Error('no extents are written');
    // The camera moves on a little: A stays, and is the center of no camera
    instance.look([-179.9998, 0.0005], -180.00185, -179.99785);
    const drawn = instance.framed.length;
    instance.map.render();
    expect(instance.engine.customLayer.getRowExtents()?.anchor).toEqual(anchor);
    const framed = instance.framed.slice(drawn);
    expect(new Set(framed.map((each) => each.center[0])).size).toBe(2);
    for (const { center, shift, rows, from, to } of framed) {
      const turn = 360 * Math.round((center[0] - anchor[0]) / 360);
      const about = [anchor[0] + turn, anchor[1]] as const;
      expect(Math.abs(about[0] - center[0])).toBeGreaterThan(1e-5);
      const name = `the frames drawn about ${center[0]}`;
      const values = valuesFor(instance, about);
      expect(rows, name).toEqual(values.rows);
      expect(from, name).toEqual(values.from);
      expect(to, name).toEqual(values.to);
      // What the program adds to come to the center of the camera, and the turns back to A
      expect(shift[0], name).toBeCloseTo(about[0] - center[0], 10);
      expect(shift[1], name).toBeCloseTo(about[1] - center[1], 10);
      expect(shift[2], name).toBeCloseTo(-turn, 10);
    }
  });
});
