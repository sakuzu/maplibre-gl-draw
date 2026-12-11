// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of a load of GeoJSON or of an image into a layer whose positions have three values: the
 * features read have two, so the load is refused with `invalidInput` in its check, before
 * anything is written and before anything is told
 *
 * - The layer given to the load, the active layer, and the layer the features name
 * - In `loadMany`: a layer an earlier document of the library keeps, a layer an earlier GeoJSON
 *   replacement writes again with its values, and an earlier item that would have been written
 * - What is still taken: a layer of two values next to a layer of three, a load with no feature,
 *   and a layer an earlier document of the library brings
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store } from '../../store/built-in/types.js';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import type { DocumentChange } from '../events.js';
import type { DrawDocument } from '../model.js';
import { createDraw } from './create-draw.js';

// The image of a file is decoded by the browser; here it comes back as a small PNG
vi.mock('../../shared/utils/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/utils/image.js')>()),
  processImageFile: vi.fn(async () => ({
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    width: 10,
    height: 10,
    mimeType: 'image/png',
  })),
}));

const DEFAULT = 'default-layer';

let store: Store;
let draw: Draw;
/** The changes of the document told since the document was set up */
let changes: DocumentChange[];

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
 * An instance whose default-layer has positions of three values, with a layer `other` of two
 * values holding the feature `kept`, the default-layer active
 */
beforeEach(() => {
  store = createStore();
  draw = createDraw(createMapStub().map, { store, initDefaultLayer: false });
  store.createLayer(storeLayer(DEFAULT), { valuesPerPosition: 3 });
  store.createLayer(storeLayer('other'));
  draw.features.create({
    id: 'kept',
    type: 'Point',
    geometry: { type: 'Point', coordinates: [1, 2] },
    layerId: 'other',
  });
  draw.layers.setActive(DEFAULT);
  changes = [];
  draw.document.subscribe((change) => changes.push(change));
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

/** A document of the library with the layer `z` and its point `p`, and no default-layer */
const nativeDocument = {
  version: '4.0.0',
  created: '2026-01-01T00:00:00.000Z',
  modified: '2026-01-01T00:00:00.000Z',
  layers: [{ id: 'z', name: 'z', visible: true, locked: false, opacity: 1, items: ['p'] }],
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

/** The document written out, without the times it was written */
function written(): unknown {
  const { created: _created, modified: _modified, ...rest } = draw.document.toJSON();
  return rest;
}

/** Expects the load to be refused with `invalidInput`, nothing written and nothing told */
async function expectRefused(load: Promise<unknown>, layerId = DEFAULT): Promise<void> {
  const before = written();
  await expect(load).rejects.toMatchObject({
    name: 'DrawError',
    code: 'invalidInput',
    details: { layerId },
  });
  expect(written()).toEqual(before);
  expect(changes).toEqual([]);
}

describe('a load into a layer of three values', () => {
  it('refuses a GeoJSON given the layer', async () => {
    await expectRefused(draw.document.load(geojson(), { layerId: DEFAULT }));
  });

  it('refuses a GeoJSON that goes into the active layer', async () => {
    await expectRefused(draw.document.load(geojson()));
  });

  it('refuses a GeoJSON whose features name the layer', async () => {
    draw.layers.setActive('other');
    await expectRefused(draw.document.load(geojson(1, DEFAULT)));
  });

  it('refuses a GeoJSON whose features name a layer that is not there, the active one wide', async () => {
    await expectRefused(draw.document.load(geojson(1, 'missing')));
  });

  it('refuses an image given the layer', async () => {
    draw.layers.setActive('other');
    await expectRefused(draw.document.load(image(), { coordinate: [0, 0], layerId: DEFAULT }));
  });

  it('refuses an image that goes into the active layer', async () => {
    await expectRefused(draw.document.load(image(), { coordinate: [0, 0] }));
  });

  it('takes a GeoJSON and an image into a layer of two values next to it', async () => {
    const results = await draw.document.loadMany([
      { source: geojson(2), options: { layerId: 'other' } },
      { source: image(), options: { coordinate: [0, 0], layerId: 'other' } },
    ]);
    expect(results?.map((r) => r.changedCount)).toEqual([2, 1]);
    expect(draw.features.list().every((f) => f.layerId === 'other')).toBe(true);
  });

  it('takes a GeoJSON with no feature into it', async () => {
    const result = await draw.document.load(geojson(0), { layerId: DEFAULT });
    expect(result?.changedCount).toBe(0);
  });
});

describe('a loadMany with a layer of three values', () => {
  it('refuses a GeoJSON into the default-layer an earlier document of the library keeps', async () => {
    await expectRefused(
      draw.document.loadMany([
        { source: nativeDocument },
        { source: geojson(), options: { layerId: DEFAULT } },
      ]),
    );
  });

  it('refuses a GeoJSON into the kept default-layer the active layer stands for', async () => {
    draw.layers.setActive('other');
    await expectRefused(
      draw.document.loadMany([{ source: nativeDocument }, { source: geojson() }]),
    );
  });

  it('refuses an item into the layer an earlier GeoJSON replacement writes again', async () => {
    await expectRefused(
      draw.document.loadMany([
        { source: geojson(), options: { layerId: 'other', mode: 'replace' } },
        { source: image(), options: { coordinate: [0, 0], layerId: DEFAULT } },
      ]),
    );
  });

  it('refuses the whole operation before the features of an earlier item are written', async () => {
    await expectRefused(
      draw.document.loadMany([
        { source: geojson(300), options: { layerId: 'other' } },
        { source: geojson(), options: { layerId: DEFAULT } },
      ]),
    );
  });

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
