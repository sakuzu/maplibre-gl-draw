// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * An embedded image larger than the texture limit, read by `parseNative` and `parseGeoJSON` where
 * there is no document (a Worker): it is scaled down and kept. The decoding and the canvas are
 * stubbed.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dataUrlOf, pngHeader, StubFileReader } from '../../../test-support/images.js';
import type { DrawDocument } from '../../model.js';
import { parseGeoJSON, parseNative } from '../../model.js';

const ENCODED = `data:image/webp;base64,${btoa('scaled down')}`;

/** What was given to the decoding, as data URLs */
let decoded: string[] = [];

beforeEach(() => {
  decoded = [];
  vi.stubGlobal('FileReader', StubFileReader);
  vi.stubGlobal('createImageBitmap', async (image: Blob) => {
    decoded.push(await dataUrlOf(image));
    return { width: 8192, height: 4096, close: () => {} };
  });
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext = () => ({ drawImage: () => {} });
      convertToBlob = async ({ type }: { type: string }) => new Blob(['scaled down'], { type });
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('is kept by parseNative and parseGeoJSON', async () => {
  expect(typeof document).toBe('undefined');
  const large = await dataUrlOf(new Blob([pngHeader(8192, 4096)], { type: 'image/png' }));
  const native = {
    version: '2.0.0',
    layers: [{ id: 'l', name: 'l', visible: true, locked: false, opacity: 1, items: ['img'] }],
    layerOrder: ['l'],
    groups: [],
    features: [
      {
        id: 'img',
        type: 'Image',
        geometry: { type: 'Point', coordinates: [0, 0] },
        layerId: 'l',
        properties: { 'maplibre-gl-draw:imageFileId': 'f' },
        style: {},
        visible: true,
        locked: false,
      },
    ],
    files: { f: { id: 'f', mimeType: 'image/png', dataURL: large } },
  } as unknown as DrawDocument;
  const geojson: GeoJSON.Feature = {
    type: 'Feature',
    properties: {
      'maplibre-gl-draw:featureType': 'Image',
      'maplibre-gl-draw:imageData': large,
      'maplibre-gl-draw:imageMimeType': 'image/png',
    },
    geometry: { type: 'Point', coordinates: [0, 0] },
  };
  for (const parsed of [await parseNative(native), await parseGeoJSON(geojson)]) {
    expect(parsed.skipped).toEqual([]);
    expect(parsed.features).toHaveLength(1);
    expect(parsed.files).toEqual([
      { id: expect.any(String), mimeType: 'image/webp', dataURL: ENCODED },
    ]);
  }
  expect(decoded).toEqual([large, large]);
});
