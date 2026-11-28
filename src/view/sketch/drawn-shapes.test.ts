// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes as they are drawn: a feature a sketch moves is drawn, row and feature, with the
 * positions `features.translate` writes for the same move, and the rows whose drawing a sketch
 * changes are told with the rows written in place
 */

import { describe, expect, it } from 'vitest';
import { createFeatures } from '../../api/impl/features.js';
import type { TransformOperation } from '../../shared/types/model.js';
import {
  type DrawnRows,
  drawnRowsOf,
  type GroupVersion,
  type GroupVersionReceiver,
  type InPlaceRowWrite,
} from '../../store/built-in/drawn-rows.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Feature } from '../../store/types.js';
import { createResourceDeps, createTestEdits, testFeatureBulk } from '../../test-utils.js';
import { createDrawnShapes } from './drawn-shapes.js';
import { Sketches } from './sketches.js';

const LAYER = 'l1';

/** The features of the documents: a point, a line, a polygon with a hole, two polygons */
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
    const sketches = new Sketches();
    const drawn = createDrawnShapes({ sketches, places: store }).rows(reader);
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
    const sketches = new Sketches();
    const shapes = createDrawnShapes({ sketches, places: store });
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
    const sketches = new Sketches();
    const shapes = createDrawnShapes({ sketches, places: store });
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
    const sketches = new Sketches();
    const shapes = createDrawnShapes({ sketches, places: store });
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

  it('give the box of the positions of a row a sketch moves', async () => {
    const { store, reader } = documentOf();
    const sketches = new Sketches();
    const drawn = createDrawnShapes({ sketches, places: store }).rows(reader);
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
    const sketches = new Sketches();
    const drawn = createDrawnShapes({ sketches, places: store }).rows(reader);
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['pt', 'ln'], operation: MOVE } });
    sketches.markBeingWritten('s');
    sketches.noteWritten('s', ['pt']);

    expect(positionsOf(drawn, 'pt')).toEqual(positionsOf(reader, 'pt'));
    expect(positionsOf(drawn, 'ln')).not.toEqual(positionsOf(reader, 'ln'));
  });

  it('tell the rows whose drawing a sketch changed as rows whose positions were written', () => {
    const { store, reader } = documentOf();
    const sketches = new Sketches();
    const drawn = createDrawnShapes({ sketches, places: store }).rows(reader);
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

  it('tell again the rows a sketch draws of the groups a next version puts in', () => {
    const { store, reader } = documentOf();
    const sketches = new Sketches();
    let attached: GroupVersionReceiver | undefined;
    const base = Object.assign(Object.create(reader) as DrawnRows, {
      attachReceiver: (receiver: GroupVersionReceiver) => {
        attached = receiver;
        return () => {};
      },
    });
    const drawn = createDrawnShapes({ sketches, places: store }).rows(base);
    const swapped: GroupVersion[] = [];
    drawn.attachReceiver({ uploaded: () => true, swapped: (v) => swapped.push(v), dropped() {} });
    const told: Array<[string, number[]]> = [];
    drawn.onRowsWritten((layerId, writes) => told.push([layerId, writes.map((w) => w.handle)]));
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
