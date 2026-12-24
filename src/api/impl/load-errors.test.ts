// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The failures of a load: each is a DrawError, writes nothing and tells nothing
 *
 * - No layer to put the features in: `invalidState`, counting the layers an earlier item leaves
 * - An ID of `layer` or `group` taken by an earlier item of `loadMany`: `alreadyExists`
 * - An input the check refuses (a broken document of the library, a broken image, a `Date` in
 *   `properties`), given as an object, a `File` and a `Blob`
 * - A Store that refuses to create a file: `null` before the clear of a replacement, `stopped`
 *   after it
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import { DrawError } from '../errors.js';
import type { LoadSource } from '../model.js';
import { createDrawOnEngine } from './create-draw.js';
import { createEngine } from './engine.js';
import { toEngineOptions } from './options.js';

/** An image file of fewer than 4 bytes cannot be decoded */
vi.mock('../../shared/utils/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/utils/image.js')>()),
  normalizeImageBlob: vi.fn(async (file: Blob) => {
    if (file.size < 4) throw new Error('The image cannot be decoded');
    return { blob: new Blob([], { type: 'image/png' }), width: 10, height: 10 };
  }),
  blobToDataUrl: vi.fn(async () => 'data:image/png;base64,iVBORw0KGgo='),
}));

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
  vi.useRealTimers();
});

/** An instance over a Store whose creation of files and layers can be refused, and what it told */
function instance(options: { layers?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const base = createStore();
  let refuseFiles = false;
  let refuseLayers = false;
  let refuseGroups = false;
  /** The groups the load tried to create */
  const groupCalls: string[] = [];
  /** The files the load tried to create */
  const fileCalls: string[] = [];
  const store: Store = {
    ...base,
    createFile: (file) => {
      fileCalls.push(file.id);
      return refuseFiles ? false : base.createFile(file);
    },
    createLayer: (layer, layerOptions) =>
      refuseLayers ? false : base.createLayer(layer, layerOptions),
    createGroup: (group) => {
      groupCalls.push(group.id);
      return refuseGroups ? false : base.createGroup(group);
    },
  };
  const engine = createEngine(
    createMapStub().map as unknown as Parameters<typeof createEngine>[0],
    toEngineOptions({ store, initDefaultLayer: options.layers !== false }, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, { store });
  engine.enterDefaultMode();
  draws.push(draw);
  const told: string[] = [];
  for (const name of ['document.changed', 'document.loaded', 'feature.created'] as const) {
    draw.on(name, () => told.push(name));
  }
  return {
    base,
    draw,
    told,
    fileCalls,
    groupCalls,
    refuseFiles: () => {
      refuseFiles = true;
    },
    refuseLayers: () => {
      refuseLayers = true;
    },
    refuseGroups: () => {
      refuseGroups = true;
    },
  };
}

/** Waits for a promise, running the tasks the parts are written in */
async function settled<T>(promise: Promise<T>): Promise<T> {
  const caught = promise.catch(() => undefined);
  await vi.runAllTimersAsync();
  await caught;
  return promise;
}

/** A GeoJSON collection of points, with the properties given */
function points(count: number, properties: Record<string, unknown> = {}) {
  return {
    type: 'FeatureCollection' as const,
    features: Array.from({ length: count }, (_, i) => ({
      type: 'Feature' as const,
      properties,
      geometry: { type: 'Point' as const, coordinates: [i, 0] },
    })),
  };
}

/** A document of the library with one layer `n1` and one point */
function nativeDocument() {
  return {
    version: '4.0.0',
    metadata: {},
    layers: [{ id: 'n1', name: 'n1', visible: true, locked: false, opacity: 1, items: ['n0'] }],
    layerOrder: ['n1'],
    groups: [],
    features: [
      {
        id: 'n0',
        type: 'Point',
        geometry: { type: 'Point', coordinates: [0, 0] },
        properties: {},
        layerId: 'n1',
        style: {},
        visible: true,
        locked: false,
      },
    ],
    files: {},
  };
}

/** Expects a failure: a DrawError of the code, nothing written and nothing told */
async function expectFails(
  host: ReturnType<typeof instance>,
  loading: Promise<unknown>,
  code: string,
): Promise<void> {
  const before = JSON.stringify(host.draw.document.toJSON().features);
  const layers = host.draw.layers.getOrder();
  host.told.length = 0;
  const failure = await settled(loading).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(DrawError);
  expect(failure).toMatchObject({ code });
  expect(host.told).toEqual([]);
  expect(JSON.stringify(host.draw.document.toJSON().features)).toBe(before);
  expect(host.draw.layers.getOrder()).toEqual(layers);
}

describe('a load with no layer to put the features in', () => {
  it('is invalidState', async () => {
    const host = instance({ layers: false });
    expect(host.draw.layers.list()).toEqual([]);
    await expectFails(host, host.draw.document.load(points(2)), 'invalidState');
    await expectFails(
      host,
      host.draw.document.loadMany([{ source: points(1) }, { source: points(1) }]),
      'invalidState',
    );
  });

  it('counts the layers an earlier document of the library or layer leaves', async () => {
    const host = instance({ layers: false });
    const after = await settled(
      host.draw.document.loadMany([{ source: nativeDocument() as never }, { source: points(2) }]),
    );
    expect(after?.[1]?.featureIds.count()).toBe(2);
    const other = instance({ layers: false });
    const made = await settled(
      other.draw.document.loadMany([
        { source: points(1), options: { layer: { id: 'L' } } },
        { source: points(2) },
      ]),
    );
    expect(made?.map((result) => result?.featureIds.count())).toEqual([1, 2]);
  });

  it('is not refused when nothing is read', async () => {
    const host = instance({ layers: false });
    const result = await settled(
      host.draw.document.load({ type: 'FeatureCollection', features: [] }),
    );
    expect(result?.featureIds.count()).toBe(0);
  });
});

describe('an ID taken by an earlier item of loadMany', () => {
  it('is alreadyExists, for a layer and for a group', async () => {
    const host = instance();
    await expectFails(
      host,
      host.draw.document.loadMany([
        { source: nativeDocument() as never },
        { source: points(1), options: { layer: { id: 'n1' } } },
      ]),
      'alreadyExists',
    );
    await expectFails(
      host,
      host.draw.document.loadMany([
        { source: nativeDocument() as never },
        { source: points(1), options: { group: { id: 'n0' } } },
      ]),
      'alreadyExists',
    );
    await expectFails(
      host,
      host.draw.document.loadMany([
        { source: points(1), options: { layer: { id: 'twice' } } },
        { source: points(1), options: { layer: { id: 'twice' } } },
      ]),
      'alreadyExists',
    );
  });

  it('is alreadyExists for an ID the document has', async () => {
    const host = instance();
    host.draw.layers.create({ id: 'taken', name: 'taken' });
    await expectFails(
      host,
      host.draw.document.load(points(1), { layer: { id: 'taken' } }),
      'alreadyExists',
    );
  });
});

describe('an input the check refuses', () => {
  const broken = { ...nativeDocument(), layers: 'not layers' };
  const dated = points(2, { when: new Date(0) });
  const cases: Array<{ what: string; source: () => LoadSource; code: string }> = [
    {
      what: 'a broken document of the library',
      source: () => broken as never,
      code: 'invalidInput',
    },
    {
      what: 'a broken document of the library as a File',
      source: () => new File([JSON.stringify(broken)], 'doc.json', { type: 'application/json' }),
      code: 'invalidInput',
    },
    {
      what: 'a broken document of the library as a Blob',
      source: () => new Blob([JSON.stringify(broken)], { type: 'application/json' }),
      code: 'invalidInput',
    },
    { what: 'properties with a Date', source: () => dated, code: 'invalidInput' },
    {
      what: 'text that is not JSON, as a File',
      source: () => new File(['{ not json'], 'doc.json', { type: 'application/json' }),
      code: 'unsupportedFormat',
    },
    {
      what: 'a broken image as a File',
      source: () => new File([new Uint8Array([1])], 'x.png', { type: 'image/png' }),
      code: 'unsupportedFormat',
    },
    {
      what: 'a broken image as a Blob',
      source: () => new Blob([new Uint8Array([1])], { type: 'image/png' }),
      code: 'unsupportedFormat',
    },
  ];
  for (const { what, source, code } of cases) {
    it(`fails with ${code}, writing nothing: ${what}`, async () => {
      const host = instance();
      await expectFails(
        host,
        host.draw.document.load(source(), { coordinate: [0, 0], mode: 'replace' }),
        code,
      );
    });
  }
});

describe('a Store that refuses to create a file', () => {
  it('returns null when it refuses before the clear of a replacement', async () => {
    const host = instance();
    host.refuseFiles();
    host.told.length = 0;
    const embedded = points(1, {
      'maplibre-gl-draw:featureType': 'Image',
      'maplibre-gl-draw:imageData': PNG,
      'maplibre-gl-draw:imageMimeType': 'image/png',
    });
    expect(await settled(host.draw.document.load(embedded))).toBeNull();
    expect(host.told).toEqual([]);
  });

  it('stops when it refuses after the clear of a replacement', async () => {
    const host = instance();
    host.refuseFiles();
    const data = {
      ...nativeDocument(),
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: PNG } },
    };
    const result = await settled(host.draw.document.load(data as never));
    expect(result).toMatchObject({ stopped: true, replaced: true });
  });

  it('writes nothing more of the head once it refuses a file a replacement keeps', async () => {
    const host = instance();
    for (const id of ['f1', 'f2']) {
      host.base.createFile({ id, mimeType: 'image/png', dataURL: PNG });
    }
    host.refuseFiles();
    const result = await settled(
      host.draw.document.load(points(3), {
        mode: 'replace',
        layer: { id: 'L', name: 'L' },
        group: { id: 'G', name: 'G' },
      }),
    );
    expect(result).toMatchObject({ stopped: true, replaced: true });
    expect(host.fileCalls).toEqual(['f1']);
    expect(host.draw.layers.get('L')).toBeUndefined();
    expect(host.draw.groups.get('G')).toBeUndefined();
    expect(host.draw.features.count()).toBe(0);
  });

  it('writes nothing more of the head once it refuses the layer of the options', async () => {
    const host = instance();
    host.refuseLayers();
    const result = await settled(
      host.draw.document.load(points(3), {
        layer: { id: 'L', name: 'L' },
        group: { id: 'G', name: 'G' },
      }),
    );
    expect(result).toBeNull();
    expect(host.draw.groups.get('G')).toBeUndefined();
    expect(host.draw.features.count()).toBe(0);
  });

  it('writes nothing more of the head once it refuses a layer of a document of the library', async () => {
    const host = instance();
    host.refuseLayers();
    const data = {
      ...nativeDocument(),
      metadata: { title: 'from the file' },
      layers: [
        { id: 'default-layer', name: 'd', visible: true, locked: false, opacity: 1, items: [] },
        ...nativeDocument().layers,
      ],
      layerOrder: ['default-layer', 'n1'],
    };
    const result = await settled(host.draw.document.load(data as never));
    expect(result).toMatchObject({ stopped: true, replaced: true });
    expect(host.draw.metadata.get().title).not.toBe('from the file');
    expect(host.draw.features.count()).toBe(0);
  });

  it('writes no more groups of a document of the library once it refuses one', async () => {
    const host = instance();
    host.refuseGroups();
    const groups = Array.from({ length: 50 }, (_, i) => `g${i}`);
    const data = {
      ...nativeDocument(),
      layers: [{ ...nativeDocument().layers[0], items: ['n0', ...groups] }],
      groups: groups.map((id) => ({
        id,
        layerId: 'n1',
        name: id,
        visible: true,
        locked: false,
        featureIds: [],
      })),
    };
    const result = await settled(host.draw.document.load(data as never));
    expect(result).toMatchObject({ stopped: true, replaced: true });
    expect(host.groupCalls).toEqual(['g0']);
    expect(host.draw.features.count()).toBe(0);
  });

  it('writes no more files of a document of the library once it refuses one', async () => {
    const host = instance();
    host.refuseFiles();
    const data = {
      ...nativeDocument(),
      files: Object.fromEntries(
        ['f1', 'f2', 'f3'].map((id) => [id, { id, mimeType: 'image/png', dataURL: PNG }]),
      ),
    };
    const result = await settled(host.draw.document.load(data as never));
    expect(result).toMatchObject({ stopped: true, replaced: true });
    expect(host.fileCalls).toEqual(['f1']);
  });
});
