// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Change 202: the boxes the CPU reads (`read-aggregates.ts`) while a sketch stands still and what is
 * beside the rows it moves changes, over the readback of the tests (`CountedReadback` of
 * `test-utils.ts`): a set framed in a color put again, the same features selected again, a feature no
 * sketch moves written. The box read stays that of the features as they are drawn. And a set put
 * again with as many other features while a sketch moves them: its box and the rows gathered for it
 * are those of the features it holds now
 */

import { afterEach, describe, expect, it } from 'vitest';
import { selectedFeaturesAsDrawn, selectionFrameBoxes } from '../../modes/select/hit-helpers.js';
import { DRAW_PROPERTY_PREFIX, drawPropertyKey } from '../../shared/properties.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { FLOATS_PER_ROW } from '../ui/bulk-frames-instances.js';
import type { BoundingBoxCoords } from '../ui/selection-ui/index.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Sides = readonly [number, number, number, number];

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(): Instance {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instance.engine.map.getZoom = () => Math.log2((360 * 100) / 512);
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

function create(instance: Instance, features: unknown[]): string[] {
  const made = instance.draw.features.createMany(features as never) ?? [];
  return made.map(({ id }) => id);
}

/** A square of 0.2 degrees, its west and south side at a position */
const squareAt = (x: number, y: number) => ({
  type: 'Polygon',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [x, y],
        [x + 0.2, y],
        [x + 0.2, y + 0.2],
        [x, y + 0.2],
        [x, y],
      ],
    ],
  },
});

const imageAt = (x: number, y: number) => ({
  type: 'Image',
  geometry: { type: 'Point', coordinates: [x, y] },
  properties: {
    [drawPropertyKey('imageWidth')]: 60,
    [drawPropertyKey('imageHeight')]: 40,
    [drawPropertyKey('createdZoom')]: 7,
  },
});

/** Moves features east by a sketch: of the select mode, which holds a set of motion, unless told */
function moveEast(
  instance: Instance,
  target: readonly string[],
  degrees: number,
  id = `${DRAW_PROPERTY_PREFIX}move`,
): void {
  instance.engine.sketches.put({
    id,
    edit: {
      kind: 'transform',
      target: [...target],
      operation: { kind: 'translate', from: [0, 0], to: [degrees, 0] },
    },
    isBeingWritten: false,
  });
}

function sidesOf(box: BoundingBoxCoords | null): Sides {
  if (!box) throw new Error('there is no box');
  return [box.topLeft[0], box.bottomRight[1], box.bottomRight[0], box.topLeft[1]];
}

/** The box the handles of the selection are hit on */
function selectionBox(instance: Instance): Sides {
  const { customLayer, context } = instance.engine;
  const many = customLayer.getManySelection();
  if (many) return sidesOf(many.bbox);
  const features = selectedFeaturesAsDrawn(context);
  const getSelectionFrames = customLayer.getSelectionFrames.bind(customLayer);
  return sidesOf(
    selectionFrameBoxes({ ...context, getSelectionFrames }, features).wholeOf(features),
  );
}

/** The box of features from their shapes drawn, one at a time */
function drawnBox(instance: Instance, ids: readonly string[]): Sides {
  const { drawn, store, selectionScope } = instance.engine.context;
  const features = ids.flatMap((id) => store.getFeature(id) ?? []).map((each) => drawn.over(each));
  return sidesOf(drawn.frameBoxes(features, selectionScope.extensions).wholeOf(features));
}

function expectNear(read: readonly number[] | null, wanted: Sides): void {
  expect(read).toHaveLength(4);
  wanted.forEach((value, i) => {
    expect(read?.[i]).toBeCloseTo(value, 9);
  });
}

describe('the boxes read while a sketch stands still', () => {
  it('are of a set framed in a color put again in another color', () => {
    const instance = instanceOf();
    const ids = create(instance, [squareAt(0, 0), squareAt(1, 1)]);
    const { highlights } = instance.draw;
    highlights.set({ id: 'set', target: ids, color: '#ff0000' });
    moveEast(instance, ids, 0.5);
    settle(instance);
    expectNear(highlights.getBBox('set'), [0.5, 0, 1.7, 1.2]);
    for (const color of ['#00ff00', '#0000ff']) {
      highlights.set({ id: 'set', target: ids, color });
      settle(instance);
      expectNear(highlights.getBBox('set'), [0.5, 0, 1.7, 1.2]);
    }
  });

  it('are of the same many features selected again, and of their layer', () => {
    const instance = instanceOf();
    const ids = create(instance, [...gridPoints(1_100), squareAt(2, 2)]);
    instance.draw.selection.set('feature', ids);
    settle(instance);
    moveEast(instance, ids.slice(-1), 0.5);
    settle(instance);
    const wanted = drawnBox(instance, ids);
    expect(wanted[2]).toBeCloseTo(2.7, 9);
    expectNear(selectionBox(instance), wanted);
    instance.draw.selection.set('feature', [...ids].reverse());
    settle(instance);
    expectNear(selectionBox(instance), wanted);
    instance.draw.selection.set('layer', [instance.draw.layers.list()[0].id]);
    settle(instance);
    expectNear(selectionBox(instance), wanted);
  });

  it('are of a few features, one of them an image no sketch moves that is written', () => {
    const instance = instanceOf();
    const ids = create(instance, [squareAt(0, 0), imageAt(2, 2)]);
    instance.draw.selection.set('feature', ids);
    moveEast(instance, ids.slice(0, 1), 0.1);
    settle(instance);
    expectNear(selectionBox(instance), drawnBox(instance, ids));
    for (const x of [4, 6]) {
      const geometry = { type: 'Point' as const, coordinates: [x, 4] };
      instance.draw.features.update(ids[1], { geometry });
      settle(instance);
      const wanted = drawnBox(instance, ids);
      expect(wanted[2]).toBeGreaterThan(x);
      expectNear(selectionBox(instance), wanted);
    }
  });

  it('take no run of the gathering pass nor a new reading for what is beside the rows it gathered', () => {
    const instance = instanceOf();
    const ids = create(instance, [squareAt(0, 0), imageAt(2, 2)]);
    instance.draw.selection.set('feature', ids);
    moveEast(instance, ids.slice(0, 1), 0.1);
    settle(instance);
    selectionBox(instance);
    const runs = { ...instance.engine.customLayer.getRowExtents()?.passRuns };
    const { worked } = instance.readback;
    const geometry = { type: 'Point' as const, coordinates: [4, 4] };
    instance.draw.features.update(ids[1], { geometry });
    settle(instance);
    expectNear(selectionBox(instance), drawnBox(instance, ids));
    expect(instance.engine.customLayer.getRowExtents()?.passRuns).toEqual(runs);
    expect(instance.readback.worked).toBe(worked);
  });
});

/** The rows the last run of the gathering pass gathered for the first aggregate: ID and west side */
function gatheredRows(instance: Instance): Array<{ id: string; west: number }> {
  const placed = instance.engine.customLayer.getTableRenderer()?.motion.extents.placed;
  const rows = instance.readback.latest()?.frame.aggregates[0]?.rows ?? [];
  return rows.flatMap(({ group, data, count, origin }) =>
    Array.from({ length: count }, (_, i) => {
      const at = i * FLOATS_PER_ROW;
      const ref = placed?.refOf(group, data[at + 4]);
      const id = (ref === undefined ? undefined : placed?.idOf(ref)) ?? '';
      return { id, west: origin[0] + data[at] };
    }),
  );
}

const gatheredIds = (instance: Instance) => gatheredRows(instance).map(({ id }) => id);

describe('a set framed in a color put again with as many other features while a sketch moves them', () => {
  for (const [label, sketch] of [
    ['with a set of motion', undefined],
    ['without one', 'remote'],
  ] as const) {
    it(`holds the features it was put with last, under a sketch ${label}`, () => {
      const instance = instanceOf();
      const ids = create(
        instance,
        Array.from({ length: 6 }, (_, k) => squareAt(k, k)),
      );
      const put = (...which: number[]) =>
        instance.draw.highlights.set({
          id: 'set',
          target: which.map((k) => ids[k]),
          color: '#ff0000',
        });
      put(0, 1);
      settle(instance);
      moveEast(instance, ids, 0.5, sketch);
      settle(instance);
      /** The box and the rows are those of the features put, moved */
      const holds = ([first, last]: readonly [number, number], degrees: number) => {
        settle(instance);
        expectNear(instance.draw.highlights.getBBox('set'), [
          first + degrees,
          first,
          last + 0.2 + degrees,
          last + 0.2,
        ]);
        expect(gatheredIds(instance).sort()).toEqual([ids[first], ids[last]].sort());
      };
      const others = [
        [4, 5],
        [0, 5],
        [2, 3],
      ] as const;
      // While the sketch stands, then with a move after each
      for (const which of others) {
        put(...which);
        holds(which, 0.5);
      }
      for (const which of others) {
        put(...which);
        for (const degrees of [0.5, 0.6]) {
          moveEast(instance, ids, degrees, sketch);
          holds(which, degrees);
        }
      }
    });

    it(`makes the instance of a feature written just before again, under a sketch ${label}`, () => {
      const instance = instanceOf();
      const ids = create(instance, [squareAt(0, 0), squareAt(1, 1)]);
      const put = (color: string) =>
        instance.draw.highlights.set({ id: 'set', target: ids, color });
      put('#ff0000');
      settle(instance);
      moveEast(instance, ids, 0.5, sketch);
      settle(instance);
      // An instance holds the box of the document under a set of motion, and the box moved without
      const ahead = sketch ? 0.5 : 0;
      for (const [x, color] of [
        [3, '#00ff00'],
        [4, '#0000ff'],
        [5, '#00ffff'],
      ] as const) {
        // No frame is drawn between the write and the set
        const { geometry } = squareAt(x, x);
        instance.draw.features.update(ids[1], { geometry } as never);
        put(color);
        settle(instance);
        const west = gatheredRows(instance).find(({ id }) => id === ids[1])?.west;
        expect(west).toBeCloseTo(x + ahead, 5);
      }
    });
  }
});
