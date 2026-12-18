// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of a set of motion the drawing in one draw on the flat map moves by the motion of the
 * set, by the kind of its operation (user decision 9): every row reads a move, a rotation and a
 * scaling of one factor, a dashed or dotted line and a polygon with a dashed outline too (their
 * patterns slide less than half a dash or a gap) and a Circle too (its ring placed about its center
 * moved, `row-motion-ring.test.ts`). The drawing packs no row as drawn then; the motion a draw of
 * a chunk is given carries the set for every kind of row, a Circle included. A scaling of other
 * factors along the east and the north may slide the patterns past half a dash or a gap (user
 * decision 11, `row-motion-dash.ts`): the dashed and dotted lines and the polygons with a dashed
 * outline are packed as drawn then, and every other row still reads the set. A change of the kind
 * of the operation of a sketch packs again only those rows, and a change of the operation alone
 * writes no row.
 *
 * A layer of Circles of 20 km and points moved from Tokyo to Sapporo: at zoom 18 the rings placed
 * about the centers moved would lie more than half a pixel from the rings written, and the drawing
 * draws each Circle as it is drawn, at Sapporo, packed as drawn; a change of the operation alone
 * writes the Circles again and no other row, as many whatever the number of the points. At zoom 10
 * the drawing reads the set for them, and a change of the zoom alone moves them from one to the
 * other.
 *
 * And the work of a change of the operation alone of a rotation and of a scaling of a layer of
 * points, as that of a move: the rows read, the objects made, the chunks built and the rows
 * written in place do not grow with the points.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransformOperation } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import {
  createCountedInstance,
  expectNotProportional,
  gridPoints,
  WORK_SCENES,
  WORK_SIZES,
  workDuring,
} from '../../test-utils.js';
import { RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import type { TableLayerRenderer } from './table-retained.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function rendererOf(instance: Instance): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** The kinds of the features of the layer, in turn */
const KINDS = ['point', 'line', 'dashed', 'dotted', 'area', 'dashedArea', 'circle'] as const;
type Kind = (typeof KINDS)[number];

/** The features of the layer: more than an extension moves without a set */
const COUNT = 1_100;

/** A feature of a kind at a place of the grid */
function featureOf(kind: Kind, x: number, y: number): unknown {
  const line = [
    [x, y],
    [x + 0.02, y + 0.01],
    [x + 0.03, y],
  ];
  const ring = [
    [x, y],
    [x + 0.02, y],
    [x + 0.02, y + 0.02],
    [x, y + 0.02],
    [x, y],
  ];
  switch (kind) {
    case 'point':
      return { type: 'Point', geometry: { type: 'Point', coordinates: [x, y] } };
    case 'line':
      return { type: 'LineString', geometry: { type: 'LineString', coordinates: line } };
    case 'dashed':
    case 'dotted':
      return {
        type: 'LineString',
        geometry: { type: 'LineString', coordinates: line },
        style: { lineStyle: kind },
      };
    case 'area':
      return { type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
    case 'dashedArea':
      return {
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [ring] },
        style: { lineStyle: 'dashed', strokeWidth: 2 },
      };
    case 'circle':
      return {
        type: 'Circle',
        geometry: { type: 'Point', coordinates: [x, y] },
        properties: { [`${DRAW_PROPERTY_PREFIX}radiusMeters`]: 500 },
      };
  }
}

/** An instance with the layer of every kind of feature, and the kind of each by its ID */
function mixedScene() {
  const instance = createCountedInstance();
  instances.push(instance);
  const inputs: unknown[] = [];
  const kinds: Kind[] = [];
  for (let i = 0; i < COUNT; i++) {
    const kind = KINDS[i % KINDS.length];
    kinds.push(kind);
    inputs.push(featureOf(kind, -1 + (i % 40) * 0.05, -1 + Math.floor(i / 40) * 0.05));
  }
  const made = instance.draw.features.createMany(inputs as never) as unknown as Array<{
    id: string;
  }>;
  const kindOf = new Map(made.map((feature, i) => [feature.id, kinds[i]]));
  settle(instance);
  const draws = vi.spyOn(RowsRenderer.prototype, 'drawRange');
  return { instance, kindOf, draws };
}

/** Moves the layer with the sketch of an extension (it names more features than are kept) */
function put(instance: Instance, operation: TransformOperation): void {
  instance.engine.sketches.put({
    id: 'turn',
    edit: {
      kind: 'transform',
      target: { layerIds: [instance.draw.layers.list()[0].id] },
      operation,
    },
  });
}

/** The kinds of the rows the drawing packs as drawn for set 3, with their counts */
function exceptionKinds(instance: Instance, kindOf: Map<string, Kind>): Map<Kind, number> {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  if (!base) throw new Error('the instance has no rows');
  const out = new Map<Kind, number>();
  for (const ref of rendererOf(instance).motion.cachedRowsOf(3)) {
    const kind = kindOf.get(base.idOf(ref) as string);
    if (kind) out.set(kind, (out.get(kind) ?? 0) + 1);
  }
  return out;
}

/** The motions the draws of the last frame that read set 3 were given */
function motionsOfSet(draws: ReturnType<typeof mixedScene>['draws']): RowsMotion[] {
  const out: RowsMotion[] = [];
  for (const call of draws.mock.calls) {
    const motion = call[9] as RowsMotion | undefined;
    if (motion && (motion.sets & (1 << 3)) !== 0) out.push(motion);
  }
  return out;
}

const TRANSLATE: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.1, 0] };
const ROTATE: TransformOperation = { kind: 'rotate', center: [0, 0], counterclockwiseDegrees: 20 };
const SCALE: TransformOperation = {
  kind: 'scale',
  center: [0, 0],
  eastFactor: 1.6,
  northFactor: 1.2,
  sizeFactor: 1.4,
};
const UNIFORM: TransformOperation = {
  kind: 'scale',
  center: [0, 0],
  eastFactor: 1.4,
  northFactor: 1.4,
  sizeFactor: 1.4,
};

/** The rows whose patterns a scaling of other factors along the east and the north may slide */
const DASHED_KINDS: readonly Kind[] = ['dashed', 'dashedArea', 'dotted'];

describe('the rows the drawing in one draw on the flat map moves by the motion of a set', () => {
  for (const [name, operation] of [
    ['a move', TRANSLATE],
    ['a rotation', ROTATE],
    ['a scaling of one factor', UNIFORM],
  ] as const) {
    it(`are every row, the dashed and dotted ones and the Circles too, for ${name}`, () => {
      const { instance, kindOf, draws } = mixedScene();
      put(instance, operation);
      settle(instance);
      expect(instance.engine.sketches.motionSets.holderOf(3)).toBe('turn');
      expect([...exceptionKinds(instance, kindOf).keys()]).toEqual([]);
      draws.mockClear();
      instance.map.render();
      const motions = motionsOfSet(draws);
      expect(motions.length).toBeGreaterThan(0);
      for (const motion of motions) expect(motion.shapes & (1 << 3)).not.toBe(0);
    });
  }

  it('are every row but the dashed and dotted ones for a scaling of other factors along the east and the north', () => {
    const { instance, kindOf, draws } = mixedScene();
    put(instance, SCALE);
    settle(instance);
    expect(instance.engine.sketches.motionSets.holderOf(3)).toBe('turn');
    const exceptions = exceptionKinds(instance, kindOf);
    expect([...exceptions.keys()].sort()).toEqual(DASHED_KINDS);
    for (const kind of DASHED_KINDS) {
      const count = [...kindOf.values()].filter((each) => each === kind).length;
      expect(exceptions.get(kind), `the ${kind} rows packed as drawn`).toBe(count);
    }
    draws.mockClear();
    instance.map.render();
    const motions = motionsOfSet(draws);
    expect(motions.length).toBeGreaterThan(0);
    for (const motion of motions) {
      expect(motion.shapes & (1 << 3)).not.toBe(0);
      expect(motion.dashed & (1 << 3), 'the dashed rows read the set').toBe(0);
    }
  });

  it('are packed as placed whatever the kind of the operation of the sketch becomes, but the dashed ones under a scaling of other factors', () => {
    const { instance, kindOf } = mixedScene();
    for (const operation of [TRANSLATE, ROTATE, UNIFORM, SCALE, TRANSLATE]) {
      put(instance, operation);
      settle(instance);
      const keys = [...exceptionKinds(instance, kindOf).keys()].sort();
      expect(keys).toEqual(operation === SCALE ? DASHED_KINDS : []);
    }
    // The set was kept through the changes of the kind
    expect(instance.engine.sketches.motionSets.holderOf(3)).toBe('turn');
  });

  it('are written in place none of them at a change of the operation alone', () => {
    const { instance } = mixedScene();
    put(instance, ROTATE);
    settle(instance);
    const { stats } = rendererOf(instance);
    const inPlace = stats.rowsWrittenInPlace;
    put(instance, { ...ROTATE, counterclockwiseDegrees: 25 });
    settle(instance);
    put(instance, { ...UNIFORM, eastFactor: 1.3, northFactor: 1.3, sizeFactor: 1.3 });
    settle(instance);
    expect(rendererOf(instance).motion.cachedRowsOf(3).length).toBe(0);
    expect(stats.rowsWrittenInPlace - inPlace).toBe(0);
  });
});

const TOKYO: [number, number] = [139.7, 35.68];
const SAPPORO: [number, number] = [141.3544, 43.0621];

/** The Circles of the layer moved from Tokyo to Sapporo */
const CIRCLES = 60;

/** Shows the map at a zoom from now on */
function zoomTo(instance: Instance, zoom: number): void {
  Object.assign(instance.map.map as object, { getZoom: () => zoom });
}

/**
 * An instance with a layer of `points` points and `CIRCLES` Circles of 20 km around Tokyo, moved
 * to Sapporo by the sketch of an extension (it holds set 3), and the IDs of the Circles, at a zoom
 */
function sapporoScene(points: number, zoom = 18) {
  const instance = createCountedInstance();
  instances.push(instance);
  zoomTo(instance, zoom);
  const inputs: unknown[] = [];
  for (let i = 0; i < points; i++) {
    inputs.push({
      type: 'Point',
      geometry: {
        type: 'Point',
        coordinates: [TOKYO[0] - 0.5 + (i % 50) * 0.02, TOKYO[1] - 0.5 + Math.floor(i / 50) * 0.01],
      },
    });
  }
  for (let i = 0; i < CIRCLES; i++) {
    inputs.push({
      type: 'Circle',
      geometry: {
        type: 'Point',
        coordinates: [TOKYO[0] + (i % 10) * 0.05, TOKYO[1] + Math.floor(i / 10) * 0.05],
      },
      properties: { [`${DRAW_PROPERTY_PREFIX}radiusMeters`]: 20_000 },
    });
  }
  const made = instance.draw.features.createMany(inputs as never) as unknown as Array<{
    id: string;
  }>;
  settle(instance);
  put(instance, { kind: 'translate', from: TOKYO, to: SAPPORO });
  settle(instance);
  expect(instance.engine.sketches.motionSets.holderOf(3)).toBe('turn');
  return { instance, circles: made.slice(points).map((feature) => feature.id) };
}

describe('a layer of Circles moved from Tokyo to Sapporo by a set of motion', () => {
  it('draws each Circle as it is drawn at zoom 18, at Sapporo, and no other row so', () => {
    const { instance, circles } = sapporoScene(1_100);
    const { motion } = rendererOf(instance);
    const base = drawnRowsOf(instance.engine.context.store.getTables());
    if (!base) throw new Error('the instance has no rows');
    const listed = new Set(motion.cachedRowsOf(3).map((ref) => base.idOf(ref)));
    expect([...listed].sort()).toEqual([...circles].sort());
    const read = new Float64Array(4);
    const drawn = new Float64Array(4);
    for (const id of circles) {
      const place = base.placeOf(base.refOfId(id) as number);
      if (!place) throw new Error(`${id} has no row`);
      expect(motion.reader.boxOf(place.group, place.row, read)).toBe(true);
      expect(motion.drawn.boxOf(place.group, place.row, drawn)).toBe(true);
      expect([...read]).toEqual([...drawn]);
      // At Sapporo, where the document holds it at Tokyo
      expect(read[1]).toBeGreaterThan(42);
    }
  });

  it('writes the Circles again at a change of the operation alone, whatever the points', () => {
    const written = [1_100, 4_400].map((points) => {
      const { instance } = sapporoScene(points);
      const { stats } = rendererOf(instance);
      const inPlace = stats.rowsWrittenInPlace;
      put(instance, { kind: 'translate', from: TOKYO, to: [SAPPORO[0] + 0.1, SAPPORO[1]] });
      settle(instance);
      return stats.rowsWrittenInPlace - inPlace;
    });
    expect(written).toEqual([CIRCLES, CIRCLES]);
  });

  it('reads the set for the Circles at zoom 10, and a change of the zoom alone changes it', () => {
    const { instance, circles } = sapporoScene(1_100, 10);
    const { motion, stats } = rendererOf(instance);
    expect(motion.cachedRowsOf(3)).toEqual([]);
    const inPlace = stats.rowsWrittenInPlace;
    // The frame at the new zoom asks for another, which writes the Circles before it is drawn
    zoomTo(instance, 18);
    instance.map.render();
    settle(instance);
    expect(motion.cachedRowsOf(3).length).toBe(circles.length);
    zoomTo(instance, 10);
    instance.map.render();
    settle(instance);
    expect(motion.cachedRowsOf(3)).toEqual([]);
    // The Circles alone, written as drawn then as placed
    expect(stats.rowsWrittenInPlace - inPlace).toBe(2 * CIRCLES);
  });
});

/** What a change of the operation alone of a sketch of the select mode did */
interface TurnWork {
  rowsTouched: number;
  objectsCreated: number;
  chunksBuilt: number;
  rowsWrittenInPlace: number;
  set: number;
}

const measured = new Map<string, TurnWork>();

/**
 * The work of a change of the operation alone of a sketch of the select mode (it holds set 1)
 * that turns or scales the layer of `size` points, nothing selected
 */
function turnWork(kind: 'rotate' | 'scale', size: number): TurnWork {
  const key = `${kind}|${size}`;
  const known = measured.get(key);
  if (known) return known;
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  draw.features.createMany(gridPoints(size));
  settle(instance);
  const layerIds = [draw.layers.list()[0].id];
  const operationOf = (k: number): TransformOperation =>
    kind === 'rotate'
      ? { kind, center: [0, 0], counterclockwiseDegrees: 10 * k }
      : { kind, center: [0, 0], eastFactor: 1 + k / 10, northFactor: 1 + k / 20, sizeFactor: 1 };
  const put = (k: number): void => {
    engine.sketches.put({
      id: `${DRAW_PROPERTY_PREFIX}turn`,
      edit: { kind: 'transform', target: { layerIds }, operation: operationOf(k) },
    });
  };
  // Added: its targets are told once
  put(1);
  settle(instance);
  const { stats } = rendererOf(instance);
  const built = stats.chunksBuilt;
  const inPlace = stats.rowsWrittenInPlace;
  const work = workDuring(instance.counts, () => {
    put(2);
    instance.map.render();
  });
  const result = {
    rowsTouched: work.rowsTouched,
    objectsCreated: work.objectsCreated,
    chunksBuilt: stats.chunksBuilt - built,
    rowsWrittenInPlace: stats.rowsWrittenInPlace - inPlace,
    set: engine.sketches.motionSets.holderOf(1) === `${DRAW_PROPERTY_PREFIX}turn` ? 1 : 0,
  };
  measured.set(key, result);
  return result;
}

for (const kind of ['rotate', 'scale'] as const) {
  describe(`${WORK_SCENES.dragFrame}: a change of the operation alone of a ${kind} with a set`, () => {
    it('holds a set at both sizes (a sketch of the select mode)', () => {
      expect(turnWork(kind, WORK_SIZES.small).set).toBe(1);
      expect(turnWork(kind, WORK_SIZES.large).set).toBe(1);
    });

    it('reads as many rows of the Store', () => {
      expectNotProportional((size) => turnWork(kind, size).rowsTouched, 'the rows read', {
        zero: true,
      });
    });

    it('makes as many objects', () => {
      expectNotProportional((size) => turnWork(kind, size).objectsCreated, 'the objects made', {
        zero: true,
      });
    });

    it('builds no chunk', () => {
      expectNotProportional((size) => turnWork(kind, size).chunksBuilt, 'the chunks built', {
        zero: true,
      });
    });

    it('writes no row in place', () => {
      expectNotProportional((size) => turnWork(kind, size).rowsWrittenInPlace, 'the rows written', {
        zero: true,
      });
    });
  });
}
