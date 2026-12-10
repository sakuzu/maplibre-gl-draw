// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Rows without a geometry created with `createRows` (a row of type 255 in `NewRows.geometry`), on
 * an instance
 *
 * - The Store creates them, a layer of them alone included, and reads them through its tables as
 *   any other row (`tables.get`, `readValues`): their type is 255 and they hold the values given
 * - The features of the main entry are them with the shape that stands for none (a Point of no
 *   coordinate), listed and counted as any other feature
 * - They are not drawn: the frames draw the other rows, and read the rows without a geometry as
 *   having none
 * - They are hit by nothing: a hit test, a snap and a box selection find the features with a
 *   position alone, and the box a type works out from its feature (a circle, a type of an
 *   extension, the boxes set on the Store: `feature-boxes.ts`) is never asked of them
 * - Selected (every feature of their layer), they are left out of the box of the selection, of the
 *   box of the features of the layer and of the box of a set drawn with a frame; moving the
 *   selection together moves the others and leaves them without a geometry
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModeContext } from '../../index.js';
import { type DrawnRows, drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import type { FeatureRowField, GeometryColumn } from '../../store/built-in/types.js';
import type { Feature } from '../../store/types.js';
import { createCountedInstance } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
  vi.restoreAllMocks();
});

/** The type of a row without a geometry, in `GeometryColumn.types` */
const NO_TYPE = 255;

/** The geometries of rows none of which has one */
function noGeometries(count: number): GeometryColumn {
  return {
    types: new Uint8Array(count).fill(NO_TYPE),
    coordinates: new Float64Array(0),
    valuesPerPosition: 2,
    partStarts: new Int32Array(count + 1),
    ringStarts: new Int32Array(1),
    positionStarts: new Int32Array(1),
  };
}

/** The screen point of a position on the map stub (one degree is one hundred pixels) */
function screenOf([lng, lat]: [number, number]) {
  return { x: lng * 100 + 400, y: 300 - lat * 100 };
}

/** A drag of the pointer with Shift held, from one position to another: a box selection */
function boxDrag(instance: Instance, from: [number, number], to: [number, number]): void {
  const { inputRouter } = instance.engine;
  const modifiers = { shift: true, ctrl: false, alt: false, meta: false };
  const original = (type: string, point: { x: number; y: number }) =>
    ({
      type,
      button: 0,
      buttons: type === 'mouseup' || type === 'dragend' ? 0 : 1,
      clientX: point.x,
      clientY: point.y,
      shiftKey: true,
      target: null,
      preventDefault() {},
      stopPropagation() {},
    }) as unknown as MouseEvent;
  const at = (lngLat: [number, number]) => ({
    point: screenOf(lngLat),
    lngLat: { lng: lngLat[0], lat: lngLat[1] },
  });
  const mouse = (type: 'mousemove' | 'mousedown' | 'mouseup', lngLat: [number, number]) =>
    inputRouter.dispatch({
      type,
      ...at(lngLat),
      originalEvent: original(type, screenOf(lngLat)),
      modifiers,
      snap: false,
    });
  const drag = (type: 'dragstart' | 'dragmove' | 'dragend', lngLat: [number, number]) =>
    inputRouter.dispatch({
      type,
      ...at(lngLat),
      originalEvent: original(type, screenOf(lngLat)),
      modifiers,
      dragStartPoint: screenOf(from),
      dragStartLngLat: { lng: from[0], lat: from[1] },
    });
  mouse('mousemove', from);
  mouse('mousedown', from);
  drag('dragstart', from);
  drag('dragmove', to);
  drag('dragend', to);
  mouse('mouseup', to);
}

/**
 * An instance with the layer `a` of two points (p at (0, 0) and q at (0.5, 0.5)) and three rows
 * without a geometry (n of the type Point, c of the type Circle with a radius, and x of the type
 * Pin, whose box an extension works out), and the layer `t` of two rows without a geometry alone
 */
function instanceOf() {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, store, engine } = instance;
  // The box of a Pin, worked out by an extension from its feature
  const pinBoxOf = vi.fn((feature: Feature) => {
    const [lng, lat] = (feature.geometry as { coordinates: number[] }).coordinates;
    return { minX: lng - 0.1, minY: lat - 0.1, maxX: lng + 0.1, maxY: lat + 0.1 };
  });
  engine.context.spatialIndex.setCustomBoundingBoxCalculator('Pin', pinBoxOf);
  draw.layers.create({ id: 'a', name: 'a' });
  draw.layers.create({ id: 't', name: 't' });
  draw.features.createMany([
    { id: 'p', type: 'Point', layerId: 'a', geometry: { type: 'Point', coordinates: [0, 0] } },
    { id: 'q', type: 'Pin', layerId: 'a', geometry: { type: 'Point', coordinates: [0.5, 0.5] } },
  ]);
  pinBoxOf.mockClear();
  const created = store.createRows({
    ids: ['n', 'c', 'x'],
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', ['Point', 'Circle', 'Pin']],
      ['parent', ['a', 'a', 'a']],
      ['orderKey', ['n0', 'n1', 'n2']],
      ['properties:maplibre-gl-draw:radiusMeters', [undefined, 50_000, undefined]],
      ['properties:name', ['N', 'C', 'X']],
    ]),
    geometry: noGeometries(3),
  });
  const table = store.createRows({
    ids: ['t1', 't2'],
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', ['Point', 'Point']],
      ['parent', ['t', 't']],
      ['orderKey', ['t0', 't1']],
      ['properties:name', ['T1', 'T2']],
    ]),
    geometry: noGeometries(2),
  });
  return { ...instance, created: created && table, pinBoxOf };
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The ids of the features selected */
function selected(instance: Instance): string[] {
  return instance.draw.selection
    .features()
    .map((feature) => feature.id)
    .sort();
}

describe('rows without a geometry created with createRows', () => {
  it('are created and read through the tables as any other row', () => {
    const { store, created } = instanceOf();
    expect(created).toBe(true);
    const refs = Int32Array.from(['p', 'n', 'c', 'x'], (id) => store.tables.getRowRef(id) ?? -1);
    expect([...refs].every((ref) => ref >= 0)).toBe(true);
    const read = store.tables.readValues(refs, ['type', 'parent', 'geometry', 'properties:name']);
    expect(Array.from(read.geometry?.types ?? [])).toEqual([0, 255, 255, 255]);
    expect(Array.from(read.geometry?.partStarts ?? [])).toEqual([0, 1, 1, 1, 1]);
    expect(read.fields.get('type')).toEqual(['Point', 'Point', 'Circle', 'Pin']);
    expect(read.fields.get('parent')).toEqual(['a', 'a', 'a', 'a']);
    expect(read.fields.get('properties:name')).toEqual([undefined, 'N', 'C', 'X']);
    // A layer of rows without a geometry alone
    const table = Int32Array.from(['t1', 't2'], (id) => store.tables.getRowRef(id) ?? -1);
    const tableRead = store.tables.readValues(table, ['geometry', 'properties:name']);
    expect(Array.from(tableRead.geometry?.types ?? [])).toEqual([255, 255]);
    expect(tableRead.fields.get('properties:name')).toEqual(['T1', 'T2']);
    expect(store.tables.get('a')?.rowCount).toBe(5);
    expect(store.tables.get('t')?.rowCount).toBe(2);
  });

  it('are features of the shape that stands for none, listed and counted', () => {
    const { draw } = instanceOf();
    for (const id of ['n', 'c', 'x', 't1']) {
      expect(draw.features.get(id)?.geometry).toEqual({ type: 'Point', coordinates: [] });
    }
    expect(draw.features.get('n')).toMatchObject({ layerId: 'a', properties: { name: 'N' } });
    expect(draw.features.count({ layerId: 'a' })).toBe(5);
    expect(draw.features.count({ layerId: 't' })).toBe(2);
    expect(
      draw.features
        .list({ layerId: 't' })
        .map((feature) => feature.id)
        .sort(),
    ).toEqual(['t1', 't2']);
  });

  it('are not drawn', () => {
    const instance = instanceOf();
    settle(instance);
    const rows = drawnRowsOf(instance.engine.context.store.getTables()) as DrawnRows;
    const drawn: Record<string, boolean> = {};
    for (const id of ['c', 'n', 'p', 'q', 't1', 't2', 'x']) {
      const place = rows.placeOf(rows.refOfId(id) as number);
      drawn[id] = place !== undefined && rows.hasGeometry(place.group, place.row);
    }
    expect(drawn).toEqual({
      c: false,
      n: false,
      p: true,
      q: true,
      t1: false,
      t2: false,
      x: false,
    });
  });

  it('are hit by no hit test nor snap, and the box of a type is never asked of them', () => {
    const instance = instanceOf();
    const { draw, pinBoxOf } = instance;
    let ctx: ModeContext | null = null;
    draw.extensions.modes.add('probe', (given) => {
      ctx = given;
      return {};
    });
    draw.setMode('probe');
    const probe = ctx as unknown as ModeContext;
    settle(instance);
    const p = screenOf([0, 0]);
    expect(probe.hitTest([p.x, p.y])).toMatchObject({ kind: 'feature', id: 'p' });
    // Where a Point of no coordinate would be read as being, and far from everything
    for (const at of [screenOf([2, -2]), screenOf([-1, 1])]) {
      expect(probe.hitTest([at.x, at.y])).toBeNull();
    }
    // The candidates of a hit and of a snap, read as the features are drawn
    const { drawnIndex } = instance.engine.context;
    expect(drawnIndex.findInBounds({ minX: -180, minY: -85, maxX: 180, maxY: 85 }).sort()).toEqual([
      'p',
      'q',
    ]);
    expect(drawnIndex.findNear([0, 0], 1).sort()).toEqual(['p', 'q']);
    const away = screenOf([-1.5, 1.5]);
    expect(probe.snap([away.x, away.y]).lngLat).toEqual([-1.5, 1.5]);
    // Every feature read by its box: p and q alone
    expect(draw.features.list({ bbox: [-180, -85, 180, 85] }).map((feature) => feature.id)).toEqual(
      expect.arrayContaining(['p', 'q']),
    );
    expect(draw.features.list({ bbox: [-180, -85, 180, 85] })).toHaveLength(2);
    const asked = pinBoxOf.mock.calls.map(([feature]) => feature.id);
    expect(asked.every((id) => id === 'q')).toBe(true);
  });

  it('are never asked their box by the boxes set on the Store, whatever their type', () => {
    const instance = instanceOf();
    const document = instance.engine.context.store;
    const asked: string[] = [];
    document.setFeatureBoxes({
      gives: () => true,
      boxOf: (feature) => {
        asked.push(feature.id);
        const [lng, lat] = (feature.geometry as { coordinates: number[] }).coordinates;
        return { minX: lng, minY: lat, maxX: lng, maxY: lat };
      },
    });
    const found = document.findFeatureIdsInBox({ minX: -180, minY: -85, maxX: 180, maxY: 85 });
    expect(found.sort()).toEqual(['p', 'q']);
    expect([...new Set(asked)].sort()).toEqual(['p', 'q']);
  });

  it('are left out of a box selection', () => {
    const instance = instanceOf();
    settle(instance);
    boxDrag(instance, [-1, -1], [1, 1]);
    expect(selected(instance)).toEqual(['p', 'q']);
    expect(instance.pinBoxOf.mock.calls.every(([feature]) => feature.id === 'q')).toBe(true);
  });

  it('are selected with their layer, left out of its boxes, and kept without a geometry by a move', async () => {
    const instance = instanceOf();
    const { draw, store, pinBoxOf } = instance;
    draw.selection.set('feature', { layerIds: ['a', 't'] });
    expect(selected(instance)).toEqual(['c', 'n', 'p', 'q', 't1', 't2', 'x']);
    // The boxes of the features with a position alone: p at (0, 0), and the box of the Pin q
    const box = [0, 0, 0.6, 0.6];
    expect(draw.selection.getBBox()).toEqual(box);
    expect(draw.features.getBBox({ layerId: 'a' })).toEqual(box);
    expect(draw.features.getBBox({ layerId: 't' })).toBeNull();
    expect(draw.features.getBBox()).toEqual(box);
    draw.selection.set('feature', { layerIds: ['t'] });
    expect(draw.selection.getBBox()).toBeNull();
    // A set of features drawn with a frame: its box is that of where the features drawn are drawn
    // alone (p and q, the Pin drawn at its position)
    draw.highlights.set({ id: 'h', target: { layerIds: ['a'] }, color: '#ff0000' });
    settle(instance);
    expect(draw.highlights.getBox('h')).toEqual([0, 0, 0.5, 0.5]);
    draw.highlights.set({ id: 'h', target: ['n', 'c', 'x'], color: '#ff0000' });
    settle(instance);
    expect(draw.highlights.getBox('h')).toBeNull();
    draw.highlights.remove('h');
    // Moved together, the rows with a geometry move and the others stay without one
    draw.selection.set('feature', { layerIds: ['a', 't'] });
    await draw.features.translate({ selection: true }, { from: [0, 0], to: [1, 1] });
    const positionOf = (id: string) =>
      ((draw.features.get(id) as Feature).geometry as { coordinates: number[] }).coordinates;
    expect(positionOf('p')[0]).toBeCloseTo(1);
    expect(positionOf('p')[1]).toBeCloseTo(1);
    expect(positionOf('q')[0]).toBeCloseTo(1.5);
    expect(positionOf('q')[1]).toBeCloseTo(1.5);
    for (const ids of [
      ['n', 'c', 'x'],
      ['t1', 't2'],
    ]) {
      const refs = Int32Array.from(ids, (id) => store.tables.getRowRef(id) ?? -1);
      const read = store.tables.readValues(refs, ['geometry']);
      expect(Array.from(read.geometry?.types ?? [])).toEqual(ids.map(() => 255));
    }
    expect(pinBoxOf.mock.calls.every(([feature]) => feature.id === 'q')).toBe(true);
    settle(instance);
  });
});
