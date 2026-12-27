// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The looks, the visibility and the lock the sketches put over rows, read through the reader of
 * the rows as drawn of a real instance
 *
 * - A look put over a row (by a patch, by the look of a sketch, or both) is read on the row as
 *   the same look written to it would be read; a feature of a type drawn one at a time is drawn
 *   with it too. Removed, the row has its number of the document again
 * - While a sketch puts a look, the document may write the row (its shape, its look, its
 *   visibility, its lock), delete it, or give the number of its look to another look: the look
 *   and the epoch of the number of the row stay those of the document with the looks put over it
 *   (a number read again with the same epoch has the same look)
 * - A patch that hides or shows a row, or locks it, is read in the state of the row
 * - One row of 100,000 given a look is the one row the drawing rewrites, and a sketch added again
 *   with the same look in a new object tells nothing of the looks
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Draw, FeatureStyle, SketchEdit } from '../../index.js';
import { mergedRecord } from '../../shared/utils/feature-patch.js';
import type { DrawnRows, InPlaceRowWrite } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf, ROW_WRITE_STYLE } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, gridPoints, testTimeout } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** The geometries of the types drawn as rows, and of a type drawn one at a time */
const GEOMETRIES: Record<
  string,
  { type: string; geometry: unknown; properties?: Record<string, unknown> }
> = {
  Point: { type: 'Point', geometry: { type: 'Point', coordinates: [0, 0] } },
  MultiPoint: {
    type: 'MultiPoint',
    geometry: {
      type: 'MultiPoint',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
  },
  LineString: {
    type: 'LineString',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 0],
      ],
    },
  },
  Freehand: {
    type: 'Freehand',
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    },
  },
  MultiLineString: {
    type: 'MultiLineString',
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [1, 0],
        ],
      ],
    },
  },
  Polygon: {
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    },
  },
  MultiPolygon: {
    type: 'MultiPolygon',
    geometry: {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      ],
    },
  },
  Circle: {
    type: 'Circle',
    geometry: { type: 'Point', coordinates: [0, 0] },
    properties: { 'maplibre-gl-draw:radiusMeters': 1000 },
  },
  'a type drawn one at a time': { type: 'pin', geometry: { type: 'Point', coordinates: [0, 0] } },
};

/** The keys of the look put, with a value each */
const KEYS: Record<string, Partial<FeatureStyle>> = {
  'the color of the line': { strokeColor: '#ff0000' },
  'the width of the line': { strokeWidth: 7 },
  'the color of the area': { fillColor: '#00ff00' },
  'the opacity': { fillOpacity: 0.25, strokeOpacity: 0.5 },
  'the dashes': { lineStyle: 'dashed' },
  'the size of a point': { pointRadius: 9 },
};

/** Builds an instance with a feature `f` of a type, and the reader of its rows as drawn */
function scene(entry: (typeof GEOMETRIES)[string], extra = 0) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  draw.extensions.featureTypes.add({
    type: 'pin',
    geometry: 'Point',
    renderer: { onAdd() {}, draw() {}, onRemove() {} },
  });
  draw.features.create({
    id: 'f',
    type: entry.type as never,
    geometry: entry.geometry as never,
    properties: entry.properties ?? {},
    style: { strokeColor: '#111111', pointColor: '#222222' },
  });
  if (extra > 0) draw.features.createMany(gridPoints(extra));
  instance.map.render();
  const document = drawnRowsOf(engine.context.store.getTables());
  if (!document) throw new Error('no rows');
  const reader = engine.drawn.rows(document);
  return { instance, draw, reader };
}

/** The number, the look and the epoch the reader gives the row of a feature (null for no row) */
function lookOf(reader: DrawnRows, id: string) {
  const place = reader.placeOf(reader.refOfId(id) as number);
  if (!place) return null;
  const number = reader.styleNumberOf(place.group, place.row);
  return {
    number,
    style: reader.styleOf(number) ?? {},
    epoch: reader.styleEpochOf(number),
    notDrawn: reader.notDrawn(place.group, place.row),
    locked: reader.lockedOf(place.group, place.row),
  };
}

/** The ways a look is put over `f`: the edit, the look of the sketch, and the look they put */
const WAYS = {
  'a patch': (look: Partial<FeatureStyle>) => ({
    edit: { kind: 'update', featureId: 'f', patch: { style: look } } as SketchEdit,
    style: undefined,
    put: look,
  }),
  'the look of a sketch': (look: Partial<FeatureStyle>) => ({
    edit: {
      kind: 'transform',
      target: ['f'],
      operation: { kind: 'translate', from: [0, 0], to: [0, 0] },
    } as SketchEdit,
    style: look,
    put: look,
  }),
  both: (look: Partial<FeatureStyle>) => ({
    edit: {
      kind: 'update',
      featureId: 'f',
      patch: { style: { strokeColor: '#0000ff' } },
    } as SketchEdit,
    style: look,
    put: { strokeColor: '#0000ff', ...look },
  }),
};

describe('a look a sketch puts over a row', () => {
  for (const [typeName, entry] of Object.entries(GEOMETRIES)) {
    for (const [keyName, look] of Object.entries(KEYS)) {
      for (const [wayName, way] of Object.entries(WAYS)) {
        it(`is read as the look written: ${typeName}, ${keyName}, ${wayName}`, () => {
          const { draw, reader } = scene(entry);
          const before = lookOf(reader, 'f');
          const { edit, style, put } = way(look);
          draw.sketches.add({ id: 's', edit, ...(style && { style }) });
          const drawn = lookOf(reader, 'f');
          const rendered = draw.rendered.get('f')?.style;
          draw.sketches.remove('s');
          // Removed, the row has its number of the document again
          expect(lookOf(reader, 'f')).toEqual(before);
          draw.features.update('f', { style: put });
          const after = lookOf(reader, 'f');
          if (typeName === 'a type drawn one at a time') {
            // Its feature is drawn one at a time, with the look put
            expect(rendered).toEqual(draw.features.get('f')?.style);
            return;
          }
          expect(drawn?.style).toEqual(after?.style);
          expect(drawn?.number).toBeLessThanOrEqual(-2);
          expect(rendered).toEqual(draw.features.get('f')?.style);
        });
      }
    }
  }
});

/** The writes of the document while a sketch puts a look over `f` (`g` has another look) */
const WRITES: Record<string, (draw: Draw) => void> = {
  'its shape': (draw) =>
    draw.features.update('f', {
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [2, 2],
        ],
      },
    }),
  'its look': (draw) => draw.features.update('f', { style: { strokeWidth: 3 } }),
  'its visibility': (draw) => {
    draw.features.update('f', { visible: false });
    draw.features.update('f', { visible: true });
  },
  'its lock': (draw) => draw.features.update('f', { locked: true }),
  'its deletion': (draw) => draw.features.delete('f'),
  'the number of its look given to another look': (draw) => {
    // No row keeps the look of f, which another look then takes
    draw.features.update('f', { style: { strokeColor: '#333333' } });
    draw.features.update('g', { style: { strokeColor: '#444444', strokeWidth: 11 } });
    draw.features.create({
      id: 'h',
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [5, 5],
          [6, 6],
        ],
      },
      style: { strokeColor: '#555555' },
    });
  },
};

/** The kinds of sketches that put a look over `f` */
const KINDS: Record<string, { edit: SketchEdit; style?: Partial<FeatureStyle> }> = {
  'a move': {
    edit: {
      kind: 'transform',
      target: ['f'],
      operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
    },
    style: { strokeColor: '#ff00ff' },
  },
  'vertices placed': {
    edit: {
      kind: 'placeVertices',
      vertices: [{ featureId: 'f', vertex: { ring: 0, index: 0 }, position: [0.5, 0.5] }],
    },
    style: { strokeColor: '#ff00ff' },
  },
  'a patch': {
    edit: { kind: 'update', featureId: 'f', patch: { style: { strokeColor: '#ff00ff' } } },
  },
};

describe('the look of a row a sketch puts a look over, while the document writes it', () => {
  for (const [kindName, { edit, style }] of Object.entries(KINDS)) {
    for (const [writeName, write] of Object.entries(WRITES)) {
      it(`is that of the document with the look put: ${kindName}, ${writeName}`, () => {
        const { draw, reader } = scene(GEOMETRIES.LineString);
        draw.features.create({
          id: 'g',
          type: 'LineString',
          geometry: {
            type: 'LineString',
            coordinates: [
              [3, 3],
              [4, 4],
            ],
          },
          style: { strokeColor: '#111111', pointColor: '#222222' },
        });
        draw.sketches.add({ id: 's', edit, ...(style && { style }) });
        // What each number was read as: read again with the same epoch, the same look
        const seen = new Map<number, { epoch: number; style: unknown }>();
        const check = () => {
          for (const id of ['f', 'g', 'h']) {
            const look = lookOf(reader, id);
            if (!look) continue;
            const before = seen.get(look.number);
            if (before && before.epoch === look.epoch) expect(look.style).toEqual(before.style);
            seen.set(look.number, { epoch: look.epoch, style: look.style });
          }
        };
        check();
        write(draw);
        check();
        const feature = draw.features.get('f');
        const look = lookOf(reader, 'f');
        if (!feature) {
          expect(draw.rendered.get('f')).toBeUndefined();
          return;
        }
        // A locked feature is drawn as the document holds it
        const put = feature.locked ? {} : { strokeColor: '#ff00ff' };
        const expected = mergedRecord(feature.style as Record<string, unknown>, put);
        expect(look?.style).toEqual(expected);
        expect(draw.rendered.get('f')?.style).toEqual(expected);
        draw.sketches.remove('s');
        check();
        expect(lookOf(reader, 'f')?.style).toEqual(feature.style);
      });
    }
  }
});

describe('a patch that gives the visibility or the lock of a row', () => {
  const STATES = {
    'hides a row shown': { visible: false, patch: { visible: false }, notDrawn: true },
    // A feature the document hides is drawn by no sketch
    'does not show a row hidden by itself': {
      visible: true,
      patch: { visible: true },
      notDrawn: true,
    },
    'locks a row': { visible: true, patch: { locked: true }, notDrawn: false },
  } as const;
  for (const [name, { patch, notDrawn }] of Object.entries(STATES)) {
    it(`is read in the state of the row: ${name}`, () => {
      const { draw, reader } = scene(GEOMETRIES.LineString);
      const hidden = name === 'does not show a row hidden by itself';
      if (hidden) draw.features.update('f', { visible: false });
      instancesRender(draw);
      const before = lookOf(reader, 'f');
      draw.sketches.add({ id: 's', edit: { kind: 'update', featureId: 'f', patch } });
      const drawn = lookOf(reader, 'f');
      expect(drawn?.notDrawn).toBe(notDrawn);
      if (notDrawn) expect(draw.rendered.get('f')).toBeUndefined();
      if ('locked' in patch) expect(drawn?.locked).toBe(true);
      draw.sketches.remove('s');
      expect(lookOf(reader, 'f')).toEqual(before);
    });
  }

  it('locks a row and still draws the look and the shape of the patch on it', () => {
    const { draw, reader } = scene(GEOMETRIES.LineString);
    const geometry = {
      type: 'LineString' as const,
      coordinates: [
        [0, 0],
        [3, 3],
      ],
    };
    const look = { strokeColor: '#00ffff', strokeWidth: 6 };
    draw.sketches.add({
      id: 's',
      edit: { kind: 'update', featureId: 'f', patch: { locked: true, style: look, geometry } },
    });
    const drawn = lookOf(reader, 'f');
    // The lock of the patch shows in the state of the row, and is not the lock of the document
    // that draws a feature as the document holds it
    expect(drawn?.locked).toBe(true);
    expect(drawn?.style).toEqual({ strokeColor: '#00ffff', pointColor: '#222222', strokeWidth: 6 });
    const rendered = draw.rendered.get('f');
    expect(rendered?.locked).toBe(true);
    expect(rendered?.style).toEqual(drawn?.style);
    expect(rendered?.geometry).toEqual(geometry);
  });

  it('does not show a row its group hides', () => {
    const { draw, reader } = scene(GEOMETRIES.LineString);
    draw.groups.create({ id: 'g1', featureIds: ['f'] });
    draw.groups.update('g1', { visible: false });
    draw.sketches.add({
      id: 's',
      edit: { kind: 'update', featureId: 'f', patch: { visible: true } },
    });
    expect(lookOf(reader, 'f')?.notDrawn).toBe(true);
  });
});

/** Renders the map stub of the last instance, so that the rows written are taken in */
function instancesRender(_draw: Draw): void {
  instances[instances.length - 1]?.map.render();
}

describe('the work of a look put over one row of many', () => {
  /** The rows the drawing packs or writes in place, and the chunks it builds, in one frame */
  function drawingWork(instance: Instance, write: () => void) {
    const renderer = instance.engine.customLayer.getTableRenderer();
    if (!renderer) throw new Error('the instance draws no rows');
    // Drawn until no work is left, so that the frame counts only what the write changed
    for (let frame = 0; frame < 30 && instance.draw.hasPendingWork(); frame++)
      instance.map.render();
    expect(instance.draw.hasPendingWork(), 'work left before the write').toBe(false);
    const before = { ...renderer.stats };
    write();
    instance.map.render();
    return {
      rows: renderer.stats.rowsPacked - before.rowsPacked,
      chunks: renderer.stats.chunksBuilt - before.chunksBuilt,
    };
  }

  /** The rows told written and the work of the drawing while a sketch puts a look, then again */
  function told(size: number) {
    const { draw, reader, instance } = scene(GEOMETRIES.Point, size);
    const writes: InPlaceRowWrite[] = [];
    const stop = reader.onRowsWritten((_layerId, rows) => writes.push(...rows));
    const add = () =>
      draw.sketches.add({
        id: 's',
        edit: { kind: 'transform', target: ['f'], operation: zero() },
        style: { pointRadius: 9 },
      });
    const drawn = drawingWork(instance, add);
    const added = writes.length;
    const number = lookOf(reader, 'f')?.number;
    writes.length = 0;
    // Added again with the same look in a new object
    const drawnAgain = drawingWork(instance, add);
    const again = writes.map((write) => write.what & ROW_WRITE_STYLE);
    const numberAgain = lookOf(reader, 'f')?.number;
    stop();
    return { added, drawn, again, drawnAgain, same: number === numberAgain };
  }
  const zero = () => ({
    kind: 'translate' as const,
    from: [0, 0] as [number, number],
    to: [0, 0] as [number, number],
  });

  it('rewrites that row alone, and nothing of the looks when the look is the same', {
    timeout: testTimeout(60_000),
  }, () => {
    // The clock stopped: the frames that draw the rows first do not depend on the machine
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const small = told(1_000);
    const large = told(100_000);
    for (const work of [small, large]) {
      expect(work.added).toBe(1);
      expect(work.drawn).toEqual({ rows: 1, chunks: 0 });
      expect(work.same).toBe(true);
    }
    expect(large.again).toEqual([0]);
    expect(large.again).toEqual(small.again);
    expect(large.drawnAgain).toEqual(small.drawnAgain);
    // Added again, the sketch writes the shape of its row again (not its look): that row alone
    expect(large.drawnAgain).toEqual({ rows: 1, chunks: 0 });
  });
});

describe('the number of a look put over a row whose number of the document is given again', () => {
  it('has another epoch once that number holds another look', () => {
    const { draw, reader, instance } = scene(GEOMETRIES.LineString);
    const document = drawnRowsOf(instance.engine.context.store.getTables()) as DrawnRows;
    draw.sketches.add({
      id: 's',
      edit: {
        kind: 'transform',
        target: ['f', 'h'],
        operation: { kind: 'translate', from: [0, 0], to: [0, 0] },
      },
      style: { strokeWidth: 5 },
    });
    const baseOf = (id: string) => {
      const place = document.placeOf(document.refOfId(id) as number);
      return place ? document.styleNumberOf(place.group, place.row) : undefined;
    };
    const first = lookOf(reader, 'f');
    const base = baseOf('f');
    // No row keeps the look of f, then h takes its number with another look
    draw.features.update('f', { style: { strokeColor: '#333333' } });
    draw.features.create({
      id: 'h',
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [5, 5],
          [6, 6],
        ],
      },
      style: { strokeColor: '#555555' },
    });
    expect(baseOf('h')).toBe(base);
    const now = lookOf(reader, 'h');
    expect(now?.number).toBe(first?.number);
    expect(now?.style).toEqual({ strokeColor: '#555555', strokeWidth: 5 });
    expect(now?.epoch).not.toBe(first?.epoch);
  });
});
