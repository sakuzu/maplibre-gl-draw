// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A feature one sketch alone names, while other sketches are stacked on another feature: on a
 * real instance, read through the reader of its rows as drawn and `draw.rendered`
 *
 * - Its shape as drawn is the shape of that one sketch, as it was before sketches of several
 *   kinds were stacked on one feature
 * - The work of reading it (the work counted by the Store, the IDs of rows read through the Store
 *   and through the reader of its rows, the features read) is the same with or without a feature
 *   named by sketches of several kinds beside it, and the same as it was then (the numbers below
 *   were read with the modules of the sketches as they were before the stacking was made)
 * - Reading it makes none of the objects that putting sketches of several kinds together makes
 *   (`Sketches.stackingWork`, which the Store does not count), while reading the feature several
 *   kinds name makes some
 *
 * The sketches named alone are of every kind, given by IDs and by `{ layerIds }`, one of them with
 * a look of its own (so that the looks of the rows are read through the sketches).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureStyle, SketchEdit } from '../../index.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, workDuring } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** A number to 9 places, so that a move computed on the sphere reads as the move given */
const round = (value: number): number => Math.round(value * 1e9) / 1e9 + 0;

/** A square ring from a corner */
function ring(x: number, y: number): [number, number][] {
  return [
    [x, y],
    [x + 1, y],
    [x + 1, y + 1],
    [x, y + 1],
    [x, y],
  ];
}

/** The sketches of the scene, each naming one feature of the single ones, the first three `s` */
const SINGLE: Record<string, SketchEdit> = {
  moved: {
    kind: 'transform',
    target: ['line', 'pin', 's'],
    operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
  },
  placed: {
    kind: 'placeVertices',
    vertices: [
      { featureId: 'area', vertex: { ring: 0, index: 1 }, position: [3, -2] },
      { featureId: 's', vertex: { ring: 0, index: 0 }, position: [8, 8] },
    ],
  },
  patched: { kind: 'update', featureId: 'circle', patch: { properties: { [RADIUS]: 900 } } },
  styled: {
    kind: 'transform',
    target: ['styled'],
    operation: { kind: 'translate', from: [0, 0], to: [0, 0.5] },
  },
  layers: {
    kind: 'transform',
    target: { layerIds: ['other'] },
    operation: { kind: 'translate', from: [0, 0], to: [-0.5, 0] },
  },
};

/** The looks of their own the sketches of `SINGLE` give (none for the others) */
const STYLES: Record<string, Partial<FeatureStyle>> = {
  styled: { fillColor: '#ff0000', strokeWidth: 4 },
};

/** The sketch that stacks a third kind on `s` (with `moved` and `placed`) */
const STACKED: SketchEdit = {
  kind: 'update',
  featureId: 's',
  patch: { properties: { note: 1 } },
};

/** The features each of `SINGLE` names alone */
const ALONE = ['line', 'pin', 'area', 'circle', 'styled', 'layered'];

/** An instance with the features of the scene, and the reader of its rows as drawn */
function scene() {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  draw.extensions.featureTypes.add({
    type: 'pin',
    geometry: 'Point',
    renderer: { onAdd() {}, draw() {}, onRemove() {} },
  });
  draw.features.createMany([
    {
      id: 'line',
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 0],
        ],
      },
    },
    { id: 'area', type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring(2, 2)] } },
    {
      id: 'circle',
      type: 'Circle',
      geometry: { type: 'Point', coordinates: [5, 5] },
      properties: { [RADIUS]: 100 },
    },
    { id: 'pin', type: 'pin' as never, geometry: { type: 'Point', coordinates: [6, 6] } },
    { id: 's', type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring(7, 7)] } },
    {
      id: 'styled',
      type: 'Polygon',
      geometry: { type: 'Polygon', coordinates: [ring(10, 10)] },
    },
  ]);
  draw.layers.create({ id: 'other', name: 'other' });
  draw.features.create({
    id: 'layered',
    type: 'Polygon',
    layerId: 'other',
    geometry: { type: 'Polygon', coordinates: [ring(12, 12)] },
  });
  instance.map.render();
  const document = drawnRowsOf(engine.context.store.getTables());
  if (!document) throw new Error('no rows');
  const reader = engine.drawn.rows(document);
  return { instance, draw, reader, document };
}

/** What is read of a feature as drawn: its row (none for a type drawn one at a time) and itself */
function readOf(made: ReturnType<typeof scene>, id: string) {
  const { reader, draw } = made;
  const ref = reader.refOfId(id);
  const place = ref === undefined ? undefined : reader.placeOf(ref);
  return () => {
    let row: unknown = null;
    if (place) {
      const { group, row: at } = place;
      const geometry = reader.geometryOf(group, at);
      const coords: number[] = [];
      if (geometry) {
        const g = geometry.reader;
        const first = g.vertexStart(geometry.at);
        const end = g.depth === 0 ? first + 1 : g.vertexStart(geometry.at + 1);
        for (let v = first; v < end; v++) {
          coords.push(round(g.coords[v * g.stride]), round(g.coords[v * g.stride + 1]));
        }
      }
      const box = new Float64Array(4);
      const indexed = new Float64Array(4);
      reader.boxOf(group, at, box);
      reader.indexedBox(group, at, indexed);
      row = {
        coords,
        radius: reader.numberOf(group, at, RADIUS) ?? null,
        box: [...box],
        indexed: [...indexed],
        style: reader.styleNumberOf(group, at),
        notDrawn: reader.notDrawn(group, at),
        locked: reader.lockedOf(group, at),
      };
    }
    const rendered = draw.rendered.get(id);
    return {
      row,
      rendered: rendered && {
        geometry: JSON.parse(
          JSON.stringify(rendered.geometry, (_key, value) =>
            typeof value === 'number' ? round(value) : value,
          ),
        ),
        properties: rendered.properties,
        style: rendered.style,
      },
    };
  };
}

/** The work of reading a feature as drawn, read twice (the second time from what was kept) */
function workOf(made: ReturnType<typeof scene>, id: string) {
  const read = readOf(made, id);
  const { counts, storeWork } = made.instance;
  const ids = () => storeWork.calls.get('getRowId') ?? 0;
  const features = () => storeWork.calls.get('getFeature') ?? 0;
  const before = { ids: ids(), features: features() };
  // The IDs of rows read through the reader of the rows of the document
  const idOf = vi.spyOn(made.document, 'idOf');
  const shapes: ReturnType<typeof read>[] = [];
  const { stackingWork } = made.instance.engine.sketches;
  const stackedBefore = stackingWork.objectsMade;
  const work = workDuring(counts, () => {
    shapes.push(read());
    read();
  });
  const rowIds = idOf.mock.calls.length;
  idOf.mockRestore();
  return {
    shape: shapes[0],
    stacked: stackingWork.objectsMade - stackedBefore,
    work: {
      rowsTouched: work.rowsTouched,
      objectsCreated: work.objectsCreated,
      ids: ids() - before.ids + rowIds,
      features: features() - before.features,
    },
  };
}

/** The work of reading each feature named alone, with or without `s` named by three kinds */
function readAlone(stacked: boolean) {
  const made = scene();
  for (const [id, edit] of Object.entries(SINGLE)) {
    made.draw.sketches.add({ id, edit, ...(STYLES[id] && { style: STYLES[id] }) });
  }
  if (stacked) made.draw.sketches.add({ id: 'stacked', edit: STACKED });
  const read: Record<string, ReturnType<typeof workOf>> = {};
  for (const id of [...ALONE, 's']) read[id] = workOf(made, id);
  return read;
}

/**
 * The work of reading each feature named alone, as it was read before the sketches of several
 * kinds were stacked (with the three sketches of `SINGLE` and the one of `STACKED` shown)
 */
const WORK_BEFORE: Record<string, Record<string, number>> = {
  line: { rowsTouched: 10, objectsCreated: 131, ids: 30, features: 0 },
  pin: { rowsTouched: 10, objectsCreated: 124, ids: 30, features: 0 },
  area: { rowsTouched: 10, objectsCreated: 79, ids: 22, features: 0 },
  circle: { rowsTouched: 13, objectsCreated: 68, ids: 25, features: 0 },
  styled: { rowsTouched: 12, objectsCreated: 149, ids: 32, features: 0 },
  layered: { rowsTouched: 10, objectsCreated: 138, ids: 30, features: 0 },
};

describe('a feature one sketch alone names, beside a feature named by sketches of several kinds', () => {
  it('is drawn with the shape of that sketch alone', () => {
    const { line, pin, area, circle, styled, layered } = readAlone(true);
    expect(line.shape?.row).toMatchObject({ coords: [0.5, 0, 1.5, 0] });
    expect(line.shape?.rendered?.geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [0.5, 0],
        [1.5, 0],
      ],
    });
    expect(pin.shape?.rendered?.geometry).toEqual({ type: 'Point', coordinates: [6.5, 6] });
    const placed = ring(2, 2);
    placed[1] = [3, -2];
    expect(area.shape?.row).toMatchObject({ coords: placed.flat() });
    expect(area.shape?.rendered?.geometry).toEqual({ type: 'Polygon', coordinates: [placed] });
    expect(circle.shape?.row).toMatchObject({ coords: [5, 5], radius: 900 });
    expect(circle.shape?.rendered?.properties).toEqual({ [RADIUS]: 900 });
    // Moved on the sphere half a degree to the north, and to the west: the row as rendered
    for (const [read, x, y, by] of [
      [styled, 10, 10, [0, 0.5]],
      [layered, 12, 12, [-0.5, 0]],
    ] as const) {
      const geometry = read.shape.rendered?.geometry as { coordinates: number[][][] } | undefined;
      const coords = geometry?.coordinates[0] ?? [];
      expect(read.shape?.row).toMatchObject({ coords: coords.flat() });
      ring(x, y).forEach(([vx, vy], i) => {
        expect(coords[i][0]).toBeCloseTo(vx + by[0], 1);
        expect(coords[i][1]).toBeCloseTo(vy + by[1], 1);
      });
    }
    expect(styled.shape?.rendered?.style).toMatchObject(STYLES.styled);
  });

  it('is read with the same work with or without it, as before the sketches were stacked', () => {
    const stacked = readAlone(true);
    const plain = readAlone(false);
    for (const id of ALONE) {
      expect(stacked[id].shape, id).toEqual(plain[id].shape);
      expect(stacked[id].work, id).toEqual(plain[id].work);
      expect(stacked[id].work, id).toEqual(WORK_BEFORE[id]);
    }
  });

  it('makes none of the objects of sketches of several kinds put together', () => {
    for (const stacked of [true, false]) {
      const read = readAlone(stacked);
      for (const id of ALONE) expect(read[id].stacked, `${id}, stacked: ${stacked}`).toBe(0);
      // The feature several kinds name is read with them
      if (stacked) expect(read.s.stacked).toBeGreaterThan(0);
    }
  });
});
