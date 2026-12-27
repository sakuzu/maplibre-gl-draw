// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the input of the click-driven drawing modes: undoing and redoing vertices while
 * drawing, and the double click that finishes the shape and must not zoom the map
 *
 * The real ModeManager and drawing modes are used; the clicks and keys are delivered to the
 * current mode through the input route the InputRouter uses. The map projects linearly (1 degree = 100 px), so
 * the vertices below are far apart on the screen.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  KeyNormalizedEvent,
  MouseNormalizedEvent,
  NormalizedEvent,
} from '../../dispatcher/types.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Coordinate } from '../../store/types.js';
import { createModeHarness, createTestDocument } from '../../test-utils.js';
import { ModeManagerImpl } from '../manager.js';
import { drawLineMode } from './line.js';
import { drawPolygonMode } from './polygon.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

const A: Coordinate = [0, 0];
const B: Coordinate = [1, 0];
const C: Coordinate = [1, 1];
const D: Coordinate = [0, 1];

/** The pixels of a degree on the map */
let scale = 100;
let store: InstanceDocument;
let manager: ModeManagerImpl;
let harness: ReturnType<typeof createModeHarness>;

/** Delivers an event to the current mode; true when it consumed it */
function deliver(event: NormalizedEvent): boolean {
  const handler = manager.getHandler();
  return handler ? harness.route.toMode(handler, event, event, null) === true : false;
}

function click([lng, lat]: Coordinate): void {
  const event: MouseNormalizedEvent = {
    type: 'click',
    point: { x: lng * 100, y: -lat * 100 },
    lngLat: { lng, lat },
    originalEvent: { preventDefault() {} } as MouseEvent,
    modifiers: { ...NO_MODIFIERS },
  };
  deliver({ ...event, type: 'mousemove' });
  deliver(event);
}

/**
 * A double click as the browser delivers it: a move to the position, two clicks there with no
 * move between them, then the dblclick
 */
function doubleClick([lng, lat]: Coordinate): void {
  const event: MouseNormalizedEvent = {
    type: 'click',
    point: { x: lng * 100, y: -lat * 100 },
    lngLat: { lng, lat },
    originalEvent: { preventDefault() {} } as MouseEvent,
    modifiers: { ...NO_MODIFIERS },
  };
  deliver({ ...event, type: 'mousemove' });
  deliver(event);
  deliver(event);
  deliver({ ...event, type: 'dblclick' });
}

function key(k: string): void {
  const event: KeyNormalizedEvent = {
    type: 'keydown',
    key: k,
    code: k,
    modifiers: { ...NO_MODIFIERS },
    originalEvent: { preventDefault() {} } as KeyboardEvent,
  };
  deliver(event);
}

beforeEach(() => {
  scale = 100;
  store = createTestDocument();
  store.createLayer({
    id: 'l1',
    name: 'l1',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  const canvas = { style: {} as { cursor?: string } };
  const map = {
    getZoom: () => 10,
    getCanvas: () => canvas,
    project: (c: Coordinate) => ({ x: c[0] * scale, y: -c[1] * scale }),
    unproject: (p: [number, number]) => ({ lng: p[0] / scale, lat: -p[1] / scale }),
  } as unknown as MapLibreMap;

  manager = new ModeManagerImpl(store);
  harness = createModeHarness({ store, map, modeManager: manager, getWritableLayerId: () => 'l1' });
  manager.registerMode('select', () => ({ modeName: 'select' }));
  harness.register('drawLine', drawLineMode);
  harness.register('drawPolygon', drawPolygonMode);
  manager.start();
});

describe('undoing and redoing vertices while drawing a line', () => {
  it('takes back the last vertex and puts it back', () => {
    manager.setMode('drawLine');
    click(A);
    click(B);
    click(C);

    expect(manager.undoVertex()).toBe(true);
    expect(manager.undoVertex()).toBe(true);
    expect(manager.redoVertex()).toBe(true);
    key('Enter');

    expect(store.listFeatures().map((f) => coordinatesOf(f))).toEqual([[A, B]]);
  });

  it('returns false with nothing to undo or redo, and a new vertex drops the redo', () => {
    manager.setMode('drawLine');
    expect(manager.undoVertex()).toBe(false);
    expect(manager.redoVertex()).toBe(false);

    click(A);
    click(B);
    expect(manager.undoVertex()).toBe(true);
    click(C);
    expect(manager.redoVertex()).toBe(false);
    key('Enter');

    expect(store.listFeatures().map((f) => coordinatesOf(f))).toEqual([[A, C]]);
  });

  it('is false in a mode without a drawing (select)', () => {
    expect(manager.undoVertex()).toBe(false);
    expect(manager.redoVertex()).toBe(false);
  });
});

describe('undoing and redoing vertices while drawing a polygon', () => {
  it('commits the ring without the vertex that was taken back', () => {
    manager.setMode('drawPolygon');
    click(A);
    click(B);
    click(C);
    click(D);
    expect(manager.undoVertex()).toBe(true);
    key('Enter');

    const ring = (coordinatesOf(store.listFeatures()[0]) as Coordinate[][])[0];
    expect(ring).toEqual([A, B, C, A]);
  });
});

describe('a double click while drawing', () => {
  it('is consumed by every click-driven drawing mode (MapLibre does not zoom)', () => {
    for (const mode of ['drawLine', 'drawPolygon'] as const) {
      manager.setMode(mode);
      // The router prevents the default action of a double click the mode consumes
      const consumed = deliver({
        type: 'dblclick',
        point: { x: 0, y: 0 },
        lngLat: { lng: 0, lat: 0 },
        originalEvent: {} as MouseEvent,
        modifiers: { ...NO_MODIFIERS },
      });
      expect(consumed).toBe(true);
      manager.setMode('select');
    }
  });
});

describe('a double click finishes the shape', () => {
  const rings = (): Coordinate[][] =>
    store.listFeatures().map((f) => (coordinatesOf(f) as Coordinate[][])[0]);

  it('finishes a polygon on its last vertex without a second vertex there', () => {
    manager.setMode('drawPolygon');
    click(A);
    click(B);
    click(C);
    doubleClick(C);

    expect(rings()).toEqual([[A, B, C, A]]);
    expect(manager.getMode()).toBe('select');
    expect(store.getTentative()).toBeNull();
  });

  it('adds the new position of a polygon once, then finishes it', () => {
    manager.setMode('drawPolygon');
    click(A);
    click(B);
    click(C);
    doubleClick(D);

    expect(rings()).toEqual([[A, B, C, D, A]]);
    expect(manager.getMode()).toBe('select');
  });

  it('finishes a polygon whose third vertex the double click places', () => {
    manager.setMode('drawPolygon');
    click(A);
    click(B);
    doubleClick(C);

    expect(rings()).toEqual([[A, B, C, A]]);
  });

  it('keeps drawing a polygon of fewer than three vertices', () => {
    manager.setMode('drawPolygon');
    click(A);
    doubleClick(B);

    expect(store.listFeatures()).toEqual([]);
    expect(manager.getMode()).toBe('drawPolygon');
    key('Enter');
    expect(store.listFeatures()).toEqual([]);
    click(C);
    key('Enter');
    expect(rings()).toEqual([[A, B, C, A]]);
  });

  it('finishes a line the same way, on its last vertex or on a new position', () => {
    manager.setMode('drawLine');
    click(A);
    click(B);
    doubleClick(B);
    manager.setMode('drawLine');
    click(A);
    click(B);
    doubleClick(C);

    expect(store.listFeatures().map((f) => coordinatesOf(f))).toEqual([
      [A, B],
      [A, B, C],
    ]);
    expect(manager.getMode()).toBe('select');
  });

  it('finishes a line whose second vertex the double click places', () => {
    manager.setMode('drawLine');
    click(A);
    doubleClick(B);

    expect(store.listFeatures().map((f) => coordinatesOf(f))).toEqual([[A, B]]);
    expect(manager.getMode()).toBe('select');
  });

  it('takes the second click of a line into no second vertex before one is placed', () => {
    manager.setMode('drawLine');
    doubleClick(A);
    click(B);
    key('Enter');

    expect(store.listFeatures().map((f) => coordinatesOf(f))).toEqual([[A, B]]);
  });
});

describe('a click on a vertex that snapping put beside the pointer', () => {
  /** Delivers an input at a position, snapped to another one */
  function snapped(
    type: 'mousemove' | 'click' | 'dblclick',
    at: Coordinate,
    to: Coordinate,
    kind?: 'vertex' | 'guide',
  ): void {
    const event: MouseNormalizedEvent = {
      type,
      point: { x: at[0] * scale, y: -at[1] * scale },
      lngLat: { lng: at[0], lat: at[1] },
      originalEvent: { preventDefault() {} } as MouseEvent,
      modifiers: { ...NO_MODIFIERS },
    };
    const lngLat = { lng: to[0], lat: to[1] };
    const handler = manager.getHandler();
    if (!handler) throw new Error('no mode');
    const target = kind ? { kind } : undefined;
    harness.route.toMode(handler, event, { ...event, lngLat }, {
      lngLat,
      ...(target && { target }),
    } as Parameters<typeof harness.route.toMode>[3]);
  }

  // 9 px from C, which it snaps to; and 11 px from C, where nothing snaps
  const BESIDE_C: Coordinate = [1.09, 1];
  const FARTHER: Coordinate = [1.11, 1];
  const lines = (): unknown[] => store.listFeatures().map((f) => coordinatesOf(f));

  it('finishes a line with the double click whose second click no longer snaps', () => {
    manager.setMode('drawLine');
    click(A);
    snapped('mousemove', BESIDE_C, C);
    snapped('click', BESIDE_C, C);
    snapped('mousemove', FARTHER, FARTHER);
    snapped('click', FARTHER, FARTHER);
    snapped('dblclick', FARTHER, FARTHER);

    expect(lines()).toEqual([[A, C]]);
    expect(manager.getMode()).toBe('select');
  });

  it('places no second vertex of a polygon there either', () => {
    manager.setMode('drawPolygon');
    click(A);
    click(B);
    snapped('click', BESIDE_C, C);
    snapped('click', FARTHER, FARTHER);
    key('Enter');

    expect(lines()).toEqual([[[A, B, C, A]]]);
  });

  it('places a vertex there once the pointer left', () => {
    manager.setMode('drawLine');
    click(A);
    snapped('click', BESIDE_C, C);
    snapped('mousemove', D, D);
    snapped('mousemove', FARTHER, FARTHER);
    snapped('click', FARTHER, FARTHER);
    key('Enter');

    expect(lines()).toEqual([[A, C, FARTHER]]);
  });

  it('places a vertex there once the vertex is taken back', () => {
    manager.setMode('drawLine');
    click(A);
    click(B);
    snapped('click', BESIDE_C, C);
    key('Backspace');
    snapped('click', FARTHER, FARTHER);
    key('Enter');

    expect(lines()).toEqual([[A, B, FARTHER]]);
  });

  it('places a vertex under a pointer that stayed while the map was zoomed in', () => {
    manager.setMode('drawLine');
    click(A);
    snapped('click', BESIDE_C, C);
    // Three levels: the vertex is now 72 px from the pointer
    scale = 800;
    snapped('click', BESIDE_C, BESIDE_C);
    key('Enter');

    expect(lines()).toEqual([[A, C, BESIDE_C]]);
  });

  it('places the vertex of a feature the pointer now snaps to', () => {
    const near: Coordinate = [1.2, 1];
    manager.setMode('drawLine');
    click(A);
    snapped('click', BESIDE_C, C, 'vertex');
    snapped('mousemove', FARTHER, near, 'vertex');
    snapped('click', FARTHER, near, 'vertex');
    key('Enter');

    expect(lines()).toEqual([[A, C, near]]);
  });

  it('takes a second click that snaps to a guide for a click on the vertex', () => {
    manager.setMode('drawLine');
    click(A);
    snapped('click', BESIDE_C, C, 'guide');
    snapped('click', FARTHER, [1.11, 1.01], 'guide');

    expect(lines()).toEqual([[A, C]]);
  });

  it('takes a second click that snaps to the same vertex for a click on it, however far', () => {
    // A snapping tolerance above the click tolerance: 15 px from C
    const far: Coordinate = [1.15, 1];
    manager.setMode('drawLine');
    click(A);
    snapped('click', far, C, 'vertex');
    snapped('click', far, C, 'vertex');
    manager.setMode('drawPolygon');
    click(A);
    click(B);
    snapped('click', far, C, 'vertex');
    snapped('click', far, C, 'vertex');
    snapped('dblclick', far, C, 'vertex');

    expect(lines()).toEqual([[A, C], [[A, B, C, A]]]);
  });
});
