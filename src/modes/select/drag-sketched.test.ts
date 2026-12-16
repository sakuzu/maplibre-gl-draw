// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drags of the selection shown with a sketch and written when they are let go of: a
 * rotation and a resize with the handles of the box, the locks of the features they move, a
 * feature deleted or locked while they go on, and the arrow keys
 *
 * - Nothing is written to the Store from the press to the release, nor when the drag is given up
 * - The write when it is let go of is the one `features.rotate` and `features.scale` write for the
 *   operation the drag showed last
 * - The operation is made from the pointer as before: the factors and the angle on the plane of
 *   the map, a factor not below 0.1, an axis of a box thinner than a pixel not stretched, and a
 *   single point with a field of rotation turned about its position
 * - A locked feature of the selection stays where it is; a drag pressed on one, or of a selection
 *   whose features are all locked, does not start
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBulkEdits } from '../../api/impl/bulk-edits.js';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import { createFeatures } from '../../api/impl/features.js';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import type { HandleType } from '../../shared/config/constants.js';
import { toPlane } from '../../shared/math/mercator-plane.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store as RowStore } from '../../store/built-in/types.js';
import { FEATURES_KEPT, type InstanceDocument } from '../../store/document-access.js';
import type { Coordinate, Feature, Layer } from '../../store/types.js';
import {
  createResourceDeps,
  idsOfTargets,
  selectDragParts,
  testFeatureBulk,
} from '../../test-utils.js';
import { movedPositions } from '../../view/sketch/drawn-inverse.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import { computeSelectionBoundingBox, getSelectedFeatures } from '../../view/ui/helper.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import type { EngineModeContext } from '../handler.js';
import { SelectModeDragHandler } from './drag-handler.js';
import { Nudges } from './nudge.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

/** A square of `size` degrees from a corner */
function square(id: string, minX: number, minY: number, size = 1): Feature {
  return {
    id,
    type: 'Polygon',
    geometry: {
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
    },
    layerId: 'l1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

/** An image at a point, turned and scaled */
function image(id: string, at: Coordinate): Feature {
  return {
    ...square(id, 0, 0),
    type: 'Image',
    geometry: { type: 'Point', coordinates: at },
    properties: {
      'maplibre-gl-draw:imageFileId': 'file',
      'maplibre-gl-draw:imageWidth': 40,
      'maplibre-gl-draw:imageHeight': 20,
      'maplibre-gl-draw:rotation': 10,
      'maplibre-gl-draw:scale': 1.5,
    },
  };
}

/** A circle of a radius */
function circle(id: string, at: Coordinate, radiusMeters: number): Feature {
  return {
    ...square(id, 0, 0),
    type: 'Circle',
    geometry: { type: 'Point', coordinates: at },
    properties: { 'maplibre-gl-draw:radiusMeters': radiusMeters },
  };
}

function dragEvent(lng: number, lat: number, start?: Coordinate): DragNormalizedEvent {
  return {
    type: 'dragstart',
    point: { x: lng * 10, y: -lat * 10 },
    lngLat: { lng, lat },
    originalEvent: {} as MouseEvent,
    modifiers: { ...NO_MODIFIERS },
    dragStartPoint: start ? { x: start[0] * 10, y: -start[1] * 10 } : { x: lng * 10, y: -lat * 10 },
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
    project: (lngLat: { lng: number; lat: number } | Coordinate) => {
      const [lng, lat] = Array.isArray(lngLat) ? lngLat : [lngLat.lng, lngLat.lat];
      return { x: lng * 10, y: -lat * 10 };
    },
    unproject: (p: { x: number; y: number } | [number, number]) => {
      const [x, y] = Array.isArray(p) ? p : [p.x, p.y];
      return { lng: x / 10, lat: -y / 10 };
    },
  };
}

let rows: RowStore;
let store: InstanceDocument;
let parts: ReturnType<typeof selectDragParts>;
let context: EngineModeContext;
let handler: SelectModeDragHandler;
/** The features written through the Store, one entry per change */
let writes: string[][];
/** The feature of the Store the pointer is at (the hit test of the context gives it) */
let pointed: string | undefined;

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
  pointed = undefined;
  context = {
    store,
    map: makeMap(),
    hitTestTopmost: () => {
      const feature = pointed === undefined ? undefined : store.getFeature(pointed);
      return feature ? { kind: 'store', feature } : null;
    },
    plugins: undefined,
    selectionScope: createSelectionScope(),
    ...parts,
  } as unknown as EngineModeContext;
  handler = new SelectModeDragHandler();
  // The handler of the mode of the instance
  handler.attach();
  writes = [];
  store.subscribe((changes) => {
    const updated = changes.features?.updated ?? [];
    if (updated.length > 0) writes.push(updated.map((u) => u.id));
  });
});

/** Waits for the bulk edits started to be written, and for what follows their last change */
async function written(): Promise<void> {
  await parts.bulkEdits.waitForWrites();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The box of the features selected, as the select mode reads it */
function selectionBox() {
  const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
  if (!bbox) throw new Error('no box');
  return bbox;
}

/** Starts a drag of a handle of the selection of the features given */
function start(hit: HandleHitResult, ids: string[], from: Coordinate): void {
  store.setSelection('feature', ids);
  handler.startDrag(hit, dragEvent(from[0], from[1]), context, selectionBox());
}

/** The operation the sketch of the drag shows */
function shown(): TransformOperation {
  const [sketch] = parts.sketches.list();
  if (sketch?.edit.kind !== 'transform') throw new Error('no sketch of a move');
  return sketch.edit.operation;
}

/** The features given in a document of their own, after the public edit of an operation */
async function publicWrite(
  features: readonly Feature[],
  operation: TransformOperation,
): Promise<Map<string, Feature | undefined>> {
  const twinRows = createStore();
  const twin = createDocumentAccess(twinRows);
  for (const layer of store.listLayers()) twin.createLayer(layer);
  for (const feature of features) twin.createFeature(feature);
  const { bulkEdits } = selectDragParts(twin, twinRows);
  const pub = createFeatures(createResourceDeps(twin), testFeatureBulk(bulkEdits));
  const ids = features.map((f) => f.id);
  if (operation.kind === 'rotate') await pub.rotate(ids, operation);
  else if (operation.kind === 'scale') await pub.scale(ids, operation);
  else await pub.translate(ids, operation);
  return new Map(ids.map((id) => [id, twin.getFeature(id)]));
}

/** Expects the features to hold what the public edit writes for an operation */
async function expectPublicWrite(
  features: readonly Feature[],
  operation: TransformOperation,
): Promise<void> {
  const expected = await publicWrite(features, operation);
  for (const { id } of features) {
    expect(store.getFeature(id)?.geometry, id).toEqual(expected.get(id)?.geometry);
    expect(store.getFeature(id)?.properties, id).toEqual(expected.get(id)?.properties);
  }
}

describe('a rotation and a resize of the selection', () => {
  const features = () => [square('f1', 0, 0), image('img', [3, 1]), circle('cir', [1, 3], 20_000)];
  beforeEach(() => {
    for (const feature of features()) store.createFeature(feature);
    store.setSelection('feature', ['f1', 'img', 'cir']);
  });

  const drags: Array<
    [string, HandleHitResult, (box: ReturnType<typeof selectionBox>) => Coordinate]
  > = [
    ['the rotation handle', { type: 'rotate' }, (box) => [box.center[0], box.topLeft[1] + 1]],
    ['a corner', { type: 'resize', handle: 'resize-ne' }, (box) => box.topRight],
    ['a side', { type: 'resize', handle: 'resize-e' }, (box) => [box.topRight[0], box.center[1]]],
  ];

  for (const [name, hit, from] of drags) {
    it(`by ${name} writes nothing while it goes on, and what the public edit writes once let go of`, async () => {
      store.setSelection('feature', ['f1', 'img', 'cir']);
      const at = from(selectionBox());
      start(hit, ['f1', 'img', 'cir'], at);
      handler.updateDrag(dragEvent(at[0] + 0.7, at[1] + 0.4, at));
      handler.updateDrag(dragEvent(at[0] + 1.2, at[1] + 0.9, at));
      expect(writes).toEqual([]);
      const operation = shown();
      expect(operation.kind).toBe(hit.type === 'rotate' ? 'rotate' : 'scale');

      handler.endDrag(context);
      expect(writes).toEqual([]);
      await written();

      // In one change, with the values the public edit writes for the operation it showed
      expect(writes).toEqual([['f1', 'img', 'cir']]);
      await expectPublicWrite(features(), operation);
      expect(parts.sketches.list()).toEqual([]);
    });

    it(`by ${name}, given up, writes nothing and draws the features as they are`, () => {
      const at = from(selectionBox());
      start(hit, ['f1', 'img', 'cir'], at);
      handler.updateDrag(dragEvent(at[0] + 1, at[1] + 1, at));
      handler.cancel(context);

      expect(writes).toEqual([]);
      expect(parts.sketches.list()).toEqual([]);
      for (const feature of features()) {
        expect(store.getFeature(feature.id)?.geometry).toEqual(feature.geometry);
      }
    });

    it(`by ${name} announces drag.ended before the write, and drag.written after it`, async () => {
      const calls: string[] = [];
      context.eventEmitter = {
        emit: (event: string) => calls.push(event),
        on: vi.fn(),
        off: vi.fn(),
      } as unknown as EngineModeContext['eventEmitter'];
      const at = from(selectionBox());
      start(hit, ['f1', 'img', 'cir'], at);
      handler.updateDrag(dragEvent(at[0] + 1, at[1] + 1, at));
      store.subscribe((changes) => {
        if (changes.features?.updated) calls.push('written');
      });
      handler.endDrag(context);
      await written();
      expect(calls).toEqual([
        'drag.started',
        'drag.changed',
        'drag.ended',
        'written',
        'drag.written',
      ]);
    });
  }

  it('turns about the center of the box by the angle the pointer turned about it', () => {
    const box = selectionBox();
    const center = box.center;
    const from: Coordinate = [center[0] + 2, center[1]];
    start({ type: 'rotate' }, ['f1', 'img', 'cir'], from);
    handler.updateDrag(dragEvent(center[0], center[1] + 2, from));
    const operation = shown();
    if (operation.kind !== 'rotate') throw new Error('not a rotation');
    expect(operation.center).toEqual([center[0], center[1]]);
    // The angle on the plane of the map
    const [cx, cy] = toPlane(center);
    const [px, py] = toPlane([center[0], center[1] + 2]);
    expect(operation.counterclockwiseDegrees).toBeCloseTo(
      (Math.atan2(py - cy, px - cx) * 180) / Math.PI,
      12,
    );
    // The frame is drawn from the box of all of them, its corners moved by that rotation. The frame
    // of the image, the farthest east, is made again from the image moved: the rotation takes it
    // away from the equator, from latitude 1 to about 3.1, where it is smaller on the ground, so the
    // side of the box it defines, the north side once turned, moves in by about 1.1e-5 degrees (and
    // its corner east or west by less than 1e-8 degrees, as the side moved in is turned on the globe)
    expect(store.getDragState()?.operation).toBe('rotate');
    const selected = ['f1', 'img', 'cir'].map((id) => store.getFeature(id) as Feature);
    const whole = parts.drawn.frameBoxes(selected).wholeOf(selected);
    const corners = [box.topLeft, box.topRight, box.bottomRight, box.bottomLeft, box.center];
    const moved = movedPositions(operation, Float64Array.from(corners.flat()), false);
    expect(whole?.topLeft[0]).toBeCloseTo(moved[0], 12);
    expect(whole?.topLeft[1]).toBeCloseTo(moved[1], 12);
    const east = (whole?.bottomRight[0] ?? Number.NaN) - moved[4];
    const north = (whole?.bottomRight[1] ?? Number.NaN) - moved[5];
    expect(Math.abs(east)).toBeLessThan(1e-8);
    expect(north).toBeLessThan(0);
    expect(north).toBeGreaterThan(-1.2e-5);
  });

  it('turns a single point with a field of rotation about its position', async () => {
    const before = store.getFeature('img') as Feature;
    start({ type: 'rotate' }, ['img'], [3, 2]);
    handler.updateDrag(dragEvent(2, 1, [3, 2]));
    const operation = shown();
    if (operation.kind !== 'rotate') throw new Error('not a rotation');
    expect(operation.center).toEqual([3, 1]);
    handler.endDrag(context);
    await written();
    expect(store.getFeature('img')?.geometry).toEqual(before.geometry);
    expect(store.getFeature('img')?.properties['maplibre-gl-draw:rotation']).toBeCloseTo(
      10 + operation.counterclockwiseDegrees,
      10,
    );
  });

  it('turns a point with a field of rotation and a locked feature about the center of their box', async () => {
    store.updateFeature('f1', { locked: true });
    const features = [store.getFeature('f1') as Feature, store.getFeature('img') as Feature];
    start({ type: 'rotate' }, ['f1', 'img'], [3, 2]);
    handler.updateDrag(dragEvent(2, 1, [3, 2]));
    const operation = shown();
    if (operation.kind !== 'rotate') throw new Error('not a rotation');
    expect(operation.center).toEqual(selectionBox().center);
    // The image is drawn turned about that center, and the locked feature where it is
    expect(parts.drawn.drawsElsewhere('img')).toBe(true);
    expect(parts.drawn.drawsElsewhere('f1')).toBe(false);
    handler.endDrag(context);
    await written();
    expect(store.getFeature('img')?.geometry).not.toEqual(features[1].geometry);
    expect(store.getFeature('f1')?.geometry).toEqual(features[0].geometry);
    await expectPublicWrite(features, operation);
  });

  const resizeOf = (handle: HandleType, from: Coordinate, to: Coordinate) => {
    start({ type: 'resize', handle }, ['f1', 'img', 'cir'], from);
    handler.updateDrag(dragEvent(to[0], to[1], from));
    const operation = shown();
    if (operation.kind !== 'scale') throw new Error('not a scaling');
    return operation;
  };

  it('scales about the corner the handle leaves, by the distance to it over the one it started at', () => {
    const box = selectionBox();
    const operation = resizeOf('resize-ne', box.topRight, [
      box.topRight[0] + 1,
      box.topRight[1] + 2,
    ]);
    expect(operation.center).toEqual([box.bottomLeft[0], box.bottomLeft[1]]);
    const anchor = toPlane(box.bottomLeft);
    const from = toPlane(box.topRight);
    const to = toPlane([box.topRight[0] + 1, box.topRight[1] + 2]);
    expect(operation.sizeFactor).toBeCloseTo(
      Math.hypot(to[0] - anchor[0], to[1] - anchor[1]) /
        Math.hypot(from[0] - anchor[0], from[1] - anchor[1]),
      12,
    );
    expect(operation.eastFactor).toBeCloseTo(1 + (to[0] - from[0]) / (from[0] - anchor[0]), 12);
    expect(operation.northFactor).toBeCloseTo(1 + (to[1] - from[1]) / (from[1] - anchor[1]), 12);
  });

  it('scales by a side along its axis only, and by no factor below 0.1', () => {
    const box = selectionBox();
    const side: Coordinate = [box.topRight[0], box.center[1]];
    const operation = resizeOf('resize-e', side, [side[0] + 1, side[1] + 1]);
    expect(operation.northFactor).toBe(1);
    expect(operation.eastFactor).toBeGreaterThan(1);
    handler.cancel(context);
    // Near the side left where it is (and past it), the factors stay at 0.1
    const near = resizeOf('resize-e', side, [box.topLeft[0] + 0.001, side[1]]);
    expect(near.eastFactor).toBe(0.1);
    expect(near.sizeFactor).toBe(0.1);
    handler.cancel(context);
    const far = resizeOf('resize-e', side, [box.topLeft[0] - 10, side[1]]);
    expect(far.eastFactor).toBe(0.1);
  });

  it('does not stretch a box thinner than a pixel along that axis', () => {
    store.createFeature({
      ...square('flat', 0, 0),
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [10, 10],
          [12, 10],
        ],
      },
    });
    start({ type: 'resize', handle: 'resize-ne' }, ['flat'], [12, 10]);
    handler.updateDrag(dragEvent(13, 11, [12, 10]));
    const operation = shown();
    if (operation.kind !== 'scale') throw new Error('not a scaling');
    expect(operation.northFactor).toBe(1);
    expect(operation.eastFactor).toBeCloseTo(1.5, 12);
  });
});

describe('the locks of the features a drag of the selection moves', () => {
  beforeEach(() => {
    store.createFeature(square('f1', 0, 0));
    store.createFeature({ ...square('f2', 3, 0), locked: true });
    store.createFeature(square('f3', 0, 3));
  });

  for (const [name, hit, from] of [
    ['move', { type: 'move' }, [0.5, 0.5]],
    ['rotation', { type: 'rotate' }, [2, 5]],
    ['resize', { type: 'resize', handle: 'resize-ne' }, [4, 4]],
  ] as const) {
    it(`leaves a locked feature of the selection where it is, drawn and written (${name})`, async () => {
      const emit = vi.fn();
      context.eventEmitter = { emit, on: vi.fn(), off: vi.fn() } as never;
      start(hit, ['f1', 'f2', 'f3'], from as Coordinate);
      handler.updateDrag(dragEvent(from[0] + 1, from[1] + 1, from as Coordinate));
      expect(parts.drawn.drawsElsewhere('f2')).toBe(false);
      expect(parts.drawn.drawsElsewhere('f1')).toBe(true);
      const started = emit.mock.calls.find((call) => call[0] === 'drag.started')?.[1];
      expect(started).toMatchObject({
        kind: hit.type === 'move' ? 'feature' : 'handle',
      });
      expect(started.featureIds.toArray()).toEqual(['f1', 'f3']);
      handler.endDrag(context);
      await written();

      expect(writes).toEqual([['f1', 'f3']]);
      expect(store.getFeature('f2')?.geometry).toEqual(square('f2', 3, 0).geometry);
    });
  }

  it('does not start when the pointer is pressed on the locked feature', () => {
    store.setSelection('feature', ['f1', 'f2']);
    pointed = 'f2';
    handler.startDrag({ type: 'move' }, dragEvent(3.5, 0.5), context, selectionBox());
    expect(handler.isActive()).toBe(false);
    expect(parts.sketches.list()).toEqual([]);
    // Pressed on the feature that is not locked, it starts
    pointed = 'f1';
    handler.startDrag({ type: 'move' }, dragEvent(0.5, 0.5), context, selectionBox());
    expect(handler.isActive()).toBe(true);
  });

  it('does not start when every feature selected is locked, in read-only or under the interaction lock', () => {
    for (const setUp of [
      () => store.setSelection('feature', ['f2']),
      () => {
        store.setSelection('feature', ['f1']);
        store.setReadOnly(true);
      },
      () => {
        store.setReadOnly(false);
        store.setSelection('feature', ['f1']);
        store.setInteractionLock(true);
      },
    ]) {
      setUp();
      for (const hit of [{ type: 'move' }, { type: 'rotate' }] as const) {
        handler.startDrag(hit, dragEvent(0.5, 0.5), context, selectionBox());
        expect(handler.isActive()).toBe(false);
      }
    }
  });

  it('does not write a feature locked while it goes on', async () => {
    start({ type: 'rotate' }, ['f1', 'f3'], [2, 5]);
    handler.updateDrag(dragEvent(3, 6, [2, 5]));
    store.updateFeature('f3', { locked: true });
    writes.length = 0;
    handler.endDrag(context);
    await written();

    expect(writes).toEqual([['f1']]);
    expect(store.getFeature('f3')?.geometry).toEqual(square('f3', 0, 3).geometry);
    expect(store.getFeature('f1')?.geometry).not.toEqual(square('f1', 0, 0).geometry);
  });
});

describe('a selection with locked features, of a few and of many', () => {
  /** More features than the layer keeps, so that the selection is read from its rows */
  const MANY = FEATURES_KEPT + 6;

  for (const [count, name] of [
    [3, 'a few'],
    [MANY, 'many'],
  ] as const) {
    for (const [kind, hit, from] of [
      ['move', { type: 'move' }, [0.5, 0.5]],
      ['rotation', { type: 'rotate' }, [2, 5]],
      ['resize', { type: 'resize', handle: 'resize-ne' }, [4, 4]],
    ] as const) {
      it(`draws the locked ones as they are, writes the others only, given the others only (${kind}, ${name})`, async () => {
        // Squares in rows; every third one is locked, and the one pressed (f0) is not
        const ids: string[] = [];
        const before = new Map<string, Feature['geometry']>();
        for (let i = 0; i < count; i++) {
          const feature = {
            ...square(`f${i}`, (i % 30) * 0.1, Math.floor(i / 30) * 0.1, 0.05),
            locked: i % 3 === 1,
          };
          store.createFeature(feature);
          ids.push(feature.id);
          before.set(feature.id, feature.geometry);
        }
        const locked = ids.filter((_, i) => i % 3 === 1);
        store.setSelection('feature', ids);
        const box = selectionBox();
        // The reading of the rows of a selection of many, as the drawing gives it
        if (count > FEATURES_KEPT) {
          context.getManySelection = () => ({
            bbox: box,
            areaBbox: box,
            hasArea: true,
            allLocked: false,
            anyLocked: true,
            count,
            groups: new Set(),
          });
        }
        const made = vi.spyOn(store, 'getFeature');
        const started = vi.spyOn(context.transforms, 'start');
        const emit = vi.fn();
        context.eventEmitter = { emit, on: vi.fn(), off: vi.fn() } as never;
        handler.startDrag(hit, dragEvent(from[0], from[1]), context, box);
        handler.updateDrag(dragEvent(from[0] + 1, from[1] + 1, from as Coordinate));
        // No feature of the selection is made to start it when many are selected
        if (count > FEATURES_KEPT) expect(made).not.toHaveBeenCalled();
        made.mockRestore();
        const announced = emit.mock.calls.find((call) => call[0] === 'drag.started')?.[1];
        expect(announced).toMatchObject({
          kind: hit.type === 'move' ? 'feature' : 'handle',
        });
        expect([...announced.featureIds.iterate()]).toEqual(
          ids.filter((id) => !locked.includes(id)),
        );
        for (const id of locked) {
          const feature = store.getFeature(id);
          expect(parts.drawn.drawsElsewhere(id), id).toBe(false);
          expect(parts.drawn.over(feature), id).toBe(feature);
        }
        expect(parts.drawn.drawsElsewhere('f0')).toBe(true);
        writes.length = 0;
        handler.endDrag(context);
        const counts = await started.mock.results[0]?.value;
        await written();

        // The write is given the features of drag.ended, which hold no locked one
        expect(counts?.lockedCount).toBe(0);
        expect(counts?.changedCount).toBe(count - locked.length);
        const writtenIds = new Set(writes.flat());
        for (const id of locked) {
          expect(writtenIds.has(id), id).toBe(false);
          expect(store.getFeature(id)?.geometry, id).toEqual(before.get(id));
        }
        expect(writtenIds.has('f0')).toBe(true);
      });
    }
  }
});

describe('a feature locked or unlocked while a drag of the selection goes on', () => {
  beforeEach(() => {
    store.createLayer({
      ...(store.getLayer('l1') as Layer),
      id: 'l2',
      name: 'l2',
    });
    store.createFeature(square('f1', 0, 0));
    store.createFeature({ ...square('f3', 0, 3), layerId: 'l2' });
    store.createGroupWith({ id: 'g1', layerId: 'l2', name: 'g1', locked: false, visible: true }, [
      'f3',
    ]);
  });

  /** The features the shapes as they are drawn tell, from now on */
  const toldFrom = (): string[] => {
    const told: string[] = [];
    parts.drawn.subscribe((targets) => told.push(...idsOfTargets(targets)));
    return told;
  };

  const locks: Array<[string, (locked: boolean) => void]> = [
    ['itself', (locked) => store.updateFeature('f3', { locked })],
    ['its group', (locked) => store.updateGroup('g1', { locked })],
    ['its layer', (locked) => store.updateLayer('l2', { locked })],
  ];
  for (const [name, lock] of locks) {
    for (const hit of [{ type: 'move' }, { type: 'rotate' }] as const) {
      it(`is drawn where it is at once and not written, locked by ${name} (${hit.type})`, async () => {
        const before = store.getFeature('f3')?.geometry;
        start(hit, ['f1', 'f3'], [0.5, 0.5]);
        handler.updateDrag(dragEvent(1.5, 1, [0.5, 0.5]));
        expect(parts.drawn.over(store.getFeature('f3'))?.geometry).not.toEqual(before);
        const told = toldFrom();
        lock(true);
        // Told without a move of the pointer, and drawn as the document holds it (a lock of a
        // group or of a layer tells every target of the sketches, so that its members are not
        // listed)
        expect(told).toEqual(name === 'itself' ? ['f3'] : ['f1', 'f3']);
        expect(parts.drawn.drawsElsewhere('f3')).toBe(false);
        expect(parts.drawn.over(store.getFeature('f3'))?.geometry).toEqual(before);
        writes.length = 0;
        handler.endDrag(context);
        await written();
        expect(writes).toEqual([['f1']]);
        expect(store.getFeature('f3')?.geometry).toEqual(before);
      });

      it(`is drawn moved at once and written, unlocked by ${name} (${hit.type})`, async () => {
        const before = store.getFeature('f3')?.geometry;
        lock(true);
        start(hit, ['f1', 'f3'], [0.5, 0.5]);
        handler.updateDrag(dragEvent(1.5, 1, [0.5, 0.5]));
        expect(parts.drawn.drawsElsewhere('f3')).toBe(false);
        const told = toldFrom();
        lock(false);
        expect(told).toEqual(name === 'itself' ? ['f3'] : ['f1', 'f3']);
        expect(parts.drawn.drawsElsewhere('f3')).toBe(true);
        const drawn = parts.drawn.over(store.getFeature('f3'))?.geometry;
        expect(drawn).not.toEqual(before);
        writes.length = 0;
        handler.endDrag(context);
        await written();
        expect(writes).toEqual([['f1', 'f3']]);
        expect(store.getFeature('f3')?.geometry).toEqual(drawn);
      });
    }
  }

  const moves: Array<[string, () => void, () => void]> = [
    [
      'a locked group',
      () => {
        store.createFeature({ ...square('f4', 3, 3), layerId: 'l2' });
        store.createGroupWith(
          { id: 'g2', layerId: 'l2', name: 'g2', locked: true, visible: true },
          ['f4'],
        );
      },
      () => store.moveFeatures(['f3'], { kind: 'group', groupId: 'g2' }),
    ],
    [
      'a locked layer',
      () =>
        store.createLayer({
          ...(store.getLayer('l1') as Layer),
          id: 'l3',
          name: 'l3',
          locked: true,
        }),
      () => store.moveFeatures(['f3'], { kind: 'layer', layerId: 'l3' }),
    ],
  ];
  for (const [name, setUp, move] of moves) {
    it(`is drawn where it is at once and not written, moved into ${name}`, async () => {
      setUp();
      const before = store.getFeature('f3')?.geometry;
      start({ type: 'move' }, ['f1', 'f3'], [0.5, 0.5]);
      handler.updateDrag(dragEvent(1.5, 1, [0.5, 0.5]));
      expect(parts.drawn.drawsElsewhere('f3')).toBe(true);
      const told = toldFrom();
      move();
      expect(told).toContain('f3');
      expect(parts.drawn.drawsElsewhere('f3')).toBe(false);
      expect(parts.drawn.over(store.getFeature('f3'))?.geometry).toEqual(before);
      writes.length = 0;
      handler.endDrag(context);
      await written();
      expect(writes).toEqual([['f1']]);
      expect(store.getFeature('f3')?.geometry).toEqual(before);
    });
  }

  it('is drawn moved at once and written, moved out of a locked group', async () => {
    store.updateGroup('g1', { locked: true });
    const before = store.getFeature('f3')?.geometry;
    start({ type: 'move' }, ['f1', 'f3'], [0.5, 0.5]);
    handler.updateDrag(dragEvent(1.5, 1, [0.5, 0.5]));
    expect(parts.drawn.drawsElsewhere('f3')).toBe(false);
    const told = toldFrom();
    store.moveFeatures(['f3'], { kind: 'ungroup' });
    expect(told).toContain('f3');
    expect(parts.drawn.drawsElsewhere('f3')).toBe(true);
    const drawn = parts.drawn.over(store.getFeature('f3'))?.geometry;
    expect(drawn).not.toEqual(before);
    writes.length = 0;
    handler.endDrag(context);
    await written();
    expect(writes).toEqual([['f1', 'f3']]);
    expect(store.getFeature('f3')?.geometry).toEqual(drawn);
  });

  it('tells a feature a sketch names that a change updates, and no feature for a change of a group but its lock', () => {
    start({ type: 'move' }, ['f1', 'f3'], [0.5, 0.5]);
    handler.updateDrag(dragEvent(1.5, 1, [0.5, 0.5]));
    const told = toldFrom();
    store.updateGroup('g1', { name: 'renamed' });
    expect(told).toEqual([]);
    store.updateFeature('f3', { properties: { note: 'x' } });
    expect(told).toEqual(['f3']);
  });
});

describe('the parts of the write of a drag let go of', () => {
  it('tell the drawing none of the features they write: the document tells them', async () => {
    // A write in many parts, each run when the test says
    const queued: Array<() => void> = [];
    const bulkEdits = createBulkEdits(store, rows, {
      budgetMs: 0,
      now: () => 0,
      schedule: (fn) => queued.push(fn),
    });
    context.bulkEdits = bulkEdits;
    context.transforms = testFeatureBulk(bulkEdits).transforms;
    const ids = Array.from({ length: 40 }, (_, i) => `m${i}`);
    for (const [i, id] of ids.entries()) store.createFeature(square(id, i * 2, 0));
    start({ type: 'move' }, ids, [0.5, 0.5]);
    handler.updateDrag(dragEvent(1.5, 1, [0.5, 0.5]));
    const told: string[] = [];
    parts.drawn.subscribe((targets) => told.push(...idsOfTargets(targets)));
    writes.length = 0;
    handler.endDrag(context);
    while (queued.length > 0) queued.shift()?.();
    await bulkEdits.waitForWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(writes.length).toBeGreaterThan(1);
    expect(new Set(writes.flat())).toEqual(new Set(ids));
    expect(told).toEqual([]);
    expect(parts.sketches.list()).toEqual([]);
  });
});

describe('a feature deleted while a drag of the selection goes on', () => {
  beforeEach(() => {
    store.createFeature(square('f1', 0, 0));
    store.createFeature(square('f2', 3, 0));
  });

  for (const hit of [
    { type: 'move' },
    { type: 'rotate' },
    { type: 'resize', handle: 'resize-ne' },
  ] as const) {
    it(`leaves it deleted, and the rest goes on (${hit.type})`, async () => {
      start(hit, ['f1', 'f2'], [4, 1]);
      handler.updateDrag(dragEvent(5, 2, [4, 1]));
      store.deleteFeature('f2');
      expect(() => handler.updateDrag(dragEvent(5.5, 2.5, [4, 1]))).not.toThrow();
      expect(parts.sketches.transformOf('f1')).not.toBeNull();
      handler.endDrag(context);
      await written();

      expect(store.getFeature('f2')).toBeUndefined();
      expect(writes).toEqual([['f1']]);
    });
  }
});

describe('the arrow keys', () => {
  beforeEach(() => {
    store.createFeature(square('f1', 0, 0));
    store.createFeature(square('f2', 3, 0));
  });

  // A press and its release: the move of a hold is written when the key is let go of
  const key = (name: string, shift = false) => {
    const nudges = new Nudges();
    const used = nudges.press(context, name, { ...NO_MODIFIERS, shift });
    nudges.release(name);
    return used;
  };

  it('move the selection as features.translate to the selection writes, one hold per write', async () => {
    const numbers: number[] = [];
    rows.subscribe((change) => {
      if (change.rows) numbers.push(change.operationId);
    });
    store.setSelection('feature', ['f1', 'f2']);
    expect(key('ArrowRight')).toBe(true);
    expect(writes).toEqual([]);
    await written();
    expect(writes).toEqual([['f1', 'f2']]);
    // One pixel of the map (1 degree is 10 pixels) from the first position of the first feature
    await expectPublicWrite([square('f1', 0, 0), square('f2', 3, 0)], {
      kind: 'translate',
      from: [0, 0],
      to: [0.1, 0],
    });
    expect(key('ArrowDown', true)).toBe(true);
    await written();
    expect(writes).toHaveLength(2);
    expect(new Set(numbers).size).toBe(2);
  });

  it('leave a locked feature where it is, and are not used when every one is locked', async () => {
    store.updateFeature('f1', { locked: true });
    writes.length = 0;
    store.setSelection('feature', ['f1', 'f2']);
    expect(key('ArrowLeft')).toBe(true);
    await written();
    expect(writes).toEqual([['f2']]);
    expect(store.getFeature('f1')?.geometry).toEqual(square('f1', 0, 0).geometry);

    store.setSelection('feature', ['f1']);
    expect(key('ArrowLeft')).toBe(false);
    store.setSelection('feature', ['f2']);
    store.setReadOnly(true);
    expect(key('ArrowLeft')).toBe(false);
  });
});

describe('read-only while a drag of the selection goes on', () => {
  beforeEach(() => {
    store.createFeature(square('f1', 0, 0));
  });

  for (const hit of [
    { type: 'move' },
    { type: 'rotate' },
    { type: 'resize', handle: 'resize-ne' },
  ] as const) {
    it(`gives it up at once: nothing is written, and it is drawn as it is (${hit.type})`, async () => {
      const emit = vi.fn();
      context.eventEmitter = { emit, on: vi.fn(), off: vi.fn() } as never;
      start(hit, ['f1'], [1, 1]);
      handler.updateDrag(dragEvent(2, 2, [1, 1]));
      expect(parts.sketches.transformOf('f1')).not.toBeNull();
      store.setReadOnly(true);

      expect(parts.sketches.list()).toEqual([]);
      expect(handler.isActive()).toBe(false);
      expect(store.getDragState()).toBeNull();
      const [name, ended] = emit.mock.calls[emit.mock.calls.length - 1];
      expect(name).toBe('drag.ended');
      expect(ended).toMatchObject({
        kind: hit.type === 'move' ? 'feature' : 'handle',
        cancelled: true,
      });
      expect(ended.featureIds.toArray()).toEqual(['f1']);
      handler.endDrag(context);
      await written();
      expect(writes).toEqual([]);
      expect(store.getFeature('f1')?.geometry).toEqual(square('f1', 0, 0).geometry);
    });
  }
});
