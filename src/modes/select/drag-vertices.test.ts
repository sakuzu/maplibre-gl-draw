// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drags of vertices and of midpoints shown with a sketch and written when they are let go of
 *
 * - Nothing is written to the Store from the press to the release, nor when the drag is given up:
 *   a midpoint writes nothing when it is grabbed either
 * - What is drawn meanwhile is the document as it is, with the vertices dragged placed (for a
 *   midpoint, a vertex added before the vertex after the segment), and follows the document
 * - The write when it is let go of is one transaction, as the operation whose number the drag took
 *   when it started, of the vertices placed on the geometry each feature has then, the features
 *   that follow a shared vertex with it; nothing else is written, and the geometry is not marked
 *   as written whole
 * - The vertices are followed as their features change; the vertices of a feature deleted or
 *   locked, or that cannot be followed, leave the drag, which goes on with the others, and is given
 *   up when none is left, or when the document turns read-only
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBulkEdits } from '../../api/impl/bulk-edits.js';
import { summaryOfChange } from '../../api/impl/document-access/summary.js';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import { writePatch } from '../../api/impl/feature-patches.js';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import { DEFAULT_TOPOLOGY_CONFIG } from '../../shared/config/topology.js';
import { EventEmitterImpl } from '../../shared/utils/event-emitter.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { Coordinate, Feature, StoreChange, VertexRef } from '../../store/types.js';
import { selectDragParts, testFeatureBulk } from '../../test-utils.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import { computeSelectionBoundingBox, getSelectedFeatures } from '../../view/ui/helper.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import type { EngineModeContext } from '../handler.js';
import { SelectModeDragHandler } from './drag-handler.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

/** A feature of the layer */
function feature(id: string, geometry: Feature['geometry']): Feature {
  return {
    id,
    type: geometry.type as Feature['type'],
    geometry,
    layerId: 'l1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

/** A square of `size` degrees from a corner */
function square(id: string, minX: number, minY: number, size = 10): Feature {
  return feature(id, {
    type: 'Polygon',
    coordinates: [
      [
        [minX, minY],
        [minX + size, minY],
        [minX + size, minY + size],
        [minX, minY + size],
        [minX, minY],
      ],
    ],
  });
}

/** A line of three vertices */
const LINE = feature('ln', {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [10, 0],
    [20, 0],
  ],
});

function dragEvent(lng: number, lat: number, start?: Coordinate): DragNormalizedEvent {
  return {
    type: 'dragstart',
    point: { x: lng * 10, y: -lat * 10 },
    lngLat: { lng, lat },
    originalEvent: {} as MouseEvent,
    modifiers: { ...NO_MODIFIERS },
    dragStartPoint: { x: lng * 10, y: -lat * 10 },
    dragStartLngLat: start ? { lng: start[0], lat: start[1] } : { lng, lat },
  };
}

/** A map that draws 1 degree as 10 pixels, with dragPan */
function makeMap() {
  const dragPan = {
    enabled: true,
    disable: vi.fn(() => {
      dragPan.enabled = false;
    }),
    enable: vi.fn(() => {
      dragPan.enabled = true;
    }),
    isEnabled: () => dragPan.enabled,
  };
  return {
    dragPan,
    getCanvas: () => ({ style: { cursor: '' } }),
    getZoom: () => 10,
    triggerRepaint: vi.fn(),
    project: (lngLat: { lng: number; lat: number }) => ({
      x: lngLat.lng * 10,
      y: -lngLat.lat * 10,
    }),
    unproject: (p: { x: number; y: number }) => ({ lng: p.x / 10, lat: -p.y / 10 }),
  };
}

let rows: ReturnType<typeof createStore>;
let store: InstanceDocument;
let parts: ReturnType<typeof selectDragParts>;
let context: EngineModeContext;
let handler: SelectModeDragHandler;
let emitter: EventEmitterImpl;
/** The changes of the features written to the Store, in order */
let changes: StoreChange[];
/** What happened, in order: the drag events and the writes */
let log: string[];

beforeEach(() => {
  rows = createStore();
  store = createDocumentAccess(rows);
  store.createLayer({
    id: 'l1',
    name: 'l1',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  parts = selectDragParts(store, rows);
  emitter = new EventEmitterImpl();
  context = {
    store,
    spatialIndex: new StoreSpatialIndex(store),
    map: makeMap(),
    plugins: undefined,
    selectionScope: createSelectionScope(),
    eventEmitter: emitter,
    ...parts,
  } as unknown as EngineModeContext;
  handler = new SelectModeDragHandler();
  // The handler of the mode of the instance
  handler.attach();
  changes = [];
  log = [];
  emitter.on('drag.started', () => log.push('drag.started'));
  emitter.on('drag.ended', ({ cancelled }) => log.push(cancelled ? 'cancelled' : 'drag.ended'));
  store.subscribe((change) => {
    if (!change.features?.updated?.length) return;
    changes.push(change);
    log.push(`write:${change.features.updated.map((u) => u.id).join(',')}`);
  });
});

/** Starts a drag of a vertex of a feature, selected */
function grab(featureId: string, vertexRef: VertexRef, from: Coordinate): void {
  store.setSelection('feature', [featureId]);
  const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
  const hit: HandleHitResult = { type: 'vertex', featureId, vertexRef };
  handler.startDrag(hit, dragEvent(from[0], from[1]), context, bbox);
  changes = [];
  log = log.filter((entry) => entry === 'drag.started');
}

/** Starts a drag of the midpoint of a segment, after the vertex given */
function grabMidpoint(featureId: string, after: VertexRef, from: Coordinate): void {
  store.setSelection('feature', [featureId]);
  const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
  const hit: HandleHitResult = { type: 'midpoint', featureId, vertexRef: after };
  handler.startDrag(hit, dragEvent(from[0], from[1]), context, bbox);
  changes = [];
  log = log.filter((entry) => entry === 'drag.started');
}

/** The geometry of a feature as it is drawn */
function drawnOf(id: string): unknown {
  return parts.drawn.over(store.getFeature(id))?.geometry;
}

/** The coordinates of a feature in the document */
function documentOf(id: string): unknown {
  return store.getFeature(id)?.geometry;
}

/** Writes a geometry of a feature from outside the drag */
function writeOutside(id: string, coordinates: unknown): void {
  const type = store.getFeature(id)?.geometry.type;
  store.updateFeature(id, { geometry: { type, coordinates } as Feature['geometry'] });
  changes = [];
  log = log.filter((entry) => !entry.startsWith('write:'));
}

describe('a drag of a vertex', () => {
  beforeEach(() => {
    store.createFeature(LINE);
  });

  it('writes nothing until it is let go of, and draws the vertex where the pointer moved it', () => {
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    handler.updateDrag(dragEvent(12, 3, [10, 0]));

    expect(changes).toEqual([]);
    expect(documentOf('ln')).toEqual(LINE.geometry);
    expect(drawnOf('ln')).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [12, 3],
        [20, 0],
      ],
    });

    handler.endDrag(context);
    expect(changes).toHaveLength(1);
    expect(documentOf('ln')).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [12, 3],
        [20, 0],
      ],
    });
  });

  it('writes nothing when it is given up, and draws the feature as the document holds it', () => {
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    handler.cancel(context);

    expect(changes).toEqual([]);
    expect(drawnOf('ln')).toEqual(LINE.geometry);
    expect(log).toEqual(['drag.started', 'cancelled']);
  });

  it('writes once, after drag.ended, as the operation whose number it took when it started', () => {
    const next = parts.bulkEdits.takeOperationId() + 1;
    const markWhole = vi.spyOn(store, 'markWholeGeometry');
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    handler.endDrag(context);

    expect(log).toEqual(['drag.started', 'drag.ended', 'write:ln']);
    expect(summaryOfChange(changes[0])?.operationId).toBe(next);
    expect(markWhole).not.toHaveBeenCalled();
  });

  it('draws and writes a vertex another edit moved meanwhile where that edit put it', () => {
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    writeOutside('ln', [
      [0, 5],
      [10, 0],
      [20, 0],
    ]);
    const expected = {
      type: 'LineString',
      coordinates: [
        [0, 5],
        [11, 2],
        [20, 0],
      ],
    };
    expect(drawnOf('ln')).toEqual(expected);

    handler.endDrag(context);
    expect(documentOf('ln')).toEqual(expected);
  });

  it('follows the vertex across a vertex added before it', () => {
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    writeOutside('ln', [
      [0, 0],
      [5, -5],
      [10, 0],
      [20, 0],
    ]);
    const expected = {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [5, -5],
        [11, 2],
        [20, 0],
      ],
    };
    expect(drawnOf('ln')).toEqual(expected);
    expect(store.getDragState()?.activeVertex).toEqual({ ring: 0, index: 2 });

    handler.endDrag(context);
    expect(documentOf('ln')).toEqual(expected);
  });

  it('is given up when the vertex it moves is deleted', () => {
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    writeOutside('ln', [
      [0, 0],
      [20, 0],
    ]);

    expect(handler.isActive()).toBe(false);
    expect(log).toEqual(['drag.started', 'cancelled']);
    handler.endDrag(context);
    expect(changes).toEqual([]);
    expect(drawnOf('ln')).toEqual(documentOf('ln'));
  });

  it('goes on with the selected vertices it can follow, and leaves out the one it cannot', () => {
    store.setSelection('feature', ['ln']);
    store.setSelectedVertices({
      featureId: 'ln',
      vertices: [
        { ring: 0, index: 1 },
        { ring: 0, index: 2 },
      ],
    });
    const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
    handler.startDrag(
      { type: 'vertex', featureId: 'ln', vertexRef: { ring: 0, index: 2 } },
      dragEvent(20, 0),
      context,
      bbox,
    );
    handler.updateDrag(dragEvent(21, 1, [20, 0]));
    // The first vertex selected is deleted, with the vertex before it moved
    writeOutside('ln', [
      [0, 1],
      [20, 0],
    ]);

    expect(handler.isActive()).toBe(true);
    const expected = {
      type: 'LineString',
      coordinates: [
        [0, 1],
        [21, 1],
      ],
    };
    expect(drawnOf('ln')).toEqual(expected);
    handler.endDrag(context);
    expect(documentOf('ln')).toEqual(expected);
  });

  it('is given up when its feature is deleted, locked, or the document turns read-only', () => {
    for (const end of [
      () => store.deleteFeature('ln'),
      () => store.updateFeature('ln', { locked: true }),
      () => store.setReadOnly(true),
    ]) {
      store.setReadOnly(false);
      if (!store.getFeature('ln')) store.createFeature(LINE);
      store.updateFeature('ln', { locked: false });
      grab('ln', { ring: 0, index: 1 }, [10, 0]);
      handler.updateDrag(dragEvent(11, 2, [10, 0]));
      end();
      changes = [];

      expect(handler.isActive()).toBe(false);
      handler.endDrag(context);
      expect(changes).toEqual([]);
      expect(store.getDragState()).toBeNull();
    }
  });

  it('is given up when the layer of its feature is locked', () => {
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    store.updateLayer('l1', { locked: true });

    expect(handler.isActive()).toBe(false);
    expect(log).toEqual(['drag.started', 'cancelled']);
    handler.endDrag(context);
    expect(changes).toEqual([]);
    expect(documentOf('ln')).toEqual(LINE.geometry);
  });

  it('writes the geometry only, over the properties and the style written meanwhile', () => {
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    const line = store.getFeature('ln') as Feature;
    writePatch(store, line, { properties: { name: 'road' }, style: { strokeColor: '#f00' } });
    changes = [];
    handler.endDrag(context);

    const written = store.getFeature('ln') as Feature;
    expect(written.properties).toEqual({ name: 'road' });
    expect(written.style).toEqual({ strokeColor: '#f00' });
    expect(changes).toHaveLength(1);
    const [{ feature: after, previous }] = changes[0].features?.updated ?? [];
    expect({ ...after, geometry: undefined }).toEqual({ ...previous, geometry: undefined });
    expect(after.geometry).not.toEqual(previous.geometry);
  });

  it('applies the bulk edit being written to the feature first, when it starts', () => {
    // The edit, not written yet to the line, moves it 5 to the north when it reaches it
    const order: string[] = [];
    const first = store.applyEditsFirst?.bind(store);
    let reached = false;
    store.applyEditsFirst = (ids: readonly string[]) => {
      order.push(...ids.map((id) => `first:${id}`));
      if (ids.includes('ln') && !reached) {
        reached = true;
        store.updateFeature('ln', {
          geometry: {
            type: 'LineString',
            coordinates: [
              [0, 5],
              [10, 5],
              [20, 5],
            ],
          },
        });
      }
      first?.(ids);
    };
    grab('ln', { ring: 0, index: 1 }, [10, 0]);
    expect(order).toEqual(['first:ln']);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    const drawn = drawnOf('ln');
    expect(drawn).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 5],
        [11, 7],
        [20, 5],
      ],
    });
    handler.endDrag(context);

    // What was drawn is what is written: no vertex jumps when it is let go of
    expect(changes).toHaveLength(1);
    expect(documentOf('ln')).toEqual(drawn);
  });
});

describe('a drag of a midpoint', () => {
  beforeEach(() => {
    store.createFeature(LINE);
  });

  it('writes nothing when it is grabbed, and draws the vertex it adds from the start', () => {
    grabMidpoint('ln', { ring: 0, index: 0 }, [5, 0]);

    expect(changes).toEqual([]);
    expect(documentOf('ln')).toEqual(LINE.geometry);
    expect(drawnOf('ln')).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [5, 0],
        [10, 0],
        [20, 0],
      ],
    });
    expect(store.getDragState()?.activeVertex).toEqual({ ring: 0, index: 1 });
  });

  it('adds the vertex once, where it is let go of', () => {
    grabMidpoint('ln', { ring: 0, index: 0 }, [5, 0]);
    handler.updateDrag(dragEvent(6, 3, [5, 0]));
    expect(changes).toEqual([]);
    handler.endDrag(context);

    expect(changes).toHaveLength(1);
    expect(documentOf('ln')).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [6, 3],
        [10, 0],
        [20, 0],
      ],
    });
  });

  it('adds nothing when it is given up', () => {
    grabMidpoint('ln', { ring: 0, index: 0 }, [5, 0]);
    handler.updateDrag(dragEvent(6, 3, [5, 0]));
    handler.cancel(context);

    expect(changes).toEqual([]);
    expect(documentOf('ln')).toEqual(LINE.geometry);
    expect(drawnOf('ln')).toEqual(LINE.geometry);
  });

  it('adds the vertex before the vertex after the segment, as it is followed then', () => {
    grabMidpoint('ln', { ring: 0, index: 0 }, [5, 0]);
    handler.updateDrag(dragEvent(6, 3, [5, 0]));
    // A vertex added at the start of the line from outside
    writeOutside('ln', [
      [-10, 0],
      [0, 0],
      [10, 0],
      [20, 0],
    ]);
    const expected = {
      type: 'LineString',
      coordinates: [
        [-10, 0],
        [0, 0],
        [6, 3],
        [10, 0],
        [20, 0],
      ],
    };
    expect(drawnOf('ln')).toEqual(expected);
    handler.endDrag(context);
    expect(documentOf('ln')).toEqual(expected);
  });

  it('adds the vertex of the last segment of a ring before its closing position', () => {
    store.createFeature(square('sq', 0, 0));
    grabMidpoint('sq', { ring: 0, index: 3 }, [0, 5]);
    handler.updateDrag(dragEvent(-2, 5, [0, 5]));
    handler.endDrag(context);

    expect(documentOf('sq')).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [-2, 5],
          [0, 0],
        ],
      ],
    });
  });
});

/** The layers of more than two values, and the values past the longitude and the latitude */
const LAYERS_WITH_VALUES: {
  name: string;
  valuesPerPosition: 3 | 4;
  thirdValue?: 'measure';
  values: (n: number) => number[];
}[] = [
  { name: 'heights', valuesPerPosition: 3, values: (n) => [10 * n] },
  { name: 'measures', valuesPerPosition: 3, thirdValue: 'measure', values: (n) => [n / 2] },
  { name: 'heights and measures', valuesPerPosition: 4, values: (n) => [10 * n, 100 * n] },
];

for (const kind of LAYERS_WITH_VALUES) {
  describe(`a drag of a vertex or a midpoint of a layer with ${kind.name}`, () => {
    /** A position with the values of the layer */
    const at = (x: number, y: number, n: number) => [x, y, ...kind.values(n)];
    /** The values of the layer of a position whose values are the means of two */
    const mean = (x: number, y: number, a: number, b: number) => [
      x,
      y,
      ...kind.values(a).map((v, k) => (v + kind.values(b)[k]) / 2),
    ];

    beforeEach(() => {
      rows.createLayer(
        {
          id: 'v',
          name: 'v',
          visible: true,
          locked: false,
          opacity: 1,
          styleRule: undefined,
          metadata: undefined,
        },
        {
          valuesPerPosition: kind.valuesPerPosition,
          ...(kind.thirdValue && { thirdValue: kind.thirdValue }),
        },
      );
      store.createFeature({
        ...feature('lv', {
          type: 'LineString',
          coordinates: [at(0, 0, 1), at(10, 0, 2), at(20, 0, 4)],
        }),
        layerId: 'v',
      });
    });

    it('draws and writes a vertex moved with its own values', () => {
      grab('lv', { ring: 0, index: 1 }, [10, 0]);
      handler.updateDrag(dragEvent(12, 3, [10, 0]));
      const expected = {
        type: 'LineString',
        coordinates: [at(0, 0, 1), at(12, 3, 2), at(20, 0, 4)],
      };
      expect(drawnOf('lv')).toEqual(expected);
      handler.endDrag(context);
      expect(changes).toHaveLength(1);
      expect(documentOf('lv')).toEqual(expected);
    });

    it('draws and writes the vertex a midpoint adds with the means of the segment', () => {
      grabMidpoint('lv', { ring: 0, index: 1 }, [15, 0]);
      handler.updateDrag(dragEvent(16, 2, [15, 0]));
      const expected = {
        type: 'LineString',
        coordinates: [at(0, 0, 1), at(10, 0, 2), mean(16, 2, 2, 4), at(20, 0, 4)],
      };
      expect(drawnOf('lv')).toEqual(expected);
      handler.endDrag(context);
      expect(changes).toHaveLength(1);
      expect(documentOf('lv')).toEqual(expected);
    });

    it('adds the vertex of the closing segment of a ring with the means of its ends', () => {
      const ring = [at(0, 0, 1), at(10, 0, 2), at(10, 10, 3), at(0, 10, 5), at(0, 0, 1)];
      store.createFeature({
        ...feature('sv', { type: 'Polygon', coordinates: [ring] }),
        layerId: 'v',
      });
      grabMidpoint('sv', { ring: 0, index: 3 }, [0, 5]);
      handler.updateDrag(dragEvent(-2, 5, [0, 5]));
      const expected = {
        type: 'Polygon',
        coordinates: [[...ring.slice(0, 4), mean(-2, 5, 5, 1), ring[4]]],
      };
      expect(drawnOf('sv')).toEqual(expected);
      handler.endDrag(context);
      expect(changes).toHaveLength(1);
      expect(documentOf('sv')).toEqual(expected);
    });
  });
}

describe('a drag of a shared vertex', () => {
  beforeEach(() => {
    store.createFeature(square('a', 0, 0));
    store.createFeature(square('b', 10, 0));
    store.createFeature(square('c', 10, -10));
    context.topology = { ...DEFAULT_TOPOLOGY_CONFIG, sharedVertexDrag: true };
  });

  /** The position of the vertex at (10, 0) of each square, by the feature */
  function sharedAt(id: string, index: number): unknown {
    const geometry = store.getFeature(id)?.geometry as { coordinates: number[][][] };
    return geometry.coordinates[0][index];
  }

  it('writes the features that follow it in the same transaction, when it is let go of', () => {
    grab('a', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 1, [10, 0]));
    expect(changes).toEqual([]);
    handler.endDrag(context);

    expect(changes).toHaveLength(1);
    expect(new Set(changes[0].features?.updated?.map((u) => u.id))).toEqual(
      new Set(['a', 'b', 'c']),
    );
    expect(sharedAt('a', 1)).toEqual([11, 1]);
    expect(sharedAt('b', 0)).toEqual([11, 1]);
    expect(sharedAt('c', 3)).toEqual([11, 1]);
  });

  it('leaves out a feature that follows when it is deleted or locked, and goes on with the rest', () => {
    grab('a', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 1, [10, 0]));
    store.deleteFeature('b');
    store.updateFeature('c', { locked: true });
    changes = [];

    expect(handler.isActive()).toBe(true);
    // No vertex that follows is drawn any more
    expect(store.getFollowedVertices()).toBeNull();
    expect(drawnOf('c')).toEqual(documentOf('c'));
    handler.endDrag(context);

    expect(changes).toHaveLength(1);
    expect(changes[0].features?.updated?.map((u) => u.id)).toEqual(['a']);
    expect(sharedAt('a', 1)).toEqual([11, 1]);
    expect(sharedAt('c', 3)).toEqual([10, 0]);
    expect(store.getFollowedVertices()).toBeNull();
  });

  it('leaves out a feature that follows when its group is locked, and goes on with the rest', () => {
    store.createGroupWith({ id: 'g1', layerId: 'l1', name: 'g1', locked: false, visible: true }, [
      'c',
    ]);
    grab('a', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 1, [10, 0]));
    store.updateGroup('g1', { locked: true });
    changes = [];

    expect(handler.isActive()).toBe(true);
    // The vertex of the feature locked is drawn where the document holds it
    expect(store.getFollowedVertices()?.map((entry) => entry.featureId)).toEqual(['b']);
    expect(drawnOf('c')).toEqual(documentOf('c'));
    handler.endDrag(context);
    expect(changes).toHaveLength(1);
    expect(changes[0].features?.updated?.map((u) => u.id).sort()).toEqual(['a', 'b']);
    expect(sharedAt('c', 3)).toEqual([10, 0]);
  });

  it('is given up when the layer is locked', () => {
    grab('a', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 1, [10, 0]));
    store.updateLayer('l1', { locked: true });
    changes = [];

    expect(handler.isActive()).toBe(false);
    handler.endDrag(context);
    expect(changes).toEqual([]);
  });

  it('does not look for the features that share the vertex again, after it started', () => {
    grab('a', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 1, [10, 0]));
    // A square with a vertex at the shared one, created while the drag goes on
    store.createFeature(square('d', 0, -10));
    changes = [];
    handler.endDrag(context);

    expect(changes).toHaveLength(1);
    expect(changes[0].features?.updated?.map((u) => u.id).sort()).toEqual(['a', 'b', 'c']);
    expect(sharedAt('d', 2)).toEqual([10, 0]);
  });

  it('goes on with the features that follow when the feature grabbed is locked', () => {
    grab('a', { ring: 0, index: 1 }, [10, 0]);
    handler.updateDrag(dragEvent(11, 1, [10, 0]));
    store.updateFeature('a', { locked: true });
    changes = [];

    expect(handler.isActive()).toBe(true);
    expect(store.getDragState()?.activeVertex).toBeUndefined();
    handler.endDrag(context);
    expect(changes[0].features?.updated?.map((u) => u.id).sort()).toEqual(['b', 'c']);
    expect(sharedAt('a', 1)).toEqual([10, 0]);
    expect(sharedAt('b', 0)).toEqual([11, 1]);
  });
});

describe('a drag of a vertex of a feature the write of a drag let go of has not reached', () => {
  /** The parts of the write waiting, each run when the test says */
  let queued: Array<() => void>;
  let bulkEdits: ReturnType<typeof createBulkEdits>;
  /** The lines moved, 3 vertices each */
  const ids = Array.from({ length: 40 }, (_, i) => `m${i}`);

  beforeEach(() => {
    queued = [];
    bulkEdits = createBulkEdits(store, rows, {
      budgetMs: 0,
      now: () => 0,
      schedule: (fn) => queued.push(fn),
    });
    context.bulkEdits = bulkEdits;
    context.transforms = testFeatureBulk(bulkEdits).transforms;
    for (const [i, id] of ids.entries()) {
      store.createFeature(
        feature(id, {
          type: 'LineString',
          coordinates: [
            [i * 3, 0],
            [i * 3 + 1, 0],
            [i * 3 + 2, 0],
          ],
        }),
      );
    }
    // Every line moved 5 to the north, and let go of: written in parts
    store.setSelection('feature', ids);
    const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
    handler.startDrag({ type: 'move' }, dragEvent(1, 0), context, bbox);
    handler.updateDrag(dragEvent(1, 5, [1, 0]));
    handler.endDrag(context);
  });

  /** A line the write has not reached yet */
  function notReached(): string {
    const id = ids.find((each) => {
      const line = (store.getFeature(each) as Feature).geometry as { coordinates: number[][] };
      const { coordinates } = line;
      return coordinates[0][1] === 0;
    });
    if (id === undefined) throw new Error('every line was written');
    return id;
  }

  /** The vertices of a line as they are drawn */
  function drawnVertices(id: string): number[][] {
    return (drawnOf(id) as { coordinates: number[][] }).coordinates;
  }

  /** Runs the parts of the writes left */
  async function writeTheRest(): Promise<void> {
    while (queued.length > 0) queued.shift()?.();
    await bulkEdits.waitForWrites();
  }

  it('starts from the feature as it is drawn, and writes what it draws', async () => {
    const id = notReached();
    const before = drawnVertices(id);
    // Drawn where the move puts it, which the document does not hold yet
    expect(before[0][1]).toBeCloseTo(5, 2);
    const operations: (number | undefined)[] = [];
    let dragOperation: number | undefined;
    emitter.on('drag.started', ({ operationId }) => {
      dragOperation = operationId;
    });
    store.subscribe((change) => {
      if (change.features?.updated?.some((entry) => entry.id === id)) {
        operations.push(summaryOfChange(change)?.operationId);
      }
    });

    // The vertex in the middle, grabbed where it is drawn
    grab(id, { ring: 0, index: 1 }, before[1] as Coordinate);
    const grabbed = drawnVertices(id);
    expect([grabbed[0], grabbed[2]]).toEqual([before[0], before[2]]);
    expect(grabbed[1]).toEqual(before[1]);

    handler.updateDrag(dragEvent(before[1][0] + 1, 7, before[1] as Coordinate));
    const shown = drawnOf(id);
    handler.endDrag(context);
    await writeTheRest();

    expect(documentOf(id)).toEqual(shown);
    // The move reached it with the number of the move, before the drag; the drag wrote once
    expect(operations).toHaveLength(2);
    expect(operations[0]).not.toBe(dragOperation);
    expect(operations[1]).toBe(dragOperation);
  });
});

describe('the vertices selected follow the geometry of their feature', () => {
  /** A square of 5 vertices (closed) with a triangle hole */
  const OUTER = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ];
  const HOLE = [
    [2, 2],
    [4, 2],
    [4, 4],
    [2, 2],
  ];
  /** The vertex (10, 10) of the outer ring and the vertex (4, 2) of the hole */
  const SELECTED = [
    { ring: 0, index: 2 },
    { ring: 1, index: 1 },
  ];

  /** The edits through the API, with the vertices the selection names after each */
  const edits: { name: string; rings: number[][][]; follows: VertexRef[] }[] = [
    {
      name: 'a vertex added before the selected one',
      rings: [
        [
          [0, 0],
          [5, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        HOLE,
      ],
      follows: [
        { ring: 0, index: 3 },
        { ring: 1, index: 1 },
      ],
    },
    {
      name: 'a vertex added after the selected one',
      rings: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [5, 10],
          [0, 10],
          [0, 0],
        ],
        HOLE,
      ],
      follows: SELECTED,
    },
    {
      name: 'the selected vertex deleted',
      rings: [
        [
          [0, 0],
          [10, 0],
          [0, 10],
          [0, 0],
        ],
        HOLE,
      ],
      follows: [{ ring: 1, index: 1 }],
    },
    {
      name: 'another vertex deleted',
      rings: [
        [
          [0, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        HOLE,
      ],
      follows: [
        { ring: 0, index: 1 },
        { ring: 1, index: 1 },
      ],
    },
    {
      // A ring taken out would give its number to the next one: no vertex of the part can be
      // followed (see VertexRef)
      name: 'the hole deleted',
      rings: [OUTER],
      follows: [],
    },
  ];

  beforeEach(() => {
    store.createFeature(feature('pg', { type: 'Polygon', coordinates: [OUTER, HOLE] }));
    store.setSelection('feature', ['pg']);
    store.setSelectedVertices({ featureId: 'pg', vertices: SELECTED });
  });

  /** The vertices the sketch of the drag places */
  function draggedVertices(): VertexRef[] {
    const sketch = parts.sketches.list()[0];
    if (sketch?.edit.kind !== 'placeVertices') return [];
    return sketch.edit.vertices.map(({ vertex }) => vertex);
  }

  for (const edit of edits) {
    it(`name the same vertices after ${edit.name}`, () => {
      store.updateFeature('pg', { geometry: { type: 'Polygon', coordinates: edit.rings } });
      expect(store.getVertexSelection()).toEqual(
        edit.follows.length > 0 ? { featureId: 'pg', vertices: edit.follows } : null,
      );
    });

    it(`name the vertices the drag moves after ${edit.name} while it goes on`, () => {
      const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
      handler.startDrag(
        { type: 'vertex', featureId: 'pg', vertexRef: { ring: 0, index: 2 } },
        dragEvent(10, 10),
        context,
        bbox,
      );
      handler.updateDrag(dragEvent(11, 11, [10, 10]));
      store.updateFeature('pg', { geometry: { type: 'Polygon', coordinates: edit.rings } });

      // The drag goes on while a vertex is left in it
      expect(handler.isActive()).toBe(edit.follows.length > 0);
      expect(store.getVertexSelection()?.vertices ?? []).toEqual(edit.follows);
      expect(draggedVertices()).toEqual(edit.follows);
    });
  }
});
