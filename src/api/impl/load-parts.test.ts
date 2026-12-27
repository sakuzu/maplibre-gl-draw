// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A load written as one bulk edit in parts, on a clock of the tests where each write of rows to
 * the Store takes time
 *
 * - Every format and mode, in one part or in several: one operation, the last part without
 *   `hasMoreParts`, `reset` on the first change of a replacement only, the layer and the group of
 *   the options in the first part, the layers written again told as deleted and created
 * - What a replacement keeps, and the items without features
 * - The check is sliced too, and an input it refuses writes nothing whichever slice refuses it
 * - The document changing between the parts: read-only, a layer or a group deleted or moved, the
 *   active layer switched, a reset written to the Store directly
 * - The queue: a load is written in the place it took when it was called
 * - `loadMany` with a replacement after the first item
 * - The rows of the largest part do not grow with the number of features
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../shared/utils/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/utils/image.js')>()),
  normalizeImageBlob: vi.fn(async () => ({
    blob: new Blob([], { type: 'image/png' }),
    width: 10,
    height: 10,
  })),
  blobToDataUrl: vi.fn(async () => 'data:image/png;base64,iVBORw0KGgo='),
}));

import { createStore } from '../../store/built-in/create-store.js';
import type { NewRows, Store } from '../../store/built-in/types.js';
import { createMapStub, expectNotProportional, testTimeout } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { DrawDocument, LoadResult } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createEngine } from './engine.js';
import { toEngineOptions } from './options.js';

/** The time of one write of rows to the Store (ms) */
const WRITE_MS = 1;
/** The time a row written takes besides (ms) */
const ROW_MS = 0.5;
/** A 1 x 1 PNG, as a data URL */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let clock = 0;
/** How much the clock moves on each time it is read (ms) */
let readStep = 0;
const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** An instance over a Store whose writes of rows take time, and what it told */
function instance(options: { readStep?: number } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  clock = 0;
  readStep = options.readStep ?? 0;
  vi.spyOn(performance, 'now').mockImplementation(() => {
    clock += readStep;
    return clock;
  });
  const base = createStore();
  /** The rows written in each transaction of the Store */
  const parts: number[] = [];
  let depth = 0;
  let rows = 0;
  const store: Store = {
    ...base,
    createRows(values: NewRows) {
      clock += WRITE_MS + values.ids.length * ROW_MS;
      rows += values.ids.length;
      return base.createRows(values);
    },
    createGroup(group) {
      clock += WRITE_MS;
      return base.createGroup(group);
    },
    createFile(file) {
      clock += WRITE_MS * 5;
      return base.createFile(file);
    },
    transact(fn, source, transactOptions) {
      if (depth === 0) rows = 0;
      depth += 1;
      try {
        return base.transact(fn, source, transactOptions);
      } finally {
        depth -= 1;
        if (depth === 0 && rows > 0) parts.push(rows);
      }
    },
  };
  const engine = createEngine(
    createMapStub().map as unknown as Parameters<typeof createEngine>[0],
    toEngineOptions({ store }, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, { store });
  engine.enterDefaultMode();
  draws.push(draw);
  const changes: DocumentChange[] = [];
  draw.on('document.changed', (change) => changes.push(change));
  const loaded: LoadResult[] = [];
  draw.on('document.loaded', ({ result }) => loaded.push(result));
  return { base, draw, changes, loaded, parts };
}

/** Waits for a promise, running the tasks the parts are written in */
async function settled<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

/** `count` points of GeoJSON, with the IDs `prefix0`, `prefix1` and so on */
function points(count: number, prefix = 'p', properties: Record<string, unknown> = {}) {
  return {
    type: 'FeatureCollection' as const,
    features: Array.from({ length: count }, (_, i) => ({
      type: 'Feature' as const,
      id: `${prefix}${i}`,
      properties: { ...properties },
      geometry: { type: 'Point' as const, coordinates: [i * 0.001, 0] },
    })),
  };
}

/** A document of the library with the layer `n1`, `count` points in it and the group `g1` */
function nativeDocument(count: number, metadata: Record<string, unknown> = {}): DrawDocument {
  return {
    version: '4.0.0',
    metadata,
    layers: [
      {
        id: 'n1',
        name: 'n1',
        visible: true,
        locked: false,
        opacity: 1,
        items: ['g1', ...Array.from({ length: count - 1 }, (_, i) => `n${i + 1}`)],
      },
    ],
    layerOrder: ['n1'],
    groups: [
      { id: 'g1', layerId: 'n1', name: 'g', visible: true, locked: false, featureIds: ['n0'] },
    ],
    features: Array.from({ length: count }, (_, i) => ({
      id: `n${i}`,
      type: 'Point',
      geometry: { type: 'Point', coordinates: [i * 0.001, 1] },
      properties: {},
      layerId: 'n1',
      groupId: i === 0 ? 'g1' : undefined,
      style: {},
      visible: true,
      locked: false,
    })),
    files: {},
  } as unknown as DrawDocument;
}

/** A document of the library with the layer `n1` and `count` points, all in the group `g1` */
function nativeGrouped(count: number): DrawDocument {
  const ids = Array.from({ length: count }, (_, i) => `n${i}`);
  return {
    version: '4.0.0',
    metadata: {},
    layers: [{ id: 'n1', name: 'n1', visible: true, locked: false, opacity: 1, items: ['g1'] }],
    layerOrder: ['n1'],
    groups: [{ id: 'g1', layerId: 'n1', name: 'g', visible: true, locked: false, featureIds: ids }],
    features: ids.map((id, i) => ({
      id,
      type: 'Point',
      geometry: { type: 'Point', coordinates: [i * 0.001, 1] },
      properties: {},
      layerId: 'n1',
      groupId: 'g1',
      style: {},
      visible: true,
      locked: false,
    })),
    files: {},
  } as unknown as DrawDocument;
}

/**
 * Expects the features written after a group was deleted or moved to be outside every group, in
 * the layer they were loaded into
 */
function expectWrittenOutside(draw: Draw, before: Set<string>, layerId: string, total: number) {
  const after = draw.features.list().filter((feature) => !before.has(feature.id));
  expect(after.length).toBe(total - before.size);
  for (const feature of after) {
    expect(feature.groupId).toBeUndefined();
    expect(feature.layerId).toBe(layerId);
  }
}

/** The changes of one operation */
function ofOperation(changes: DocumentChange[], operationId: number): DocumentChange[] {
  return changes.filter((change) => change.operationId === operationId);
}

/** Expects the changes to be the parts of one operation: the last one without hasMoreParts */
function expectOneOperation(changes: DocumentChange[], replaced: boolean): void {
  expect(changes.length).toBeGreaterThan(0);
  expect(new Set(changes.map((change) => change.operationId)).size).toBe(1);
  expect(changes.map((change) => change.hasMoreParts)).toEqual([
    ...changes.slice(1).map(() => true),
    false,
  ]);
  expect(changes.map((change) => change.reset)).toEqual(changes.map((_, i) => replaced && i === 0));
}

describe('a load written in parts', () => {
  const sources = {
    native: (count: number) => nativeDocument(count),
    geojson: (count: number) => points(count),
    image: () =>
      new Blob([Uint8Array.from(atob(PNG.split(',')[1]), (c) => c.charCodeAt(0))], {
        type: 'image/png',
      }),
  };
  for (const format of ['native', 'geojson', 'image'] as const) {
    for (const mode of ['replace', 'merge'] as const) {
      if (format === 'native' && mode === 'merge') continue;
      for (const many of [false, true]) {
        if (format === 'image' && many) continue;
        it(`is one operation: ${format}, ${mode}, ${many ? 'several parts' : 'one part'}`, async () => {
          const { draw, changes, loaded, parts } = instance();
          draw.features.create({
            id: 'old',
            type: 'Point',
            geometry: { type: 'Point', coordinates: [5, 5] },
          });
          changes.length = 0;
          parts.length = 0;
          const count = many ? 400 : 3;
          const result = await settled(
            draw.document.load(sources[format](count), {
              mode,
              coordinate: [0, 0],
              ...(format !== 'native' && {
                layer: { id: 'made', name: 'made' },
                group: { id: 'folder', name: 'folder' },
              }),
            }),
          );
          expect(result).not.toBeNull();
          const operation = ofOperation(changes, result?.operationId ?? -1);
          expect(operation).toEqual(changes);
          expectOneOperation(changes, mode === 'replace');
          if (many) expect(parts.length).toBeGreaterThan(1);
          else expect(changes).toHaveLength(1);
          expect(result).toMatchObject({ stopped: false, lockedCount: 0, missingCount: 0 });
          expect(result?.featureIds.count()).toBe(format === 'image' ? 1 : count);
          expect(loaded).toEqual([result]);
          if (format !== 'native') {
            // The layer and the group of the options are in the first part
            expect(changes[0].layers?.created?.map((layer) => layer.id)).toContain('made');
            expect(changes[0].groups?.created?.map((group) => group.id)).toContain('folder');
            expect(result).toMatchObject({ layerId: 'made', groupId: 'folder' });
          }
          if (mode === 'replace') {
            expect(draw.features.get('old')).toBeUndefined();
          } else {
            expect(draw.features.get('old')).toBeDefined();
          }
        });
      }
    }
  }

  it('gives the thread back between the parts', async () => {
    const { draw, changes } = instance();
    const loading = draw.document.load(points(400));
    // Read and checked, and the first part written, before any task ran
    await vi.advanceTimersByTimeAsync(0);
    const firstParts = changes.length;
    expect(firstParts).toBeGreaterThan(0);
    expect(changes[changes.length - 1].hasMoreParts).toBe(true);
    await settled(loading);
    expect(changes.length).toBeGreaterThan(firstParts);
  });

  it('writes the groups and the files as items of their own, in parts', async () => {
    const { draw, changes, parts } = instance();
    const document = nativeDocument(2) as unknown as {
      layers: Array<{ items: string[] }>;
      groups: unknown[];
    };
    const groups = Array.from({ length: 300 }, (_, i) => ({
      id: `e${i}`,
      layerId: 'n1',
      name: `e${i}`,
      visible: true,
      locked: false,
      featureIds: [],
    }));
    const data = {
      ...document,
      layers: [
        { ...document.layers[0], items: [...document.layers[0].items, ...groups.map((g) => g.id)] },
      ],
      groups: [...document.groups, ...groups],
      files: Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [
          `f${i}`,
          { id: `f${i}`, mimeType: 'image/png', dataURL: PNG },
        ]),
      ),
    } as unknown as DrawDocument;
    const result = await settled(draw.document.load(data));
    expect(result?.stopped).toBe(false);
    expect(draw.groups.list()).toHaveLength(301);
    expect(changes.length).toBeGreaterThan(1);
    expectOneOperation(changes, true);
    // The rows of the features were written in the parts, after the groups and the files
    expect(parts.length).toBeGreaterThan(0);
  });
});

describe('what a replacement keeps', () => {
  it('tells the layers and the groups it writes again as deleted and created, not as updated', async () => {
    const { draw, changes } = instance();
    draw.features.create({
      id: 'x',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    draw.groups.create({ id: 'g', name: 'g', featureIds: ['x'] });
    changes.length = 0;
    await settled(draw.document.load(points(3), { mode: 'replace' }));
    const [first] = changes;
    expect(first.reset).toBe(true);
    expect(first.layers?.deleted?.map((layer) => layer.id)).toEqual(['default-layer']);
    expect(first.layers?.created?.map((layer) => layer.id)).toEqual(['default-layer']);
    expect(first.layers?.updated ?? []).toEqual([]);
    expect(first.groups?.deleted?.map((group) => group.id)).toEqual(['g']);
  });

  it('tells everything it takes out before anything it writes, so that a listener keeping features under their layer and group keeps them', async () => {
    for (const format of ['geojson', 'native'] as const) {
      const { draw } = instance();
      if (format === 'geojson') {
        draw.layers.create({ id: 'front', name: 'front' });
        draw.features.create({
          id: 'x',
          type: 'Point',
          layerId: 'front',
          geometry: { type: 'Point', coordinates: [1, 1] },
        });
        draw.groups.create({ id: 'g', name: 'g', featureIds: ['x'] });
      } else {
        await settled(draw.document.load(nativeDocument(3)));
      }
      // The features of each layer and of each group, applied in the order the events arrive
      const byLayer = new Map<string, Set<string>>();
      const byGroup = new Map<string, Set<string>>();
      const add = (map: Map<string, Set<string>>, key: string | undefined, id: string) => {
        if (key === undefined) return;
        if (!map.has(key)) map.set(key, new Set());
        map.get(key)?.add(id);
      };
      for (const layer of draw.layers.list()) byLayer.set(layer.id, new Set());
      for (const feature of draw.features.list()) {
        add(byLayer, feature.layerId, feature.id);
        add(byGroup, feature.groupId, feature.id);
      }
      draw.on('feature.created', ({ feature }) => {
        add(byLayer, feature.layerId, feature.id);
        add(byGroup, feature.groupId, feature.id);
      });
      draw.on('feature.deleted', ({ feature }) => {
        byLayer.get(feature.layerId)?.delete(feature.id);
        if (feature.groupId !== undefined) byGroup.get(feature.groupId)?.delete(feature.id);
      });
      draw.on('layer.created', ({ layer }) => {
        if (!byLayer.has(layer.id)) byLayer.set(layer.id, new Set());
      });
      draw.on('layer.deleted', ({ layer }) => byLayer.delete(layer.id));
      draw.on('group.created', ({ group }) => {
        if (!byGroup.has(group.id)) byGroup.set(group.id, new Set());
      });
      draw.on('group.deleted', ({ group }) => byGroup.delete(group.id));
      const source =
        format === 'geojson'
          ? {
              type: 'FeatureCollection' as const,
              features: [
                {
                  type: 'Feature' as const,
                  id: 'a',
                  properties: { 'maplibre-gl-draw:layerId': 'front' },
                  geometry: { type: 'Point' as const, coordinates: [0, 0] },
                },
              ],
            }
          : nativeDocument(3);
      await settled(draw.document.load(source, { mode: 'replace' }));
      const sorted = (ids: Iterable<string>) => [...ids].sort();
      expect(sorted(byLayer.keys())).toEqual(sorted(draw.layers.list().map((layer) => layer.id)));
      for (const layer of draw.layers.list()) {
        const there = draw.features.list().filter((feature) => feature.layerId === layer.id);
        expect(sorted(byLayer.get(layer.id) ?? [])).toEqual(sorted(there.map((f) => f.id)));
      }
      for (const group of draw.groups.list()) {
        const there = draw.features.list().filter((feature) => feature.groupId === group.id);
        expect(sorted(byGroup.get(group.id) ?? [])).toEqual(sorted(there.map((f) => f.id)));
      }
      // The comparison compares something: a feature in a layer kept, and one in a group
      expect(draw.features.list().some((feature) => feature.groupId !== undefined)).toBe(
        format === 'native',
      );
      expect(byLayer.get(format === 'geojson' ? 'front' : 'n1')?.size).toBeGreaterThan(0);
    }
  });

  it('tells the layers it keeps deleted before created, so that a listener in order keeps them', async () => {
    const { draw } = instance();
    draw.layers.create({ id: 'front', name: 'front' });
    const mirror = new Set(draw.layers.list().map((layer) => layer.id));
    draw.on('layer.created', ({ layer }) => mirror.add(layer.id));
    draw.on('layer.deleted', ({ layer }) => mirror.delete(layer.id));
    await settled(draw.document.load(points(0), { mode: 'replace' }));
    expect([...mirror].sort()).toEqual(['default-layer', 'front']);
    expect(
      draw.layers
        .list()
        .map((layer) => layer.id)
        .sort(),
    ).toEqual([...mirror].sort());
  });

  it('keeps the layers, their order, the metadata and the files for GeoJSON and an image', async () => {
    const { draw, base } = instance();
    draw.layers.create({ id: 'a', name: 'A' });
    base.createLayer({
      id: 'z',
      name: 'Z',
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
    } as Parameters<Store['createLayer']>[0]);
    draw.metadata.update({ title: 'kept' });
    base.createFile({ id: 'f0', mimeType: 'image/png', dataURL: PNG });
    const order = draw.layers.getOrder();
    for (const source of [points(3), sources.image()]) {
      const result = await settled(
        draw.document.load(source, { mode: 'replace', coordinate: [0, 0], layerId: 'a' }),
      );
      expect(result?.replaced).toBe(true);
      expect(draw.layers.getOrder()).toEqual(order);
      expect(draw.metadata.get()).toMatchObject({ title: 'kept' });
      expect(base.listFiles().map((file) => file.id)).toContain('f0');
    }
  });

  it('removes the keys of the metadata a document of the library does not have, and writes default-layer again', async () => {
    const { draw } = instance();
    draw.metadata.update({ title: 'old', description: 'gone' });
    const result = await settled(draw.document.load(nativeDocument(2, { title: 'new' })));
    expect(result?.replaced).toBe(true);
    expect(draw.metadata.get()).toEqual({ title: 'new' });
    expect(draw.layers.getOrder()).toEqual(['default-layer', 'n1']);
  });

  it('writes the head of an item without features, and closes a load without items in one part', async () => {
    const { draw, changes } = instance();
    draw.features.create({
      id: 'x',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    changes.length = 0;
    const empty = { ...nativeDocument(1), layers: [], layerOrder: [], groups: [], features: [] };
    const result = await settled(draw.document.load(empty as unknown as DrawDocument));
    expect(result).toMatchObject({ replaced: true, changedCount: 0 });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ reset: true, hasMoreParts: false });
    expect(draw.features.get('x')).toBeUndefined();
    changes.length = 0;
    const nothing = await settled(
      draw.document.load({ type: 'FeatureCollection', features: [] }, { layer: { id: 'L' } }),
    );
    expect(nothing?.layerId).toBe('L');
    expect(changes).toHaveLength(1);
    expect(changes[0].hasMoreParts).toBe(false);
    // No group is made when nothing is read
    const none = await settled(
      draw.document.load({ type: 'FeatureCollection', features: [] }, { group: { id: 'G' } }),
    );
    expect(none?.groupId).toBeUndefined();
    expect(draw.groups.get('G')).toBeUndefined();
  });
});

const sources = {
  image: () =>
    new Blob([Uint8Array.from(atob(PNG.split(',')[1]), (c) => c.charCodeAt(0))], {
      type: 'image/png',
    }),
};

describe('the check of a load', () => {
  it('is sliced, and gives the thread back between the slices', async () => {
    const { draw, changes } = instance({ readStep: 5 });
    const loading = draw.document.load(points(300));
    // The check reads the clock and gives the thread back before anything is written
    await vi.advanceTimersByTimeAsync(0);
    expect(changes).toHaveLength(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    const result = await settled(loading);
    expect(result?.featureIds.count()).toBe(300);
  });

  it('writes nothing for an input it refuses, whichever slice refuses it', async () => {
    for (const at of [0, 150, 299]) {
      const { draw, changes } = instance({ readStep: 5 });
      const data = points(300);
      (data.features[at].properties as Record<string, unknown>).when = new Date();
      const loading = draw.document.load(data);
      const failed = expect(loading).rejects.toMatchObject({ code: 'invalidInput' });
      await vi.runAllTimersAsync();
      await failed;
      expect(changes).toHaveLength(0);
      expect(draw.features.count()).toBe(0);
    }
  });
});

describe('the document changing while a load is written', () => {
  it('keeps the parts written when it turns read-only, and stops', async () => {
    const { draw, changes } = instance();
    const loading = draw.document.load(points(400));
    await vi.advanceTimersByTimeAsync(0);
    expect(changes.length).toBeGreaterThan(0);
    draw.setReadOnly(true);
    const result = await settled(loading);
    expect(result?.stopped).toBe(true);
    expect(changes[changes.length - 1]).toMatchObject({ stopped: true, hasMoreParts: false });
    const written = draw.features.count();
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(400);
    expect(result?.featureIds.count()).toBe(written);
  });

  it('returns null when the document is read-only once its turn comes', async () => {
    const { draw, changes } = instance();
    const first = draw.document.load(points(400));
    const second = draw.document.load(points(3, 'q'));
    await vi.advanceTimersByTimeAsync(0);
    draw.setReadOnly(true);
    await settled(first);
    expect(await second).toBeNull();
    expect(changes.every((change) => change.operationId === changes[0].operationId)).toBe(true);
  });

  it('skips the features of a layer deleted between the parts', async () => {
    const { draw, base } = instance();
    draw.layers.create({ id: 'target', name: 'target' });
    const loading = draw.document.load(points(400), { layerId: 'target' });
    await vi.advanceTimersByTimeAsync(0);
    const written = draw.features.count();
    expect(written).toBeGreaterThan(0);
    // Deleted in the Store directly (a deletion through the instance waits for the load)
    base.transact(() => base.deleteLayer('target'), 'remote');
    const result = await settled(loading);
    expect(result?.stopped).toBe(false);
    expect(result?.skipped?.length).toBe(400 - written);
    expect(result?.skipped?.[0]).toEqual({ index: written, reason: 'layer deleted before write' });
  });

  it('counts the values left out of the features written, not of those skipped', async () => {
    const { draw, base } = instance();
    draw.layers.create({ id: 'target', name: 'target' });
    const collection = points(400);
    for (const { geometry } of collection.features) {
      (geometry as GeoJSON.Point).coordinates = [1, 2, 3, 4, 5];
    }
    const loading = draw.document.load(collection, { layerId: 'target' });
    await vi.advanceTimersByTimeAsync(0);
    const written = draw.features.count();
    expect(written).toBeGreaterThan(0);
    base.transact(() => base.deleteLayer('target'), 'remote');
    const result = await settled(loading);
    expect(result?.skipped?.length).toBe(400 - written);
    expect(result?.valuesLeftOutCount).toBe(written);
  });

  it('skips every feature left when every layer is deleted between the parts', async () => {
    const { draw, base } = instance();
    draw.layers.create({ id: 'other', name: 'other' });
    const loading = draw.document.load(points(400));
    await vi.advanceTimersByTimeAsync(0);
    const written = draw.features.count();
    expect(written).toBeGreaterThan(0);
    base.transact(() => {
      for (const layer of base.listLayers()) base.deleteLayer(layer.id);
    }, 'remote');
    const result = await settled(loading);
    expect(result?.stopped).toBe(false);
    expect(result?.featureIds.count()).toBe(written);
    expect(result?.skipped?.length).toBe(400 - written);
    expect(result?.skipped?.every((s) => s.reason === 'layer deleted before write')).toBe(true);
    // Nothing is written into a layer of its own choosing
    expect(draw.features.count()).toBe(0);
  });

  it('writes the rest outside a group deleted or moved between the parts', async () => {
    for (const change of ['delete', 'move'] as const) {
      const { draw } = instance();
      draw.layers.create({ id: 'other', name: 'other' });
      const loading = draw.document.load(points(400), { group: { id: 'G', name: 'G' } });
      await vi.advanceTimersByTimeAsync(0);
      const written = draw.features.count();
      expect(written).toBeGreaterThan(0);
      const before = new Set(draw.features.list().map((feature) => feature.id));
      if (change === 'delete') {
        draw.groups.delete('G');
      } else {
        draw.groups.move('G', { layerId: 'other' });
      }
      await settled(loading);
      expectWrittenOutside(draw, before, 'default-layer', 400);
    }
  });

  it('writes the rest outside a group of a document of the library deleted or moved between the parts', async () => {
    for (const change of ['delete', 'move'] as const) {
      const { draw } = instance();
      const loading = draw.document.load(nativeGrouped(400));
      await vi.advanceTimersByTimeAsync(0);
      const before = new Set(draw.features.list().map((feature) => feature.id));
      expect(before.size).toBeGreaterThan(0);
      expect(before.size).toBeLessThan(400);
      if (change === 'delete') {
        draw.groups.delete('g1');
      } else {
        draw.layers.create({ id: 'other', name: 'other' });
        draw.groups.move('g1', { layerId: 'other' });
      }
      await settled(loading);
      expectWrittenOutside(draw, before, 'n1', 400);
    }
  });

  it('writes the rest outside a group the features name, deleted or moved between the parts', async () => {
    for (const change of ['delete', 'move'] as const) {
      const { draw } = instance();
      draw.layers.create({ id: 'other', name: 'other' });
      draw.features.create({
        id: 'seed',
        type: 'Point',
        geometry: { type: 'Point', coordinates: [1, 1] },
      });
      draw.groups.create({ id: 'G', name: 'G', featureIds: ['seed'] });
      const loading = draw.document.load(points(400, 'p', { 'maplibre-gl-draw:groupId': 'G' }));
      await vi.advanceTimersByTimeAsync(0);
      const before = new Set(draw.features.list().map((feature) => feature.id));
      // The first part wrote loaded features, besides the seed, into the group they name
      expect(before.size).toBeGreaterThan(1);
      expect(draw.features.list().filter((feature) => feature.groupId === 'G').length).toBe(
        before.size,
      );
      if (change === 'delete') {
        draw.groups.delete('G');
      } else {
        draw.groups.move('G', { layerId: 'other' });
      }
      await settled(loading);
      expectWrittenOutside(draw, before, 'default-layer', 401);
    }
  });

  it('keeps the features of an item in one layer when the active layer is switched', async () => {
    const { draw } = instance();
    draw.layers.create({ id: 'second', name: 'second' });
    draw.layers.setActive('default-layer');
    const loading = draw.document.load(points(400));
    await vi.advanceTimersByTimeAsync(0);
    draw.layers.setActive('second');
    await settled(loading);
    const layers = new Set(draw.features.list().map((feature) => feature.layerId));
    expect([...layers]).toEqual(['default-layer']);
  });

  it('writes the features that name no layer into the layer active when its head is written', async () => {
    const { draw } = instance();
    draw.layers.create({ id: 'second', name: 'second' });
    draw.layers.setActive('default-layer');
    const big = draw.document.load(points(400));
    const small = draw.document.load(points(3, 'q'));
    await vi.advanceTimersByTimeAsync(0);
    // The small load is checked, and waits in the queue
    draw.layers.setActive('second');
    await settled(big);
    await settled(small);
    expect(['q0', 'q1', 'q2'].map((id) => draw.features.get(id)?.layerId)).toEqual([
      'second',
      'second',
      'second',
    ]);
  });

  it('refuses with alreadyExists when the ID of layer is taken during the check', async () => {
    const { draw, changes } = instance({ readStep: 5 });
    const loading = draw.document.load(points(300), { layer: { id: 'L', name: 'L' } });
    const failed = expect(loading).rejects.toMatchObject({ code: 'alreadyExists' });
    await vi.advanceTimersByTimeAsync(0);
    draw.layers.create({ id: 'L', name: 'taken' });
    changes.length = 0;
    await vi.runAllTimersAsync();
    await failed;
    expect(changes).toHaveLength(0);
    expect(draw.features.count()).toBe(0);
  });

  it('refuses with notFound when the layer of layerId is deleted during the check', async () => {
    const { draw, base, changes } = instance({ readStep: 5 });
    draw.layers.create({ id: 'gone', name: 'gone' });
    const loading = draw.document.load(points(300), { layerId: 'gone' });
    const failed = expect(loading).rejects.toMatchObject({ code: 'notFound' });
    await vi.advanceTimersByTimeAsync(0);
    base.transact(() => base.deleteLayer('gone'), 'remote');
    changes.length = 0;
    await vi.runAllTimersAsync();
    await failed;
    expect(changes.filter((change) => change.source === 'load')).toHaveLength(0);
    expect(draw.features.count()).toBe(0);
  });

  it('ends with a normal last part when a reset is written to the Store directly, skipping the rest', async () => {
    const { draw, base } = instance();
    const told: Array<{ operationId: number | undefined; hasMoreParts: boolean | undefined }> = [];
    base.subscribe((change) =>
      told.push({ operationId: change.operationId, hasMoreParts: change.hasMoreParts }),
    );
    const loading = draw.document.load(points(400));
    await vi.advanceTimersByTimeAsync(0);
    base.transact(() => base.clear(), 'remote');
    const result = await settled(loading);
    expect(result?.stopped).toBe(false);
    // The Store is told the last part of the load, which writes nothing
    const last = told.filter((change) => change.operationId === result?.operationId).at(-1);
    expect(last?.hasMoreParts).toBe(false);
    expect(result?.skipped?.length).toBeGreaterThan(0);
    expect(result?.skipped?.every((s) => s.reason === 'document replaced before write')).toBe(true);
    expect((result?.featureIds.count() ?? 0) + (result?.skipped?.length ?? 0)).toBe(400);
  });
});

describe('the queue of the loads', () => {
  it('writes a load in the place it took when it was called', async () => {
    const { draw, changes } = instance();
    draw.features.create({
      id: 'm',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    changes.length = 0;
    const big = draw.document.load(points(400));
    const small = draw.document.load(points(1, 'q'));
    const moved = draw.features.translate(['m'], { from: [0, 0], to: [1, 1] });
    await vi.runAllTimersAsync();
    const [bigResult, smallResult] = await Promise.all([big, small]);
    await moved;
    const order = [...new Set(changes.map((change) => change.operationId))];
    expect(order.slice(0, 2)).toEqual([bigResult?.operationId, smallResult?.operationId]);
    expect(order).toHaveLength(3);
  });

  it('writes nothing to the features a replacement read, for a translate called after it', async () => {
    const { draw } = instance();
    draw.features.create({
      id: 'm',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    const replacing = draw.document.load(points(400, 'm'), { mode: 'replace' });
    const moved = draw.features.translate(['m'], { from: [0, 0], to: [1, 1] });
    await vi.runAllTimersAsync();
    await replacing;
    expect(await moved).toMatchObject({ changedCount: 0 });
    expect(draw.features.get('m')).toBeUndefined();
    expect(draw.features.get('m0')?.geometry).toEqual({ type: 'Point', coordinates: [0, 0] });
  });

  it('is waited for by waitForWrites while it is checked', async () => {
    const { draw } = instance({ readStep: 5 });
    const loading = draw.document.load(points(300));
    let waited = false;
    const waiting = draw.waitForWrites().then(() => {
      waited = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(waited).toBe(false);
    await vi.runAllTimersAsync();
    await waiting;
    await loading;
    expect(waited).toBe(true);
    expect(draw.features.count()).toBe(300);
  });

  it('rejects with invalidState when the instance is destroyed during the check', async () => {
    const { draw } = instance({ readStep: 5 });
    const loading = draw.document.load(points(300));
    const failed = expect(loading).rejects.toMatchObject({ code: 'invalidState' });
    await vi.advanceTimersByTimeAsync(0);
    draw.destroy();
    await vi.runAllTimersAsync();
    await failed;
  });

  it('returns null when the document turns read-only during the check', async () => {
    const { draw, changes } = instance({ readStep: 5 });
    const loading = draw.document.load(points(300));
    await vi.advanceTimersByTimeAsync(0);
    draw.setReadOnly(true);
    await vi.runAllTimersAsync();
    expect(await loading).toBeNull();
    expect(changes).toHaveLength(0);
  });

  it('is an operation of its own when it is called in draw.transact with a translate', async () => {
    const { draw, changes } = instance();
    draw.features.create({
      id: 'm',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    changes.length = 0;
    let loading: Promise<LoadResult | null> = Promise.resolve(null);
    let moved: Promise<unknown> = Promise.resolve();
    draw.transact(() => {
      loading = draw.document.load(points(3));
      moved = draw.features.translate(['m'], { from: [0, 0], to: [1, 1] }) as Promise<unknown>;
    });
    await vi.runAllTimersAsync();
    const result = await loading;
    await moved;
    const operations = new Set(changes.map((change) => change.operationId));
    expect(operations.size).toBe(2);
    expect(operations.has(result?.operationId ?? -1)).toBe(true);
    expect(draw.features.get('m')?.geometry).not.toEqual({ type: 'Point', coordinates: [1, 1] });
  });
});

describe('loadMany with a replacement after the first item', () => {
  it('marks only the first change reset, and ends with the document of the items written in order', async () => {
    const { draw, changes, loaded } = instance();
    draw.features.create({
      id: 'old',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    changes.length = 0;
    const results = await settled(
      draw.document.loadMany([
        { source: points(3, 'a') },
        { source: points(2, 'b'), options: { mode: 'replace' } },
        { source: points(4, 'c') },
      ]),
    );
    expectOneOperation(changes, true);
    // The first item was replaced by the second: it wrote nothing that stays
    expect(results?.map((result) => result?.changedCount)).toEqual([0, 2, 4]);
    expect(results?.map((result) => result?.featureIds.count())).toEqual([0, 2, 4]);
    expect(
      draw.features
        .list()
        .map((feature) => feature.id)
        .sort(),
    ).toEqual(['b0', 'b1', 'c0', 'c1', 'c2', 'c3']);
    expect(loaded).toEqual(results);
  });

  it('writes the layer and the group of every item in the first part', async () => {
    const { draw, changes } = instance();
    const results = await settled(
      draw.document.loadMany([
        {
          source: points(300, 'a'),
          options: { layer: { id: 'LA', name: 'A' }, group: { id: 'GA', name: 'A' } },
        },
        {
          source: points(300, 'b'),
          options: { layer: { id: 'LB', name: 'B' }, group: { id: 'GB', name: 'B' } },
        },
      ]),
    );
    expect(results?.map((result) => [result.layerId, result.groupId])).toEqual([
      ['LA', 'GA'],
      ['LB', 'GB'],
    ]);
    expectOneOperation(changes, false);
    expect(changes.length).toBeGreaterThan(2);
    const [first] = changes;
    expect(first.layers?.created?.map((layer) => layer.id)).toEqual(['LA', 'LB']);
    expect(first.groups?.created?.map((group) => group.id)).toEqual(['GA', 'GB']);
    for (const later of changes.slice(1)) {
      expect(later.layers?.created ?? []).toEqual([]);
      expect(later.groups?.created ?? []).toEqual([]);
    }
  });

  it('writes nothing of the items before a later document of the library', async () => {
    const { draw } = instance();
    const results = await settled(
      draw.document.loadMany([
        { source: points(3, 'a'), options: { layer: { id: 'early', name: 'early' } } },
        { source: nativeDocument(2) },
      ]),
    );
    expect(results?.[0]?.changedCount).toBe(0);
    expect(draw.layers.get('early')).toBeUndefined();
    expect(
      draw.features
        .list()
        .map((feature) => feature.id)
        .sort(),
    ).toEqual(['n0', 'n1']);
  });
});

describe('the rows of the largest part of a load', () => {
  it('do not grow with the number of features', { timeout: testTimeout(60_000) }, async () => {
    const largest = async (count: number): Promise<number> => {
      const { draw, parts } = instance();
      parts.length = 0;
      await settled(draw.document.load(points(count)));
      draw.destroy();
      draws.splice(draws.indexOf(draw), 1);
      vi.restoreAllMocks();
      return Math.max(...parts);
    };
    const sizes = { small: await largest(10_000), large: await largest(100_000) };
    expectNotProportional(
      (size) => (size === 10_000 ? sizes.small : sizes.large),
      'the rows of a part',
      {
        sizes: { small: 10_000, large: 100_000 },
      } as never,
    );
    // Loading 100,000 features takes seconds in Node; the scene checks the rows of a part, not the time
  });
});
