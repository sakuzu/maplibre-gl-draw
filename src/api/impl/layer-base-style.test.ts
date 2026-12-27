// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The base style of a layer (`Layer.baseStyle`), on an instance:
 *
 * - `layers.create` and `layers.update` refuse what is not valid, replace it whole and remove it
 *   with `undefined`, and the key is not there for a layer without one; the Store reads `null` as
 *   none
 * - The look of a feature is its own style over the color of the rule over the base style over the
 *   default, key by key, for the types of the library but the Image: `features.getAppliedStyle`
 *   and `features.summarize` tell it, and the keys a feature has of its own stay its own
 * - A point is hit on the marker the base style gives it, from when it is written
 * - A stroke drawn freehand has the width of its layer when that has one, and 3 of its own when
 *   not
 * - The native format holds it, a value that is not an object refuses the document, and what of it
 *   is not valid is left out, as `sanitizeBaseStyle` does
 */

import type { Geometry } from 'geojson';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type DocumentLayer,
  type DrawDocument,
  DrawError,
  type FeatureStyle,
  type FeatureType,
  type LayerBaseStyle,
  parseNative,
  resolveLayerStyle,
} from '../../index.js';
import { sanitizeBaseStyle } from '../../store/index.js';
import { createCountedInstance, createSyntheticDrag } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

let instance: Instance;
let draw: Instance['draw'];

beforeEach(() => {
  instance = createCountedInstance({ initDefaultLayer: false });
  draw = instance.draw;
});

afterEach(() => {
  draw.destroy();
});

/** The code of the error a call throws */
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof DrawError) return error.code;
    throw error;
  }
  return undefined;
}

const LINE = [
  [0, 0],
  [1, 1],
];
const RING = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 0],
];

/** A geometry of each type of the library but the Image */
const GEOMETRIES: Readonly<Record<string, Geometry>> = {
  Point: { type: 'Point', coordinates: [0, 0] },
  MultiPoint: { type: 'MultiPoint', coordinates: LINE },
  LineString: { type: 'LineString', coordinates: LINE },
  MultiLineString: { type: 'MultiLineString', coordinates: [LINE] },
  Freehand: { type: 'LineString', coordinates: LINE },
  Polygon: { type: 'Polygon', coordinates: [RING] },
  MultiPolygon: { type: 'MultiPolygon', coordinates: [[RING]] },
  Circle: { type: 'Point', coordinates: [0, 0] },
};

/** The properties the types that need some are created with */
const PROPERTIES: Readonly<Record<string, Record<string, unknown>>> = {
  Circle: { 'maplibre-gl-draw:radiusMeters': 100 },
  Image: { 'maplibre-gl-draw:imageWidth': 10, 'maplibre-gl-draw:imageHeight': 10 },
};

/** Creates a feature of a type in a layer */
function add(id: string, type: FeatureType, layerId: string, style?: FeatureStyle): void {
  const geometry = GEOMETRIES[type] ?? GEOMETRIES.Point;
  const properties = PROPERTIES[type] ?? {};
  draw.features.create({ id, type, layerId, geometry, properties, ...(style && { style }) });
}

const BASE: LayerBaseStyle = {
  point: { pointRadius: 9, pointColor: '#101010' },
  stroke: { strokeWidth: 7, strokeColor: '#202020' },
  fill: { fillOpacity: 0.25, fillColor: '#303030', strokeColor: '#ffffff' },
};

describe('writing the base style of a layer', () => {
  it('keeps the one given, and has no key without one', () => {
    expect(draw.layers.create({ id: 'a', baseStyle: BASE })?.baseStyle).toEqual(BASE);
    expect('baseStyle' in (draw.layers.create({ id: 'b' }) as object)).toBe(false);
    expect('baseStyle' in (draw.layers.create({ id: 'c', baseStyle: undefined }) as object)).toBe(
      false,
    );
  });

  it('replaces it whole, leaves it when the patch does not name it, and removes it', () => {
    draw.layers.create({ id: 'a', baseStyle: BASE });
    const updates: unknown[] = [];
    draw.on('layer.updated', ({ layer }) => updates.push(layer.baseStyle));
    draw.layers.update('a', { name: 'A' });
    expect(draw.layers.get('a')?.baseStyle).toEqual(BASE);
    const next: LayerBaseStyle = { fill: { strokeWidth: 0 } };
    draw.layers.update('a', { baseStyle: next });
    expect(draw.layers.get('a')?.baseStyle).toEqual(next);
    draw.layers.update('a', { baseStyle: undefined });
    expect('baseStyle' in (draw.layers.get('a') as object)).toBe(false);
    expect(updates).toEqual([BASE, next, undefined]);
  });

  it.each([
    ['not an object', 'red'],
    ['null', null],
    ['a part no style rule colors', { image: { imageOpacity: 1 } }],
    ['a part that is not an object', { fill: 1 }],
    ['a color that is none', { fill: { fillColor: 'no color' } }],
    ['an opacity out of range', { stroke: { strokeOpacity: 2 } }],
  ])('refuses %s, for a new layer and in a patch', (_name, value) => {
    draw.layers.create({ id: 'a', baseStyle: BASE });
    const baseStyle = value as LayerBaseStyle;
    expect(codeOf(() => draw.layers.create({ id: 'b', baseStyle }))).toBe('invalidInput');
    expect(codeOf(() => draw.layers.update('a', { baseStyle }))).toBe('invalidInput');
    expect(draw.layers.get('a')?.baseStyle).toEqual(BASE);
  });

  it('reads null given to the Store as none', () => {
    draw.layers.create({ id: 'a', baseStyle: BASE });
    instance.store.updateLayer('a', { baseStyle: null } as never);
    expect('baseStyle' in (draw.layers.get('a') as object)).toBe(false);
  });
});

describe('the look of a feature over the base style of its layer', () => {
  it.each([
    ['Point', { pointRadius: 9, pointColor: '#101010' }],
    ['MultiPoint', { pointRadius: 9, pointColor: '#101010' }],
    ['LineString', { strokeWidth: 7, strokeColor: '#202020' }],
    ['MultiLineString', { strokeWidth: 7, strokeColor: '#202020' }],
    ['Freehand', { strokeWidth: 7, strokeColor: '#202020' }],
    ['Polygon', { fillOpacity: 0.25, fillColor: '#303030', strokeColor: '#ffffff' }],
    ['MultiPolygon', { fillOpacity: 0.25, fillColor: '#303030', strokeColor: '#ffffff' }],
    ['Circle', { fillOpacity: 0.25, fillColor: '#303030', strokeColor: '#ffffff' }],
  ])('is that of its part for a %s', (type, look) => {
    draw.layers.create({ id: 'a', baseStyle: BASE });
    add('f', type, 'a');
    expect(draw.features.getAppliedStyle('f')).toMatchObject(look);
    expect(draw.features.get('f')?.style).toEqual({});
  });

  it('does not reach an Image nor a feature of a custom type', () => {
    draw.extensions.featureTypes.add({
      type: 'pin',
      geometry: 'Point',
      renderer: { onAdd: () => {}, draw: () => {}, onRemove: () => {} },
    });
    draw.layers.create({ id: 'plain' });
    draw.layers.create({ id: 'a', baseStyle: BASE });
    for (const type of ['Image', 'pin']) {
      add(`${type}-plain`, type, 'plain');
      add(`${type}-a`, type, 'a');
      expect(draw.features.getAppliedStyle(`${type}-a`)).toEqual(
        draw.features.getAppliedStyle(`${type}-plain`),
      );
      expect(resolveLayerStyle(undefined, { baseStyle: BASE }, type)).toBeUndefined();
    }
  });

  it('is put together key by key: its own, the color of the rule, the base style, the default', () => {
    const styleRule = { kind: 'single', color: '#ff0000' } as const;
    draw.layers.create({ id: 'a', baseStyle: BASE, styleRule });
    add('plain', 'Polygon', 'a');
    add('own', 'Polygon', 'a', { fillColor: '#00ff00', strokeWidth: 5 });
    expect(draw.features.getAppliedStyle('plain')).toMatchObject({
      fillColor: '#ff0000',
      fillOpacity: 0.25,
      strokeColor: '#ffffff',
    });
    expect(draw.features.getAppliedStyle('own')).toMatchObject({
      fillColor: '#00ff00',
      fillOpacity: 0.25,
      strokeColor: '#ffffff',
      strokeWidth: 5,
    });
    draw.layers.update('a', { styleRule: undefined });
    expect(draw.features.getAppliedStyle('plain')).toMatchObject({ fillColor: '#303030' });
  });

  it('takes a key given as undefined for one left out', () => {
    draw.layers.create({ id: 'a', baseStyle: { fill: { fillColor: undefined, strokeWidth: 4 } } });
    draw.layers.create({ id: 'plain' });
    add('a1', 'Polygon', 'a');
    add('p1', 'Polygon', 'plain');
    expect(draw.features.getAppliedStyle('a1')).toEqual({
      ...draw.features.getAppliedStyle('p1'),
      strokeWidth: 4,
    });
    expect(resolveLayerStyle({ strokeWidth: undefined }, draw.layers.get('a'), 'Polygon')).toEqual({
      fillColor: undefined,
      strokeWidth: 4,
    });
  });

  it('is summarized as it is applied, with the keys of the features alone as their own', () => {
    draw.layers.create({
      id: 'a',
      baseStyle: BASE,
      styleRule: { kind: 'categorical', property: 'k', map: {}, other: '#ff0000' },
    });
    add('one', 'Polygon', 'a', { strokeWidth: 5 });
    add('two', 'Polygon', 'a');
    const { style, ownStyleKeys } = draw.features.summarize(['one', 'two']);
    expect(ownStyleKeys).toEqual(['strokeWidth']);
    const applied = draw.features.getAppliedStyle('two') as unknown as Record<string, unknown>;
    const { strokeWidth: _own, ...shared } = applied;
    expect(style).toEqual(shared);
    expect(style).toMatchObject({ fillColor: '#ff0000', fillOpacity: 0.25 });
  });
});

describe('a point whose marker is as large as the base style says', () => {
  /** The features a click at a place selects */
  const clicked = (at: [number, number]): readonly string[] => {
    draw.selection.clear();
    instance.input.click(at, { snap: false });
    return draw.selection.get().ids.toArray();
  };

  /** A place a number of pixels east of the point of (0, 0) */
  const east = (px: number): [number, number] => {
    const { x, y } = instance.engine.map.project([0, 0]);
    const { lng, lat } = instance.engine.map.unproject([x + px, y]);
    return [lng, lat];
  };

  it('is hit on its marker, from when the layer is made or updated', () => {
    draw.layers.create({ id: 'a' });
    add('p', 'Point', 'a');
    expect(clicked(east(35))).toEqual([]);
    draw.layers.update('a', { baseStyle: { point: { pointRadius: 40 } } });
    expect(clicked(east(35))).toEqual(['p']);
    // Its own radius wins over that of the layer
    draw.features.update('p', { style: { pointRadius: 5 } });
    expect(clicked(east(35))).toEqual([]);

    draw.features.delete('p');
    draw.layers.create({ id: 'b', baseStyle: { point: { pointRadius: 80 } } });
    add('q', 'Point', 'b');
    expect(clicked(east(75))).toEqual(['q']);
  });

  it('is hit on the outline of its marker, as wide as the base style says', () => {
    draw.layers.create({ id: 'a' });
    add('p', 'Point', 'a');
    expect(clicked(east(35))).toEqual([]);
    draw.layers.update('a', { baseStyle: { point: { pointStrokeWidth: 40 } } });
    expect(clicked(east(35))).toEqual(['p']);
  });

  it('is hit on its marker after the whole document is replaced', async () => {
    draw.layers.create({ id: 'a' });
    add('p', 'Point', 'a');
    expect(clicked(east(55))).toEqual([]);
    const data = draw.document.toJSON();
    await draw.document.load({
      ...data,
      layers: data.layers?.map((layer) => ({
        ...layer,
        baseStyle: { point: { pointRadius: 60 } },
      })),
    });
    expect(clicked(east(55))).toEqual(['p']);
  });
});

describe('a stroke drawn freehand', () => {
  /** A base style that names a width for the areas and a color for the lines */
  const noWidth: LayerBaseStyle = {
    fill: { strokeWidth: 9 },
    stroke: { strokeColor: '#00ff00' },
  };

  /** Draws a stroke in the only layer, of a base style, and returns the style it was given */
  const strokeIn = (baseStyle: LayerBaseStyle | undefined): FeatureStyle | undefined => {
    draw.layers.create({ id: 'a', ...(baseStyle && { baseStyle }) });
    draw.setMode('drawFreehand');
    const stroke = createSyntheticDrag(instance.engine);
    stroke.start([0, 0]);
    stroke.move([0.5, 0.5]);
    stroke.end([1, 0]);
    const [line] = draw.features.list();
    expect(line?.type).toBe('Freehand');
    return line?.style;
  };

  it.each([
    ['no base style', undefined, { strokeWidth: 3 }],
    ['a base style without a width of its lines', noWidth, { strokeWidth: 3 }],
    ['a width of its lines', { stroke: { strokeWidth: 8 } }, {}],
  ])('has the width of its layer, or 3 of its own: %s', (_name, baseStyle, style) => {
    expect(strokeIn(baseStyle)).toEqual(style);
  });
});

describe('sanitizeBaseStyle', () => {
  it('gives nothing for a value that is not an object, or of which nothing is left', () => {
    for (const value of [undefined, null, 1, 'red', [], {}, { image: {} }, { fill: 'red' }]) {
      expect(sanitizeBaseStyle(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it('leaves out other parts and keys that are not valid, and keeps the keys it does not know', () => {
    expect(
      sanitizeBaseStyle({
        image: { imageOpacity: 1 },
        point: { pointRadius: 'large', pointColor: '#ff0000' },
        stroke: { strokeOpacity: 3 },
        fill: { fillOpacity: 0.5, later: { any: 'value' } },
      }),
    ).toEqual({
      point: { pointColor: '#ff0000' },
      fill: { fillOpacity: 0.5, later: { any: 'value' } },
    });
  });
});

describe('the base style in the native format', () => {
  /** A document of the layer `a` with one area, and a base style as it stands in the file */
  const documentOf = (version: string, layer: Record<string, unknown> = {}): DrawDocument => {
    const made = createCountedInstance({ initDefaultLayer: false });
    made.draw.layers.create({ id: 'a' });
    made.draw.features.create({
      id: 'f',
      type: 'Polygon',
      layerId: 'a',
      geometry: GEOMETRIES.Polygon,
    });
    const data = made.draw.document.toJSON();
    made.draw.destroy();
    return {
      ...data,
      version,
      layers: data.layers?.map((l) => ({ ...l, ...layer }) as DocumentLayer),
    };
  };

  it('is written and read, and its key is not there for a layer without one', async () => {
    draw.layers.create({ id: 'a', baseStyle: BASE });
    draw.layers.create({ id: 'b' });
    let text = '';
    for await (const part of draw.document.stringify('native')) text += part;
    const written = JSON.parse(text) as DrawDocument;
    expect(written.layers).toEqual(draw.document.toJSON().layers);
    expect(written.version).toBe('4.1.0');
    expect(written.layers?.[0]?.baseStyle).toEqual(BASE);
    expect(written.layers?.[1]).not.toHaveProperty('baseStyle');

    const other = createCountedInstance({ initDefaultLayer: false });
    await other.draw.document.load(written);
    expect(other.draw.layers.get('a')?.baseStyle).toEqual(BASE);
    expect('baseStyle' in (other.draw.layers.get('b') as object)).toBe(false);
    other.draw.destroy();
  });

  it.each(['4.0.0', '4.1.0'])('is read from data of %s', async (version) => {
    await draw.document.load(documentOf(version));
    expect('baseStyle' in (draw.layers.get('a') as object)).toBe(false);
    await draw.document.load(documentOf(version, { baseStyle: BASE }));
    expect(draw.features.getAppliedStyle('f')).toMatchObject({ strokeColor: '#ffffff' });
  });

  it.each([
    ['a string', 'red'],
    ['an array', []],
    ['null', null],
  ])('refuses the document when it is %s', async (_name, baseStyle) => {
    await expect(draw.document.load(documentOf('4.1.0', { baseStyle }))).rejects.toMatchObject({
      code: 'invalidInput',
    });
    await expect(parseNative(documentOf('4.1.0', { baseStyle }))).rejects.toMatchObject({
      code: 'invalidInput',
    });
  });

  it('leaves out what of it is not valid', async () => {
    const baseStyle = { fill: { fillColor: 'no color', strokeWidth: 0 }, point: 1 };
    await draw.document.load(documentOf('4.1.0', { baseStyle }));
    expect(draw.layers.get('a')?.baseStyle).toEqual({ fill: { strokeWidth: 0 } });
    await draw.document.load(documentOf('4.1.0', { baseStyle: { point: 1 } }));
    expect('baseStyle' in (draw.layers.get('a') as object)).toBe(false);
  });

  it('is given by parseNative as an input of layers.create', async () => {
    const parsed = await parseNative(documentOf('4.1.0', { baseStyle: BASE }));
    expect(parsed.layers.map((layer) => layer.baseStyle)).toEqual([BASE]);
    const plain = await parseNative(documentOf('4.1.0'));
    expect('baseStyle' in (plain.layers[0] as object)).toBe(false);
  });

  it('is not written to GeoJSON', () => {
    draw.layers.create({ id: 'a', baseStyle: BASE });
    add('f', 'Polygon', 'a');
    expect(JSON.stringify(draw.document.toGeoJSON())).not.toContain('#303030');
  });
});
