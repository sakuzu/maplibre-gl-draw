// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The patch of each look given to `features.updateAll` as a function, and the geometry of a patch
 * against the number of values of the positions of the layers of the target:
 *
 * - The function is called once for the features that have the same type, the same style and the
 *   same zoom of creation, as many times for 10,000 features as for 1,000
 * - The document it writes is the one `update` writes feature by feature with the patch of the
 *   look of each feature, and the counts follow the rules of a patch given whole (a feature it
 *   changes nothing of is not counted, a locked feature stays and is counted, `null` leaves the
 *   features of the look as they are and does not count them)
 * - A look whose patch is only the lock and the visibility is written to the locked features too,
 *   as `update` writes it, the others leave them and count them; so for a target of locked
 *   features only, which is refused (null) when no look is written to them
 * - The function is asked before a part, outside it: a feature whose look it was not asked for
 *   then ends the part before it, and is asked for before the next part
 * - A function that throws, or returns what is not a patch, stops the edit there: the parts
 *   written stay, one change with `stopped: true` arrives, the promise rejects with the error,
 *   and a later bulk edit runs
 * - The function does not write to the document, nor change the selection or the mode: such a
 *   call throws `invalidState`; it reads the document
 * - A geometry in the patch has as many values per position as every layer of the target (three
 *   with heights, three with measures, four); one value fewer or more is refused before anything
 *   is written, and so is a target over two layers of different numbers of values
 */

import type { Geometry } from 'geojson';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draw } from '../api/draw.js';
import { DrawError } from '../api/errors.js';
import type { DocumentChange } from '../api/events.js';
import type { EditCounts } from '../api/features.js';
import { createDrawOnEngine } from '../api/impl/create-draw.js';
import { createEngine } from '../api/impl/engine.js';
import { toEngineOptions } from '../api/impl/options.js';
import type { FeatureInput, FeaturePatch, FeatureStyleSample } from '../api/model.js';
import { createStore } from '../store/built-in/create-store.js';
import type { Store } from '../store/built-in/types.js';
import { createMapStub, expectNotProportional } from '../test-utils.js';

const ZOOM = 'maplibre-gl-draw:createdZoom';

let clock = 0;
let store: Store;
let draw: Draw;

/** A new instance over a new Store, with the layer `l` of two values */
function instance(): Draw {
  store = createStore();
  const engine = createEngine(
    createMapStub().map as unknown as Parameters<typeof createEngine>[0],
    toEngineOptions({ store, initDefaultLayer: false }, () => false),
    { deferDefaultMode: true },
  );
  draw = createDrawOnEngine(engine, { store, initDefaultLayer: false });
  engine.enterDefaultMode();
  draw.layers.create({ id: 'l', name: 'l' });
  return draw;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  instance();
});

afterEach(() => {
  draw.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Records what a promise settles with */
function settled<T>(promise: Promise<T>): { value?: T; error?: unknown; done: boolean } {
  const out: { value?: T; error?: unknown; done: boolean } = { done: false };
  promise.then(
    (value) => {
      out.value = value;
      out.done = true;
    },
    (error: unknown) => {
      out.error = error;
      out.done = true;
    },
  );
  return out;
}

/** Runs an edit to its end and returns its counts */
async function finish(promise: Promise<EditCounts | null>): Promise<EditCounts | null> {
  const run = settled(promise);
  await vi.runAllTimersAsync();
  if (!run.done) throw new Error('the edit did not end');
  if (run.error) throw run.error;
  return run.value as EditCounts | null;
}

/** Runs an edit to its end and returns what it rejected with */
async function rejected(promise: Promise<unknown>): Promise<unknown> {
  const run = settled(promise);
  await vi.runAllTimersAsync();
  if (!run.done) throw new Error('the edit did not end');
  return run.error;
}

/** The code of a DrawError, or undefined */
const codeOf = (error: unknown) => (error instanceof DrawError ? error.code : undefined);

/** The three looks of the points of the tests: a style and a zoom of creation */
const LOOKS: readonly { style: Record<string, unknown>; zoom: number | undefined }[] = [
  { style: { strokeColor: '#ff0000' }, zoom: 10 },
  { style: { strokeColor: '#ff0000' }, zoom: 12 },
  { style: { strokeColor: '#0000ff' }, zoom: undefined },
];

/** Points of the layer `l`, of the looks given in turn, with the attribute `n` */
function points(
  count: number,
  options: { locked?: readonly number[]; looks?: (i: number) => number } = {},
): string[] {
  const inputs: FeatureInput[] = [];
  for (let i = 0; i < count; i++) {
    const look = LOOKS[options.looks ? options.looks(i) : i % LOOKS.length];
    inputs.push({
      id: `p${i}`,
      type: 'Point',
      layerId: 'l',
      locked: options.locked?.includes(i) === true,
      geometry: { type: 'Point', coordinates: [i * 0.0001, 0] },
      properties: { n: i, ...(look.zoom !== undefined && { [ZOOM]: look.zoom }) },
      style: look.style,
    });
  }
  draw.features.createMany(inputs);
  return inputs.map((input) => input.id as string);
}

/** A width of 3 pixels at the zoom of now (14), stored at the zoom of creation */
function widthOfLook(sample: FeatureStyleSample): FeaturePatch {
  const zoom = sample.createdZoom ?? 14;
  return { style: { strokeWidth: 3 * 2 ** (zoom - 14) } };
}

describe('the function of the looks', () => {
  it('is called once per type, style and zoom of creation, as many times for 10,000 features as for 1,000', async () => {
    const calls: number[] = [];
    for (const size of [1_000, 10_000]) {
      draw.destroy();
      instance();
      const ids = points(size);
      let called = 0;
      await finish(
        draw.features.updateAll(ids, (sample) => {
          called += 1;
          return widthOfLook(sample);
        }),
      );
      calls.push(called);
    }
    expectNotProportional((size) => calls[size === 1_000 ? 0 : 1], 'the calls of the function');
    expect(calls).toEqual([3, 3]);
  });

  it('is given the type, the style and the zoom of creation, and writes another width for each zoom', async () => {
    const ids = points(9);
    const samples: FeatureStyleSample[] = [];
    await finish(
      draw.features.updateAll(ids, (sample) => {
        samples.push(sample);
        return widthOfLook(sample);
      }),
    );
    expect(samples).toEqual([
      { type: 'Point', style: { strokeColor: '#ff0000' }, createdZoom: 10 },
      { type: 'Point', style: { strokeColor: '#ff0000' }, createdZoom: 12 },
      { type: 'Point', style: { strokeColor: '#0000ff' } },
    ]);
    expect(ids.map((id) => draw.features.get(id)?.style.strokeWidth)).toEqual([
      3 / 16,
      3 / 4,
      3,
      3 / 16,
      3 / 4,
      3,
      3 / 16,
      3 / 4,
      3,
    ]);
  });

  it('writes the document update writes feature by feature, and counts as a patch given whole does', async () => {
    /** The patch of each look: one changes nothing, one is left as it is */
    const patchOf = (sample: FeatureStyleSample): FeaturePatch | null => {
      if (sample.createdZoom === 10)
        return { properties: { look: 'a' }, style: { fillColor: '#111111' } };
      if (sample.createdZoom === 12) return { style: { strokeColor: '#ff0000' } };
      return null;
    };
    const locked = [3, 6];
    const ids = points(12, { locked });
    const counts = await finish(draw.features.updateAll([...ids, 'none'], patchOf));
    const bulk = draw.features.list();

    draw.destroy();
    instance();
    points(12, { locked });
    for (const feature of draw.features.list()) {
      const zoom = feature.properties[ZOOM];
      const patch = patchOf({
        type: feature.type,
        style: feature.style,
        ...(typeof zoom === 'number' && { createdZoom: zoom }),
      });
      if (patch) draw.features.update(feature.id, patch);
    }
    expect(bulk).toEqual(draw.features.list());
    // The looks of zoom 10 change (p0 and p9, p3 and p6 locked among the others of the looks);
    // those of zoom 12 change nothing; the third look is left as it is
    expect(counts).toEqual(
      expect.objectContaining({ changedCount: 2, lockedCount: 2, missingCount: 1 }),
    );
  });

  describe('writes to the locked features the looks whose patch is only the lock and the visibility, as update does', () => {
    /** The patches of the three looks, and the counts the edit gives (null: refused) */
    const CASES: readonly {
      name: string;
      locked: readonly number[];
      layerLocked?: boolean;
      looks: readonly (FeaturePatch | null)[];
      counts: { changedCount: number; lockedCount: number } | null;
    }[] = [
      {
        name: 'some features locked: a look unlocks, a look hides, a look restyles',
        locked: [0, 1, 2, 3, 4, 5],
        looks: [{ locked: false }, { visible: false }, { style: { fillColor: '#111111' } }],
        counts: { changedCount: 8, lockedCount: 2 },
      },
      {
        name: 'every feature locked: a look unlocks, a look restyles, a look is left',
        locked: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        looks: [{ locked: false }, { style: { fillColor: '#111111' } }, null],
        counts: { changedCount: 4, lockedCount: 8 },
      },
      {
        name: 'the layer locked: a look hides, a look locks the features themselves, a look is left',
        locked: [],
        layerLocked: true,
        looks: [{ visible: false }, { locked: true }, null],
        counts: { changedCount: 8, lockedCount: 4 },
      },
      {
        name: 'every feature locked and no look only the lock or the visibility: refused',
        locked: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        looks: [{ style: { fillColor: '#111111' } }, { properties: { look: 'b' } }, null],
        counts: null,
      },
    ];

    /** The look of a sample, as `LOOKS` gives them */
    const lookOf = (sample: FeatureStyleSample): number =>
      LOOKS.findIndex(
        (look) =>
          look.zoom === sample.createdZoom && look.style.strokeColor === sample.style.strokeColor,
      );

    /** A new document of 12 points of the three looks, locked as the case gives */
    const documentOf = (locked: readonly number[], layerLocked: boolean): string[] => {
      draw.destroy();
      instance();
      const ids = points(12, { locked });
      if (layerLocked) draw.layers.update('l', { locked: true });
      return ids;
    };

    for (const testCase of CASES) {
      it(testCase.name, async () => {
        const patchOf = (sample: FeatureStyleSample) => testCase.looks[lookOf(sample)];
        const ids = documentOf(testCase.locked, testCase.layerLocked === true);
        const before = draw.features.list();
        const asked: number[] = [];
        const counts = await finish(
          draw.features.updateAll(ids, (sample) => {
            asked.push(lookOf(sample));
            return patchOf(sample);
          }),
        );
        const bulk = draw.features.list();
        expect(asked).toEqual([0, 1, 2]);

        documentOf(testCase.locked, testCase.layerLocked === true);
        for (const feature of draw.features.list()) {
          const zoom = feature.properties[ZOOM];
          const patch = patchOf({
            type: feature.type,
            style: feature.style,
            ...(typeof zoom === 'number' && { createdZoom: zoom }),
          });
          if (patch) draw.features.update(feature.id, patch);
        }
        expect(bulk).toEqual(draw.features.list());
        if (testCase.counts === null) {
          expect(counts).toBeNull();
          expect(bulk).toEqual(before);
        } else {
          expect(counts).toEqual(expect.objectContaining(testCase.counts));
        }
      });
    }
  });

  it('ends a part before a feature whose look it was not asked for, and asks for it before the next part', async () => {
    const ids = points(6, { looks: () => 0 });
    const changes: DocumentChange[] = [];
    draw.on('document.changed', (change) => changes.push(change));
    const samples: FeatureStyleSample[] = [];
    const counts = await finish(
      draw.features.updateAll(ids, (sample) => {
        samples.push(sample);
        // The first call gives p3 another look, on the Store directly: the part was asked for p3
        // as it was
        if (samples.length === 1) {
          const ref = store.tables.getRowRef('p3') as number;
          store.transact(
            () =>
              store.writeRows({
                rows: Int32Array.of(ref),
                fields: new Map([['style', [{ strokeColor: '#00ff00' }]]]),
              }),
            'local',
          );
        }
        return { properties: { look: samples.length } };
      }),
    );
    expect(samples.map((sample) => sample.style.strokeColor)).toEqual(['#ff0000', '#00ff00']);
    const own = changes.filter((change) => change.operationId === counts?.operationId);
    expect(
      own.map((change) => [[...change.features.updated.iterate()], change.hasMoreParts]),
    ).toEqual([
      [['p0', 'p1', 'p2'], true],
      [['p3', 'p4', 'p5'], false],
    ]);
    expect(ids.map((id) => draw.features.get(id)?.properties.look)).toEqual([1, 1, 1, 2, 1, 1]);
    expect(counts).toEqual(expect.objectContaining({ changedCount: 6 }));
  });

  it('stops the edit where it throws: the parts written stay, one stopped change arrives, the promise rejects, a later edit runs', async () => {
    // Every write takes time, so that the edit writes in several parts; the third look comes last
    const original = store.writeRows.bind(store);
    store.writeRows = (values) => {
      clock += 1;
      return original(values);
    };
    const ids = points(600, { looks: (i) => (i < 400 ? i % 2 : 2) });
    const changes: DocumentChange[] = [];
    draw.on('document.changed', (change) => changes.push(change));
    const failure = new Error('no width for this look');
    const error = await rejected(
      draw.features.updateAll(ids, (sample) => {
        if (sample.createdZoom === undefined) throw failure;
        return widthOfLook(sample);
      }),
    );
    expect(error).toBe(failure);
    const own = changes.filter((change) => change.operationId === changes[0].operationId);
    expect(own.length).toBeGreaterThan(2);
    expect(own.filter((change) => change.stopped)).toHaveLength(1);
    expect(own[own.length - 1].stopped).toBe(true);
    expect(own.slice(0, -1).every((change) => change.hasMoreParts)).toBe(true);
    // The features before the third look were written, and stay; those of the third look were not
    expect(draw.features.get('p0')?.style.strokeWidth).toBe(3 / 16);
    expect(draw.features.get('p399')?.style.strokeWidth).toBe(3 / 4);
    expect(draw.features.get('p400')?.style.strokeWidth).toBeUndefined();
    // A later edit runs
    expect(await finish(draw.features.updateAll(ids, { properties: { n: -1 } }))).toEqual(
      expect.objectContaining({ changedCount: 600 }),
    );
  });

  it('stops the edit with invalidInput when it returns what is not a patch', async () => {
    const ids = points(6);
    for (const wrong of [{ nope: 1 }, 'width', { visible: 'yes' }]) {
      const changes: DocumentChange[] = [];
      const off = draw.on('document.changed', (change) => changes.push(change));
      const error = await rejected(
        draw.features.updateAll(ids, (sample) =>
          sample.createdZoom === 12 ? (wrong as never) : widthOfLook(sample),
        ),
      );
      off();
      expect(codeOf(error)).toBe('invalidInput');
      expect(changes[changes.length - 1].stopped).toBe(true);
    }
  });

  it('reads the document, and cannot write to it nor change the selection or the mode', async () => {
    const ids = points(3);
    draw.features.create({
      id: 'other',
      type: 'Point',
      layerId: 'l',
      geometry: { type: 'Point', coordinates: [5, 5] },
    });
    const codes: Record<string, string | undefined> = {};
    const attempt = (name: string, fn: () => unknown) => {
      try {
        fn();
        codes[name] = 'none';
      } catch (error) {
        codes[name] = codeOf(error) ?? String(error);
      }
    };
    await finish(
      draw.features.updateAll(ids, (sample) => {
        attempt('read', () => [draw.features.get('other'), draw.features.count()]);
        attempt('update', () => draw.features.update('other', { properties: { n: 1 } }));
        attempt('create', () =>
          draw.features.create({ type: 'Point', geometry: { type: 'Point', coordinates: [1, 1] } }),
        );
        attempt('select', () => draw.selection.set('feature', ['other']));
        attempt('mode', () => draw.setMode('drawPoint'));
        return widthOfLook(sample);
      }),
    );
    expect(codes).toEqual({
      read: 'none',
      update: 'invalidState',
      create: 'invalidState',
      select: 'invalidState',
      mode: 'invalidState',
    });
    expect(draw.features.get('other')?.properties).toEqual({});
    expect(draw.features.count()).toBe(4);
    expect(draw.selection.get().ids.count()).toBe(0);
    expect(draw.getMode()).toBe('select');
    // Outside the function the instance writes again
    expect(draw.features.update('other', { properties: { n: 1 } })).not.toBeNull();
  });
});

/** The layers of the tests by the values of their positions */
const LAYERS = [
  { id: 'h', valuesPerPosition: 3, thirdValue: 'height', extra: [10] },
  { id: 'm', valuesPerPosition: 3, thirdValue: 'measure', extra: [0.5] },
  { id: 'hm', valuesPerPosition: 4, thirdValue: 'height', extra: [10, 0.5] },
] as const;

/** Creates a layer on the Store whose positions have the values given */
function layerOf(id: string, valuesPerPosition: 2 | 3 | 4, thirdValue: 'height' | 'measure') {
  store.createLayer(
    {
      id,
      name: id,
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
    },
    { valuesPerPosition, thirdValue },
  );
}

/** A point of a layer at a longitude, with the values after the latitude given */
function pointIn(id: string, layerId: string, lon: number, extra: readonly number[]): string {
  const feature = draw.features.create({
    id,
    type: 'Point',
    layerId,
    geometry: { type: 'Point', coordinates: [lon, 0, ...extra] },
  });
  if (!feature) throw new Error('not created');
  return feature.id;
}

describe('the geometry of the patch of updateAll', () => {
  for (const layer of LAYERS) {
    it(`fits the positions of a layer of ${layer.valuesPerPosition} values (${layer.thirdValue}), and one value fewer or more is refused before anything is written`, async () => {
      layerOf(layer.id, layer.valuesPerPosition, layer.thirdValue);
      const ids = [pointIn('a', layer.id, 0, layer.extra), pointIn('b', layer.id, 1, layer.extra)];
      const before = draw.features.list();
      const at = (extra: readonly number[]): Geometry => ({
        type: 'Point',
        coordinates: [7, 7, ...extra],
      });
      for (const extra of [layer.extra.slice(0, -1), [...layer.extra, 3]]) {
        const changes: DocumentChange[] = [];
        const off = draw.on('document.changed', (change) => changes.push(change));
        expect(codeOf(await rejected(draw.features.updateAll(ids, { geometry: at(extra) })))).toBe(
          'invalidInput',
        );
        off();
        expect(changes).toHaveLength(0);
        expect(draw.features.list()).toEqual(before);
      }
      expect(await finish(draw.features.updateAll(ids, { geometry: at(layer.extra) }))).toEqual(
        expect.objectContaining({ changedCount: 2 }),
      );
      expect(draw.features.get('b')?.geometry).toEqual(at(layer.extra));
    });
  }

  it('is refused for a target over two layers of different numbers of values, before anything is written', async () => {
    layerOf('h', 3, 'height');
    layerOf('hm', 4, 'height');
    const ids = [pointIn('a', 'h', 0, [10]), pointIn('b', 'hm', 1, [10, 0.5])];
    const before = draw.features.list();
    for (const coordinates of [
      [7, 7, 1],
      [7, 7, 1, 2],
    ]) {
      const error = await rejected(
        draw.features.updateAll(ids, { geometry: { type: 'Point', coordinates } }),
      );
      expect(codeOf(error)).toBe('invalidInput');
    }
    expect(draw.features.list()).toEqual(before);
  });

  it('given by the function of the looks fits the layer it is written in, or stops the edit', async () => {
    layerOf('h', 3, 'height');
    const ids = [pointIn('a', 'h', 0, [10]), pointIn('b', 'h', 1, [10])];
    expect(
      await finish(
        draw.features.updateAll(ids, () => ({
          geometry: { type: 'Point', coordinates: [7, 7, 1] },
        })),
      ),
    ).toEqual(expect.objectContaining({ changedCount: 2 }));
    expect(draw.features.get('a')?.geometry).toEqual({ type: 'Point', coordinates: [7, 7, 1] });
    const error = await rejected(
      draw.features.updateAll(ids, () => ({ geometry: { type: 'Point', coordinates: [8, 8] } })),
    );
    expect(codeOf(error)).toBe('invalidInput');
    expect(draw.features.get('a')?.geometry).toEqual({ type: 'Point', coordinates: [7, 7, 1] });
  });
});
