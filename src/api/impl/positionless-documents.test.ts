// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The documents of features without a geometry, on an instance:
 *
 * - The document of the library is written as version 4.1.0, whatever its features: a reader of
 *   3.x refuses a feature of the geometry `null` with the whole document, and refuses 4.0.0 by its
 *   version instead. Data of 3.x is still read, and written again as 4.1.0, a newer minor version
 *   than 3.0.0 with the warning of a newer minor version, as data of 2.x newer than 2.0.0 is; data
 *   of 1.x and 5.x is not, and the error names the versions read
 * - An Image without a geometry takes its embedded image when GeoJSON is read, so that its picture
 *   makes the round trip
 * - A featureType marker that names a GeoJSON geometry type in any letter case gives a feature
 *   without a geometry that type; GeometryCollection, which no feature is, gives a Point
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawDocument } from '../../index.js';
import { createCountedInstance } from '../../test-utils.js';
import { NATIVE_VERSION } from './import-export/constants.js';
import { upgradeNativeData } from './import-export/native-upgrade.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

/** The marker of the type of a GeoJSON feature */
const FEATURE_TYPE = 'maplibre-gl-draw:featureType';

/** The file of an Image, in its values */
const IMAGE_FILE = 'maplibre-gl-draw:imageFileId';

/** The Point a feature without a geometry is read with */
const STAND_IN = { type: 'Point', coordinates: [] };

/** A fresh instance */
function freshInstance(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** A 10 by 10 PNG header, enough for the embedded image check (it is not scaled down) */
function smallPng(): string {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(10, 16);
  bytes.writeUInt32BE(10, 20);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

/** A document of a version with the layer a and the point p, and the features given */
function documentOf(version: string, features: DrawDocument['features'] = []): DrawDocument {
  return {
    version,
    layerOrder: ['a'],
    layers: [
      {
        id: 'a',
        name: 'a',
        visible: true,
        locked: false,
        opacity: 1,
        items: ['p', ...features.map((feature) => feature.id)],
        styleRule: undefined,
        metadata: undefined,
      },
    ],
    features: [
      {
        id: 'p',
        type: 'Point',
        geometry: { type: 'Point', coordinates: [1, 2] },
        layerId: 'a',
        groupId: undefined,
        properties: { name: 'P' },
        style: {},
        visible: true,
        locked: false,
      },
      ...features,
    ],
  };
}

/** The feature of the main entry of an ID, which must be there */
function featureOf(instance: Instance, id: string) {
  const feature = instance.draw.features.get(id);
  if (!feature) throw new Error(`no feature ${id}`);
  return feature;
}

describe('the version of the document of the library', () => {
  it('is 4.1.0, with and without a feature without a geometry', async () => {
    const instance = freshInstance();
    await instance.draw.document.load(documentOf('4.0.0'));
    expect(NATIVE_VERSION).toBe('4.1.0');
    expect(instance.draw.document.toJSON().version).toBe('4.1.0');
    await instance.draw.document.load(
      documentOf('4.0.0', [
        {
          id: 'n',
          type: 'Point',
          geometry: null,
          layerId: 'a',
          groupId: undefined,
          properties: {},
          style: {},
          visible: true,
          locked: false,
        },
      ]),
    );
    const written = instance.draw.document.toJSON();
    expect(written.version).toBe('4.1.0');
    expect(written.features.find((feature) => feature.id === 'n')?.geometry).toBeNull();
  });

  it('reads data of 3.0.0 as it is, and writes it again as 4.1.0', async () => {
    const instance = freshInstance();
    const data = documentOf('3.0.0');
    expect(upgradeNativeData(data)).toEqual({ ...data, version: '4.1.0' });
    const result = await instance.draw.document.load(data);
    expect(result?.format).toBe('native');
    expect(featureOf(instance, 'p')).toMatchObject({
      geometry: { type: 'Point', coordinates: [1, 2] },
      properties: { name: 'P' },
    });
    const written = instance.draw.document.toJSON();
    expect(written.version).toBe('4.1.0');
    expect(written.features).toEqual(data.features);
  });

  it('reads data of a newer minor version of 4, and refuses data of 5.0.0', async () => {
    const instance = freshInstance();
    await expect(instance.draw.document.load(documentOf('5.0.0'))).rejects.toThrow(
      'version 5.0.0 is not supported (this library reads 2.x to 4.x)',
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await instance.draw.document.load(documentOf('4.0.0'));
    expect(warn).not.toHaveBeenCalled();
    await instance.draw.document.load(documentOf('4.2.0'));
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(featureOf(instance, 'p').properties.name).toBe('P');
  });

  it('reads data of a newer minor version of 3 with the warning of a newer minor version', async () => {
    const instance = freshInstance();
    await expect(instance.draw.document.load(documentOf('1.0.0'))).rejects.toThrow(
      'version 1.0.0 is not supported (this library reads 2.x to 4.x)',
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await instance.draw.document.load(documentOf('3.0.0'));
    expect(warn).not.toHaveBeenCalled();
    // A field the newer minor version adds is kept, and not read
    const newer = { ...documentOf('3.1.0'), added: 'kept' };
    await instance.draw.document.load(newer);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      'Native data version 3.1.0 is newer than 3.0.0; the fields it adds are kept but not interpreted',
    );
    expect(upgradeNativeData(newer)).toMatchObject({
      version: '4.1.0',
      added: 'kept',
    });
    warn.mockRestore();
    expect(featureOf(instance, 'p').properties.name).toBe('P');
    expect(instance.draw.document.toJSON().version).toBe('4.1.0');
  });

  it('reads data of a newer minor version of 2 with the warning of a newer minor version, once', async () => {
    const instance = freshInstance();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await instance.draw.document.load(documentOf('2.0.0'));
    expect(warn).not.toHaveBeenCalled();
    await instance.draw.document.load(documentOf('2.1.0'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      'Native data version 2.1.0 is newer than 2.0.0; the fields it adds are kept but not interpreted',
    );
    warn.mockRestore();
    expect(featureOf(instance, 'p').properties.name).toBe('P');
    expect(instance.draw.document.toJSON().version).toBe('4.1.0');
  });
});

describe('an Image without a geometry through GeoJSON', () => {
  it('takes its embedded image, so that its picture makes the round trip', async () => {
    const instance = freshInstance();
    const png = smallPng();
    await instance.draw.document.load({
      ...documentOf('4.0.0', [
        {
          id: 'i',
          type: 'Image',
          geometry: null,
          layerId: 'a',
          groupId: undefined,
          properties: { [IMAGE_FILE]: 'f1', name: 'I' },
          style: {},
          visible: true,
          locked: false,
        },
      ]),
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: png } },
    });
    const collection = instance.draw.document.toGeoJSON();
    const written = collection.features.find((feature) => feature.id === 'i');
    expect(written?.geometry).toBeNull();
    expect(written?.properties?.['maplibre-gl-draw:imageData']).toBe(png);

    const other = freshInstance();
    other.draw.layers.create({ id: 'b', name: 'b' });
    const result = await other.draw.document.load(collection, { layerId: 'b' });
    expect(result?.skipped ?? []).toEqual([]);
    const image = other.draw.features
      .list({ type: 'Image' })
      .find((feature) => feature.properties.name === 'I');
    expect(image?.geometry).toEqual(STAND_IN);
    const fileId = image?.properties[IMAGE_FILE];
    expect(typeof fileId).toBe('string');
    expect(other.draw.getStore().getFile(fileId as string)?.dataURL).toBe(png);
  });
});

describe('the marker of a GeoJSON feature without a geometry', () => {
  it('gives the GeoJSON geometry type named in any letter case, and a Point for none', async () => {
    const instance = freshInstance();
    instance.draw.layers.create({ id: 'b', name: 'b' });
    const markers: [unknown, string][] = [
      ['polygon', 'Polygon'],
      ['MULTILINESTRING', 'MultiLineString'],
      ['MultiPolygon', 'MultiPolygon'],
      ['lineString', 'LineString'],
      ['geometrycollection', 'Point'],
      ['Circle', 'Circle'],
      ['MyShape', 'MyShape'],
      [42, 'Point'],
      ['', 'Point'],
    ];
    const result = await instance.draw.document.load(
      {
        type: 'FeatureCollection',
        features: markers.map(([marker], i) => ({
          type: 'Feature',
          geometry: null,
          properties: { [FEATURE_TYPE]: marker, name: `m${i}` },
        })),
      },
      { layerId: 'b' },
    );
    expect(result?.skipped ?? []).toEqual([]);
    const typeByName = new Map(
      (result?.featureIds.toArray() ?? []).map((id) => {
        const feature = featureOf(instance, id);
        return [feature.properties.name, feature.type];
      }),
    );
    expect(markers.map((_, i) => typeByName.get(`m${i}`))).toEqual(markers.map(([, t]) => t));
  });
});
