// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of the `acceptsId` option: an ID the library did not make is asked before anything is
 * written. A creation whose ID it does not take throws `invalidInput` and writes nothing; a load
 * gives what it brings a new ID, the references naming the new one
 *
 * - The creations: `features`, `layers`, `groups`, the committing of a mode, and the layer and
 *   the group of a load; the order of the questions (read-only, `acceptsId`, the ID taken)
 * - What is not asked: the IDs the library made, `features.restore`, the writes to the Store,
 *   and the ID of a layer this instance had and a change deleted, given to `layers.create`
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import { DrawError } from '../errors.js';
import type { DocumentChange } from '../events.js';
import type { ModeContext } from '../extension/context.js';
import type { DrawDocument, FeatureValues, Layer } from '../model.js';
import type { DrawOptions } from '../options.js';
import { createDraw } from './create-draw.js';

/** The IDs `acceptsId` was asked about, in order */
let asked: string[];
let store: Store;
let draw: Draw;
/** The changes of the document told from the start of the test */
let changes: DocumentChange[];

/** Takes every ID but those that start with `bad` */
const acceptsId = (id: string): boolean => {
  asked.push(id);
  return !id.startsWith('bad');
};

/** A new instance on its own Store, the changes of its document recorded */
function setup(options: DrawOptions = {}): void {
  draw?.destroy();
  store = createStore();
  draw = createDraw(createMapStub().map, { store, acceptsId, ...options });
  changes = [];
  draw.document.subscribe((change) => changes.push(change));
}

beforeEach(() => {
  asked = [];
  setup();
});

afterEach(() => {
  draw.destroy();
  vi.useRealTimers();
});

const point = (id?: string) => ({
  ...(id !== undefined && { id }),
  type: 'Point' as const,
  geometry: { type: 'Point' as const, coordinates: [1, 2] },
});

/** The error `fn` throws */
function errorOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('nothing was thrown');
}

/** A layer as the Store takes it */
const storeLayer = (id: string) => ({
  id,
  name: id,
  visible: true,
  locked: false,
  opacity: 1,
  styleRule: undefined,
  metadata: undefined,
});

/** The code of the DrawError `fn` throws */
function codeOf(fn: () => unknown): string {
  const error = errorOf(fn);
  return error instanceof DrawError ? error.code : String(error);
}

/** The IDs of the document: its layers, groups, features and files */
function documentIds(): string[] {
  return [
    ...store.listLayers().map((layer) => layer.id),
    ...store.listGroups().map((group) => group.id),
    ...draw.features.list().map((feature) => feature.id),
    ...store.listFiles().map((file) => file.id),
  ];
}

describe('a creation with an ID acceptsId does not take', () => {
  it('throws invalidInput, writes nothing and tells nothing, for each creation', () => {
    draw.features.create(point('a'));
    const before = documentIds();
    changes.length = 0;
    const creations = [
      () => draw.features.create(point('bad-f')),
      () => draw.features.createMany([point('ok-1'), point('bad-f'), point('ok-2')]),
      () => draw.layers.create({ id: 'bad-l' }),
      () => draw.layers.createMany([{ id: 'ok-l' }, { id: 'bad-l' }]),
      () => draw.groups.create({ id: 'bad-g', featureIds: ['a'] }),
      () => draw.groups.createMany([{ id: 'bad-g', featureIds: ['a'] }]),
    ];
    for (const create of creations) expect(codeOf(create)).toBe('invalidInput');
    expect(documentIds()).toEqual(before);
    expect(changes).toEqual([]);
  });

  it('takes the IDs it returns true for', () => {
    const feature = draw.features.create(point('f'));
    const [layer] = draw.layers.createMany([{ id: 'l' }]) ?? [];
    const group = draw.groups.create({ id: 'g', featureIds: ['f'] });
    expect([feature?.id, layer?.id, group?.id]).toEqual(['f', 'l', 'g']);
    expect(asked).toEqual(['f', 'l', 'g']);
  });

  it('asks only the IDs given: the IDs the library makes are not asked', () => {
    setup({ acceptsId: () => false });
    const feature = draw.features.create(point());
    const layer = draw.layers.create({});
    const group = draw.groups.create({ featureIds: [feature?.id ?? ''] });
    expect(feature && layer && group).toBeTruthy();
  });

  it('refuses a value other than true', () => {
    setup({ acceptsId: (() => 1) as never });
    expect(codeOf(() => draw.features.create(point('f')))).toBe('invalidInput');
    expect(draw.features.has('f')).toBe(false);
  });

  it('throws what acceptsId throws, writing nothing', () => {
    const thrown = new Error('no');
    setup({
      acceptsId: () => {
        throw thrown;
      },
    });
    const before = documentIds();
    expect(errorOf(() => draw.features.create(point('f')))).toBe(thrown);
    expect(errorOf(() => draw.layers.create({ id: 'l' }))).toBe(thrown);
    expect(documentIds()).toEqual(before);
    expect(changes).toEqual([]);
  });
});

describe('the order of the questions', () => {
  it('asks acceptsId before it tells an ID taken', () => {
    store.createLayer(storeLayer('bad-taken'));
    draw.features.create(point('taken'));
    expect(codeOf(() => draw.features.create(point('bad-taken')))).toBe('invalidInput');
    expect(codeOf(() => draw.layers.create({ id: 'bad-taken' }))).toBe('invalidInput');
    expect(codeOf(() => draw.features.create(point('taken')))).toBe('alreadyExists');
    expect(asked).toEqual(['taken', 'bad-taken', 'bad-taken', 'taken']);
  });

  it('returns null while the document is read-only, without asking', async () => {
    draw.features.create(point('a'));
    asked = [];
    draw.setReadOnly(true);
    expect(draw.features.create(point('bad-f'))).toBeNull();
    expect(draw.features.createMany([point('bad-f')])).toBeNull();
    expect(draw.layers.create({ id: 'bad-l' })).toBeNull();
    expect(draw.groups.create({ id: 'bad-g', featureIds: ['a'] })).toBeNull();
    await expect(
      draw.document.load(
        { type: 'FeatureCollection', features: [] },
        { layer: { id: 'bad-l' }, group: { id: 'bad-g' } },
      ),
    ).resolves.toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('the layer and the group of a load', () => {
  const geojson = {
    type: 'FeatureCollection' as const,
    features: [{ type: 'Feature' as const, properties: {}, geometry: point().geometry }],
  };

  it('refuses an ID acceptsId does not take with invalidInput, writing nothing', async () => {
    const before = documentIds();
    await expect(draw.document.load(geojson, { layer: { id: 'bad-l' } })).rejects.toMatchObject({
      name: 'DrawError',
      code: 'invalidInput',
    });
    await expect(draw.document.load(geojson, { group: { id: 'bad-g' } })).rejects.toMatchObject({
      name: 'DrawError',
      code: 'invalidInput',
    });
    await draw.waitForWrites();
    expect(documentIds()).toEqual(before);
    expect(changes).toEqual([]);
  });

  it('takes an ID acceptsId takes', async () => {
    const result = await draw.document.load(geojson, {
      layer: { id: 'l' },
      group: { id: 'g' },
    });
    expect([result?.layerId, result?.groupId]).toEqual(['l', 'g']);
  });

  it('wraps what acceptsId throws in invalidState, the error as its cause', async () => {
    const thrown = new Error('no');
    setup({
      acceptsId: () => {
        throw thrown;
      },
    });
    const error = await draw.document.load(geojson, { layer: { id: 'l' } }).catch((e) => e);
    expect(error).toBeInstanceOf(DrawError);
    expect(error.code).toBe('invalidState');
    expect(error.details.cause).toBe(thrown);
    expect(draw.layers.has('l')).toBe(false);
  });
});

describe('the committing of a mode', () => {
  let ctx: ModeContext;

  /** A mode that gives the test its context */
  function enterProbe(): void {
    draw.extensions.modes.add('probe', (context) => {
      ctx = context;
      return { writes: true };
    });
    draw.setMode('probe');
  }

  it('asks the ID the mode gives, to commit and to preview', () => {
    draw.layers.create({ id: 'l' });
    enterProbe();
    asked = [];
    expect(codeOf(() => ctx.commitFeature(point('bad-1')))).toBe('invalidInput');
    ctx.preview.set({ ...point('bad-2') });
    expect(codeOf(() => ctx.commitFeature(point()))).toBe('invalidInput');
    expect(asked).toEqual(['bad-1', 'bad-2']);
    expect(draw.features.count()).toBe(0);
    ctx.preview.set({ ...point('mine') });
    expect(ctx.commitFeature(point())?.id).toBe('mine');
  });

  it('does not ask the ID the library made for the preview, given back by the mode', () => {
    setup({ acceptsId: () => false });
    draw.layers.create({});
    enterProbe();
    let shown: string | undefined;
    draw.on('preview.changed', ({ feature }) => {
      if (feature?.id !== undefined) shown = feature.id;
    });
    ctx.preview.set(point());
    expect(shown).toEqual(expect.any(String));
    expect(ctx.commitFeature(point(shown))?.id).toBe(shown);
  });

  it('does not ask the ID the library made for the preview', () => {
    setup({ acceptsId: () => false });
    draw.layers.create({});
    enterProbe();
    ctx.preview.set(point());
    expect(ctx.commitFeature(point())?.id).toEqual(expect.any(String));
    expect(draw.features.count()).toBe(1);
  });
});

describe('with an acceptsId that takes no ID', () => {
  beforeEach(() => {
    setup({ acceptsId: () => false });
    draw.layers.create({ name: 'L' });
  });

  it('draws with the built-in modes', () => {
    draw.setMode('drawPoint');
    draw.drawing.addVertex([0.5, 0.5]);
    draw.setMode('drawLine');
    draw.drawing.addVertex([-1, 0.5]);
    draw.drawing.addVertex([2, 0.5]);
    expect(draw.drawing.finish()).toBe(true);
    expect(draw.features.list().map((feature) => feature.type)).toEqual(['Point', 'LineString']);
  });

  it('brings a feature deleted back with features.restore', async () => {
    const values: FeatureValues[] = [];
    draw.document.subscribe(
      (change) => {
        if (change.previousValues) values.push(change.previousValues);
      },
      { previousValues: ['local'] },
    );
    draw.setMode('drawPoint');
    draw.drawing.addVertex([0.5, 0.5]);
    const [{ id }] = draw.features.list();
    values.length = 0;
    expect(draw.features.delete(id)).toBe(true);
    await draw.features.restore(values);
    expect(draw.features.has(id)).toBe(true);
  });
});

describe('a layer deleted', () => {
  it('is created again by layers.create without asking; any other ID is asked', async () => {
    store.createLayer(storeLayer('bad-l'));
    await draw.layers.delete('bad-l');
    expect(draw.layers.has('bad-l')).toBe(false);
    expect(draw.layers.create({ id: 'bad-l' })?.id).toBe('bad-l');
    expect(asked).toEqual([]);
    expect(codeOf(() => draw.layers.create({ id: 'bad-other' }))).toBe('invalidInput');
  });

  it('counts a layer the Store deleted, and one a clear took out', () => {
    for (const id of ['bad-1', 'bad-2']) {
      store.createLayer(storeLayer(id));
    }
    store.deleteLayer('bad-1');
    store.clear();
    expect(draw.layers.createMany([{ id: 'bad-1' }, { id: 'bad-2' }])).toHaveLength(2);
    expect(asked).toEqual([]);
  });

  it('is asked again once a layer with its ID was created, and only for a layer', async () => {
    store.createLayer(storeLayer('bad-l'));
    await draw.layers.delete('bad-l');
    // A feature never takes the ID of a layer deleted without asking
    expect(codeOf(() => draw.features.create(point('bad-l')))).toBe('invalidInput');
    expect(asked).toEqual(['bad-l']);
    draw.layers.create({ id: 'bad-l' });
    // There again: the ID is asked before it is found taken
    expect(codeOf(() => draw.layers.create({ id: 'bad-l' }))).toBe('invalidInput');
    // Deleted by the Store and created again in one change: there, and asked
    store.transact(() => {
      store.deleteLayer('bad-l');
      store.createLayer(storeLayer('bad-l'));
    }, 'remote');
    expect(codeOf(() => draw.layers.create({ id: 'bad-l' }))).toBe('invalidInput');
    expect(asked).toEqual(['bad-l', 'bad-l', 'bad-l']);
  });
});

describe('the writes to the Store', () => {
  it('are not asked', () => {
    expect(store.createLayer(storeLayer('bad-l'))).toBe(true);
    expect(store.createFile({ id: 'bad-file', mimeType: 'image/png', dataURL: 'data:,' })).toBe(
      true,
    );
    expect(asked).toEqual([]);
    expect(draw.layers.has('bad-l')).toBe(true);
  });
});

describe('the option', () => {
  it('is given only when the instance is created, as a function', () => {
    const error = errorOf(() => draw.options.update({ acceptsId: () => true } as never));
    expect(error).toMatchObject({
      code: 'invalidInput',
      message: 'acceptsId can only be given when the instance is created',
    });
    expect(codeOf(() => createDraw(createMapStub().map, { acceptsId: 'x' as never }))).toBe(
      'invalidInput',
    );
    expect(codeOf(() => draw.features.create(point('bad-f')))).toBe('invalidInput');
  });
});

// ============================================================================
// Loads
// ============================================================================

/** A 10 by 10 PNG header, enough for the check of an embedded image (it is not scaled down) */
function smallPng(): string {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(10, 16);
  bytes.writeUInt32BE(10, 20);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

/** A layer as a document of the library writes it */
const docLayer = (id: string, items: string[]) => ({
  id,
  name: id,
  visible: true,
  locked: false,
  opacity: 1,
  items,
});

/** A point as a document of the library writes it */
const docPoint = (id: string, layerId: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'Point',
  geometry: { type: 'Point', coordinates: [1, 2] },
  layerId,
  properties: {},
  style: {},
  visible: true,
  locked: false,
  ...extra,
});

/** A document of the library with a layer, a group, two points, an image and its file */
function nativeDocument() {
  return {
    version: '4.0.0',
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z',
    layers: [docLayer('bad-l', ['bad-g', 'ok-p', 'bad-img']), docLayer('ok-l', [])],
    layerOrder: ['bad-entry', 'bad-l', 'ok-l'],
    groups: [
      {
        id: 'bad-g',
        name: 'g',
        visible: true,
        locked: false,
        layerId: 'bad-l',
        featureIds: ['bad-p'],
      },
    ],
    features: [
      docPoint('bad-p', 'bad-l', {
        groupId: 'bad-g',
        properties: { ref: 'bad-p', layer: 'bad-l' },
      }),
      docPoint('ok-p', 'bad-l'),
      docPoint('bad-img', 'bad-l', {
        type: 'Image',
        properties: {
          'maplibre-gl-draw:imageFileId': 'bad-file',
          'maplibre-gl-draw:imageWidth': 10,
          'maplibre-gl-draw:imageHeight': 10,
        },
      }),
    ],
    files: { 'bad-file': { id: 'bad-file', mimeType: 'image/png', dataURL: smallPng() } },
  };
}

/** Loads a document of the library written by hand */
const loadNative = (data: unknown) => draw.document.load(data as DrawDocument);

/** The document written out, without the times it was written */
function written(): unknown {
  const { created: _created, modified: _modified, ...rest } = draw.document.toJSON();
  return rest;
}

/** A generator of the IDs `new-1`, `new-2` and so on, after the ones given */
function generator(first: string[] = []) {
  const queue = [...first];
  let n = 0;
  return () => queue.shift() ?? `new-${++n}`;
}

describe('a load of a document of the library', () => {
  beforeEach(() => setup({ generateId: generator() }));

  it('gives what acceptsId does not take a new ID, the references naming it', async () => {
    const result = await loadNative(nativeDocument());
    expect(result?.changedCount).toBe(3);
    expect(documentIds().filter((id) => id.startsWith('bad'))).toEqual([]);

    const layer = draw.layers.list().find((l) => l.name === 'bad-l') as Layer;
    const [group] = draw.groups.list();
    const point = draw.features.list({ type: 'Point' });
    const [image] = draw.features.list({ type: 'Image' });
    const [file] = store.listFiles();
    expect(layer.id).toMatch(/^new-/);
    expect(group).toMatchObject({ id: expect.stringMatching(/^new-/), layerId: layer.id });
    expect(point.map((f) => [f.layerId, f.groupId])).toEqual([
      [layer.id, group.id],
      [layer.id, undefined],
    ]);
    const renamed = point.find((f) => f.groupId !== undefined);
    expect(renamed?.id).toMatch(/^new-/);
    expect(draw.groups.listFeatureIds(group.id, { start: 0, end: 1 })).toEqual([renamed?.id]);
    expect(draw.layers.listItemIds(layer.id, { start: 0, end: 3 })).toEqual([
      group.id,
      'ok-p',
      image.id,
    ]);
    expect(image.id).toMatch(/^new-/);
    expect(file.id).toMatch(/^new-/);
    expect(image.properties['maplibre-gl-draw:imageFileId']).toBe(file.id);
    // The entry of the order that is not a layer, and the values of the properties, as they are
    expect(store.getLayerOrder()).toEqual(['default-layer', 'bad-entry', layer.id, 'ok-l']);
    expect(renamed?.properties).toMatchObject({ ref: 'bad-p', layer: 'bad-l' });
    // The IDs asked: the layers, the group, the features and the file
    expect(asked).toEqual(['bad-l', 'ok-l', 'bad-g', 'bad-p', 'ok-p', 'bad-img', 'bad-file']);
  });

  it('keeps the order of a group, and the layer of a group no layer lists', async () => {
    const data = {
      ...nativeDocument(),
      layers: [docLayer('bad-l', [])],
      layerOrder: ['bad-l'],
      groups: [
        {
          id: 'bad-g',
          name: 'g',
          visible: true,
          locked: false,
          layerId: 'bad-l',
          featureIds: ['bad-q', 'bad-p'],
        },
      ],
      features: ['bad-p', 'bad-q'].map((id) =>
        docPoint(id, 'bad-l', { groupId: 'bad-g', properties: { ref: id } }),
      ),
      files: undefined,
    };
    await loadNative(data);
    const [group] = draw.groups.list();
    const layer = draw.layers.list().find((l) => l.name === 'bad-l') as Layer;
    expect(group.layerId).toBe(layer.id);
    const members = draw.groups.listFeatureIds(group.id, { start: 0, end: 2 });
    expect(members.map((id) => draw.features.get(id)?.properties.ref)).toEqual(['bad-q', 'bad-p']);
  });

  it('gives the same document when what it wrote is written out and loaded again', async () => {
    await loadNative(nativeDocument());
    const first = written();
    await draw.document.load(draw.document.toJSON());
    expect(written()).toEqual(first);
  });

  it('keeps the default-layer, so that a load again adds no layer', async () => {
    setup({ acceptsId: () => false, generateId: generator() });
    expect(draw.layers.list().map((layer) => layer.id)).toEqual(['default-layer']);
    draw.features.create(point());
    for (let i = 0; i < 2; i++) await draw.document.load(draw.document.toJSON());
    expect(draw.layers.list().map((layer) => layer.id)).toEqual(['default-layer']);
    expect(draw.features.list().map((feature) => feature.layerId)).toEqual(['default-layer']);
  });

  it('gives the default-layer of the data a new ID when the document has none', async () => {
    const data = {
      ...nativeDocument(),
      layers: [{ ...docLayer('default-layer', ['bad-g', 'ok-p']), name: 'first' }],
      layerOrder: ['bad-entry', 'default-layer'],
      groups: [{ ...nativeDocument().groups[0], layerId: 'default-layer' }],
      features: [
        docPoint('bad-p', 'default-layer', { groupId: 'bad-g' }),
        docPoint('ok-p', 'default-layer'),
      ],
      files: undefined,
    };
    const asking = (id: string) => {
      asked.push(id);
      return id.startsWith('ok');
    };
    setup({ initDefaultLayer: false, generateId: generator(), acceptsId: asking });
    expect(draw.layers.list()).toEqual([]);
    await loadNative(data);
    expect(asked).toContain('default-layer');
    const [layer] = draw.layers.list();
    expect(layer).toMatchObject({ id: expect.stringMatching(/^new-/), name: 'first' });
    expect(draw.layers.list()).toHaveLength(1);
    expect(store.getLayerOrder()).toEqual(['bad-entry', layer.id]);
    const [group] = draw.groups.list();
    expect(group.layerId).toBe(layer.id);
    expect(draw.features.list().map((f) => [f.layerId, f.groupId])).toEqual([
      [layer.id, group.id],
      [layer.id, undefined],
    ]);
    expect(draw.layers.getActive()?.id).toBe(layer.id);

    // Loaded again, the layer is replaced and none is added
    await draw.document.load(draw.document.toJSON());
    expect(draw.layers.list()).toHaveLength(1);
    expect(draw.features.count()).toBe(2);
  });

  it('puts a later item of the operation in the default-layer under its new ID', async () => {
    const asking = (id: string) => id.startsWith('ok');
    setup({ initDefaultLayer: false, generateId: generator(), acceptsId: asking });
    const data = {
      ...nativeDocument(),
      layers: [docLayer('default-layer', ['ok-p'])],
      layerOrder: ['default-layer'],
      groups: [],
      features: [docPoint('ok-p', 'default-layer')],
      files: undefined,
    };
    const feature = { type: 'Feature', geometry: point().geometry, properties: {} };
    await draw.document.loadMany([
      { source: data as unknown as DrawDocument },
      { source: { type: 'FeatureCollection', features: [feature] } as never },
    ]);
    const [layer] = draw.layers.list();
    expect(layer.id).toMatch(/^new-/);
    expect(draw.layers.getActive()?.id).toBe(layer.id);
    expect(draw.features.list().map((f) => f.layerId)).toEqual([layer.id, layer.id]);
  });

  it('keeps the default-layer of the data that acceptsId takes, when the document has none', async () => {
    setup({ initDefaultLayer: false, generateId: generator() });
    const data = {
      ...nativeDocument(),
      layers: [docLayer('default-layer', ['ok-p'])],
      layerOrder: ['default-layer'],
      groups: [],
      features: [docPoint('ok-p', 'default-layer')],
      files: undefined,
    };
    await loadNative(data);
    expect(draw.layers.list().map((layer) => layer.id)).toEqual(['default-layer']);
    expect(draw.features.get('ok-p')?.layerId).toBe('default-layer');
  });

  it('leaves a reference to the default-layer of the document as it is', async () => {
    const data = {
      ...nativeDocument(),
      layers: [],
      layerOrder: [],
      groups: [],
      features: [docPoint('bad-p', 'default-layer')],
      files: undefined,
    };
    await loadNative(data);
    expect(draw.features.list().map((f) => [f.id, f.layerId])).toEqual([
      ['new-1', 'default-layer'],
    ]);
  });

  it('makes a new ID again when it is one the data keeps or the document has', async () => {
    setup({ generateId: generator(['ok-p', 'kept']) });
    draw.features.create(point('kept'));
    const data = { ...nativeDocument(), layers: [docLayer('bad-l', [])], layerOrder: ['bad-l'] };
    data.groups = [];
    data.features = [docPoint('ok-p', 'bad-l'), docPoint('bad-p', 'bad-l')];
    data.files = {} as never;
    await loadNative(data);
    expect(draw.layers.list().map((layer) => layer.id)).toEqual(['default-layer', 'new-1']);
    expect(draw.features.list().map((f) => f.id)).toEqual(['ok-p', 'new-2']);
  });

  it('refuses with invalidInput, writing nothing, when no new ID is found', async () => {
    let made = 0;
    setup({
      generateId: () => {
        made += 1;
        return 'ok-p';
      },
    });
    const before = written();
    await expect(loadNative(nativeDocument())).rejects.toMatchObject({
      name: 'DrawError',
      code: 'invalidInput',
    });
    expect(written()).toEqual(before);
    // 1,000 tries, as a GeoJSON load makes
    expect(made).toBe(1000);
  });

  it('reads the stacking order of the document once, however many IDs it renames', async () => {
    setup({ acceptsId: () => false, generateId: generator() });
    const read = vi.spyOn(store, 'getLayerOrder');
    const data = {
      ...nativeDocument(),
      layers: [docLayer('l', [])],
      layerOrder: ['l'],
      groups: [],
      features: Array.from({ length: 50 }, (_, i) => docPoint(`p${i}`, 'l')),
      files: undefined,
    };
    await loadNative(data);
    expect(draw.features.count()).toBe(50);
    // Far fewer reads than the 51 IDs renamed
    expect(read.mock.calls.length).toBeLessThan(10);
  });

  it('wraps what acceptsId throws in invalidState, writing nothing', async () => {
    const thrown = new Error('no');
    setup({
      acceptsId: (id) => {
        if (id === 'bad-p') throw thrown;
        return true;
      },
    });
    const before = written();
    const error = await loadNative(nativeDocument()).catch((e) => e);
    expect(error).toMatchObject({ name: 'DrawError', code: 'invalidState' });
    expect(error.details.cause).toBe(thrown);
    expect(written()).toEqual(before);
    expect(changes).toEqual([]);
  });

  it('takes no value other than true', async () => {
    setup({ acceptsId: (() => 1) as never, generateId: generator() });
    await loadNative(nativeDocument());
    expect(draw.features.list().every((feature) => feature.id.startsWith('new-'))).toBe(true);
  });
});

describe('a load of GeoJSON', () => {
  const geojson = {
    type: 'FeatureCollection' as const,
    features: ['bad-a', 'ok-b', 'bad-c'].map((id) => ({
      type: 'Feature' as const,
      id,
      properties: { ref: id },
      geometry: point().geometry,
    })),
  };

  it('gives a feature whose ID acceptsId does not take a new ID', async () => {
    setup({ generateId: generator() });
    const result = await draw.document.load(geojson);
    expect(result?.featureIds.toArray()).toEqual(['new-1', 'ok-b', 'new-2']);
    expect(draw.features.get('new-1')?.properties.ref).toBe('bad-a');
    expect(asked).toEqual(['bad-a', 'ok-b', 'bad-c']);
  });

  it('wraps what acceptsId throws in invalidState, writing nothing', async () => {
    const thrown = new Error('no');
    setup({
      acceptsId: () => {
        throw thrown;
      },
    });
    const error = await draw.document.load(geojson).catch((e) => e);
    expect(error).toMatchObject({ name: 'DrawError', code: 'invalidState' });
    expect(error.details.cause).toBe(thrown);
    expect(draw.features.count()).toBe(0);
    expect(changes).toEqual([]);
  });
});
