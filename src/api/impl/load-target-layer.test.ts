// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of the layer the features of a load go into
 *
 * - The layer given to the load, the active layer, or the layer the features name: one of the
 *   document, or one an earlier item of the same `loadMany` brings
 * - A load with no feature, and features without a geometry
 * - The layer read when the head is written, not when the load is called
 * - The layer that stands for an active layer that is gone: the one at the back before the load is
 *   written, or after the first item that leaves a layer, made active, as when the items are
 *   loaded one by one; a layer a later item creates does not take its place
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DrawDocument } from '../model.js';
import { createDraw } from './create-draw.js';

// The image of a file is decoded by the browser; here it comes back as a small PNG
vi.mock('../../shared/utils/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/utils/image.js')>()),
  normalizeImageBlob: vi.fn(async () => ({
    blob: new Blob([], { type: 'image/png' }),
    width: 10,
    height: 10,
  })),
  blobToDataUrl: vi.fn(async () => 'data:image/png;base64,iVBORw0KGgo='),
}));

const DEFAULT = 'default-layer';

let store: Store;
let draw: Draw;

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

/**
 * An instance with a default-layer, active, and a layer `other` holding the feature `kept`
 */
beforeEach(() => {
  store = createStore();
  draw = createDraw(createMapStub().map, { store, initDefaultLayer: false });
  store.createLayer(storeLayer(DEFAULT));
  store.createLayer(storeLayer('other'));
  draw.features.create({
    id: 'kept',
    type: 'Point',
    geometry: { type: 'Point', coordinates: [1, 2] },
    layerId: 'other',
  });
  draw.layers.setActive(DEFAULT);
});

afterEach(() => {
  draw.destroy();
});

/** A GeoJSON of `count` points, each naming the layer given when there is one */
function geojson(count = 1, layer?: string) {
  return {
    type: 'FeatureCollection' as const,
    features: Array.from({ length: count }, (_, i) => ({
      type: 'Feature' as const,
      properties: layer === undefined ? {} : { 'maplibre-gl-draw:layerId': layer },
      geometry: { type: 'Point' as const, coordinates: [i % 180, 0] },
    })),
  };
}

/** A layer as a document of the library writes it */
const docLayer = (id: string, items: string[] = []) => ({
  id,
  name: id,
  visible: true,
  locked: false,
  opacity: 1,
  items,
});

/** A document of the library with the layer `z` and its point `p`, and no default-layer */
const nativeDocument = {
  version: '4.0.0',
  created: '2026-01-01T00:00:00.000Z',
  modified: '2026-01-01T00:00:00.000Z',
  layers: [docLayer('z', ['p'])],
  layerOrder: ['z'],
  groups: [],
  features: [
    {
      id: 'p',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 2] },
      layerId: 'z',
      properties: {},
      style: {},
      visible: true,
      locked: false,
    },
  ],
} as unknown as DrawDocument;

const image = () => new File([new Uint8Array([1])], 'photo.png', { type: 'image/png' });

describe('a load into a layer', () => {
  it('puts a GeoJSON and an image into the layer given, not the active one', async () => {
    const results = await draw.document.loadMany([
      { source: geojson(2), options: { layerId: 'other' } },
      { source: image(), options: { coordinate: [0, 0], layerId: 'other' } },
    ]);
    expect(results?.map((r) => r.changedCount)).toEqual([2, 1]);
    expect(draw.features.list().every((f) => f.layerId === 'other')).toBe(true);
  });

  it('takes a GeoJSON with no feature', async () => {
    const result = await draw.document.load(geojson(0), { layerId: DEFAULT });
    expect(result?.changedCount).toBe(0);
  });
});

describe('a loadMany', () => {
  it('takes a GeoJSON naming a layer an earlier document of the library brings', async () => {
    const results = await draw.document.loadMany([
      { source: nativeDocument },
      { source: geojson(1, 'z') },
    ]);
    expect(results?.[1]?.changedCount).toBe(1);
    expect(draw.features.list().map((f) => f.layerId)).toEqual(['z', 'z']);
    expect(draw.layers.has(DEFAULT)).toBe(true);
  });
});

/** A GeoJSON of features without a geometry, each naming the layer given when there is one */
function unlocated(count: number, layer?: string) {
  return {
    type: 'FeatureCollection' as const,
    features: Array.from({ length: count }, () => ({
      type: 'Feature' as const,
      properties: layer === undefined ? {} : { 'maplibre-gl-draw:layerId': layer },
      geometry: null,
    })),
  };
}

/** The document of the library with its point `p` naming the default-layer it does not have */
const onDefault = (geometry: unknown = { type: 'Point', coordinates: [1, 2] }) =>
  ({
    ...nativeDocument,
    layers: [docLayer('z')],
    features: [{ ...nativeDocument.features[0], layerId: DEFAULT, geometry }],
  }) as unknown as DrawDocument;

describe('features without positions', () => {
  it('takes a GeoJSON of features without a geometry into the layer given', async () => {
    const result = await draw.document.load(unlocated(2), { layerId: DEFAULT });
    expect(result?.changedCount).toBe(2);
    const layers = draw.features.list().map((f) => f.layerId);
    expect(layers.sort()).toEqual([DEFAULT, DEFAULT, 'other']);
  });

  it('takes a GeoJSON whose features without a geometry name one layer, and the others another', async () => {
    const data = unlocated(2, DEFAULT);
    data.features.push(...(geojson(2, 'other').features as never[]));
    const result = await draw.document.load(data);
    expect(result?.changedCount).toBe(4);
    const counts = draw.features.list().map((f) => f.layerId);
    expect(counts.filter((id) => id === DEFAULT)).toHaveLength(2);
    expect(counts.filter((id) => id === 'other')).toHaveLength(3);
  });

  it('takes a document of the library whose feature without a geometry names the kept default-layer', async () => {
    const result = await draw.document.load(onDefault(null));
    expect(result?.changedCount).toBe(1);
    expect(draw.features.get('p')?.layerId).toBe(DEFAULT);
  });
});

describe('the layer decided when the head is written', () => {
  it('is the active layer then, not when the load was called', async () => {
    const load = draw.document.load(geojson());
    draw.layers.setActive('other');
    expect((await load)?.changedCount).toBe(1);
    expect(draw.features.list().map((f) => f.layerId)).toEqual(['other', 'other']);
  });

  it('takes the features of a document of the library its feature replaced by a later replacement', async () => {
    draw.layers.setActive('other');
    const results = await draw.document.loadMany([
      { source: onDefault() },
      { source: geojson(1, 'z'), options: { mode: 'replace' } },
    ]);
    expect(results?.[1]?.changedCount).toBe(1);
    expect(draw.features.list().map((f) => f.layerId)).toEqual(['z']);
  });
});

/** An instance on its own Store with the layers given and no default-layer, the first active */
function instance(layerIds: string[]): Draw {
  const own = createStore();
  const made = createDraw(createMapStub().map, { store: own, initDefaultLayer: false });
  for (const id of layerIds) own.createLayer(storeLayer(id));
  if (layerIds.length > 0) made.layers.setActive(layerIds[0]);
  return made;
}

/** The layers of the features, and the active layer */
function outcome(of: Draw) {
  return {
    features: of.features.list().map((f) => f.layerId),
    groups: of.groups.list().map((g) => g.layerId),
    active: of.layers.getActive()?.id,
  };
}

/**
 * The outcome of the items loaded by one `loadMany`, and the outcome of the same items loaded one
 * after another, each on a new instance with the layers given
 */
async function bothWays(layerIds: string[], items: { source: unknown; options?: object }[]) {
  const many = instance(layerIds);
  const alone = instance(layerIds);
  try {
    await many.document.loadMany(items as Parameters<Draw['document']['loadMany']>[0]);
    for (const { source, options } of items) {
      await alone.document.load(source as DrawDocument, options);
    }
    return { many: outcome(many), alone: outcome(alone) };
  } finally {
    many.destroy();
    alone.destroy();
  }
}

/**
 * A document of the library with the layers a, b and c, b at the back: neither the first nor the
 * last one created
 */
const reordered = {
  ...nativeDocument,
  layers: [docLayer('a'), docLayer('b'), docLayer('c')],
  layerOrder: ['b', 'c', 'a'],
  features: [],
} as unknown as DrawDocument;

describe('the layer that stands for an active layer a load removed', () => {
  it('is the one at the back of the replacement, made active, as when the items load one by one', async () => {
    const { many, alone } = await bothWays(['x'], [{ source: reordered }, { source: geojson() }]);
    expect(many).toEqual({ features: ['b'], groups: [], active: 'b' });
    expect(many).toEqual(alone);
  });

  it('takes the group of the group option, as when the items load one by one', async () => {
    const { many, alone } = await bothWays(
      ['x'],
      [{ source: reordered }, { source: geojson(), options: { group: { id: 'g', name: 'g' } } }],
    );
    expect(many).toEqual({ features: ['b'], groups: ['b'], active: 'b' });
    expect(many).toEqual(alone);
  });

  it('is the default-layer the replacement keeps, at the back, when the document does not list it', async () => {
    const { many, alone } = await bothWays(
      ['x', DEFAULT],
      [{ source: reordered }, { source: geojson() }],
    );
    expect(many).toEqual({ features: [DEFAULT], groups: [], active: DEFAULT });
    expect(many).toEqual(alone);
  });

  it('is the layer behind the default-layer when the document lists it in front', async () => {
    const listed = { ...reordered, layerOrder: ['b', DEFAULT, 'c', 'a'] } as DrawDocument;
    const { many, alone } = await bothWays(
      ['x', DEFAULT],
      [{ source: listed }, { source: geojson() }],
    );
    expect(many).toEqual({ features: ['b'], groups: [], active: 'b' });
    expect(many).toEqual(alone);
  });

  it('is not a layer a later item creates at the back of the replacement', async () => {
    const { many, alone } = await bothWays(
      ['x'],
      [
        { source: reordered },
        { source: geojson(), options: { layer: { id: 'n', name: 'n', index: 0 } } },
        { source: geojson() },
      ],
    );
    expect(many).toEqual({ features: ['n', 'b'], groups: [], active: 'b' });
    expect(many.active).toEqual(alone.active);
    expect(many.features).toEqual(alone.features);
  });

  it('is the layer there before the load, not the one it creates at the back', async () => {
    const made = instance(['x', 'y', 'z']);
    try {
      made.layers.reorder(['z', 'x', 'y']);
      await made.layers.delete('x');
      await made.document.load(geojson(), { layer: { id: 'n', name: 'n', index: 0 } });
      expect(made.layers.list().map((layer) => layer.id)).toEqual(['n', 'z', 'y']);
      expect(made.layers.getActive()?.id).toBe('z');
    } finally {
      made.destroy();
    }
  });

  it('is the first layer an item creates in a document with none, as when the items load one by one', async () => {
    const { many, alone } = await bothWays(
      [],
      [
        { source: geojson(), options: { layer: { id: 'p1', name: 'p1' } } },
        { source: geojson(), options: { layer: { id: 'p2', name: 'p2', index: 0 } } },
        { source: geojson() },
      ],
    );
    expect(many).toEqual({ features: ['p2', 'p1', 'p1'], groups: [], active: 'p1' });
    expect(many).toEqual(alone);
  });

  it('is the first layer an item creates when that item is an image, too', async () => {
    const { many, alone } = await bothWays(
      [],
      [
        { source: image(), options: { coordinate: [0, 0], layer: { id: 'p1', name: 'p1' } } },
        { source: geojson(), options: { layer: { id: 'p2', name: 'p2', index: 0 } } },
        { source: geojson() },
      ],
    );
    expect(many).toEqual({ features: ['p2', 'p1', 'p1'], groups: [], active: 'p1' });
    expect(many).toEqual(alone);
  });
});

describe('the layer that stands for an active layer, with a Store listing its layers backwards', () => {
  it('is made active, so that the features and the active layer are in one layer', async () => {
    const own = createStore();
    const backwards = new Proxy(own, {
      get(target, key) {
        if (key === 'listLayers') return () => [...target.listLayers()].reverse();
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const made = createDraw(createMapStub().map, { store: backwards, initDefaultLayer: false });
    try {
      own.createLayer(storeLayer('x'));
      made.layers.setActive('x');
      await made.document.loadMany([{ source: reordered }, { source: geojson() }]);
      expect(made.features.list().map((f) => f.layerId)).toEqual(['b']);
      expect(made.layers.getActive()?.id).toBe('b');
    } finally {
      made.destroy();
    }
  });
});
