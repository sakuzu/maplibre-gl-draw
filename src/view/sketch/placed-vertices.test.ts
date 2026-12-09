// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes as they are drawn with a sketch of vertices: the rows and the features it names are
 * drawn with the geometry the document holds, the vertices placed by the rules the drag of the
 * vertices writes them with (`placeVertices`), and the rows whose drawing it changes are told
 * with the rows written in place
 */

import { describe, expect, it } from 'vitest';
import { connectSketchWrites } from '../../api/impl/engine.js';
import { getBoundingBox } from '../../shared/utils/feature-bbox.js';
import { placeVertices, type VertexPlacement } from '../../shared/utils/vertex-placements.js';
import {
  type DrawnRows,
  drawnRowsOf,
  type InPlaceRowWrite,
} from '../../store/built-in/drawn-rows.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { isFeatureLocked } from '../../store/lock.js';
import type { Feature } from '../../store/types.js';
import {
  builtInFields,
  createTestEdits,
  documentSketches,
  testDrawnShapes,
} from '../../test-utils.js';
import { createDrawnShapes } from './drawn-shapes.js';

const LAYER = 'l1';

/** A feature of the layer */
function feature(id: string, geometry: Feature['geometry']): Feature {
  return {
    id,
    type: geometry.type as Feature['type'],
    geometry,
    layerId: LAYER,
    groupId: undefined,
    properties: {},
    style: {},
    visible: true,
    locked: false,
  };
}

/** A feature of each type of geometry with vertices: their rings closed, a hole, parts */
const FEATURES: readonly Feature[] = [
  feature('pt', { type: 'Point', coordinates: [139.7, 35.6] }),
  feature('ln', {
    type: 'LineString',
    coordinates: [
      [139.71, 35.61],
      [139.72, 35.615],
      [139.73, 35.6],
    ],
  }),
  feature('pg', {
    type: 'Polygon',
    coordinates: [
      [
        [139.7, 35.62],
        [139.71, 35.62],
        [139.71, 35.63],
        [139.7, 35.63],
        [139.7, 35.62],
      ],
      [
        [139.702, 35.622],
        [139.702, 35.625],
        [139.705, 35.625],
        [139.702, 35.622],
      ],
    ],
  }),
  feature('mpt', {
    type: 'MultiPoint',
    coordinates: [
      [139.6, 35.5],
      [139.61, 35.51],
    ],
  }),
  feature('mln', {
    type: 'MultiLineString',
    coordinates: [
      [
        [139.62, 35.5],
        [139.63, 35.5],
      ],
      [
        [139.62, 35.52],
        [139.63, 35.52],
        [139.64, 35.53],
      ],
    ],
  }),
  feature('mpg', {
    type: 'MultiPolygon',
    coordinates: [
      [
        [
          [139.74, 35.6],
          [139.75, 35.6],
          [139.75, 35.61],
          [139.74, 35.6],
        ],
      ],
      [
        [
          [139.76, 35.6],
          [139.77, 35.6],
          [139.77, 35.61],
          [139.76, 35.6],
        ],
      ],
    ],
  }),
];

/** The vertices placed of each feature: moved, added, on a closing position, in another part */
const PLACES: Record<string, Omit<VertexPlacement, 'featureId'>[]> = {
  pt: [{ vertex: { ring: 0, index: 0 }, position: [139.8, 35.7] }],
  ln: [
    { vertex: { ring: 0, index: 1 }, position: [139.725, 35.62] },
    { vertex: { ring: 0, index: 2 }, position: [139.715, 35.605], added: true },
  ],
  pg: [
    { vertex: { ring: 0, index: 0 }, position: [139.69, 35.61] },
    { vertex: { ring: 1, index: 3 }, position: [139.704, 35.623], added: true },
  ],
  mpt: [{ vertex: { part: 1, ring: 0, index: 0 }, position: [139.65, 35.55] }],
  mln: [
    { vertex: { part: 1, ring: 0, index: 2 }, position: [139.65, 35.54] },
    { vertex: { part: 0, ring: 0, index: 1 }, position: [139.625, 35.49], added: true },
  ],
  mpg: [
    { vertex: { part: 1, ring: 0, index: 3 }, position: [139.765, 35.59], added: true },
    { vertex: { part: 1, ring: 0, index: 1 }, position: [139.78, 35.6] },
  ],
};

/** The placements of the features */
const PLACEMENTS: VertexPlacement[] = Object.entries(PLACES).flatMap(([featureId, places]) =>
  places.map((place) => ({ featureId, ...place })),
);

/** A document of the features, and the reader of its rows */
function documentOf(
  features: readonly Feature[] = FEATURES,
  valuesPerPosition: 2 | 3 | 4 = 2,
  thirdValue: 'height' | 'measure' = 'height',
): {
  store: InstanceDocument;
  reader: DrawnRows;
  edits: ReturnType<typeof createTestEdits>['edits'];
} {
  const { store, rows, edits } = createTestEdits();
  rows.createLayer(
    {
      id: LAYER,
      name: LAYER,
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
    } as Parameters<typeof rows.createLayer>[0],
    { valuesPerPosition, thirdValue },
  );
  for (const f of features) store.createFeature(f);
  const reader = drawnRowsOf(store.getTables());
  if (!reader) throw new Error('the document has no rows');
  return { store, reader, edits };
}

/** The place of the row of a feature */
function placeOf(reader: DrawnRows, id: string) {
  const place = reader.placeOf(reader.refOfId(id) as number);
  if (!place) throw new Error(`no row of ${id}`);
  return place;
}

/** The positions of the row of a feature, every value of each, as a reader reads them */
function positionsOf(reader: DrawnRows, id: string): unknown {
  const { group, row } = placeOf(reader, id);
  const geometry = reader.geometryOf(group, row);
  if (!geometry) throw new Error(`no geometry of ${id}`);
  return geometry.reader.fullCoordinatesOf(geometry.at);
}

describe('the shapes as they are drawn with a sketch of vertices', () => {
  it('give the rows and the features with the vertices placed as the drag writes them', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    const drawn = shapes.rows(reader);
    sketches.put({ id: 's', edit: { kind: 'placeVertices', vertices: PLACEMENTS } });

    // The document with the vertices written as the drag writes them
    const twin = documentOf();
    for (const f of FEATURES) {
      const geometry = placeVertices(f.geometry, PLACES[f.id]);
      expect(geometry, f.id).not.toBe(f.geometry);
      twin.store.updateFeature(f.id, { geometry });
    }

    for (const f of FEATURES) {
      expect(positionsOf(drawn, f.id), f.id).toEqual(positionsOf(twin.reader, f.id));
      expect(shapes.over(store.getFeature(f.id))?.geometry, f.id).toEqual(
        twin.store.getFeature(f.id)?.geometry,
      );
      // The document is as it was
      expect(store.getFeature(f.id)?.geometry, f.id).toEqual(f.geometry);
    }
  });

  it('give a line of a layer with heights as the drag writes it: a vertex moved keeps its height', () => {
    const line = feature('ln3', {
      type: 'LineString',
      coordinates: [
        [139.71, 35.64, 10],
        [139.72, 35.645, 20],
        [139.73, 35.64, 30],
      ],
    });
    const places: Omit<VertexPlacement, 'featureId'>[] = [
      { vertex: { ring: 0, index: 1 }, position: [139.725, 35.65] },
    ];
    const { store, reader } = documentOf([line], 3);
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    const drawn = shapes.rows(reader);
    sketches.put({
      id: 's',
      edit: {
        kind: 'placeVertices',
        vertices: places.map((place) => ({ featureId: 'ln3', ...place })),
      },
    });
    const twin = documentOf([line], 3);
    twin.store.updateFeature('ln3', { geometry: placeVertices(line.geometry, places) });

    const written = [
      [139.71, 35.64, 10],
      [139.725, 35.65, 20],
      [139.73, 35.64, 30],
    ];
    expect(positionsOf(twin.reader, 'ln3')).toEqual(written);
    expect(positionsOf(drawn, 'ln3')).toEqual(written);
    expect(shapes.over(store.getFeature('ln3'))?.geometry).toEqual({
      type: 'LineString',
      coordinates: written,
    });
  });

  /**
   * The layers with heights or measures, and the values a feature of each gives its `n`th
   * position (from 1, in the order of its parts, rings and positions)
   */
  const LAYERS_WITH_VALUES: {
    name: string;
    valuesPerPosition: 3 | 4;
    thirdValue: 'height' | 'measure';
    values: (n: number) => number[];
  }[] = [
    { name: 'heights', valuesPerPosition: 3, thirdValue: 'height', values: (n) => [10 * n] },
    { name: 'measures', valuesPerPosition: 3, thirdValue: 'measure', values: (n) => [10 * n] },
    {
      name: 'heights and measures',
      valuesPerPosition: 4,
      thirdValue: 'height',
      values: (n) => [10 * n, 100 * n],
    },
  ];

  /**
   * A feature with values past the longitude and the latitude of each position: those of its
   * `n`th position, and on the closing position of a closed ring, those of its first
   */
  function withValues(f: Feature, values: (n: number) => number[]): Feature {
    let n = 0;
    const ring = (positions: number[][]): number[][] => {
      const out = positions.map((p) => [p[0], p[1], ...values(++n)]);
      const last = positions.length - 1;
      const first = positions[0];
      if (last > 0 && positions[last][0] === first[0] && positions[last][1] === first[1]) {
        out[last] = [first[0], first[1], ...out[0].slice(2)];
      }
      return out;
    };
    const g = f.geometry;
    const coordinates =
      g.type === 'Point'
        ? ring([g.coordinates])[0]
        : g.type === 'MultiPoint'
          ? g.coordinates.map((p) => ring([p])[0])
          : g.type === 'LineString'
            ? ring(g.coordinates)
            : g.type === 'MultiLineString' || g.type === 'Polygon'
              ? g.coordinates.map(ring)
              : g.type === 'MultiPolygon'
                ? g.coordinates.map((rings) => rings.map(ring))
                : [];
    return { ...f, geometry: { type: g.type, coordinates } as Feature['geometry'] };
  }

  for (const layer of LAYERS_WITH_VALUES) {
    it(`give the shapes of a layer with ${layer.name} as the drag writes them: a vertex added takes the means of the segment`, () => {
      const features = FEATURES.map((f) => withValues(f, layer.values));
      const { store, reader } = documentOf(features, layer.valuesPerPosition, layer.thirdValue);
      const sketches = documentSketches(store);
      const shapes = testDrawnShapes(sketches);
      const drawn = shapes.rows(reader);
      sketches.put({ id: 's', edit: { kind: 'placeVertices', vertices: PLACEMENTS } });

      // The document with the vertices written as the drag writes them: the layer takes them
      const twin = documentOf(features, layer.valuesPerPosition, layer.thirdValue);
      for (const f of features) {
        twin.store.updateFeature(f.id, { geometry: placeVertices(f.geometry, PLACES[f.id]) });
      }
      for (const f of features) {
        expect(positionsOf(drawn, f.id), f.id).toEqual(positionsOf(twin.reader, f.id));
        expect(shapes.over(store.getFeature(f.id))?.geometry, f.id).toEqual(
          twin.store.getFeature(f.id)?.geometry,
        );
      }

      // The values of the vertices added: the means of the two vertices of the segment, in the
      // middle of a line, on the closing segment of a ring, in a part past the first
      const mean = (a: number, b: number) =>
        layer.values(a).map((v, k) => (v + layer.values(b)[k]) / 2);
      const valuesOf = (id: string, at: (c: unknown) => number[]) =>
        at((twin.store.getFeature(id)?.geometry as { coordinates?: unknown })?.coordinates).slice(
          2,
        );
      // ln: between its 2nd and its 3rd positions; its 2nd, moved, keeps its own
      expect(valuesOf('ln', (c) => (c as number[][])[2])).toEqual(mean(2, 3));
      expect(valuesOf('ln', (c) => (c as number[][])[1])).toEqual(layer.values(2));
      // pg: the hole (its 6th to 9th positions), between its 3rd vertex and its closing position
      expect(valuesOf('pg', (c) => (c as number[][][])[1][3])).toEqual(mean(8, 6));
      // mln: the first part, between its two positions
      expect(valuesOf('mln', (c) => (c as number[][][])[0][1])).toEqual(mean(1, 2));
      // mpg: the second part (its 5th to 8th positions), on the closing segment
      expect(valuesOf('mpg', (c) => (c as number[][][][])[1][0][3])).toEqual(mean(7, 5));
      // The drawn rows have the same values
      expect((positionsOf(drawn, 'pg') as number[][][])[1][3]).toEqual([
        139.704,
        35.623,
        ...mean(8, 6),
      ]);
    });
  }

  it('place the vertices on the geometry the document holds at every draw', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    const drawn = shapes.rows(reader);
    sketches.put({
      id: 's',
      edit: { kind: 'placeVertices', vertices: [{ featureId: 'ln', ...PLACES.ln[0] }] },
    });
    // Another edit moves the first vertex meanwhile
    store.updateFeature('ln', {
      geometry: {
        type: 'LineString',
        coordinates: [
          [139.7, 35.6],
          [139.72, 35.615],
          [139.73, 35.6],
        ],
      },
    });

    const expected = [
      [139.7, 35.6],
      [139.725, 35.62],
      [139.73, 35.6],
    ];
    expect(positionsOf(drawn, 'ln')).toEqual(expected);
    expect(shapes.over(store.getFeature('ln'))?.geometry).toEqual({
      type: 'LineString',
      coordinates: expected,
    });
  });

  it('draw a locked feature as the document holds it, and do not draw it moved', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const shapes = createDrawnShapes({
      sketches,
      fieldsOf: builtInFields,
      isRowLocked: (ref) => store.isRowLocked(ref),
      isFeatureLocked: (f) => isFeatureLocked(f, store),
      rowOf: (id) => store.getTables().getRowRef(id),
      rowsOf: (ids) => store.rowsOfFeatureSet(ids),
      featureOf: (id) => store.getFeature(id),
      indexedBoxOf: (feature) => getBoundingBox(feature),
    });
    const drawn = shapes.rows(reader);
    sketches.put({ id: 's', edit: { kind: 'placeVertices', vertices: PLACEMENTS } });
    store.updateFeature('ln', { locked: true });

    expect(positionsOf(drawn, 'ln')).toEqual(positionsOf(reader, 'ln'));
    const locked = store.getFeature('ln');
    expect(shapes.over(locked)).toBe(locked);
    // The locked feature is drawn where the document holds it; the others elsewhere, where the
    // hits read them
    expect(shapes.drawsElsewhere('ln')).toBe(false);
    for (const id of ['mln', 'mpg', 'mpt', 'pg', 'pt'])
      expect(shapes.drawsElsewhere(id)).toBe(true);
    // No drag of this client moves a feature whose vertices are placed: snapping keeps it
    expect(shapes.draggedHere.has('pg')).toBe(false);
  });

  it('give the box of the index with the positions the vertices are placed at', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const drawn = testDrawnShapes(sketches).rows(reader);
    sketches.put({
      id: 's',
      edit: {
        kind: 'placeVertices',
        vertices: [{ featureId: 'ln', vertex: { ring: 0, index: 2 }, position: [139.9, 35.9] }],
      },
    });
    const { group, row } = placeOf(drawn, 'ln');
    const box = new Float64Array(4);
    expect(drawn.indexedBox(group, row, box)).toBe(true);
    expect(box[2]).toBe(139.9);
    expect(box[3]).toBe(35.9);
    const drawnBox = new Float64Array(4);
    expect(drawn.boxOf(group, row, drawnBox)).toBe(true);
    expect([...drawnBox]).toEqual([139.71, 35.61, 139.9, 35.9]);
  });

  it('tell the rows a sketch of vertices draws, of another shape when it adds a vertex', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const drawn = testDrawnShapes(sketches, store).rows(reader);
    const told: InPlaceRowWrite[] = [];
    drawn.onRowsWritten((_layer, rows) => told.push(...rows));
    const moved: VertexPlacement = { featureId: 'ln', ...PLACES.ln[0] };
    const added: VertexPlacement = { featureId: 'ln', ...PLACES.ln[1] };

    sketches.put({ id: 's', edit: { kind: 'placeVertices', vertices: [moved] } });
    expect(told.map((write) => write.sameShape)).toEqual([true]);
    sketches.put({ id: 's', edit: { kind: 'placeVertices', vertices: [moved, added] } });
    sketches.put({ id: 's', edit: { kind: 'placeVertices', vertices: [moved, added] } });
    sketches.remove('s');
    expect(told.map((write) => write.sameShape)).toEqual([true, false, false, false]);
  });

  it('draw a feature the write of the sketch wrote as the document holds it', () => {
    const { store, reader, edits } = documentOf();
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    connectSketchWrites(store, sketches, shapes, builtInFields);
    const drawn = shapes.rows(reader);
    const operationId = edits.takeOperationId();
    sketches.put({
      id: 's',
      edit: { kind: 'placeVertices', vertices: PLACEMENTS },
      drag: { operationId: operationId, rows: null },
    });
    sketches.markBeingWritten('s');
    const geometry = placeVertices(store.getFeature('ln')?.geometry as Feature['geometry'], [
      { vertex: { ring: 0, index: 0 }, position: [139.0, 35.0] },
    ]);
    store.transact(() => store.updateFeature('ln', { geometry }), undefined, { operationId });

    expect(positionsOf(drawn, 'ln')).toEqual(positionsOf(reader, 'ln'));
    const written = store.getFeature('ln');
    expect(shapes.over(written)).toBe(written);
    // The others are drawn as the sketch places them until it goes
    expect(positionsOf(drawn, 'pg')).not.toEqual(positionsOf(reader, 'pg'));
  });
});
