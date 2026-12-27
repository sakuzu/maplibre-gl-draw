// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.document.stringify`, run with bulk edits whose tasks the test gives back
 *
 * - The parts joined are the text of `toJSON` and `toGeoJSON`, for any number of features and of
 *   features per part, and a layer of many items is written in parts too
 * - The features are those there are when it starts, each with the values it has when it is
 *   reached; a task is given back between two parts
 * - The wrong format or options, the instance destroyed, `return()`
 * - `native` stops when a feature reached is in a layer or a group the text written does not
 *   have, and the text it writes to the end is read by a load
 * - The features of the largest part do not grow with the number of features
 */

import type { Geometry } from 'geojson';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../../store/built-in/create-store.js';
import type { InstanceDocument } from '../../../store/document-access.js';
import type { Feature, Layer } from '../../../store/types.js';
import {
  compareWork,
  countsOf,
  createResourceDeps,
  testTimeout,
  WORK_SIZES,
} from '../../../test-utils.js';
import type { DocumentResource } from '../../document.js';
import { DrawError } from '../../errors.js';
import { createBulkEdits } from '../bulk-edits.js';
import { createDocument } from '../document.js';
import { createDocumentAccess } from '../document-access.js';
import { createGroups } from '../groups.js';

const layer = (id: string, visible = true): Layer => ({
  id,
  name: id,
  visible,
  locked: false,
  opacity: 1,
  styleRule: undefined,
  metadata: undefined,
});

const feature = (id: string, extra: Partial<Feature> = {}): Feature => ({
  id,
  type: 'Point',
  geometry: { type: 'Point', coordinates: [139.7, 35.6] },
  layerId: 'l1',
  groupId: undefined,
  properties: {},
  style: {},
  visible: true,
  locked: false,
  ...extra,
});

const point = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: [x, y] });

/** An instance's document over a built-in Store, with bulk edits whose tasks wait in `tasks` */
function instance() {
  const rows = createStore();
  const store = createDocumentAccess(rows);
  const tasks: Array<() => void> = [];
  const edits = createBulkEdits(store, rows, { schedule: (fn) => tasks.push(fn) });
  const deps = createResourceDeps(store);
  const document = createDocument(deps, { edits });
  return { rows, store, edits, tasks, document, groups: createGroups(deps) };
}

type Instance = ReturnType<typeof instance>;

/** Waits for a promise, giving back the tasks it waits for one at a time */
async function settled<T>(tasks: Array<() => void>, promise: Promise<T>): Promise<T> {
  let done = false;
  const ended = () => {
    done = true;
  };
  promise.then(ended, ended);
  while (!done) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    tasks.shift()?.();
  }
  return promise;
}

/** Reads every part of the text */
async function partsOf(
  { tasks }: Pick<Instance, 'tasks'>,
  text: AsyncIterableIterator<string>,
): Promise<string[]> {
  const parts: string[] = [];
  for (;;) {
    const next = await settled(tasks, text.next());
    if (next.done) return parts;
    parts.push(next.value);
  }
}

/** The number of times a piece of text is in a text */
const occurrences = (text: string, piece: string): number => text.split(piece).length - 1;

/** The text of a feature of each format, once per feature written */
const FEATURE_MARK = { native: '"geometry":', geojson: '"type":"Feature"' } as const;

/**
 * A document with what the two formats write differently: a hidden feature, a feature without
 * a position, images and their files, a hidden group, a hidden layer, a layer off the stacking
 * order, a feature of an unsupported geometry, metadata and a key named __proto__; then `count`
 * points
 */
function fillDocument(store: InstanceDocument, count: number): void {
  store.createLayer(layer('l1'));
  store.createLayer(layer('l2', false));
  store.createLayer(layer('l3'));
  store.createLayer(layer('off'));
  store.setLayerOrder(['l1', 'l2', 'l3', 'entry-of-the-application']);
  store.setMetadata({ title: 'Map' });
  store.createFile({ id: 'file-1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' });
  store.createFile({ id: 'file-2', mimeType: 'image/png', dataURL: 'data:image/png;base64,BBBB' });
  store.createFile({ id: 'unused', mimeType: 'image/png', dataURL: 'data:image/png;base64,CCCC' });
  store.createFile({ id: '7', mimeType: 'image/png', dataURL: 'data:image/png;base64,DDDD' });
  store.createFeature(
    feature('special', {
      // An own key named __proto__ is written out as a key
      properties: JSON.parse('{"name":"Station","__proto__":{"x":1}}'),
      style: { pointRadius: 8 },
    }),
  );
  store.createFeature(feature('hidden', { visible: false, geometry: point(1, 1) }));
  store.createFeature(feature('no-position', { geometry: null as never }));
  for (const [id, fileId] of [
    ['image-1', 'file-1'],
    ['image-2', 'file-2'],
    ['image-3', '7'],
    ['image-without-file', 'missing'],
  ]) {
    store.createFeature(
      feature(id, {
        type: 'Image',
        layerId: 'l3',
        properties: { 'maplibre-gl-draw:imageFileId': fileId },
      }),
    );
  }
  store.createFeature(feature('in-hidden-layer', { layerId: 'l2', geometry: point(-170, -10) }));
  store.createFeature(feature('off-order', { layerId: 'off', geometry: point(170, 20) }));
  store.createFeature(
    feature('collection', {
      geometry: { type: 'GeometryCollection', geometries: [point(5, 5)] } as never,
    }),
  );
  store.createFeature(feature('member-1', { geometry: point(2, 2) }));
  store.createFeature(feature('member-2', { geometry: point(3, 3) }));
  store.createGroupWith({ id: 'g1', layerId: 'l1', name: 'g1', visible: true, locked: false }, [
    'member-1',
  ]);
  store.createGroupWith(
    { id: 'hidden-group', layerId: 'l1', name: 'hidden', visible: false, locked: false },
    ['member-2'],
  );
  addPoints(store, count);
}

/** Adds points to the layer l1 */
function addPoints(store: InstanceDocument, count: number, layerId = 'l1'): void {
  const points: Feature[] = [];
  for (let i = 0; i < count; i++) {
    points.push(feature(`p${i}`, { layerId, geometry: point(i % 360, (i % 170) - 85) }));
  }
  if (points.length > 0) store.createFeatures(points);
}

/** The text `JSON.stringify` makes of the document written at once */
const textAtOnce = (document: DocumentResource, format: 'native' | 'geojson'): string =>
  JSON.stringify(format === 'native' ? document.toJSON() : document.toGeoJSON());

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the parts joined', () => {
  /** The clock of the documents stopped, so that the two texts have the same time */
  const stopClock = () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-02T03:04:05.678Z'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  };

  it.each([
    ['native', 0, 4],
    ['native', 1, 4],
    ['native', 4, 4],
    ['native', 11, 4],
    ['native', 11, 1],
    ['native', 2_500, undefined],
    ['geojson', 0, 4],
    ['geojson', 1, 4],
    ['geojson', 4, 4],
    ['geojson', 11, 4],
    ['geojson', 11, 1],
    ['geojson', 2_500, undefined],
  ] as const)(
    'are the text of the document written at once (%s, %i points, %s per part)',
    async (format, count, featuresPerPart) => {
      stopClock();
      const parts = instance();
      fillDocument(parts.store, count);
      const options = featuresPerPart === undefined ? undefined : { featuresPerPart };
      const written = await partsOf(parts, parts.document.stringify(format, options));
      expect(written.join('')).toBe(textAtOnce(parts.document, format));
      const most = featuresPerPart ?? 1_000;
      for (const part of written) {
        expect(occurrences(part, FEATURE_MARK[format])).toBeLessThanOrEqual(most);
      }
      // 11 features of the fixture are written, the feature of a GeometryCollection left out of
      // GeoJSON
      const features = count + (format === 'native' ? 12 : 11);
      expect(written.length).toBeGreaterThanOrEqual(Math.ceil(features / most));
    },
  );

  it('are those of an empty document', async () => {
    stopClock();
    const parts = instance();
    for (const format of ['native', 'geojson'] as const) {
      const written = await partsOf(parts, parts.document.stringify(format));
      expect(written).toEqual([textAtOnce(parts.document, format)]);
    }
  });

  it('write each file of native in a part of its own', async () => {
    stopClock();
    const parts = instance();
    fillDocument(parts.store, 0);
    const written = await partsOf(parts, parts.document.stringify('native'));
    const fileParts = written.filter((part) => part.includes('"dataURL"'));
    expect(fileParts).toHaveLength(3);
    for (const part of fileParts) expect(occurrences(part, '"dataURL"')).toBe(1);
    // The files are in the order toJSON writes them, the one of an ID that is a number first
    expect(fileParts.map((part) => part.match(/"([^"]+)":\{"id"/)?.[1])).toEqual([
      '7',
      'file-1',
      'file-2',
    ]);
  });

  it('write a layer of 100,000 items in parts', { timeout: testTimeout(60_000) }, async () => {
    stopClock();
    const parts = instance();
    parts.store.createLayer(layer('l1'));
    addPoints(parts.store, 100_000);
    const written = await partsOf(parts, parts.document.stringify('native'));
    expect(written.join('')).toBe(textAtOnce(parts.document, 'native'));
    // The items of the layer, 100 parts of 1,000, come before the features
    const firstFeatures = written.findIndex((part) => part.includes('"features":['));
    expect(firstFeatures).toBeGreaterThanOrEqual(100);
    for (const part of written.slice(0, 100)) {
      expect(occurrences(part, '"p')).toBeLessThanOrEqual(1_000);
    }
  });
});

describe('the features written', () => {
  it.each(['native', 'geojson'] as const)(
    'are those there are when it starts, each as it is when it is reached (%s)',
    async (format) => {
      const parts = instance();
      parts.store.createLayer(layer('l1'));
      addPoints(parts.store, 6);
      const text = parts.document.stringify(format, { featuresPerPart: 2 });
      const first = await settled(parts.tasks, text.next());
      expect(first.done).toBe(false);
      parts.store.deleteFeature('p4');
      parts.store.updateFeature('p5', { properties: { name: 'later' } });
      parts.store.createFeature(feature('created'));
      const rest = await partsOf(parts, text);
      const data = JSON.parse([first.value, ...rest].join(''));
      const ids =
        format === 'native'
          ? data.features.map((f: Feature) => f.id)
          : data.features.map((f: { id: string }) => f.id);
      expect(ids).toEqual(['p0', 'p1', 'p2', 'p3', 'p5']);
      expect(data.features[4].properties.name).toBe('later');
    },
  );

  it.each(['native', 'geojson'] as const)(
    'come a part at a time, a task given back between two parts (%s)',
    async (format) => {
      const parts = instance();
      parts.store.createLayer(layer('l1'));
      addPoints(parts.store, 6);
      const text = parts.document.stringify(format, { featuresPerPart: 3 });
      if (format === 'geojson') {
        // The first reading gives a task back every 3 features too
        const first = text.next();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(parts.tasks).toHaveLength(1);
        await settled(parts.tasks, first);
      } else {
        await text.next();
      }
      expect(parts.tasks).toHaveLength(0);
      let second = false;
      const next = text.next().then((result) => {
        second = true;
        return result;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      // The second part waits for the task
      expect(second).toBe(false);
      expect(parts.tasks).toHaveLength(1);
      parts.tasks.shift()?.();
      expect((await next).done).toBe(false);
      expect(second).toBe(true);
    },
  );

  it('of geojson come in a task after the last features of the first reading', async () => {
    const parts = instance();
    parts.store.createLayer(layer('l1'));
    addPoints(parts.store, 4);
    const text = parts.document.stringify('geojson', { featuresPerPart: 3 });
    let came = false;
    const first = text.next().then((result) => {
      came = true;
      return result;
    });
    // A task after the first 3 features read, then one after the fourth, before the first part
    for (let i = 0; i < 2; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(came).toBe(false);
      expect(parts.tasks).toHaveLength(1);
      parts.tasks.shift()?.();
    }
    expect((await first).done).toBe(false);
    expect(parts.tasks).toHaveLength(0);
  });

  it('of geojson are those there are when it starts, the first reading cut by tasks', async () => {
    const parts = instance();
    parts.store.createLayer(layer('l1'));
    addPoints(parts.store, 6);
    const text = parts.document.stringify('geojson', { featuresPerPart: 2 });
    const first = text.next();
    await new Promise<void>((resolve) => setImmediate(resolve));
    // The first reading has read p0 and p1 and waits for its task
    expect(parts.tasks).toHaveLength(1);
    parts.store.deleteFeature('p1');
    parts.store.deleteFeature('p4');
    parts.store.createFeature(feature('created'));
    const written = [(await settled(parts.tasks, first)).value, ...(await partsOf(parts, text))];
    const data = JSON.parse(written.join(''));
    expect(data.features.map((f: { id: string }) => f.id)).toEqual(['p0', 'p2', 'p3', 'p5']);
  });
});

describe('the wrong format or options', () => {
  it.each([
    ['csv', undefined],
    [undefined, undefined],
    ['native', { featuresPerPart: 0 }],
    ['native', { featuresPerPart: -1 }],
    ['geojson', { featuresPerPart: 1.5 }],
    ['native', { featuresPerPart: '2' }],
    ['native', { featuresPerPart: Number.NaN }],
    ['native', { featuresPerPart: Number.POSITIVE_INFINITY }],
    ['native', null],
    ['native', 3],
    ['native', { featuresPerPart: 2, parts: 3 }],
  ])('throw invalidInput when it is called (%s, %o)', (format, options) => {
    const parts = instance();
    expect(() => parts.document.stringify(format as never, options as never)).toThrow(
      expect.objectContaining({ name: 'DrawError', code: 'invalidInput' }),
    );
    expect(parts.tasks).toHaveLength(0);
  });
});

describe('the instance destroyed', () => {
  it.each(['native', 'geojson'] as const)(
    'makes the next part reject with invalidState (%s)',
    async (format) => {
      const parts = instance();
      parts.store.createLayer(layer('l1'));
      addPoints(parts.store, 6);
      const text = parts.document.stringify(format, { featuresPerPart: 2 });
      await settled(parts.tasks, text.next());
      parts.edits.destroy();
      await expect(settled(parts.tasks, text.next())).rejects.toMatchObject({
        name: 'DrawError',
        code: 'invalidState',
      });
    },
  );

  it.each(['native', 'geojson'] as const)(
    'after the last part makes the next call reject with invalidState (%s)',
    async (format) => {
      const parts = instance();
      parts.store.createLayer(layer('l1'));
      addPoints(parts.store, 6);
      const text = parts.document.stringify(format);
      const only = await settled(parts.tasks, text.next());
      expect(only.done).toBe(false);
      parts.edits.destroy();
      await expect(settled(parts.tasks, text.next())).rejects.toMatchObject({
        name: 'DrawError',
        code: 'invalidState',
      });
    },
  );

  it('before the first part rejects it', async () => {
    const parts = instance();
    const text = parts.document.stringify('native');
    parts.edits.destroy();
    await expect(text.next()).rejects.toBeInstanceOf(DrawError);
  });
});

describe('return()', () => {
  it.each(['native', 'geojson'] as const)(
    'ends the text and lets go of the features it reads (%s)',
    async (format) => {
      const parts = instance();
      parts.store.createLayer(layer('l1'));
      addPoints(parts.store, 6);
      const iterateFeatures = parts.store.iterateFeatures.bind(parts.store);
      const released: string[] = [];
      vi.spyOn(parts.store, 'iterateFeatures').mockImplementation((match) => {
        const iterator = iterateFeatures(match);
        const close = iterator.return?.bind(iterator);
        iterator.return = (value) => {
          released.push('features');
          return close ? close(value) : { done: true, value };
        };
        return iterator;
      });
      const text = parts.document.stringify(format, { featuresPerPart: 2 });
      // geojson reads its features to their end before the first part
      await settled(parts.tasks, text.next());
      expect(released).toEqual(format === 'native' ? [] : ['features']);
      expect(await text.return?.(undefined)).toEqual({ done: true, value: undefined });
      expect(released).toEqual(['features']);
      expect(await text.next()).toEqual({ done: true, value: undefined });
    },
  );
});

describe('native, when the document changes', () => {
  /** A document of the points p0 to p5 in l1, its text started with a part per feature */
  async function started() {
    const parts = instance();
    parts.store.createLayer(layer('l1'));
    parts.store.createLayer(layer('l2'));
    addPoints(parts.store, 6);
    parts.store.createGroupWith(
      { id: 'g1', layerId: 'l1', name: 'g1', visible: true, locked: false },
      ['p4', 'p5'],
    );
    const text = parts.document.stringify('native', { featuresPerPart: 1 });
    const first = await settled(parts.tasks, text.next());
    return { ...parts, text, first: first.value as string };
  }

  const invalidState = { name: 'DrawError', code: 'invalidState' };

  // p0 is the first feature, read again when it is reached; p2 comes from the iterator
  it.each(['p0', 'p2'])(
    'stops at a feature moved to a layer created after it started (%s)',
    async (id) => {
      const parts = await started();
      parts.store.createLayer(layer('new'));
      parts.store.updateFeature(id, { layerId: 'new' });
      await expect(partsOf(parts, parts.text)).rejects.toMatchObject(invalidState);
    },
  );

  it.each(['p0', 'p2'])(
    'stops at a feature put in a group created after it started (%s)',
    async (id) => {
      const parts = await started();
      parts.store.createGroupWith(
        { id: 'new', layerId: 'l1', name: 'new', visible: true, locked: false },
        [id],
      );
      await expect(partsOf(parts, parts.text)).rejects.toMatchObject(invalidState);
    },
  );

  it('stops at a feature of a group moved to another layer', async () => {
    const parts = await started();
    expect(parts.groups.move('g1', { layerId: 'l2' })).toBe(true);
    expect(parts.store.getFeature('p4')?.layerId).toBe('l2');
    await expect(partsOf(parts, parts.text)).rejects.toMatchObject(invalidState);
  });

  it('writes to the end a text a load reads when the layers and the groups were there', async () => {
    const parts = await started();
    parts.store.updateFeature('p0', { layerId: 'l2' });
    parts.store.deleteFeature('p1');
    parts.store.createFeature(feature('created'));
    parts.store.deleteGroup('g1');
    const text = [parts.first, ...(await partsOf(parts, parts.text))].join('');
    const reader = instance();
    reader.store.createLayer(layer('l1'));
    const result = await settled(reader.tasks, reader.document.load(text));
    expect(result?.featureIds.toArray().sort()).toEqual(['p0', 'p2', 'p3', 'p4', 'p5']);
    expect(reader.store.getFeature('p0')?.layerId).toBe('l2');
  });
});

describe('the largest part', () => {
  /** Throws unless the amount at 100,000 features is less than twice the one at 10,000 */
  const expectNotProportionalAt = (small: number, large: number, what: string): void => {
    const { ratio } = compareWork((size) => (size === WORK_SIZES.small ? small : large));
    expect(
      ratio,
      `${what} grows with the number of features: ${small} at 10,000, ${large} at 100,000`,
    ).toBeLessThan(2);
  };

  it('holds no more features with ten times the features', {
    timeout: testTimeout(120_000),
  }, async () => {
    for (const format of ['native', 'geojson'] as const) {
      const largest = async (size: number): Promise<number> => {
        const parts = instance();
        parts.store.createLayer(layer('l1'));
        addPoints(parts.store, size);
        const written = await partsOf(parts, parts.document.stringify(format));
        return Math.max(...written.map((part) => occurrences(part, FEATURE_MARK[format])));
      };
      expectNotProportionalAt(
        await largest(10_000),
        await largest(100_000),
        `the features of a part of ${format}`,
      );
    }
  });

  it('does no more work in a task with ten times the features', {
    timeout: testTimeout(120_000),
  }, async () => {
    for (const format of ['native', 'geojson'] as const) {
      /**
       * The most rows read and objects made, as the Store counts them, in one task (with the
       * microtasks it runs), after the first: the first copies the items and starts the reading of
       * the features, which grow with the document by design
       */
      const largest = async (size: number): Promise<number> => {
        const parts = instance();
        parts.store.createLayer(layer('l1'));
        addPoints(parts.store, size);
        const counts = countsOf(parts.rows);
        const amount = (): number => counts.rowsTouched + counts.objectsCreated;
        let mark = amount();
        let first = true;
        let most = 0;
        /** Ends a task: what it did since the last one */
        const taskEnded = (): void => {
          const now = amount();
          if (!first) most = Math.max(most, now - mark);
          first = false;
          mark = now;
        };
        const text = parts.document.stringify(format);
        for (;;) {
          const next = text.next();
          let done = false;
          const ended = () => {
            done = true;
          };
          next.then(ended, ended);
          for (;;) {
            await new Promise<void>((resolve) => setImmediate(resolve));
            taskEnded();
            if (done) break;
            parts.tasks.shift()?.();
          }
          if ((await next).done) return most;
        }
      };
      expectNotProportionalAt(
        await largest(10_000),
        await largest(100_000),
        `the work of a task of ${format}`,
      );
    }
  });
});
