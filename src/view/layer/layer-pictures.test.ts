// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures of the points of the layers (`extensions.layerPictures`), on the GL that counts its
 * calls
 *
 * - The points with a picture are drawn in chunks, as many draws as chunks, whatever takes their
 *   type
 * - A write that changes the picture alone asks for the new one, whether the chunk had a picture or
 *   not; a write of another attribute asks nothing and packs nothing again
 * - The largest height of a picture follows the radius of its points
 * - The frames of a selection follow the shape of the pictures, when they arrive and when the
 *   values of two points of one style differ
 * - What the other side throws stops nothing, and is told once
 *
 * The pixels are in `e2e/layer-pictures.e2e.test.ts`.
 */

import type { Point } from 'geojson';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  Feature,
  FeatureCandidate,
  FeatureStyle,
  Layer,
  LayerPointPictures,
  PointPictureRequest,
  ScreenContext,
} from '../../index.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { RowsPictures } from '../renderers/rows/rows-pictures.js';
import { type BulkFrameRows, BulkFramesRenderer, buildFrameInstances } from '../ui/bulk-frames.js';
import type { DrawnRowGroup } from './table-group-cache.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle({ map, draw }: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function rowsRendererOf(instance: Instance) {
  const table = instance.engine.customLayer.getTableRenderer();
  if (!table) throw new Error('the instance draws no rows');
  return table;
}

type Picker = (style: Readonly<FeatureStyle> | undefined, value: unknown) => string | null;

/** The width by the height of a picture: `wide` is twice as wide, `late` is not there at first */
interface Shapes {
  readonly late: Set<string>;
}

/**
 * Pictures picked by a function from the attribute `kind`, and what is asked of them
 *
 * By default the picture is named by the value of the attribute, or by the icon of the style.
 */
function picturesOf(
  getPicture: Picker = (_style, value) => (typeof value === 'string' ? value : null),
  property: string | undefined = 'kind',
) {
  const requests: PointPictureRequest[] = [];
  const shapes: Shapes = { late: new Set() };
  const picks = vi.fn(getPicture);
  const atlas = {} as WebGLTexture;
  const pictures: LayerPointPictures = {
    pickerOf: () => ({ property, getPicture: picks }),
    source: {
      resolve(request) {
        requests.push(request);
        const places = request.pictures.flatMap((name) => [
          0,
          0,
          1,
          1,
          shapes.late.has(name) ? 0 : name.startsWith('wide') ? 2 : 1,
        ]);
        return { texture: atlas, places: Float32Array.from(places) };
      },
    },
  };
  return {
    pictures,
    requests,
    shapes,
    picks,
    /** The pictures asked for since the last call, with the height each was asked for at last */
    asked(): Record<string, number> {
      const heights: Record<string, number> = {};
      for (const request of requests.splice(0)) {
        request.pictures.forEach((name, i) => {
          heights[name] = request.heights[i];
        });
      }
      return heights;
    },
  };
}

/**
 * Points with the attribute `kind` given by their index (none for undefined), and their IDs, the same
 * on every run: where the chunks are cut follows from them
 */
function pointsIn(
  { draw }: Instance,
  size: number,
  kindOf: (index: number) => string | undefined,
  style: Partial<FeatureStyle> = { pointRadius: 10, pointStrokeWidth: 0 },
): string[] {
  const inputs = gridPoints(size).map((each, i) => {
    const kind = kindOf(i);
    const id = `point-${String(i).padStart(5, '0')}`;
    return { ...each, id, style, properties: kind === undefined ? {} : { kind } };
  });
  const made = draw.features.createMany(inputs as never) as unknown as Array<{ id: string }>;
  return made.map(({ id }) => id);
}

const renderer = { onAdd() {}, draw() {}, onRemove() {} };

describe('the drawing of the points with a picture', () => {
  it('is in as many draws as the points without one take', () => {
    const drawsWith = (kind: string | undefined) => {
      const instance = instanceOf();
      const { pictures, asked } = picturesOf();
      instance.draw.extensions.layerPictures.set(pictures);
      pointsIn(instance, 10_000, () => kind);
      settle(instance);
      expect(Object.keys(asked())).toEqual(kind === undefined ? [] : [kind]);
      const atOnce: string[] = [];
      rowsRendererOf(instance).forEachDrawnAtOnce(({ id }) => atOnce.push(id));
      expect(atOnce).toEqual([]);
      expect(rowsRendererOf(instance).stats.featuresMade).toBe(0);
      const before = instance.gl.draws();
      instance.map.render();
      return instance.gl.draws() - before;
    };
    const plain = drawsWith(undefined);
    expect(plain).toBeGreaterThan(0);
    expect(drawsWith('cafe')).toBe(plain);
  });

  it('is in a chunk whatever definition takes them, which draws the ones without', () => {
    const instance = instanceOf();
    const { pictures, asked } = picturesOf();
    instance.draw.extensions.featureTypes.override({
      type: 'Point',
      geometry: 'Point',
      appliesTo: (feature: FeatureCandidate) => feature.getProperty('kind') !== 'left',
      renderer,
    });
    const ids = pointsIn(instance, 30, (i) => ['cafe', 'left', undefined][i % 3]);
    const atOnce = () => {
      settle(instance);
      const drawn: string[] = [];
      rowsRendererOf(instance).forEachDrawnAtOnce(({ id }) => drawn.push(id));
      return [...new Set(drawn)].sort();
    };
    expect(atOnce()).toEqual(ids.filter((_, i) => i % 3 !== 1).sort());
    const remove = instance.draw.extensions.layerPictures.set({
      ...pictures,
      pickerOf: () => ({
        property: 'kind',
        getPicture: (_style, value) => (value === 'cafe' ? 'cafe' : null),
      }),
    });
    expect(atOnce()).toEqual(ids.filter((_, i) => i % 3 === 2).sort());
    expect(Object.keys(asked())).toEqual(['cafe']);
    remove();
    expect(atOnce()).toEqual(ids.filter((_, i) => i % 3 !== 1).sort());
  });

  it('is of the points alone: a MultiPoint has no picture', () => {
    const instance = instanceOf();
    const { pictures, picks, asked } = picturesOf();
    instance.draw.extensions.layerPictures.set(pictures);
    instance.draw.features.create({
      type: 'MultiPoint',
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [0, 0],
          [0.1, 0.1],
        ],
      },
      properties: { kind: 'cafe' },
    } as never);
    settle(instance);
    expect(picks).not.toHaveBeenCalled();
    expect(asked()).toEqual({});
  });
});

describe('the picture of a point written', () => {
  function scene(kindOf: (index: number) => string | undefined) {
    const instance = instanceOf();
    const given = picturesOf((style, value) =>
      typeof value === 'string' ? value : (style?.pointColor ?? null),
    );
    instance.draw.extensions.layerPictures.set(given.pictures);
    const ids = pointsIn(instance, 200, kindOf);
    settle(instance);
    given.asked();
    return { instance, ids, ...given };
  }

  it('is another one by the value of the attribute, in a chunk without any too', () => {
    for (const before of ['cafe', undefined]) {
      const { instance, ids, asked } = scene(() => before);
      instance.draw.features.update(ids[7], { properties: { kind: 'bus' } });
      settle(instance);
      expect(asked()).toHaveProperty('bus', 20);
    }
  });

  it('is another one by the style the point holds itself', () => {
    const { instance, ids, asked } = scene(() => undefined);
    instance.draw.features.update(ids[7], { style: { pointColor: '#123456' } });
    settle(instance);
    expect(asked()).toEqual({ '#123456': 20 });
  });

  it('is there for a point added after, and when all of them are written at once', () => {
    const { instance, ids, asked } = scene(() => 'cafe');
    instance.draw.features.create({
      ...gridPoints(1)[0],
      properties: { kind: 'new' },
      style: { pointRadius: 5, pointStrokeWidth: 0 },
    } as never);
    settle(instance);
    expect(asked()).toHaveProperty('new', 10);
    instance.draw.features.updateMany(
      ids.map((id) => ({ id, patch: { properties: { kind: 'bus' } } })),
    );
    settle(instance);
    expect(asked()).toHaveProperty('bus', 20);
  });

  it('is there in the first frame that draws a point added after', () => {
    const { instance, asked } = scene(() => 'cafe');
    instance.draw.features.create({
      ...gridPoints(1)[0],
      properties: { kind: 'new' },
      style: { pointRadius: 5, pointStrokeWidth: 0 },
    } as never);
    instance.map.render();
    expect(asked()).toHaveProperty('new', 10);
  });

  it('follows the attribute the document holds, whatever a sketch shows, as the color rule', () => {
    const { instance, ids, asked } = scene(() => 'cafe');
    instance.draw.sketches.add({
      id: 'patch',
      edit: { kind: 'update', featureId: ids[3], patch: { properties: { kind: 'bus' } } },
    });
    settle(instance);
    expect(asked()).toEqual({ cafe: 20 });
    instance.draw.features.update(ids[3], { properties: { kind: 'bus' } });
    instance.draw.sketches.remove('patch');
    settle(instance);
    expect(asked()).toHaveProperty('bus', 20);
  });

  it('is asked for at the height of its largest point', () => {
    const { instance, ids, asked } = scene(() => 'cafe');
    instance.draw.features.update(ids[7], { style: { pointRadius: 30 } });
    settle(instance);
    expect(asked()).toEqual({ cafe: 60 });
  });

  it('is not picked again by a write of another attribute', () => {
    const { instance, ids, picks } = scene(() => 'cafe');
    picks.mockClear();
    instance.draw.features.update(ids[7], { properties: { note: 'a' } });
    settle(instance);
    // The row is looked at, and none beside it
    expect(picks.mock.calls.length).toBeLessThan(10);
  });

  it('is that of the layer the point is moved to', () => {
    const instance = instanceOf();
    const { pictures, asked } = picturesOf();
    const other = instance.draw.layers.create({ name: 'other' }) as Layer;
    const pickers = vi.fn((layer: Layer) => ({
      property: 'kind',
      getPicture: (_style: unknown, value: unknown) =>
        `${layer.id === other.id ? 'other' : 'first'}-${value}`,
    }));
    instance.draw.extensions.layerPictures.set({ ...pictures, pickerOf: pickers });
    const first = instance.draw.layers.list().find(({ id }) => id !== other.id) as Layer;
    instance.draw.layers.setActive(first.id);
    const [id] = pointsIn(instance, 1, () => 'cafe');
    settle(instance);
    expect(Object.keys(asked())).toEqual(['first-cafe']);
    instance.draw.features.move(id, { layerId: other.id });
    settle(instance);
    expect(asked()).toHaveProperty('other-cafe');
    settle(instance);
    asked();
    instance.map.render();
    expect(Object.keys(asked())).toEqual(['other-cafe']);
  });
});

describe('what the pictures of a layer are picked by', () => {
  it('is asked again when its base style changes, and not when a point is written', () => {
    const instance = instanceOf();
    const { pictures, asked } = picturesOf();
    const pickerOf = vi.fn((layer: Layer) => {
      const color = layer.baseStyle?.point?.pointColor;
      return color ? { property: undefined, getPicture: () => color } : null;
    });
    instance.draw.extensions.layerPictures.set({ ...pictures, pickerOf });
    const [id] = pointsIn(instance, 1, () => 'cafe');
    settle(instance);
    expect(asked()).toEqual({});
    const layerId = instance.draw.features.get(id)?.layerId as string;
    instance.draw.layers.update(layerId, { baseStyle: { point: { pointColor: '#ff0000' } } });
    settle(instance);
    expect(asked()).toEqual({ '#ff0000': 20 });
    pickerOf.mockClear();
    instance.draw.features.update(id, { properties: { kind: 'bus' } });
    settle(instance);
    expect(pickerOf).not.toHaveBeenCalled();
    instance.draw.layers.update(layerId, { baseStyle: undefined });
    settle(instance);
    asked();
    instance.map.render();
    expect(asked()).toEqual({});
  });

  it('is told once of what throws, and the points are drawn without a picture', () => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { pictures } = picturesOf();
    const fail = () => {
      throw new Error('no');
    };
    const cases: Array<[string, LayerPointPictures]> = [
      ['pickerOf', { ...pictures, pickerOf: fail }],
      ['getPicture', { ...pictures, pickerOf: () => ({ property: 'kind', getPicture: fail }) }],
      ['source.resolve', { ...pictures, source: { resolve: fail } }],
    ];
    for (const [method, given] of cases) {
      told.mockClear();
      const instance = instanceOf();
      instance.draw.extensions.layerPictures.set(given);
      pointsIn(instance, 20, () => 'cafe');
      settle(instance);
      const before = instance.gl.draws();
      instance.map.render();
      expect(instance.gl.draws(), method).toBeGreaterThan(before);
      expect(told).toHaveBeenCalledTimes(1);
      expect(told.mock.calls[0][0]).toContain(`layerPictures.${method} of layer`);
    }
  });
});

describe('what the source of the pictures is told', () => {
  it('is whether the camera is still', () => {
    const instance = instanceOf();
    const { pictures, requests } = picturesOf();
    instance.draw.extensions.layerPictures.set(pictures);
    pointsIn(instance, 20, () => 'cafe');
    settle(instance);
    const moving = { on: true };
    Object.assign(instance.map.map as object, { isMoving: () => moving.on });
    for (const on of [true, false]) {
      moving.on = on;
      requests.length = 0;
      instance.map.render();
      expect(requests.map(({ settled }) => settled)).toEqual([!on]);
    }
  });

  it('is nothing for the points it returns no name for', () => {
    const instance = instanceOf();
    const { pictures, asked } = picturesOf((() => undefined) as never);
    instance.draw.extensions.layerPictures.set(pictures);
    pointsIn(instance, 20, () => 'cafe');
    settle(instance);
    expect(asked()).toEqual({});
  });
});

describe('the table of the places of a layer', () => {
  it('is released with the layer', async () => {
    const instance = instanceOf();
    instance.draw.extensions.layerPictures.set(picturesOf().pictures);
    const [id] = pointsIn(instance, 20, () => 'cafe');
    settle(instance);
    const disposed = vi.spyOn(RowsPictures.prototype, 'dispose');
    instance.draw.layers.create({ name: 'other' });
    await instance.draw.layers.delete(instance.draw.features.get(id)?.layerId as string);
    settle(instance);
    expect(disposed).toHaveBeenCalledTimes(1);
  });
});

describe('the place of the pictures', () => {
  it('is one: a second is refused until the first is taken out', () => {
    const { draw } = instanceOf();
    const { pictures } = picturesOf();
    const remove = draw.extensions.layerPictures.set(pictures);
    expect(() => draw.extensions.layerPictures.set(pictures)).toThrowError(
      expect.objectContaining({ code: 'alreadyExists' }),
    );
    remove();
    const again = draw.extensions.layerPictures.set(pictures);
    // The first of the two takes nothing of the second out
    remove();
    expect(() => draw.extensions.layerPictures.set(pictures)).toThrow();
    again();
  });

  it('refuses what is not of its shape', () => {
    const { draw } = instanceOf();
    const { pictures } = picturesOf();
    for (const wrong of [null, {}, { ...pictures, pickerOf: 1 }, { ...pictures, source: {} }]) {
      expect(() => draw.extensions.layerPictures.set(wrong as never)).toThrowError(
        expect.objectContaining({ code: 'invalidInput' }),
      );
    }
  });

  it('is emptied when the plugin that filled it is removed', () => {
    const instance = instanceOf();
    const { pictures, asked } = picturesOf();
    pointsIn(instance, 20, () => 'cafe');
    instance.draw.extensions.plugins.add({
      name: 'icons',
      onAdd: (context) => {
        context.extensions.layerPictures.set(pictures);
      },
    });
    settle(instance);
    expect(asked()).toEqual({ cafe: 20 });
    instance.draw.extensions.plugins.remove('icons');
    settle(instance);
    asked();
    instance.map.render();
    expect(asked()).toEqual({});
  });
});

describe('the frames of many points with a picture', () => {
  /** The half extents the frames of the points selected are made of, by the ID of the point */
  function framed(instance: Instance): Map<string, [number, number]> {
    const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    instance.map.render();
    const rows = draws.mock.calls.at(-1)?.[1] as BulkFrameRows;
    draws.mockRestore();
    const extents = new Map<string, [number, number]>();
    rowsRendererOf(instance).forEachDrawnGroup((entry: DrawnRowGroup) => {
      const { data, count } = buildFrameInstances(entry, rows);
      for (let i = 0; i < count; i++) {
        const [row, width, height] = data.subarray(i * 8 + 4, i * 8 + 7);
        const id = rows.reader.idOf(rows.reader.refOf(entry.group, row)) as string;
        extents.set(id, [Math.round(width), Math.round(height)]);
      }
    });
    return extents;
  }

  it('are as wide as their pictures, by the value of each, once they arrive', () => {
    const instance = instanceOf();
    const { pictures, shapes } = picturesOf();
    shapes.late.add('wide');
    instance.draw.extensions.layerPictures.set(pictures);
    // The definition of the pictures knows the shape of each: as wide as high while it is not there
    instance.draw.extensions.featureTypes.override({
      type: 'Point',
      geometry: 'Point',
      appliesTo: (feature: FeatureCandidate) => feature.getProperty('kind') !== undefined,
      renderer,
      getBounds: ({ properties, geometry }: Feature, { project }: ScreenContext) => {
        const [x, y] = project((geometry as Point).coordinates as [number, number]);
        const width = properties.kind === 'wide' && !shapes.late.has('wide') ? 20 : 10;
        return { min: [x - width, y - 10], max: [x + width, y + 10] };
      },
    } as never);
    const ids = pointsIn(instance, 1_500, (i) => ['wide', 'cafe', undefined][i % 3]);
    settle(instance);
    instance.draw.selection.set('feature', ids);
    settle(instance);
    const before = framed(instance);
    expect(before.size).toBe(ids.length);
    expect(before.get(ids[0])).toEqual([10, 10]);
    shapes.late.clear();
    instance.map.render();
    settle(instance);
    const after = framed(instance);
    expect(after.get(ids[0])).toEqual([20, 10]);
    expect(after.get(ids[1])).toEqual([10, 10]);
    expect(after.get(ids[2])).toEqual(before.get(ids[2]));
  });

  it('are made again once the shape of a picture is known, and not after', () => {
    // The picture cannot be drawn at first, or there is no texture at first
    for (const texture of [true, false]) {
      const instance = instanceOf();
      const { pictures, shapes } = picturesOf();
      const { source } = pictures;
      shapes.late.add('wide');
      instance.draw.extensions.layerPictures.set({
        ...pictures,
        source: {
          resolve: (request) =>
            texture || shapes.late.size === 0 ? source.resolve(request) : null,
        },
      });
      const ids = pointsIn(instance, 1_500, () => 'wide');
      settle(instance);
      instance.draw.selection.set('feature', ids);
      settle(instance);
      const made = vi.spyOn(BulkFramesRenderer.prototype, 'framesOf');
      const frames = () => {
        instance.map.render();
        return made.mock.results.at(-1)?.value;
      };
      const before = frames();
      expect(before).toBeTruthy();
      expect(frames()).toBe(before);
      shapes.late.clear();
      instance.map.render();
      const after = frames();
      expect(after).not.toBe(before);
      expect(frames()).toBe(after);
      made.mockRestore();
    }
  });

  it('are drawn for a definition that takes every point too', () => {
    const instance = instanceOf();
    instance.draw.extensions.layerPictures.set(picturesOf().pictures);
    instance.draw.extensions.featureTypes.override({
      type: 'Point',
      geometry: 'Point',
      renderer,
      getBounds: ({ geometry }: Feature, { project }: ScreenContext) => {
        const [x, y] = project((geometry as Point).coordinates as [number, number]);
        return { min: [x - 20, y - 10], max: [x + 20, y + 10] };
      },
    } as never);
    const ids = pointsIn(instance, 1_500, () => 'cafe');
    settle(instance);
    instance.draw.selection.set('feature', ids);
    settle(instance);
    const frames = framed(instance);
    expect(frames.size).toBe(ids.length);
    expect(frames.get(ids[0])).toEqual([20, 10]);
  });
});
