// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Change 202: the box of an aggregate as the CPU reads it while a sketch moves rows of it
 * (`readAggregateBox`, `read-aggregates.ts`, through `CustomLayerInterface.getReadBox`), over the
 * readback of the tests (`CountedReadback` of `test-utils.ts`, which the instances of these tests are
 * given): the box of all of the selection, of its features with an area and of a set framed in a
 * color, against their shapes moved in float64; joined with the rows no sketch moves and with the
 * features framed one at a time; turned by the rotation of now; what is read in its place when there
 * is none; and that the values of a run of the gathering pass are worked out once
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX, drawPropertyKey } from '../../shared/properties.js';
import type { Feature, TransformOperation } from '../../shared/types/model.js';
import { createCountedInstance, gridPoints, readRowFeature } from '../../test-utils.js';
import { movedPositions } from '../sketch/drawn-inverse.js';
import type { AggregateAsked, ReadBox } from './read-aggregates.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = readonly [number, number, number, number];

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** A diamond: no position at a corner of its box */
function diamond(x: number, y: number, half: number): [number, number][] {
  return [
    [x - half, y],
    [x, y + half],
    [x + half, y],
    [x, y - half],
    [x - half, y],
  ];
}

const AREAS: readonly (readonly [number, number, number])[] = [
  [-0.5, 0.2, 0.2],
  [0.4, -0.3, 0.1],
];
const POINT: [number, number] = [0.9, 0.6];

/** Two diamonds and a point created, the drawing settled */
function shapes(instance: Instance): { areas: string[]; point: string; all: string[] } {
  const areas = AREAS.map(([x, y, half]) => {
    const geometry = { type: 'Polygon' as const, coordinates: [diamond(x, y, half)] };
    return instance.draw.features.create({ type: 'Polygon', geometry })?.id as string;
  });
  const geometry = { type: 'Point' as const, coordinates: POINT };
  const point = instance.draw.features.create({ type: 'Point', geometry })?.id as string;
  settle(instance);
  return { areas, point, all: [...areas, point] };
}

/** The positions moved by operations, one after the other */
function moved(
  positions: readonly (readonly number[])[],
  ...operations: TransformOperation[]
): [number, number][] {
  let out: Float64Array = Float64Array.from(positions.flat());
  for (const operation of operations) out = movedPositions(operation, out, false);
  return positions.map((_, i) => [out[i * 2], out[i * 2 + 1]]);
}

function boxOf(positions: readonly (readonly number[])[]): Box {
  const xs = positions.map(([x]) => x);
  const ys = positions.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The corners of a box: top left, top right, bottom right, bottom left */
function cornersOf([west, south, east, north]: Box): [number, number][] {
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

function expectNear(read: ArrayLike<number> | null | undefined, wanted: readonly number[]): void {
  expect(read).not.toBeNull();
  expect(read).toHaveLength(wanted.length);
  wanted.forEach((value, i) => {
    expect(read?.[i]).toBeCloseTo(value, 9);
  });
}

const shift: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.3, 0.1] };
const turn = (counterclockwiseDegrees: number): TransformOperation => ({
  kind: 'rotate',
  center: [0, 0],
  counterclockwiseDegrees,
});
const grow: TransformOperation = {
  kind: 'scale',
  center: [0, 0],
  eastFactor: 1.5,
  northFactor: 1.2,
  sizeFactor: 1.3,
};

/** The box read of an aggregate: there is one to read */
function readOf(instance: Instance, asked: AggregateAsked): ReadBox {
  const read = instance.engine.customLayer.getReadBox(asked);
  if (typeof read === 'string') throw new Error(`no box is read: ${read}`);
  return read;
}

/** The ID of the sketch of the select mode that moves the features (it holds a set of motion) */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

/** Moves features with the sketch of the select mode, as a drag does at every move */
function move(instance: Instance, target: readonly string[], operation: TransformOperation): void {
  instance.engine.sketches.put({
    id: MOVE,
    edit: { kind: 'transform', target: [...target], operation },
  });
}

const DIAMONDS = AREAS.map(([x, y, half]) => diamond(x, y, half));

describe('the box of an aggregate read back while a sketch moves rows of it', () => {
  it('is the box of the shapes as drawn: of all, of those with an area, of a set', () => {
    const instance = instanceOf();
    const { areas, point, all } = shapes(instance);
    instance.draw.highlights.set({ id: 'remote', target: [areas[1], point], color: '#e11d48' });
    instance.draw.selection.set('feature', all);
    settle(instance);
    const { customLayer, highlights } = instance.engine;
    expect(customLayer.getReadBox('selection')).toBe('held');
    move(instance, all, shift);
    // Before a frame gathers them, the box is the one from before the sketch
    expect(customLayer.getReadBox('selection')).toBe('held');
    instance.map.render();
    const read = readOf(instance, 'selection');
    expectNear(read.box, boxOf(moved([...DIAMONDS.flat(), POINT], shift)));
    expect(read.corners).toBeNull();
    expectNear(readOf(instance, 'areas').box, boxOf(moved(DIAMONDS.flat(), shift)));
    const [set] = highlights.list();
    expectNear(readOf(instance, set).box, boxOf(moved([...DIAMONDS[1], POINT], shift)));
  });

  it('is joined with the rows no sketch moves, and is level then', () => {
    const instance = instanceOf();
    const { areas, all } = shapes(instance);
    instance.draw.selection.set('feature', all);
    settle(instance);
    move(instance, [areas[0]], turn(30));
    instance.map.render();
    // The frame of the diamond turned is its box turned: the level box around it is joined
    const frame = moved(cornersOf(boxOf(DIAMONDS[0])), turn(30));
    const read = readOf(instance, 'selection');
    expectNear(read.box, boxOf([...frame, ...DIAMONDS[1], POINT]));
    expect(read.corners).toBeNull();
    expectNear(readOf(instance, 'areas').box, boxOf([...frame, ...DIAMONDS[1]]));
  });

  it('leans by the rotation of now, before a frame is drawn with it', () => {
    const instance = instanceOf();
    const { all } = shapes(instance);
    instance.draw.selection.set('feature', all);
    settle(instance);
    move(instance, all, turn(20));
    instance.map.render();
    const whole = cornersOf(boxOf([...DIAMONDS.flat(), POINT]));
    expectNear(readOf(instance, 'selection').corners, moved(whole, turn(20)).flat());
    move(instance, all, turn(50));
    const read = readOf(instance, 'selection');
    expectNear(read.corners, moved(whole, turn(50)).flat());
    expectNear(read.box, boxOf(moved(whole, turn(50))));
    expect(instance.readback.worked).toBe(1);
  });

  it('keeps the values of a scaling until those of now come', () => {
    const instance = instanceOf();
    const { all } = shapes(instance);
    instance.draw.selection.set('feature', all);
    settle(instance);
    move(instance, all, turn(20));
    instance.map.render();
    const turned = readOf(instance, 'selection').corners;
    // A scaling after the rotation: the part before is another one, and no frame gathered it yet
    move(instance, all, grow);
    expectNear(readOf(instance, 'selection').corners, Array.from(turned ?? []));
    instance.map.render();
    const read = readOf(instance, 'selection');
    expectNear(read.box, boxOf(moved([...DIAMONDS.flat(), POINT], grow)));
    expect(read.corners).toBeNull();
  });

  it('is of the selection and of the sketch there are: else the box held is read', () => {
    const instance = instanceOf();
    const { areas, point, all } = shapes(instance);
    instance.draw.selection.set('feature', all);
    settle(instance);
    move(instance, all, shift);
    instance.map.render();
    const { customLayer } = instance.engine;
    expect(customLayer.getReadBox('selection')).not.toBeTypeOf('string');
    // Another selection: the values are of the one before
    instance.draw.selection.set('feature', [point]);
    expect(customLayer.getReadBox('selection')).toBe('held');
    instance.map.render();
    expectNear(readOf(instance, 'selection').box, boxOf(moved([POINT, POINT], shift)));
    expect(customLayer.getReadBox('areas')).toBe('whole');
    // The rows are marked selected in a frame after its gathering pass: the next frame gathers them
    instance.draw.selection.set('feature', areas);
    instance.map.render();
    instance.map.render();
    expect(customLayer.getReadBox('areas')).not.toBeTypeOf('string');
    // The sketch gone: not read, before the next frame lets go of it too
    instance.engine.sketches.remove(MOVE);
    expect(customLayer.getReadBox('areas')).toBe('held');
    instance.map.render();
    expect(customLayer.getReadback()?.latest()).toBeNull();
  });

  it('holds the boxes of the features framed one at a time', () => {
    const instance = instanceOf();
    const { areas } = shapes(instance);
    const image = instance.draw.features.create({
      type: 'Image',
      geometry: { type: 'Point', coordinates: [0.8, 0.8] },
      properties: {
        [drawPropertyKey('imageWidth')]: 20,
        [drawPropertyKey('imageHeight')]: 10,
        [drawPropertyKey('createdZoom')]: 10,
      },
    })?.id as string;
    instance.draw.selection.set('feature', [areas[0], image]);
    settle(instance);
    move(instance, [areas[0], image], shift);
    instance.map.render();
    const { context } = instance.engine;
    const feature = context.drawn.over(readRowFeature(instance.store, image)) as Feature;
    const extensions = context.selectionScope.extensions;
    const frame = context.drawn.frameBoxes([feature], extensions).boxOf(feature);
    const of = frame ? [frame.topLeft, frame.topRight, frame.bottomRight, frame.bottomLeft] : [];
    expect(of).toHaveLength(4);
    const wanted = boxOf([...moved(DIAMONDS[0], shift), ...of]);
    expectNear(readOf(instance, 'selection').box, wanted);
    expectNear(readOf(instance, 'areas').box, wanted);
  });

  it('is read of many features selected', () => {
    const instance = instanceOf();
    const { areas } = shapes(instance);
    const many = (instance.draw.features.createMany(gridPoints(1_100)) ?? []).map(({ id }) => id);
    instance.draw.selection.set('feature', [...areas, ...many]);
    settle(instance);
    move(instance, [...areas, ...many], turn(10));
    instance.map.render();
    const at = gridPoints(1_100).map(({ geometry }) => geometry.coordinates);
    const whole = cornersOf(boxOf([...DIAMONDS.flat(), ...at]));
    expectNear(readOf(instance, 'selection').corners, moved(whole, turn(10)).flat());
    const second = cornersOf(boxOf(DIAMONDS.flat()));
    expectNear(readOf(instance, 'areas').corners, moved(second, turn(10)).flat());
  });
});

describe('the readback of the tests', () => {
  it('works the values out once for a run of the gathering pass, however often they are read', () => {
    const instance = instanceOf();
    const { all } = shapes(instance);
    instance.draw.selection.set('feature', all);
    settle(instance);
    const { readback } = instance;
    // Nothing moves: nothing is read
    expect([readback.worked, readback.positionsMoved]).toEqual([0, 0]);
    for (let i = 1; i <= 5; i++) {
      move(instance, all, { kind: 'translate', from: [0, 0], to: [i * 0.1, 0] });
      instance.map.render();
      readback.latest();
      readback.latest();
      expect(readback.worked).toBe(i);
      // The five positions of each diamond and that of the point
      expect(readback.positionsMoved).toBe(i * 11);
    }
  });
});
