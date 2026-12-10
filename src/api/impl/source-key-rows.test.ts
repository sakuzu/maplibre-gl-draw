// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The key of a row in the data it came from (`FeatureRowField` `sourceKey`) on an instance:
 *
 * - It is no part of the features of the main entry: not a member of a feature, not an attribute,
 *   and not in the documents the instance writes out
 * - A feature keeps it when it is moved, edited, or put in another layer through the features API
 * - A copy of a feature (`features.duplicate`) does not get it
 * - A write of it alone changes no feature: no `document.changed` names the feature, the feature
 *   read is the same object, and what is drawn stays as it was
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { DocumentChange } from '../../index.js';
import { type DrawnRows, drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { FeatureRowField } from '../../store/built-in/types.js';
import { createCountedInstance } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

/**
 * An instance with the layers `a` and `b`, the point p at (0, 0) and the line l in `a`, and the
 * keys of the sources of p and l written
 */
function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  draw.layers.create({ id: 'a', name: 'a' });
  draw.layers.create({ id: 'b', name: 'b' });
  draw.features.createMany([
    { id: 'p', type: 'Point', layerId: 'a', geometry: { type: 'Point', coordinates: [0, 0] } },
    {
      id: 'l',
      type: 'LineString',
      layerId: 'a',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 1],
          [1, 1],
        ],
      },
    },
  ]);
  writeKeys(instance, ['p', 'l'], ['g:p', 'g:l']);
  return instance;
}

/** The reference of a row, which must be there */
function refOf(instance: Instance, id: string): number {
  const ref = instance.store.tables.getRowRef(id);
  if (ref === undefined) throw new Error(`no row ${id}`);
  return ref;
}

/** Writes the keys of the sources of rows of one layer through the Store */
function writeKeys(instance: Instance, ids: readonly string[], keys: readonly unknown[]): void {
  instance.store.writeRows({
    rows: Int32Array.from(ids, (id) => refOf(instance, id)),
    fields: new Map<FeatureRowField, unknown[]>([['sourceKey', [...keys]]]),
  });
}

/** The key of the source of a row, read through the tables */
function keyOf(instance: Instance, id: string): unknown {
  return instance.store.tables
    .readValues(Int32Array.of(refOf(instance, id)), ['sourceKey'])
    .fields.get('sourceKey')?.[0];
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** What is drawn of rows: whether each has a geometry drawn, and its type as drawn */
function drawnOf(instance: Instance, ids: readonly string[]) {
  const rows = drawnRowsOf(instance.engine.context.store.getTables()) as DrawnRows;
  return ids.map((id) => {
    const ref = rows.refOfId(id) as number;
    const place = rows.placeOf(ref);
    return {
      id,
      drawn: place !== undefined && rows.hasGeometry(place.group, place.row),
      type: place === undefined ? undefined : rows.typeOf(place.group, place.row),
    };
  });
}

describe('the key of the source of a row on an instance', () => {
  it('is no part of a feature, of its attributes, nor of the documents written out', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const p = draw.features.get('p');
    expect(p && 'sourceKey' in p).toBe(false);
    expect(JSON.stringify(p)).not.toContain('g:p');
    expect(JSON.stringify(draw.document.toJSON())).not.toContain('g:p');
    expect(JSON.stringify(draw.document.toGeoJSON())).not.toContain('g:p');
  });

  it('is kept by a move, an edit and a move to another layer through the features API', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    await draw.features.translate(['p', 'l'], { from: [0, 0], to: [1, 1] });
    draw.features.update('p', { properties: { name: 'P' }, style: { pointRadius: 9 } });
    draw.features.updateMany([
      {
        id: 'l',
        patch: {
          geometry: {
            type: 'LineString',
            coordinates: [
              [5, 5],
              [6, 6],
            ],
          },
        },
      },
    ]);
    expect(draw.features.move('l', { layerId: 'b' })).toBe(true);
    expect(draw.features.get('l')?.layerId).toBe('b');
    expect(keyOf(instance, 'p')).toBe('g:p');
    expect(keyOf(instance, 'l')).toBe('g:l');
  });

  it('is not had by a copy', async () => {
    const instance = instanceOf();
    const counts = await instance.draw.features.duplicate(['p', 'l']);
    const copies = [...(counts?.createdIds?.iterate() ?? [])];
    expect(copies).toHaveLength(2);
    for (const id of copies) expect(keyOf(instance, id)).toBe(undefined);
    expect(keyOf(instance, 'p')).toBe('g:p');
  });

  it('written alone, changes no feature and nothing drawn', () => {
    const instance = instanceOf();
    const { draw } = instance;
    settle(instance);
    const before = draw.features.get('p');
    const drawnBefore = drawnOf(instance, ['p', 'l']);
    const told: DocumentChange[] = [];
    draw.on('document.changed', (change) => told.push(change));
    writeKeys(instance, ['p', 'l'], ['g:p2', undefined]);
    settle(instance);
    expect(keyOf(instance, 'p')).toBe('g:p2');
    expect(keyOf(instance, 'l')).toBe(undefined);
    for (const change of told) {
      expect(change.features.updated.has('p')).toBe(false);
      expect(change.features.updated.has('l')).toBe(false);
      expect(change.features.moved.count()).toBe(0);
    }
    expect(draw.features.get('p')).toBe(before);
    expect(drawnOf(instance, ['p', 'l'])).toEqual(drawnBefore);
    expect(drawnBefore.every((row) => row.drawn)).toBe(true);
    // The rows are hit where they are drawn
    const { drawnIndex } = instance.engine.context;
    expect(drawnIndex.findNear([0, 0], 0.01)).toEqual(['p']);
  });

  it('written with the places alone, changes no more than the places do', () => {
    const instance = instanceOf();
    const { draw, store } = instance;
    const told: DocumentChange[] = [];
    draw.on('document.changed', (change) => told.push(change));
    const before = draw.features.get('p');
    store.writeRows({
      rows: Int32Array.of(refOf(instance, 'p'), refOf(instance, 'l')),
      fields: new Map<FeatureRowField, unknown[]>([
        ['orderKey', ['z0', 'z1']],
        ['sourceKey', ['g:p3', 'g:l3']],
      ]),
    });
    expect(told.length).toBeGreaterThan(0);
    for (const change of told) expect(change.features.updated.count()).toBe(0);
    expect(draw.features.get('p')).toBe(before);
  });
});
