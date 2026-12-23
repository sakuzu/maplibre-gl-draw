// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Where the edge pass of the extents takes the chunks packed on turns from, on a GL that keeps the
 * uniforms: the origin of each on the turn nearest A, with that turn, and the run made again when
 * the origin comes on another turn because A moved, but not when it is a whole turn away for the
 * same A
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { Draw } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createStore } from '../../store/index.js';
import { gpuOf, lookAt, settle } from '../../test-support/turns.js';
import { createCountingGL, createDrawingMapStub } from '../../test-utils.js';
import { EXTENT_PASS_VERTEX_SOURCE } from './extent-pass.js';

const instances: Draw[] = [];

afterEach(() => {
  for (const draw of instances.splice(0)) draw.destroy();
});

/** Where the pass took a chunk from: its origin less A, and the turns taken from its origin */
interface TakenFrom {
  readonly origin: readonly number[];
  readonly turn: number;
}

/** An instance whose GL keeps what the edge pass is given of each chunk it draws */
function trackedInstance() {
  const base = createCountingGL().gl as unknown as Record<string, unknown>;
  const names = new WeakMap<object, string>();
  const call = (name: string) => base[name] as (...args: unknown[]) => unknown;
  const draws: TakenFrom[] = [];
  const held: { origin?: number[]; turn?: number } = {};
  const tracked: Record<string, (...args: unknown[]) => unknown> = {
    getUniformLocation: (program, name) => {
      const location = call('getUniformLocation')(program, name) as object;
      names.set(location, name as string);
      return location;
    },
    uniform2f: (location, ...values) => {
      if (names.get(location as object) === 'u_extent_origin') held.origin = values as number[];
      return call('uniform2f')(location, ...values);
    },
    uniform1f: (location, value) => {
      if (names.get(location as object) === 'u_extent_turn') held.turn = value as number;
      return call('uniform1f')(location, value);
    },
    drawArraysInstanced: (...args) => {
      const { origin, turn } = held;
      if (origin && turn !== undefined) draws.push({ origin, turn });
      held.origin = undefined;
      held.turn = undefined;
      return call('drawArraysInstanced')(...args);
    },
  };
  const gl = new Proxy(base, {
    get: (_target, prop) => (typeof prop === 'string' && tracked[prop]) || base[prop as string],
  }) as unknown as WebGL2RenderingContext;
  const map = createDrawingMapStub(gl);
  const options = { store: createStore() };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  instances.push(draw);
  return { map, engine, draw, draws };
}

type Instance = ReturnType<typeof trackedInstance>;

/** Points selected and moved by the sketch of the select mode, seen in a view at zoom 18 */
function movedPoints(places: ReadonlyArray<[number, number]>, view: [number, number]) {
  const instance = trackedInstance();
  lookAt(instance, view, 18, undefined, [-0.002, 0.002]);
  const ids = (
    instance.draw.features.createMany(
      places.map((coordinates) => ({
        type: 'Point' as const,
        geometry: { type: 'Point' as const, coordinates },
      })),
    ) ?? []
  ).map(({ id }) => id);
  instance.draw.selection.set('feature', ids);
  settle(instance);
  move(instance, ids, 1e-6);
  settle(instance);
  return { instance, ids };
}

/** Moves features to the east with the sketch of the select mode */
function move({ engine }: Instance, target: string[], degrees: number): void {
  engine.sketches.put({
    id: `${DRAW_PROPERTY_PREFIX}move`,
    edit: {
      kind: 'transform',
      target,
      operation: { kind: 'translate', from: [0, 0], to: [degrees, 0] },
    },
  });
}

/** The extents of the instance, with A */
function extentsOf({ engine }: Instance) {
  const extents = engine.customLayer.getRowExtents();
  if (!extents?.anchor) throw new Error('the edge pass did not run');
  return { runs: extents.passRuns.edge, anchor: extents.anchor };
}

const ACROSS: ReadonlyArray<[number, number]> = [
  [179.9999, 0],
  [-179.9999, 0],
];

describe('the origin the edge pass takes a chunk from', () => {
  for (const [side, view] of [
    ['west', [179.998, 180.0019]],
    ['east', [-180.0019, -179.998]],
  ] as const) {
    it(`is on the turn nearest A, with the turns it was moved: seen from the ${side}`, () => {
      const { instance, ids } = movedPoints(ACROSS, [...view]);
      const { anchor } = extentsOf(instance);
      const { origin } = gpuOf(instance, ids[0]).data;
      expect(instance.draws.length).toBeGreaterThan(0);
      const { origin: from, turn } = instance.draws[instance.draws.length - 1];
      expect(turn).toBeCloseTo(Math.round((origin[0] - anchor[0]) / 360), 12);
      expect(Math.abs(origin[0] - 360 * turn - anchor[0])).toBeLessThanOrEqual(180);
      expect(from[0]).toBeCloseTo(origin[0] - 360 * turn - anchor[0], 12);
      expect(from[1]).toBeCloseTo(origin[1] - anchor[1], 12);
    });
  }

  it('is taken back by the shader from the turn a part is packed on to where it is stored', () => {
    // A position is packed at its longitude plus 360 k, about an origin the pass moves back by 360
    // times the turn of the uniform: what is left to take is the turns of k past that one. The
    // counting GL runs no shader, so the sign is read from its text
    expect(EXTENT_PASS_VERTEX_SOURCE).toContain('d.x -= 360.0 * (float(turn) - u_extent_turn);');
    const [stored, k, origin, anchor] = [-179.9, 1, 180, -180];
    const turn = Math.round((origin - anchor) / 360);
    const offset = stored + 360 * k - origin;
    const d = offset + (origin - 360 * turn - anchor);
    expect(d - 360 * (k - turn)).toBeCloseTo(stored - anchor, 9);
  });

  it('keeps the run for a chunk whose origin comes a turn away, which gives the same values', () => {
    const { instance, ids } = movedPoints(ACROSS, [179.998, 180.0019]);
    const { runs } = extentsOf(instance);
    const { data } = gpuOf(instance, ids[0]);
    const [lng, lat] = data.origin;
    for (const turns of [1, -1]) {
      Object.assign(data, { origin: [lng + 360 * turns, lat] });
      instance.map.render();
      expect(extentsOf(instance).runs, `${turns} turns away`).toBe(runs);
    }
    // An origin elsewhere gives others
    Object.assign(data, { origin: [lng + 1e-4, lat] });
    instance.map.render();
    expect(extentsOf(instance).runs).toBe(runs + 1);
  });

  it('runs the pass again when it comes on another turn as A moves, and once', () => {
    // The rows moved span 220 degrees, so A is on the copy of the camera as it is given
    const places: ReadonlyArray<[number, number]> = [
      [100, 0],
      [-120, 0],
    ];
    const { instance, ids } = movedPoints(places, [99.998, 100.002]);
    const { origin } = gpuOf(instance, ids[0]).data;
    expect(origin[0]).toBeCloseTo(100, 2);
    expect(instance.draws[instance.draws.length - 1].turn).toBe(0);
    const before = extentsOf(instance);
    // The camera, and A with it, more than 180 degrees from the origin, the chunk out of the view
    lookAt(instance, [-90.002, -89.998], 18, undefined, [-0.002, 0.002]);
    move(instance, ids, 2e-6);
    settle(instance);
    const after = extentsOf(instance);
    expect(after.runs).toBe(before.runs + 1);
    expect(gpuOf(instance, ids[0]).data.origin).toEqual(origin);
    const last = instance.draws[instance.draws.length - 1];
    expect(after.anchor[0]).toBeCloseTo(-90, 9);
    expect(last.turn).toBe(1);
    expect(last.origin[0]).toBeCloseTo(origin[0] - 360 + 90, 9);
    for (let frame = 0; frame < 3; frame++) instance.map.render();
    expect(extentsOf(instance).runs).toBe(after.runs);
  });
});
