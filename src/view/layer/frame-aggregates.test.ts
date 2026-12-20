// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the foreground of a frame is drawn with from the target of the aggregates while a sketch
 * moves rows (`frame-aggregates.ts`), on the GL that counts its calls (what it draws is compared end
 * to end, `motion-boxes.e2e.test.ts`)
 *
 * - Over two copies of the world, the box of many features selected is the box of the features of
 *   each copy at rest, and one box of all of them, drawn on both, while they move
 * - The frame after the selection changes, over a sketch of an extension that stands still and
 *   without another reason to draw, is drawn with the box and the frames of the features selected now
 * - Nothing of it is given to the drawing for a sketch that moves no row of the selection nor of the
 *   sets, nor when the pass gathered nothing: the frame is drawn as at rest, from the CPU
 * - The features framed one at a time stand beside the target by their boxes; past 1,024 of them, the
 *   box the CPU estimates of all of the aggregate does. Those framed in the frame are not read again
 * - Over the terrain, the points of a few features selected are framed from their features, at the
 *   elevation their markers stand at; the areas from their rows
 * - A second drag of a few features makes no program nor vertex array again
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { FrameBoxes } from '../sketch/frame-boxes.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';
import { FLOATS_PER_ROW } from '../ui/bulk-frames-instances.js';
import { SelectionUIRenderer } from '../ui/selection-ui/renderer.js';
import { manyMoving } from './frame-aggregates.js';

type Instance = ReturnType<typeof createCountedInstance>;

/** The ID of the sketch of the select mode that moves the features (it holds set 1) */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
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

/** Creates features and returns their IDs, the drawing settled */
function create(instance: Instance, features: unknown): string[] {
  const made = instance.draw.features.createMany(features as never) ?? [];
  settle(instance);
  return made.map((f) => f.id);
}

const pointAt = (x: number, y: number) => ({
  type: 'Point' as const,
  geometry: { type: 'Point' as const, coordinates: [x, y] as [number, number] },
});

const by = (x: number): TransformOperation => ({ kind: 'translate', from: [0, 0], to: [x, 0] });

/** Moves features with the sketch of the select mode */
function move(instance: Instance, target: readonly string[], operation: TransformOperation): void {
  instance.engine.sketches.put({
    id: MOVE,
    edit: { kind: 'transform', target: [...target], operation },
  });
}

/** What the next frame draws the selection and the sets with, a list for each copy of the world */
function drawnBy(instance: Instance) {
  const few = vi.spyOn(SelectionUIRenderer.prototype, 'draw');
  const many = vi.spyOn(SelectionUIRenderer.prototype, 'drawMany');
  const sets = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetBox');
  const listed = vi.spyOn(BulkFramesRenderer.prototype, 'drawListed');
  const spies = [few, many, sets, listed];
  for (const spy of spies) spy.mockClear();
  instance.map.render();
  const out = {
    few: few.mock.calls.map(([features, , , moving]) => ({ features, moving })),
    many: many.mock.calls.map(([, bbox, , , moving]) => ({ bbox, moving })),
    sets: sets.mock.calls.map(([box, , , , , moving]) => ({ box, moving })),
    /** The IDs of the features framed from their rows */
    listed: listed.mock.calls.map(([, { reader }, , made]) =>
      [...made.parts].flatMap(([group, { built }]) =>
        Array.from({ length: built.count }, (_, i) =>
          reader.idOf(reader.refOf(group, built.data[i * FLOATS_PER_ROW + 4] as number)),
        ),
      ),
    ),
  };
  for (const spy of spies) spy.mockRestore();
  return out;
}

/** The runs of the gathering pass so far */
function gathers(instance: Instance): number {
  const extents = instance.engine.customLayer.getRowExtents();
  if (!extents) throw new Error('the instance draws no rows');
  return extents.passRuns.gather;
}

/** The terrain of the map stub: four DEM tiles over the area it shows */
function demTerrain() {
  const keys = ['7/63/63', '7/64/63', '7/63/64', '7/64/64'];
  const textures = new Map(keys.map((key) => [key, { id: key }]));
  return {
    exaggeration: 1,
    meshSize: 32,
    tileManager: {
      getRenderableTiles: () =>
        keys.map((key) => {
          const [z, x, y] = key.split('/').map(Number);
          return { tileID: { canonical: { x, y, z }, key, wrap: 0 } };
        }),
    },
    getTerrainData: (tileID: { key: string }) => ({
      texture: textures.get(tileID.key),
      u_terrain_matrix: new Float64Array(16).fill(1),
      u_terrain_unpack: [6553.6, 25.6, 0.1, 10000],
      u_terrain_dim: 512,
    }),
  };
}

describe('the box of a selection over two copies of the world', () => {
  it('is that of the features of each copy at rest, and one of all of them while they move', () => {
    const instance = instanceOf();
    const ids = create(
      instance,
      Array.from({ length: 1_200 }, (_, i) => {
        const along = (i >> 1) * 1e-6;
        return i % 2 === 0 ? pointAt(179.9 + along, 0) : pointAt(-179.9 - along, 0);
      }),
    );
    Object.assign(instance.map.map as object, {
      getCenter: () => ({ lng: 180, lat: 0 }),
      getZoom: () => 10,
      getBounds: () => ({
        getWest: () => 179.5,
        getEast: () => 180.5,
        getSouth: () => -0.5,
        getNorth: () => 0.5,
        getSouthWest: () => ({ lng: 179.5, lat: -0.5 }),
        getNorthEast: () => ({ lng: 180.5, lat: 0.5 }),
      }),
    });
    instance.draw.selection.set('feature', ids);
    settle(instance);
    /** The west and the east side of the boxes drawn */
    const sides = ({ many }: ReturnType<typeof drawnBy>) =>
      many.map(({ bbox }) => [bbox?.topLeft[0], bbox?.topRight[0]].map((x) => Math.round(x ?? 0)));
    const rest = drawnBy(instance);
    expect(rest.many.map(({ moving }) => moving ?? null)).toEqual([null, null]);
    // One copy shows the features west of the antimeridian, the other those east of it
    expect(sides(rest).sort()).toEqual([
      [-180, -180],
      [180, 180],
    ]);
    move(instance, ids, by(0.01));
    const { many: moved } = drawnBy(instance);
    expect(moved).toHaveLength(2);
    expect(moved[0]?.moving?.box).toMatchObject({ line: 0, tilt: 0, beside: null });
    expect(moved[1]?.moving).toBe(moved[0]?.moving);
    instance.engine.sketches.remove(MOVE);
    settle(instance);
    expect(sides(drawnBy(instance))).toEqual(sides(rest));
  });
});

describe('the frame after the selection changes over a sketch that stands still', () => {
  for (const [label, count] of [
    ['a few', 100],
    ['many', 1_500],
  ] as const) {
    it(`is drawn with the features selected now: ${label}`, () => {
      const instance = instanceOf();
      const ids = create(instance, gridPoints(2_000));
      move(instance, ids, by(0.1));
      settle(instance);
      for (const from of [0, 300]) {
        const selected = ids.slice(from, from + count);
        const before = gathers(instance);
        instance.draw.selection.set('feature', selected);
        // The frame the change asks for, and the one it asks for in turn when it learns of the
        // change while it draws
        let drawn = drawnBy(instance);
        for (let k = 0; k < 2 && instance.draw.hasPendingWork(); k++) drawn = drawnBy(instance);
        expect(gathers(instance)).toBeGreaterThan(before);
        expect(instance.draw.hasPendingWork()).toBe(false);
        const { selection } = instance.engine.customLayer.getGathers() ?? {};
        expect(selection?.gathered).toBe(true);
        if (count > 1_024) {
          expect(drawn.many).toHaveLength(1);
          expect(drawn.many[0]?.moving?.box.line).toBe(0);
        } else {
          expect(drawn.few).toHaveLength(1);
          expect(drawn.few[0]?.moving?.whole.box.line).toBe(0);
          expect(drawn.few[0]?.features.map((f) => f.id).sort()).toEqual([...selected].sort());
          expect(drawn.listed.flat().sort()).toEqual([...selected].sort());
          expect([...(drawn.few[0]?.moving?.framed ?? [])].sort()).toEqual([...selected].sort());
        }
      }
    });
  }
});

describe('the frame is drawn from the CPU', () => {
  const given = (drawn: ReturnType<typeof drawnBy>) =>
    [...drawn.few, ...drawn.many, ...drawn.sets].filter(({ moving }) => moving).length;

  for (const [label, count] of [
    ['a few', 100],
    ['many', 1_500],
  ] as const) {
    it(`when no row of the selection nor of the sets moves, or nothing is gathered: ${label}`, () => {
      const instance = instanceOf();
      const ids = create(instance, gridPoints(2_000));
      const selected = ids.slice(0, count);
      instance.draw.selection.set('feature', selected);
      instance.draw.highlights.set({ id: 'a', target: ids.slice(0, 40), color: '#ff0000' });
      settle(instance);
      const rest = drawnBy(instance);
      expect(given(rest)).toBe(0);
      expect([rest.few.length + rest.many.length, rest.sets.length]).toEqual([1, 1]);
      // Other rows move
      move(instance, ids.slice(1_600), by(0.1));
      settle(instance);
      const others = drawnBy(instance);
      expect(given(others)).toBe(0);
      expect(others.listed).toEqual([]);
      // Its rows move: the target holds them
      move(instance, ids, by(0.1));
      expect(given(drawnBy(instance))).toBe(2);
      // The target cannot be held (the GPU lets none be made)
      const { gather } = instance.engine.customLayer.getRowExtents() ?? {};
      if (!gather) throw new Error('the instance draws no rows');
      const held = vi.spyOn(Object.getPrototypeOf(gather), 'held', 'get').mockReturnValue(null);
      move(instance, ids, by(0.2));
      const without = drawnBy(instance);
      expect(given(without)).toBe(0);
      expect(without.listed).toEqual([]);
      // Nothing is read back then: the box from before the sketch stands in the frame
      expect(without.sets[0]?.box).toEqual(rest.sets[0]?.box);
      held.mockRestore();
      move(instance, ids, by(0.3));
      expect(given(drawnBy(instance))).toBe(2);
    });
  }
});

describe('the features framed one at a time in a selection of many', () => {
  /** Squares of a custom type, each in a place of its own west of the grid of points */
  const notes = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const [x, y] = [-5 - (i % 40) * 0.1, -2 + Math.floor(i / 40) * 0.1];
      const ring = [
        [x, y],
        [x + 0.05, y],
        [x + 0.05, y + 0.05],
        [x, y + 0.05],
        [x, y],
      ];
      return { type: 'note', geometry: { type: 'Polygon', coordinates: [ring] } };
    });

  for (const [label, count] of [
    ['their boxes', 80],
    ['the box the CPU estimates of all, past 1,024 of them', 1_100],
  ] as const) {
    it(`stand beside the target: ${label}`, () => {
      const instance = instanceOf();
      instance.draw.extensions.featureTypes.add({
        type: 'note',
        geometry: 'Polygon',
        renderer: { onAdd: () => {}, draw: () => {}, onRemove: () => {} },
      });
      const points = create(instance, gridPoints(1_100));
      const ids = [...points, ...create(instance, notes(count))];
      instance.draw.selection.set('feature', ids);
      settle(instance);
      move(instance, ids, by(0.5));
      const { many } = drawnBy(instance);
      const beside = many[0]?.moving?.box.beside;
      const rows = Math.floor((count - 1) / 40);
      // The grid of the points goes to the east side of 1 degree less a step
      const all = count > 1_024;
      const estimate = many[0]?.bbox;
      const expected = all
        ? [
            estimate?.topLeft[0],
            estimate?.bottomRight[1],
            estimate?.bottomRight[0],
            estimate?.topLeft[1],
          ]
        : [-5 - 39 * 0.1 + 0.5, -2, -5 + 0.05 + 0.5, -2 + rows * 0.1 + 0.05];
      expect(beside).toHaveLength(4);
      for (let i = 0; i < 4; i++) {
        expect(beside?.[i]).toBeCloseTo(expected[i] as number, 6);
      }
    });
  }

  it('are read again for those not framed in the frame alone', () => {
    const instance = instanceOf();
    instance.draw.extensions.featureTypes.add({
      type: 'note',
      geometry: 'Polygon',
      renderer: { onAdd: () => {}, draw: () => {}, onRemove: () => {} },
    });
    const points = create(instance, gridPoints(1_100));
    const made = create(instance, notes(80));
    instance.draw.selection.set('feature', [...points, ...made]);
    settle(instance);
    move(instance, [...points, ...made], by(0.5));
    settle(instance);
    const { customLayer, context } = instance.engine;
    const gathers = customLayer.getGathers();
    const extents = customLayer.getRowExtents();
    const motions = customLayer.getTableRenderer()?.motion.extents;
    if (!gathers || !extents || !motions) throw new Error('the instance draws no rows');
    const featureOf = vi.fn((id: string) => context.store.getFeature(id));
    const boxes = { boxOf: () => null } as unknown as FrameBoxes;
    const boxed: string[] = [];
    const framed = made.slice(0, 70).flatMap((id) => context.store.getFeature(id) ?? []);
    const moving = manyMoving(
      { gathers, gather: extents.gather, motions, few: () => null },
      framed,
      boxes,
      [],
      {
        featureOf,
        frameBoxes: (features) => {
          boxed.push(...features.map((feature) => feature.id));
          return boxes;
        },
        framesFromFeature: () => false,
      },
      0,
    );
    expect(moving).not.toBeNull();
    // The 70 framed are told by their IDs, and the other 10 read for their boxes
    expect(framed).toHaveLength(70);
    expect(featureOf.mock.calls.map(([id]) => id).sort()).toEqual(made.slice(70).sort());
    expect(boxed.sort()).toEqual(made.slice(70).sort());
  });
});

describe('the frames of a few features moved', () => {
  it('are drawn from the rows, but for those of the points over the terrain', () => {
    const square = (x: number) => ({
      type: 'Polygon' as const,
      geometry: {
        type: 'Polygon' as const,
        coordinates: [
          [
            [x, 0],
            [x + 0.1, 0],
            [x + 0.1, 0.1],
            [x, 0.1],
            [x, 0],
          ],
        ],
      },
    });
    for (const terrain of [false, true]) {
      const instance = instanceOf();
      if (terrain) {
        Object.assign(instance.map.map as object, {
          terrain: demTerrain(),
          queryTerrainElevation: ([lng, lat]: [number, number]) => 100 + 40 * lng + 25 * lat,
        });
      }
      const areas = create(instance, [square(-0.5), square(0.2)]);
      const ids = [...areas, ...create(instance, gridPoints(30))];
      instance.draw.selection.set('feature', ids);
      settle(instance);
      move(instance, ids, by(0.01));
      const { few } = drawnBy(instance);
      expect(few.length).toBeGreaterThan(0);
      const framed = [...(few[0]?.moving?.framed ?? [])].sort();
      expect(framed, `terrain: ${terrain}`).toEqual([...(terrain ? areas : ids)].sort());
      // The box of all of them holds the points either way: the target has their rows
      expect(few[0]?.moving?.whole.box.beside).toBeNull();
    }
  });

  it('make no program nor vertex array again at a second drag, and hold no buffer between', () => {
    const instance = instanceOf();
    const ids = create(instance, gridPoints(300));
    instance.draw.selection.set('feature', ids.slice(0, 50));
    settle(instance);
    // One of the five programs of a drag is started in each frame at rest
    for (let i = 0; i < 5; i++) instance.map.render();
    const ledger = instance.engine.customLayer.getGpuLedger();
    const drag = () => {
      for (const x of [0.1, 0.2]) {
        move(instance, ids.slice(0, 50), by(x));
        settle(instance);
      }
      const { objects } = ledger.snapshot();
      instance.engine.sketches.remove(MOVE);
      settle(instance);
      return { during: objects, after: ledger.snapshot().objects };
    };
    const { byPart } = ledger.snapshot();
    const first = drag();
    expect(ledger.snapshot().byPart).toEqual(byPart);
    const made = (name: string): number => instance.gl.calls.get(name) ?? 0;
    const programs = made('linkProgram');
    const arrays = made('createVertexArray');
    expect(drag()).toEqual(first);
    expect(made('linkProgram')).toBe(programs);
    expect(made('createVertexArray') - arrays).toBeLessThanOrEqual(2);
    expect(ledger.snapshot().byPart).toEqual(byPart);
  });
});
