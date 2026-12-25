// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes as they are drawn: a feature a sketch moves is drawn, row and feature, with the
 * positions `features.translate` writes for the same move, and the rows whose drawing a sketch
 * changes are told with the rows written in place
 */

import { describe, expect, it, vi } from 'vitest';
import type { FeatureTypeDefinition } from '../../api/extension/feature-type.js';
import type { ExtensionsCollections } from '../../api/extensions.js';
import { connectSketchWrites } from '../../api/impl/engine.js';
import { registeredTypeOf } from '../../api/impl/extensions.js';
import { createFeatures, createTransformStarter } from '../../api/impl/features.js';
import { type FeatureSample, sampleOf } from '../../shared/feature-sample.js';
import { createFieldsResolver } from '../../shared/transform-fields.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { getBoundingBox } from '../../shared/utils/feature-bbox.js';
import {
  type DrawnRows,
  drawnRowsOf,
  type GroupVersion,
  type GroupVersionReceiver,
  type InPlaceRowWrite,
  type RowGeometryAt,
} from '../../store/built-in/drawn-rows.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { isFeatureLocked } from '../../store/lock.js';
import type { Feature, Layer } from '../../store/types.js';
import {
  builtInFields,
  changeOf,
  createResourceDeps,
  createTestEdits,
  documentSketches,
  NO_LOCKS,
  testDrawnShapes,
  testFeatureBulk,
} from '../../test-utils.js';
import { createDrawnShapes } from './drawn-shapes.js';

const LAYER = 'l1';

/**
 * The features of the documents: a point, a line, a polygon with a hole, two polygons, and lines
 * of heights, of a vertex without one, and of measures alone
 */
const FEATURES: readonly Feature[] = [
  {
    id: 'pt',
    type: 'Point',
    geometry: { type: 'Point', coordinates: [139.7, 35.6] },
  },
  {
    id: 'ln',
    type: 'LineString',
    geometry: {
      type: 'LineString',
      coordinates: [
        [139.71, 35.61],
        [139.72, 35.615],
        [139.73, 35.6],
      ],
    },
  },
  {
    id: 'pg',
    type: 'Polygon',
    geometry: {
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
    },
  },
  {
    id: 'mpg',
    type: 'MultiPolygon',
    geometry: {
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
    },
  },
  {
    id: 'high',
    type: 'LineString',
    axes: { z: 'h' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [139.71, 35.65, 10],
        [139.72, 35.655, Number.NaN],
        [139.73, 35.65, 30],
      ],
    },
  },
  {
    id: 'measured',
    type: 'LineString',
    axes: { m: 'km' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [139.71, 35.66, Number.NaN, 0],
        [139.72, 35.665, Number.NaN, 1.5],
      ],
    },
  },
].map((f) => ({
  ...f,
  layerId: LAYER,
  groupId: undefined,
  properties: {},
  style: {},
  visible: true,
  locked: false,
})) as Feature[];

/** Where the move goes from and to */
const FROM: [number, number] = [139.705, 35.605];
const TO: [number, number] = [139.8, 35.4];
const MOVE: TransformOperation = { kind: 'translate', from: FROM, to: TO };

/** A document of the features, and the reader of its rows */
function documentOf(): {
  store: InstanceDocument;
  reader: DrawnRows;
  edits: ReturnType<typeof createTestEdits>['edits'];
} {
  const { store, edits } = createTestEdits();
  store.createLayer({
    id: LAYER,
    name: LAYER,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  for (const feature of FEATURES) store.createFeature(feature);
  const reader = drawnRowsOf(store.getTables());
  if (!reader) throw new Error('the document has no rows');
  return { store, reader, edits };
}

/** The positions of the row of a feature, every value of each, as a reader reads them */
function positionsOf(reader: DrawnRows, id: string): unknown {
  const ref = reader.refOfId(id) as number;
  const place = reader.placeOf(ref);
  if (!place) throw new Error(`no row of ${id}`);
  const geometry = reader.geometryOf(place.group, place.row);
  if (!geometry) throw new Error(`no geometry of ${id}`);
  return geometry.reader.fullCoordinatesOf(geometry.at);
}

/** The document after `features.translate` wrote the move */
async function written(): Promise<{ store: InstanceDocument; reader: DrawnRows }> {
  const twin = documentOf();
  const features = createFeatures(createResourceDeps(twin.store), testFeatureBulk(twin.edits));
  await features.translate(
    FEATURES.map((f) => f.id),
    { from: FROM, to: TO },
  );
  return twin;
}

describe('the shapes as they are drawn', () => {
  it('give the rows a sketch moves with the positions features.translate writes', async () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const drawn = testDrawnShapes(sketches).rows(reader);
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: FEATURES.map((f) => f.id), operation: MOVE },
    });
    const after = await written();

    for (const { id } of FEATURES) {
      expect(positionsOf(drawn, id), id).toEqual(positionsOf(after.reader, id));
      // The document is as it was
      expect(positionsOf(reader, id), id).not.toEqual(positionsOf(after.reader, id));
    }
  });

  it('give the features a sketch moves with the geometry features.translate writes', async () => {
    const { store } = documentOf();
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: FEATURES.map((f) => f.id), operation: MOVE },
    });
    const after = await written();

    for (const { id } of FEATURES) {
      const feature = store.getFeature(id);
      expect(shapes.over(feature)?.geometry, id).toEqual(after.store.getFeature(id)?.geometry);
      expect(shapes.over(feature), id).toEqual({
        ...feature,
        geometry: after.store.getFeature(id)?.geometry,
      });
    }
  });

  it('keep the values of a position of a feature past its longitude and its latitude', () => {
    const { store } = documentOf();
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['pt'], operation: MOVE } });
    const flat = shapes.over(store.getFeature('pt'))?.geometry as { coordinates: number[] };
    const raised = shapes.over({
      ...(store.getFeature('pt') as Feature),
      geometry: { type: 'Point', coordinates: [139.7, 35.6, 12] },
    }).geometry as { coordinates: number[] };

    expect(raised.coordinates).toEqual([...flat.coordinates, 12]);
  });

  it('give the rows and the features no sketch moves as the document holds them', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    const drawn = shapes.rows(reader);
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['pt'], operation: MOVE } });

    const ref = reader.refOfId('ln') as number;
    const place = reader.placeOf(ref);
    if (!place) throw new Error('no row');
    expect(drawn.geometryOf(place.group, place.row)?.reader).toBe(
      reader.geometryOf(place.group, place.row)?.reader,
    );
    const feature = store.getFeature('ln');
    expect(shapes.over(feature)).toBe(feature);
    expect(shapes.rows(reader)).toBe(drawn);
  });

  it('draw a row with the geometry of a patch that fits its own axes, whatever those beside it', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const shapes = testDrawnShapes(sketches);
    const drawn = shapes.rows(reader);
    const none = Number.NaN;
    /** Puts a patch over a feature: whether the row and the feature are drawn with it */
    const patched = (featureId: string, coordinates: (number | null)[][]) => {
      const edit = {
        kind: 'update' as const,
        featureId,
        patch: {
          geometry: { type: 'LineString' as const, coordinates: coordinates as number[][] },
        },
      };
      sketches.put({ id: 's', edit });
      const ref = reader.refOfId(featureId) as number;
      const { group, row } = reader.placeOf(ref) as NonNullable<ReturnType<DrawnRows['placeOf']>>;
      const { reader: form, at } = drawn.geometryOf(group, row) as RowGeometryAt;
      const line = form.fullCoordinatesOf(at) as number[][];
      const feature = shapes.over(store.getFeature(featureId) as Feature);
      return {
        row: line.map((position) => position.slice(0, 2)),
        feature: (feature.geometry as { coordinates: number[][] }).coordinates.map((position) =>
          position.slice(0, 2),
        ),
        line,
      };
    };
    const flat = [
      [0, 0],
      [9, 9],
    ];
    // Beside rows of heights and of measures, whose page is read with four values
    const drawnFlat = patched('ln', flat);
    expect(drawnFlat.row).toEqual(flat);
    expect(drawnFlat.feature).toEqual(flat);
    // Three values do not fit a row without axes
    const refused = patched('ln', [
      [0, 0, 1],
      [9, 9, 1],
    ]);
    expect(refused.row).toEqual(refused.feature);
    expect(refused.row).not.toEqual(flat);
    // A height given as null is not there, and not 0
    const high = patched('high', [
      [0, 0, null],
      [9, 9, 4],
    ]);
    expect(high.row).toEqual(flat);
    expect(high.line.map((position) => position[2])).toEqual([none, 4]);
  });

  it('give the box of the positions of a row a sketch moves', async () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const drawn = testDrawnShapes(sketches).rows(reader);
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['pg'], operation: MOVE } });
    const after = await written();

    const boxOf = (rows: DrawnRows) => {
      const place = rows.placeOf(rows.refOfId('pg') as number);
      if (!place) throw new Error('no row');
      const out = new Float64Array(4);
      expect(rows.boxOf(place.group, place.row, out)).toBe(true);
      return [...out];
    };
    expect(boxOf(drawn)).toEqual(boxOf(after.reader));
  });

  it('draw a feature the write of a sketch wrote as the document holds it', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const drawn = testDrawnShapes(sketches).rows(reader);
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['pt', 'ln'], operation: MOVE },
      drag: { operationId: 5, rows: null },
    });
    sketches.markBeingWritten('s');
    sketches.noteChange(changeOf(5, ['pt'], (id) => store.getTables().getRowRef(id)));

    expect(positionsOf(drawn, 'pt')).toEqual(positionsOf(reader, 'pt'));
    expect(positionsOf(drawn, 'ln')).not.toEqual(positionsOf(reader, 'ln'));
  });

  it('tell the rows whose drawing a sketch changed as rows whose positions were written', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const drawn = testDrawnShapes(sketches, store).rows(reader);
    const told: Array<[string, InPlaceRowWrite[]]> = [];
    const stop = drawn.onRowsWritten((layerId, writes) => told.push([layerId, [...writes]]));
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['pt', 'pg'], operation: MOVE } });

    const placeOf = (id: string) => reader.placeOf(reader.refOfId(id) as number);
    expect(told).toHaveLength(1);
    const [layerId, writes] = told[0];
    expect(layerId).toBe(LAYER);
    expect(
      writes.map((w) => ({
        row: w.row,
        group: w.group,
        handle: w.handle,
        what: w.what,
        sameShape: w.sameShape,
        from: w.from,
        to: w.to,
      })),
    ).toEqual(
      [
        ['pt', 1],
        ['pg', 9],
      ].map(([id, count]) => ({
        row: placeOf(id as string)?.row,
        group: placeOf(id as string)?.group.handle,
        handle: reader.refOfId(id as string),
        what: writes[0].what,
        sameShape: true,
        from: 0,
        to: count,
      })),
    );

    stop();
    sketches.remove('s');
    expect(told).toHaveLength(1);
  });

  it('draw the rows a sketch names that a lock takes as the document holds them, and tell them at once', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    const shapes = createDrawnShapes({
      sketches,
      fieldsOf: builtInFields,
      isRowLocked: (ref) => store.isRowLocked(ref),
      isFeatureLocked: (feature) => isFeatureLocked(feature, store),
      rowOf: (id) => store.getTables().getRowRef(id),
      rowsOf: (ids) => store.rowsOfFeatureSet(ids),
      featureOf: (id) => store.getFeature(id),
      indexedBoxOf: (feature) => getBoundingBox(feature),
    });
    connectSketchWrites(store, sketches, shapes, builtInFields);
    const drawn = shapes.rows(reader);
    const told: number[] = [];
    drawn.onRowsWritten((_layerId, writes) => told.push(...writes.map((w) => w.handle)));
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['pt', 'ln'], operation: MOVE } });
    const before = positionsOf(reader, 'ln');
    expect(positionsOf(drawn, 'ln')).not.toEqual(before);
    const rowsOf = (...ids: string[]) =>
      ids.map((id) => reader.refOfId(id) as number).sort((a, b) => a - b);

    told.length = 0;
    store.updateLayer(LAYER, { locked: true });
    expect(told.sort((a, b) => a - b)).toEqual(rowsOf('pt', 'ln'));
    expect(positionsOf(drawn, 'ln')).toEqual(before);

    told.length = 0;
    store.updateLayer(LAYER, { locked: false });
    store.updateFeature('ln', { locked: true });
    // The row of the feature is also told by the document, which wrote its lock
    expect(new Set(told)).toEqual(new Set(rowsOf('pt', 'ln')));
    expect(positionsOf(drawn, 'ln')).toEqual(before);
    expect(positionsOf(drawn, 'pt')).not.toEqual(positionsOf(reader, 'pt'));
  });

  it('read only the rows of the groups a next version puts in to tell them again, not every feature a sketch names', () => {
    const { store, reader } = documentOf();
    // Features of another layer, in groups the version does not put in
    store.createLayer({ ...(store.getLayer(LAYER) as Layer), id: 'l2', name: 'l2' });
    const others = Array.from({ length: 50 }, (_, i) => `o${i}`);
    for (const [i, id] of others.entries()) {
      store.createFeature({
        ...FEATURES[0],
        id,
        layerId: 'l2',
        geometry: { type: 'Point', coordinates: [139 + i * 0.001, 35] },
      });
    }
    const sketches = documentSketches(store);
    let attached: GroupVersionReceiver | undefined;
    const base = Object.assign(Object.create(reader) as DrawnRows, {
      attachReceiver: (receiver: GroupVersionReceiver) => {
        attached = receiver;
        return () => {};
      },
    });
    const drawn = testDrawnShapes(sketches).rows(base);
    drawn.attachReceiver({ uploaded: () => true, swapped() {}, dropped() {} });
    const told: string[] = [];
    drawn.onRowsWritten((layerId, writes) => {
      for (const write of writes) told.push(`${layerId}:${reader.idOf(write.handle)}`);
    });
    const place = reader.placeOf(reader.refOfId('pg') as number);
    if (!place || !attached) throw new Error('no row');
    const version = { table: { tableId: LAYER }, groups: [place.group] } as unknown as GroupVersion;
    sketches.put({
      id: 's',
      edit: {
        kind: 'transform',
        target: [...FEATURES.map((f) => f.id), ...others],
        operation: MOVE,
      },
    });
    told.length = 0;
    const read = vi.spyOn(sketches, 'drawnEditOf');
    attached.swapped(version);

    // The rows of the group put in, each read once; those of the other layer are not read
    expect(read.mock.calls.length).toBe(place.group.data.length);
    expect(read.mock.calls.some(([id]) => others.includes(id))).toBe(false);
    const inGroup = Array.from({ length: place.group.data.length }, (_, row) =>
      reader.idOf(reader.refOf(place.group, row)),
    );
    expect(inGroup).toContain('pg');
    expect(told.sort()).toEqual(inGroup.map((id) => `${LAYER}:${id}`).sort());
  });

  it('tell again the rows a sketch draws of the groups a next version puts in', () => {
    const { store, reader } = documentOf();
    const sketches = documentSketches(store);
    let attached: GroupVersionReceiver | undefined;
    const base = Object.assign(Object.create(reader) as DrawnRows, {
      attachReceiver: (receiver: GroupVersionReceiver) => {
        attached = receiver;
        return () => {};
      },
    });
    const drawn = testDrawnShapes(sketches).rows(base);
    const swapped: GroupVersion[] = [];
    drawn.attachReceiver({ uploaded: () => true, swapped: (v) => swapped.push(v), dropped() {} });
    const told: Array<[string, number[]]> = [];
    drawn.onRowsWritten((layerId, writes) =>
      told.push([layerId, writes.map((w) => w.handle).sort((a, b) => a - b)]),
    );
    const place = reader.placeOf(reader.refOfId('pg') as number);
    if (!place || !attached) throw new Error('no row');
    const version = { table: { tableId: LAYER }, groups: [place.group] } as unknown as GroupVersion;

    // Without a sketch, nothing is told again
    attached.swapped(version);
    expect(told).toEqual([]);
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['pg', 'ln'], operation: MOVE } });
    told.length = 0;
    attached.swapped(version);

    expect(swapped).toEqual([version, version]);
    const rowsOf = (id: string) => reader.refOfId(id) as number;
    expect(told).toEqual([[LAYER, [rowsOf('ln'), rowsOf('pg')].sort((a, b) => a - b)]]);
  });
});

// ----------------------------------------------------------------------------
// The fields the types declare
// ----------------------------------------------------------------------------

/** A custom type with every field, and an override of the built-in Image for some of its features */
const TYPES = new Map<string, FeatureTypeDefinition>([
  [
    'sign',
    {
      type: 'sign',
      geometry: 'Point',
      transformFields: {
        rotationDegreesKey: 'angle',
        bearingDegreesKey: 'facing',
        sizeKey: 'k',
        isScaledUniformly: true,
      },
    } as unknown as FeatureTypeDefinition,
  ],
  [
    'Image',
    {
      type: 'Image',
      geometry: 'Point',
      appliesTo: (feature: FeatureSample) => feature.getProperty('kind') === 'arrow',
      transformFields: { bearingDegreesKey: 'facing' },
    } as unknown as FeatureTypeDefinition,
  ],
]);

const FEATURE_TYPES = {
  get: (type: string) => TYPES.get(type),
} as unknown as ExtensionsCollections['featureTypes'];

/** The features of the fields: of each type, with their fields and without them */
const FIELDED: readonly Feature[] = (
  [
    [
      'img',
      'Image',
      [139.7, 35.6],
      { 'maplibre-gl-draw:rotation': 10, 'maplibre-gl-draw:scale': 1.5 },
    ],
    ['img0', 'Image', [139.71, 35.6], {}],
    ['cir', 'Circle', [139.72, 35.6], { 'maplibre-gl-draw:radiusMeters': 100 }],
    ['sign', 'sign', [139.73, 35.61], { angle: 350, facing: 10, k: 2 }],
    ['bare', 'sign', [139.74, 35.61], {}],
    [
      'arrow',
      'Image',
      [139.75, 35.62],
      { kind: 'arrow', facing: 90, 'maplibre-gl-draw:rotation': 10 },
    ],
    ['pt', 'Point', [139.76, 35.62], { 'maplibre-gl-draw:rotation': 5, angle: 7 }],
  ] as const
).map(([id, type, coordinates, properties]) => ({
  id,
  type,
  geometry: { type: 'Point', coordinates: [...coordinates] },
  layerId: LAYER,
  groupId: undefined,
  properties: { ...properties },
  style: {},
  visible: true,
  locked: false,
})) as Feature[];

/** The operations whose fields are compared: a rotation, a scaling and a move */
const FIELD_OPERATIONS: readonly TransformOperation[] = [
  { kind: 'rotate', center: [139.73, 35.6], counterclockwiseDegrees: 30 },
  { kind: 'scale', center: [139.73, 35.6], eastFactor: 3, northFactor: 1, sizeFactor: 2 },
  { kind: 'translate', from: FROM, to: TO },
];

/** A document of the features of the fields, with what draws and writes them */
function fieldedDocument() {
  const { store, edits } = createTestEdits();
  store.createLayer({
    id: LAYER,
    name: LAYER,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  for (const feature of FIELDED) store.createFeature(feature);
  const reader = drawnRowsOf(store.getTables());
  if (!reader) throw new Error('the document has no rows');
  const fieldsOf = createFieldsResolver({
    typeOf: registeredTypeOf(FEATURE_TYPES),
    sampleOf: (id) => {
      const feature = store.getFeature(id);
      return feature && sampleOf(feature);
    },
  });
  const bulk = {
    edits,
    extensions: { getTransformProvider: () => undefined },
    counts: undefined,
    fieldsOf,
  };
  const features = createFeatures(createResourceDeps(store), {
    ...bulk,
    transforms: createTransformStarter(bulk),
  });
  return { store, reader, fieldsOf, features };
}

/** The document of the features of the fields after an operation was written */
async function writtenWith(operation: TransformOperation) {
  const twin = fieldedDocument();
  const ids = FIELDED.map((f) => f.id);
  if (operation.kind === 'translate') {
    await twin.features.translate(ids, { from: operation.from, to: operation.to });
  } else if (operation.kind === 'rotate') {
    await twin.features.rotate(ids, operation);
  } else {
    await twin.features.scale(ids, operation);
  }
  return twin;
}

describe('the fields of the shapes as they are drawn', () => {
  for (const operation of FIELD_OPERATIONS) {
    it(`give the features a sketch draws the fields features.${operation.kind} writes`, async () => {
      const { store, fieldsOf } = fieldedDocument();
      const sketches = documentSketches(store);
      const shapes = createDrawnShapes({ sketches, fieldsOf, ...NO_LOCKS });
      sketches.put({
        id: 's',
        edit: { kind: 'transform', target: FIELDED.map((f) => f.id), operation },
      });
      const after = await writtenWith(operation);

      for (const { id } of FIELDED) {
        const feature = store.getFeature(id);
        const written = after.store.getFeature(id);
        expect(shapes.over(feature)?.properties, id).toEqual(written?.properties);
        expect(shapes.over(feature)?.geometry, id).toEqual(written?.geometry);
        // The rest of the feature is that of the document
        expect(shapes.over(feature)?.style, id).toBe(feature?.style);
      }
    });

    it(`give the rows a sketch draws the positions and the radius features.${operation.kind} writes`, async () => {
      const { store, reader, fieldsOf } = fieldedDocument();
      const sketches = documentSketches(store);
      const drawn = createDrawnShapes({ sketches, fieldsOf, ...NO_LOCKS }).rows(reader);
      sketches.put({
        id: 's',
        edit: { kind: 'transform', target: FIELDED.map((f) => f.id), operation },
      });
      const after = await writtenWith(operation);
      const numberOf = (rows: DrawnRows, id: string, key: string) => {
        const place = rows.placeOf(rows.refOfId(id) as number);
        if (!place) throw new Error(`no row of ${id}`);
        return rows.numberOf(place.group, place.row, key);
      };

      for (const { id } of FIELDED) {
        expect(positionsOf(drawn, id), id).toEqual(positionsOf(after.reader, id));
      }
      for (const [id, key] of [
        ['cir', 'maplibre-gl-draw:radiusMeters'],
        ['img', 'maplibre-gl-draw:scale'],
        ['img0', 'maplibre-gl-draw:rotation'],
        ['sign', 'facing'],
        ['bare', 'k'],
        ['arrow', 'maplibre-gl-draw:rotation'],
        ['pt', 'maplibre-gl-draw:rotation'],
        ['pt', 'angle'],
      ] as const) {
        expect(numberOf(drawn, id, key), `${id} ${key}`).toBe(numberOf(after.reader, id, key));
      }
    });
  }

  it('give a row of a field that changes a box that holds it moved both ways', () => {
    const { store, reader, fieldsOf } = fieldedDocument();
    const sketches = documentSketches(store);
    // A size of a type whose positions do not keep its shape
    const loose = (type: string, id: string) => ({
      ...fieldsOf(type, id),
      uniform: false,
    });
    const drawn = createDrawnShapes({ sketches, fieldsOf: loose, ...NO_LOCKS }).rows(reader);
    const operation: TransformOperation = {
      kind: 'scale',
      center: [139.72, 35.6],
      eastFactor: 1,
      northFactor: 1,
      sizeFactor: 3,
    };
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['sign'], operation } });
    const place = reader.placeOf(reader.refOfId('sign') as number);
    if (!place) throw new Error('no row');
    const before = new Float64Array(4);
    reader.indexedBox(place.group, place.row, before);
    const box = new Float64Array(4);
    expect(drawn.indexedBox(place.group, place.row, box)).toBe(true);
    // The position does not move (factors of 1) while the size triples: the box holds the
    // position as it is and as it is moved by 3 about the center
    expect(box[0]).toBeLessThanOrEqual(before[0]);
    expect(box[1]).toBeLessThanOrEqual(before[1]);
    expect(box[2]).toBeGreaterThan(before[2] + 0.015);
    expect(box[3]).toBeGreaterThan(before[3] + 0.015);
  });
});
