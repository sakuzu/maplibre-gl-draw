// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The patch of each look given to `features.updateAll` as a function, and the geometry of a patch
 * against the number of values of the positions of the layers of the target:
 *
 * - The function is called once for the features in one layer that have the same type, the same
 *   style and the same zoom of creation, as many times for 10,000 features as for 1,000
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
 * - A geometry in the patch without axes has the values the axes of every feature of the target
 *   name; one value fewer or more is refused before anything is written, and so is a target of
 *   features whose axes take different numbers of values
 */

import type { Geometry } from 'geojson';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draw } from '../api/draw.js';
import { DrawError } from '../api/errors.js';
import type { DocumentChange } from '../api/events.js';
import type { EditCounts } from '../api/features.js';
import { createDrawOnEngine } from '../api/impl/create-draw.js';
import { createEngine } from '../api/impl/engine.js';
import { geometryColumnOf } from '../api/impl/feature-rows.js';
import { toEngineOptions } from '../api/impl/options.js';
import type { FeatureInput, FeaturePatch, FeatureStyleSample, PositionAxes } from '../api/model.js';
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
      { type: 'Point', style: { strokeColor: '#ff0000' }, createdZoom: 10, layerId: 'l' },
      { type: 'Point', style: { strokeColor: '#ff0000' }, createdZoom: 12, layerId: 'l' },
      { type: 'Point', style: { strokeColor: '#0000ff' }, layerId: 'l' },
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

  it('is called for each layer of features that look the same, and writes the patch of each', async () => {
    draw.layers.create({ id: 'm', name: 'm', baseStyle: { point: { pointRadius: 20 } } });
    const ids = ['l', 'm', 'l', 'm'].map((layerId, i) => {
      const id = `q${i}`;
      const geometry = { type: 'Point' as const, coordinates: [i, 0] };
      draw.features.create({ id, type: 'Point', layerId, geometry });
      return id;
    });
    const asked: (string | undefined)[] = [];
    const counts = await finish(
      draw.features.updateAll(ids, ({ layerId }) => {
        asked.push(layerId);
        return layerId === 'm' ? { style: { pointShape: 'square' } } : null;
      }),
    );
    expect(asked).toEqual(['l', 'm']);
    expect(counts?.changedCount).toBe(2);
    expect(ids.map((id) => draw.features.get(id)?.style)).toEqual([
      {},
      { pointShape: 'square' },
      {},
      { pointShape: 'square' },
    ]);
  });

  it('is given the zoom of the layer for the lines without one of their own, and not for the points', async () => {
    draw.layers.create({ id: 'm', name: 'm', metadata: { [ZOOM]: 16 } });
    const line: [number, number][] = [
      [0, 0],
      [1, 1],
    ];
    const inputs: FeatureInput[] = [
      { id: 'a', type: 'LineString', geometry: { type: 'LineString', coordinates: line } },
      {
        id: 'b',
        type: 'LineString',
        geometry: { type: 'LineString', coordinates: line },
        properties: { [ZOOM]: 12 },
      },
      { id: 'c', type: 'Point', geometry: { type: 'Point', coordinates: [0, 0] } },
    ];
    const ids = inputs.map((input) => input.id as string);
    draw.features.createMany(inputs.map((input) => ({ ...input, layerId: 'm' })));
    const asked: unknown[] = [];
    await finish(
      draw.features.updateAll(ids, (sample) => {
        asked.push([sample.type, sample.createdZoom]);
        return widthOfLook(sample);
      }),
    );
    expect(asked).toEqual([
      ['LineString', 16],
      ['LineString', 12],
      ['Point', undefined],
    ]);
    expect(ids.map((id) => draw.features.get(id)?.style.strokeWidth)).toEqual([12, 3 / 4, 3]);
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

/** The axes of the tests, and the values after the latitude of a point of each */
const KINDS: {
  name: string;
  axes: PositionAxes;
  extra: number[];
  fewer: number[];
  more: number[];
}[] = [
  { name: 'heights', axes: { z: 'h' }, extra: [10], fewer: [], more: [10, 3] },
  { name: 'measures', axes: { m: 'k' }, extra: [Number.NaN, 0.5], fewer: [0.5], more: [1, 2, 3] },
  { name: 'both', axes: { z: 'h', m: 'k' }, extra: [10, 0.5], fewer: [10], more: [1, 2, 3] },
];

/** A point at a longitude, with the axes and the values after the latitude given */
function pointOf(id: string, lon: number, axes?: PositionAxes, extra: number[] = []): string {
  const feature = draw.features.create({
    id,
    type: 'Point',
    axes,
    geometry: { type: 'Point', coordinates: [lon, 0, ...extra] },
  });
  if (!feature) throw new Error('not created');
  return feature.id;
}

/** The geometry of a patch, with the values after the latitude given */
const at = (extra: readonly number[]): Geometry => ({
  type: 'Point',
  coordinates: [7, 7, ...extra],
});

describe('the geometry of the patch of updateAll', () => {
  for (const kind of KINDS) {
    it(`fits the axes of features with ${kind.name}, and one value fewer or more is refused before anything is written`, async () => {
      const ids = [pointOf('a', 0, kind.axes, kind.extra), pointOf('b', 1, kind.axes, kind.extra)];
      const before = draw.features.list();
      for (const extra of [kind.fewer, kind.more]) {
        const changes: DocumentChange[] = [];
        const off = draw.on('document.changed', (change) => changes.push(change));
        expect(codeOf(await rejected(draw.features.updateAll(ids, { geometry: at(extra) })))).toBe(
          'invalidInput',
        );
        off();
        expect(changes).toHaveLength(0);
        expect(draw.features.list()).toEqual(before);
      }
      expect(await finish(draw.features.updateAll(ids, { geometry: at(kind.extra) }))).toEqual(
        expect.objectContaining({ changedCount: 2 }),
      );
      expect(draw.features.get('b')).toMatchObject({ geometry: at(kind.extra), axes: kind.axes });
    });
  }

  it('of heights and measures is checked for features of measures alone, which take as many values', async () => {
    const ids = [
      pointOf('a', 0, { z: 'h', m: 'k' }, [10, 0.5]),
      pointOf('b', 1, { m: 'k' }, [Number.NaN, 0.5]),
    ];
    const before = draw.features.get('b');
    const error = await rejected(draw.features.updateAll(ids, () => ({ geometry: at([20, 1]) })));
    // The check of a patch, not the one of the Store
    expect(codeOf(error)).toBe('invalidInput');
    expect(String((error as Error).message)).not.toContain('writeRows');
    expect(draw.features.get('b')).toEqual(before);
    // One without a height fits both
    expect(
      await finish(draw.features.updateAll(ids, () => ({ geometry: at([Number.NaN, 1]) }))),
    ).toMatchObject({ changedCount: 2 });
  });

  it('is refused for features whose axes take other numbers of values, before anything is written', async () => {
    const ids = [pointOf('a', 0, { z: 'h' }, [10]), pointOf('b', 1, { z: 'h', m: 'k' }, [10, 0.5])];
    const before = draw.features.list();
    for (const extra of [[1], [1, 2]]) {
      const error = await rejected(draw.features.updateAll(ids, { geometry: at(extra) }));
      expect(codeOf(error)).toBe('invalidInput');
    }
    expect(draw.features.list()).toEqual(before);
  });

  it.each([
    ['given whole', false],
    ['given by the function of the looks', true],
  ])('%s is not written to a feature another user gave other axes meanwhile', async (_, ofLook) => {
    const both = { z: 'h', m: 'k' };
    const ids = [pointOf('a', 0, both, [10, 0.5]), pointOf('b', 1, both, [10, 0.5])];
    const patch = { geometry: at([20, 1]) };
    const edit = draw.features.updateAll(ids, ofLook ? () => patch : patch);
    // As many values, and no height
    const measured = { geometry: at([Number.NaN, 7]), axes: { m: 'k' } };
    const row = store.tables.findRow('b')?.ref as number;
    const read = geometryColumnOf([measured]);
    store.transact(
      () => store.writeRows({ rows: Int32Array.of(row), fields: new Map(), geometry: read }),
      'remote',
    );
    // A function that gives a patch which does not fit a feature stops the edit there
    if (ofLook) expect(codeOf(await rejected(edit))).toBe('invalidInput');
    else expect(await finish(edit)).toMatchObject({ changedCount: 1 });
    expect(draw.features.get('b')).toMatchObject(measured);
  });

  it('given with its axes fits features of any axes, and changes a feature of other names alone', async () => {
    const ids = [
      pointOf('a', 0),
      pointOf('b', 1, { z: 'h', m: 'k' }, [10, 0.5]),
      pointOf('c', 1, { m: 'k' }, [Number.NaN, 1]),
    ];
    const high = { geometry: at([1]), axes: { z: 'h' } };
    expect(await finish(draw.features.updateAll(ids, high))).toMatchObject({ changedCount: 3 });
    for (const id of ids) expect(draw.features.get(id)).toMatchObject(high);
    // The same positions under the same name change nothing, and under another they do
    expect(await finish(draw.features.updateAll(ids, high))).toMatchObject({ changedCount: 0 });
    const named = { geometry: at([1]), axes: { z: 'other' } };
    expect(await finish(draw.features.updateAll(ids, named))).toMatchObject({ changedCount: 3 });
    expect(draw.features.get('a')?.axes).toEqual({ z: 'other' });
    // null takes them off
    const flat = { geometry: at([]), axes: null };
    expect(await finish(draw.features.updateAll(ids, () => flat))).toMatchObject({
      changedCount: 3,
    });
    expect(draw.features.get('b')).not.toHaveProperty('axes');
    expect(draw.features.get('b')?.geometry).toEqual(at([]));
  });

  it('given by the function of the looks fits the feature it is written to, or stops the edit', async () => {
    const ids = [pointOf('a', 0, { z: 'h' }, [10]), pointOf('b', 1, { z: 'h' }, [10])];
    expect(await finish(draw.features.updateAll(ids, () => ({ geometry: at([1]) })))).toEqual(
      expect.objectContaining({ changedCount: 2 }),
    );
    expect(draw.features.get('a')?.geometry).toEqual(at([1]));
    const error = await rejected(
      draw.features.updateAll(ids, () => ({ geometry: { type: 'Point', coordinates: [8, 8] } })),
    );
    expect(codeOf(error)).toBe('invalidInput');
    expect(draw.features.get('a')?.geometry).toEqual(at([1]));
  });
});
