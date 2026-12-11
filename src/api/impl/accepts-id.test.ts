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
import type { FeatureValues } from '../model.js';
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
