// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes as they are drawn with a sketch of a patch (`update`): the feature it names is drawn
 * as the document holds it at every draw, with the patch put over it as `features.update` would
 * write it; its row is drawn with the geometry and the numbers the patch gives, in a box that
 * holds it, and the row is told with the rows written in place
 */

import { describe, expect, it } from 'vitest';
import { createFeaturePatches } from '../../api/impl/feature-patches.js';
import type { FeaturePatch } from '../../api/model.js';
import { getBoundingBox } from '../../shared/utils/feature-bbox.js';
import {
  type DrawnRows,
  drawnRowsOf,
  type InPlaceRowWrite,
} from '../../store/built-in/drawn-rows.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { isFeatureLocked } from '../../store/lock.js';
import type { Feature } from '../../store/types.js';
import { builtInFields, createTestEdits } from '../../test-utils.js';
import { createDrawnShapes } from './drawn-shapes.js';
import { selectedMembersOf } from './selected-members.js';
import { Sketches } from './sketches.js';

const LAYER = 'l1';
const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** A feature of the layer */
function feature(id: string, geometry: Feature['geometry'], extra: Partial<Feature> = {}): Feature {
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
    ...extra,
  };
}

const LINE = feature(
  'ln',
  {
    type: 'LineString',
    coordinates: [
      [139.7, 35.6],
      [139.8, 35.7],
    ],
  },
  { properties: { name: 'road' }, style: { strokeColor: '#ff0000' } },
);
const CIRCLE = feature(
  'c1',
  { type: 'Point', coordinates: [139.6, 35.5] },
  { type: 'Circle', properties: { [RADIUS]: 1000 } },
);

/** A document of the features, the reader of its rows, and the shapes as they are drawn */
function documentOf() {
  const { store } = createTestEdits();
  store.createLayer({
    id: LAYER,
    name: LAYER,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  for (const f of [LINE, CIRCLE]) store.createFeature(structuredClone(f));
  const reader = drawnRowsOf(store.getTables());
  if (!reader) throw new Error('the document has no rows');
  const members = selectedMembersOf(store);
  const sketches = new Sketches(members);
  const shapes = createDrawnShapes({
    sketches,
    fieldsOf: builtInFields,
    isRowLocked: (ref) => store.isRowLocked(ref),
    isFeatureLocked: (f) => isFeatureLocked(f, store),
    rowOf: (id) => store.getTables().getRowRef(id),
    membersOf: members,
    featureOf: (id) => store.getFeature(id),
    indexedBoxOf: (f) => getBoundingBox(f),
  });
  return { store, reader, sketches, shapes, drawn: shapes.rows(reader) };
}

/** The place of the row of a feature */
function placeOf(reader: DrawnRows, id: string) {
  const place = reader.placeOf(reader.refOfId(id) as number);
  if (!place) throw new Error(`no row of ${id}`);
  return place;
}

/** The positions of the row of a feature, as a reader reads them */
function positionsOf(reader: DrawnRows, id: string): unknown {
  const { group, row } = placeOf(reader, id);
  const geometry = reader.geometryOf(group, row);
  if (!geometry) throw new Error(`no geometry of ${id}`);
  return geometry.reader.fullCoordinatesOf(geometry.at);
}

/** The document, with the reader of its rows, as `features.update` writes a patch to it */
function writtenWith(
  id: string,
  patch: FeaturePatch,
): { store: InstanceDocument; reader: DrawnRows } {
  const twin = documentOf();
  createFeaturePatches(twin.store).write([id], () => patch, { operationId: 1 });
  return { store: twin.store, reader: twin.reader };
}

const LINE_PATCH: FeaturePatch = {
  geometry: {
    type: 'LineString',
    coordinates: [
      [139.7, 35.6],
      [139.75, 35.62],
      [139.9, 35.8],
    ],
  },
  properties: { lanes: 2 },
};

describe('the shapes as they are drawn with a sketch of a patch', () => {
  it('give the feature with the patch put over it, as features.update writes it', () => {
    const { store, sketches, shapes, drawn, reader } = documentOf();
    sketches.put({ id: 's', edit: { kind: 'update', featureId: 'ln', patch: LINE_PATCH } });

    const twin = writtenWith('ln', LINE_PATCH).store;
    const over = shapes.over(store.getFeature('ln'));
    expect(over?.geometry).toEqual(twin.getFeature('ln')?.geometry);
    expect(over?.properties).toEqual({ name: 'road', lanes: 2 });
    expect(over?.style).toEqual({ strokeColor: '#ff0000' });
    // The row has the positions the patch gives, the number of them included
    expect(positionsOf(drawn, 'ln')).toEqual(
      ((twin.getFeature('ln') as Feature).geometry as { coordinates: unknown }).coordinates,
    );
    // The document is as it was
    expect(store.getFeature('ln')?.geometry).toEqual(LINE.geometry);
    expect(positionsOf(reader, 'ln')).toEqual(
      (LINE.geometry as { coordinates: unknown }).coordinates,
    );
  });

  it('draw a key the patch does not give as the document holds it at every draw', () => {
    const { store, sketches, shapes } = documentOf();
    sketches.put({ id: 's', edit: { kind: 'update', featureId: 'ln', patch: LINE_PATCH } });
    store.updateFeature('ln', {
      style: { strokeColor: '#0000ff' },
      properties: { name: 'street' },
    });

    const over = shapes.over(store.getFeature('ln'));
    expect(over?.style).toEqual({ strokeColor: '#0000ff' });
    expect(over?.properties).toEqual({ name: 'street', lanes: 2 });
    expect(over?.geometry).toEqual(LINE_PATCH.geometry);
  });

  it('give the row the numbers the patch gives, and the box of the feature drawn so', () => {
    const { store, sketches, drawn, reader } = documentOf();
    const patch: FeaturePatch = { properties: { [RADIUS]: 50_000 } };
    sketches.put({ id: 's', edit: { kind: 'update', featureId: 'c1', patch } });

    const { group, row } = placeOf(drawn, 'c1');
    expect(drawn.numberOf(group, row, RADIUS)).toBe(50_000);
    expect(reader.numberOf(group, row, RADIUS)).toBe(1000);
    const box = new Float64Array(4);
    expect(drawn.indexedBox(group, row, box)).toBe(true);
    const wanted = getBoundingBox(writtenWith('c1', patch).store.getFeature('c1') as Feature);
    expect([...box]).toEqual([wanted.minX, wanted.minY, wanted.maxX, wanted.maxY]);
    // Wider than the box of the circle of the document
    const before = getBoundingBox(store.getFeature('c1') as Feature);
    expect(box[2] - box[0]).toBeGreaterThan(before.maxX - before.minX);
  });

  it('draw without a key the patch gives as undefined, as features.update writes it', () => {
    const { store, sketches, shapes, drawn } = documentOf();
    const patch: FeaturePatch = {
      properties: { name: undefined, [RADIUS]: undefined, lanes: 2 },
    };
    for (const featureId of ['ln', 'c1']) {
      sketches.put({ id: featureId, edit: { kind: 'update', featureId, patch } });
    }

    for (const id of ['ln', 'c1']) {
      const twin = writtenWith(id, patch);
      const written = twin.store.getFeature(id) as Feature;
      const over = shapes.over(store.getFeature(id)) as Feature;
      expect(over.properties, id).toEqual(written.properties);
      expect(Object.keys(over.properties), id).toEqual(['lanes']);
      // The row reads no number of the key, as the row written reads none
      const drawnPlace = placeOf(drawn, id);
      const writtenPlace = placeOf(twin.reader, id);
      for (const key of ['name', RADIUS]) {
        expect(drawn.numberOf(drawnPlace.group, drawnPlace.row, key), `${id} ${key}`).toBe(
          twin.reader.numberOf(writtenPlace.group, writtenPlace.row, key),
        );
      }
      expect(drawn.numberOf(drawnPlace.group, drawnPlace.row, RADIUS)).toBeUndefined();
    }
  });

  it('draw a locked feature as the document holds it', () => {
    const { store, sketches, shapes, drawn } = documentOf();
    store.updateFeature('ln', { locked: true });
    sketches.put({ id: 's', edit: { kind: 'update', featureId: 'ln', patch: LINE_PATCH } });

    const ln = store.getFeature('ln');
    expect(shapes.over(ln)).toBe(ln);
    expect(positionsOf(drawn, 'ln')).toEqual(
      (LINE.geometry as { coordinates: unknown }).coordinates,
    );
  });

  it('tell the row it draws, of another shape when the patch gives a geometry', () => {
    const { sketches, drawn } = documentOf();
    const told: InPlaceRowWrite[] = [];
    drawn.onRowsWritten((_layer, rows) => told.push(...rows));

    sketches.put({ id: 'r', edit: { kind: 'update', featureId: 'c1', patch: { properties: {} } } });
    sketches.put({ id: 'g', edit: { kind: 'update', featureId: 'ln', patch: LINE_PATCH } });
    sketches.remove('g');

    const ref = (id: string) => drawn.refOfId(id);
    expect(told.map((write) => [write.handle, write.sameShape])).toEqual([
      [ref('c1'), true],
      [ref('ln'), false],
      [ref('ln'), false],
    ]);
  });

  it('draw the feature as the document holds it once the write of the sketch wrote it', () => {
    const { store, sketches, shapes } = documentOf();
    sketches.put({
      id: 's',
      edit: { kind: 'update', featureId: 'ln', patch: LINE_PATCH },
      writtenBy: 7,
    });
    sketches.markBeingWritten('s');
    store.updateFeature('ln', { properties: { name: 'written' } });
    sketches.noteChange(7, () => ['ln']);

    const ln = store.getFeature('ln');
    expect(shapes.over(ln)).toBe(ln);
  });
});
