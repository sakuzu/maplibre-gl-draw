// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drags of the handles that give a patch (the radius of a circle, a handle a provider puts on a
 * feature), and the events of every kind of drag of the select mode
 *
 * - Nothing is written to the Store from the press to the release, whatever the kind of the drag
 * - While a handle is dragged, its feature is drawn as the document holds it, with the patch the
 *   handle gives put over it: a key the patch does not give is drawn as it is now. The handle is
 *   asked its patch for the feature as it is drawn
 * - When it is let go of, the patch is asked once more and written once, as `features.update`
 *   writes it, as the operation the drag took when it started. A move the handle gives null for
 *   keeps the patch shown last, which is written for a null when it is let go of; a drag never
 *   given a patch writes nothing
 * - A drag a provider refuses does not start; the provider is told the end once, after the write,
 *   also when the drag is given up
 * - The events come in order: drag.started, drag.changed once per move of the pointer (after the
 *   sketch changed), drag.ended (before the write), then the write, as the operation of
 *   drag.started. Their payloads carry what the declaration says
 * - The sketch is marked as being written when the drag is let go of, and goes with the last
 *   change of the operation (at once when nothing is written)
 * - Read-only in the middle gives the drag up
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { summaryOfChange } from '../../api/impl/document-access/summary.js';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import type { FeaturePatch } from '../../api/model.js';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import { DEFAULT_TOPOLOGY_CONFIG } from '../../shared/config/topology.js';
import { type EngineSignals, EventEmitterImpl } from '../../shared/utils/event-emitter.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { Coordinate, Feature, StoreChange } from '../../store/types.js';
import { selectDragParts } from '../../test-utils.js';
import type { AuxiliaryHandleProvider } from '../../view/ui/auxiliary-handles.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import { computeSelectionBoundingBox, getSelectedFeatures } from '../../view/ui/helper.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import type { EngineModeContext } from '../handler.js';
import { SelectModeDragHandler } from './drag-handler.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };
const RADIUS = 'maplibre-gl-draw:radiusMeters';
const ANGLE = 'maplibre-gl-draw:radiusHandleAngle';

/** A feature of the layer */
function feature(id: string, geometry: Feature['geometry'], extra: Partial<Feature> = {}): Feature {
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
    ...extra,
  };
}

/** A circle of 1 km */
const CIRCLE = feature(
  'c1',
  { type: 'Point', coordinates: [0, 0] },
  { type: 'Circle', properties: { [RADIUS]: 1000 } },
);
/** A line of three vertices */
const LINE = feature('ln', {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [10, 0],
    [20, 0],
  ],
});
/** A square */
const SQUARE = feature('sq', {
  type: 'Polygon',
  coordinates: [
    [
      [30, 0],
      [40, 0],
      [40, 10],
      [30, 10],
      [30, 0],
    ],
  ],
});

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
    project: (lngLat: { lng: number; lat: number } | [number, number]) =>
      Array.isArray(lngLat)
        ? { x: lngLat[0] * 10, y: -lngLat[1] * 10 }
        : { x: lngLat.lng * 10, y: -lngLat.lat * 10 },
    unproject: (p: { x: number; y: number } | [number, number]) =>
      Array.isArray(p) ? { lng: p[0] / 10, lat: -p[1] / 10 } : { lng: p.x / 10, lat: -p.y / 10 },
  };
}

type DragName = 'drag.started' | 'drag.changed' | 'drag.ended';

let store: InstanceDocument;
let parts: ReturnType<typeof selectDragParts>;
let context: EngineModeContext;
let handler: SelectModeDragHandler;
let emitter: EventEmitterImpl;
/** The writes of the features, in order */
let changes: StoreChange[];
/** What happened, in order: the drag events, the writes and the calls of the provider */
let log: string[];
/** The payloads of the drag events, in order */
let signals: [DragName, EngineSignals[DragName]][];
/** The features each drag event names, read when it fires */
let namedIds: string[][];

beforeEach(() => {
  const rows = createStore();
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
  for (const f of [CIRCLE, LINE, SQUARE]) store.createFeature(structuredClone(f));
  parts = selectDragParts(store, rows);
  emitter = new EventEmitterImpl();
  context = {
    store,
    spatialIndex: new StoreSpatialIndex(store),
    map: makeMap(),
    plugins: undefined,
    selectionScope: createSelectionScope(),
    eventEmitter: emitter,
    topology: { ...DEFAULT_TOPOLOGY_CONFIG },
    // Nothing is under the pointer but what the handle hit names
    hitTestTopmost: () => null,
    ...parts,
  } as unknown as EngineModeContext;
  handler = new SelectModeDragHandler();
  // The handler of the mode of the instance
  handler.attach();
  changes = [];
  log = [];
  signals = [];
  namedIds = [];
  for (const name of ['drag.started', 'drag.changed', 'drag.ended'] as const) {
    emitter.on(name, (payload) => {
      signals.push([name, payload]);
      // The features named, read when the event fires
      namedIds.push(payload.featureIds.toArray());
      const cancelled = (payload as Partial<EngineSignals['drag.ended']>).cancelled === true;
      log.push(cancelled ? 'cancelled' : name);
    });
  }
  store.subscribe((change) => {
    if (!change.features?.updated?.length) return;
    changes.push(change);
    log.push(`write:${change.features.updated.map((u) => u.id).join(',')}`);
  });
});

/** Starts a drag of a handle hit, the feature selected */
function grab(hit: HandleHitResult, from: Coordinate, selected: string[]): void {
  store.setSelection('feature', selected);
  const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
  handler.startDrag(hit, dragEvent(from[0], from[1]), context, bbox);
}

/** The radius of a feature, as it is drawn and in the document */
function radiiOf(id: string): { drawn: unknown; document: unknown } {
  const document = store.getFeature(id);
  return {
    drawn: parts.drawn.over(document)?.properties[RADIUS],
    document: document?.properties[RADIUS],
  };
}

/** Registers a provider of a handle on the features, which gives the patches `patchOf` makes */
function provide(
  patchOf: (feature: Feature | null, event: DragNormalizedEvent) => FeaturePatch | null,
  accept = true,
): void {
  const provider: AuxiliaryHandleProvider = {
    id: 'p1',
    getHandles: () => [{ id: 'h1', position: [5, 5] }],
    onHandleDragStart: () => {
      log.push('start');
      return accept ? {} : null;
    },
    onHandleDrag: (_grip, dragged, event) => {
      log.push(`patch:${event.lngLat.lng}`);
      return patchOf(dragged, event);
    },
    onHandleDragEnd: () => {
      log.push('end');
    },
  };
  context.selectionScope.auxiliaryHandles.register(provider);
}

/** The hit of the handle of the provider on a feature */
const handleOn = (featureId: string): HandleHitResult => ({
  type: 'auxiliary',
  featureId,
  auxiliary: { providerId: 'p1', handleId: 'h1', featureId },
});

/** A patch that moves a line to the pointer, and names it */
const lineTo = (_dragged: Feature | null, event: DragNormalizedEvent): FeaturePatch => ({
  geometry: {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [event.lngLat.lng, event.lngLat.lat],
    ],
  },
  properties: { width: event.lngLat.lng },
});

describe('a drag of the radius of a circle', () => {
  it('writes nothing in the middle, draws the radius it gives, and writes it once', async () => {
    grab({ type: 'radius', featureId: 'c1' }, [0.009, 0], ['c1']);
    handler.updateDrag(dragEvent(0.02, 0, [0.009, 0]));
    handler.updateDrag(dragEvent(0.03, 0, [0.009, 0]));

    expect(changes).toHaveLength(0);
    const during = radiiOf('c1');
    expect(during.document).toBe(1000);
    expect(during.drawn).toBeGreaterThan(3000);
    expect(parts.drawn.over(store.getFeature('c1'))?.properties[ANGLE]).toBeCloseTo(90, 3);

    handler.endDrag(context, dragEvent(0.03, 0, [0.009, 0]));
    await parts.bulkEdits.waitForWrites();

    expect(changes).toHaveLength(1);
    const written = store.getFeature('c1')?.properties ?? {};
    expect(written[RADIUS]).toBe(during.drawn);
    expect(written[ANGLE]).toBeCloseTo(90, 3);
    // The patch is the radius and the direction of the handle, nothing else
    expect(Object.keys(written).sort()).toEqual([ANGLE, RADIUS]);
    expect(parts.sketches.list()).toEqual([]);
  });

  it('is written with the radius where the pointer is let go of', () => {
    grab({ type: 'radius', featureId: 'c1' }, [0.009, 0], ['c1']);
    handler.updateDrag(dragEvent(0.02, 0, [0.009, 0]));
    handler.endDrag(context, dragEvent(0.04, 0, [0.009, 0]));

    const atEnd = store.getFeature('c1')?.properties[RADIUS] as number;
    expect(atEnd).toBeGreaterThan(4000);
  });

  it('given up with Escape, writes nothing and draws the circle as it is', () => {
    grab({ type: 'radius', featureId: 'c1' }, [0.009, 0], ['c1']);
    handler.updateDrag(dragEvent(0.02, 0, [0.009, 0]));
    handler.cancel(context);

    expect(changes).toHaveLength(0);
    expect(radiiOf('c1')).toEqual({ drawn: 1000, document: 1000 });
    expect(log).toEqual(['drag.started', 'drag.changed', 'cancelled']);
    expect(parts.sketches.list()).toEqual([]);
  });

  it('given up when the document turns read-only in the middle', () => {
    grab({ type: 'radius', featureId: 'c1' }, [0.009, 0], ['c1']);
    handler.updateDrag(dragEvent(0.02, 0, [0.009, 0]));
    store.setReadOnly(true);

    expect(handler.isActive()).toBe(false);
    expect(log).toEqual(['drag.started', 'drag.changed', 'cancelled']);
    expect(radiiOf('c1')).toEqual({ drawn: 1000, document: 1000 });
    handler.endDrag(context);
    expect(changes).toHaveLength(0);
  });
});

describe('a drag of a handle a provider puts on a feature', () => {
  it('draws the patch over the feature the document holds, and writes nothing in the middle', () => {
    provide(lineTo);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));

    expect(changes).toHaveLength(0);
    const drawn = parts.drawn.over(store.getFeature('ln'));
    expect(drawn?.geometry).toEqual(lineTo(null, dragEvent(6, 1)).geometry);
    expect(drawn?.properties.width).toBe(6);
    expect(store.getFeature('ln')?.geometry).toEqual(LINE.geometry);
  });

  it('draws a key the patch does not give as the document holds it now', () => {
    provide(lineTo);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    // Another edit writes a style and an attribute meanwhile
    store.updateFeature('ln', { style: { strokeColor: '#00ff00' }, properties: { n: 3 } });
    changes = [];

    const drawn = parts.drawn.over(store.getFeature('ln'));
    expect(drawn?.style).toEqual({ strokeColor: '#00ff00' });
    expect(drawn?.properties).toEqual({ n: 3, width: 6 });
  });

  it('asks the patch for the feature as it is drawn', () => {
    const seen: unknown[] = [];
    provide((dragged, event) => {
      seen.push(dragged?.properties.width);
      return lineTo(dragged, event);
    });
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    handler.updateDrag(dragEvent(7, 1, [5, 5]));
    handler.endDrag(context, dragEvent(8, 1, [5, 5]));

    // The first with the document, then each with the patch shown last put over it
    expect(seen).toEqual([undefined, 6, 7]);
  });

  it('asks the patch once more when it is let go of, tells it with drag.changed, and writes it once as features.update', async () => {
    provide(lineTo);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    handler.endDrag(context, dragEvent(9, 2, [5, 5]));
    await parts.bulkEdits.waitForWrites();

    expect(log).toEqual([
      'start',
      'drag.started',
      'patch:6',
      'drag.changed',
      'patch:9',
      'drag.changed',
      'drag.ended',
      'write:ln',
      'end',
    ]);
    expect(changes).toHaveLength(1);
    expect(store.getFeature('ln')?.geometry).toEqual(lineTo(null, dragEvent(9, 2)).geometry);
    expect(store.getFeature('ln')?.properties).toEqual({ width: 9 });
  });

  it('writes the patch drawn for a patch of null when it is let go of, and its sketch goes at once', () => {
    provide((dragged, event) => (event.lngLat.lng > 8 ? null : lineTo(dragged, event)));
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    handler.endDrag(context, dragEvent(9, 2, [5, 5]));

    expect(changes).toHaveLength(1);
    expect(parts.sketches.list()).toEqual([]);
    expect(store.getFeature('ln')?.geometry).toEqual(lineTo(null, dragEvent(6, 1)).geometry);
  });

  it('keeps showing the patch shown last for a move it gives null, and writes it for a null', async () => {
    provide((dragged, event) => (event.lngLat.lng > 8 ? null : lineTo(dragged, event)));
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    // Out of the range of the handle: what is drawn and told stays
    handler.updateDrag(dragEvent(9, 2, [5, 5]));
    expect(parts.drawn.over(store.getFeature('ln'))?.geometry).toEqual(
      lineTo(null, dragEvent(6, 1)).geometry,
    );
    handler.updateDrag(dragEvent(7, 1, [5, 5]));
    handler.endDrag(context, dragEvent(9, 3, [5, 5]));
    await parts.bulkEdits.waitForWrites();

    expect(log).toEqual([
      'start',
      'drag.started',
      'patch:6',
      'drag.changed',
      'patch:9',
      'patch:7',
      'drag.changed',
      'patch:9',
      'drag.ended',
      'write:ln',
      'end',
    ]);
    const told = signals.filter(([name]) => name === 'drag.changed');
    expect(told.map(([, payload]) => (payload as EngineSignals['drag.changed']).patch)).toEqual([
      lineTo(null, dragEvent(6, 1)),
      lineTo(null, dragEvent(7, 1)),
    ]);
    const ended = signals.find(([name]) => name === 'drag.ended')?.[1];
    expect((ended as EngineSignals['drag.ended']).cancelled).toBe(false);
    expect(store.getFeature('ln')?.geometry).toEqual(lineTo(null, dragEvent(7, 1)).geometry);
    expect(store.getFeature('ln')?.properties).toEqual({ width: 7 });
  });

  it('is cleared when it is given up and the provider throws at its end', () => {
    const provider: AuxiliaryHandleProvider = {
      id: 'p1',
      getHandles: () => [{ id: 'h1', position: [5, 5] }],
      onHandleDragStart: () => ({}),
      onHandleDrag: (_grip, dragged, event) => lineTo(dragged, event),
      onHandleDragEnd: () => {
        throw new Error('the end of the provider');
      },
    };
    context.selectionScope.auxiliaryHandles.register(provider);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));

    expect(() => handler.cancel(context)).toThrow('the end of the provider');
    expect(store.getDragState()).toBeNull();
    expect(context.map.dragPan.isEnabled()).toBe(true);
    expect(parts.sketches.list()).toEqual([]);
    expect(handler.isActive()).toBe(false);
    expect(changes).toHaveLength(0);
  });

  it('writes nothing, and shows nothing, when the handle never gives a patch', () => {
    provide(() => null);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    expect(parts.sketches.list()).toEqual([]);
    handler.endDrag(context, dragEvent(9, 2, [5, 5]));

    expect(changes).toHaveLength(0);
    expect(parts.sketches.list()).toEqual([]);
    expect(log).toEqual(['start', 'drag.started', 'patch:6', 'patch:9', 'drag.ended', 'end']);
  });

  it('does not start when the provider refuses it', () => {
    provide(lineTo, false);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    handler.endDrag(context);

    expect(log).toEqual(['start']);
    expect(handler.isActive()).toBe(false);
    expect(changes).toHaveLength(0);
  });

  it('tells the provider the end once when it is given up, and writes nothing', () => {
    provide(lineTo);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    handler.cancel(context);
    handler.cancel(context);

    expect(log).toEqual(['start', 'drag.started', 'patch:6', 'drag.changed', 'cancelled', 'end']);
    expect(changes).toHaveLength(0);
    expect(parts.drawn.over(store.getFeature('ln'))?.geometry).toEqual(LINE.geometry);
  });

  it('is given up when its feature is deleted in the middle', () => {
    provide(lineTo);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    store.deleteFeature('ln');

    expect(handler.isActive()).toBe(false);
    expect(log.slice(-2)).toEqual(['cancelled', 'end']);
  });
});

describe('the sketch of a drag of a handle', () => {
  it('is marked as being written when it is let go of, and goes with the last change', async () => {
    provide(lineTo);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    const seen: boolean[] = [];
    store.subscribe((change) => {
      if (!change.features?.updated?.length) return;
      seen.push(parts.sketches.list()[0]?.isBeingWritten === true);
      // Its feature is drawn as the document holds it from the change of its write on
      expect(parts.drawn.over(store.getFeature('ln'))).toBe(store.getFeature('ln'));
    });
    handler.endDrag(context, dragEvent(9, 2, [5, 5]));
    expect(seen).toEqual([true]);
    await Promise.resolve();
    expect(parts.sketches.list()).toEqual([]);
  });
});

/** Every kind of drag, started and moved twice */
const KINDS: {
  name: string;
  kind: 'feature' | 'vertex' | 'handle';
  start(): void;
  move(step: number): void;
  release(): void;
  /** What drag.changed carries besides the common fields */
  values: 'operation' | 'vertices' | 'patch';
  /** Whether it shows a shape of its own from the start (told by a drag.changed then) */
  shownAtStart?: true;
}[] = [
  {
    name: 'a move',
    kind: 'feature',
    start: () => grab({ type: 'move' }, [5, 0], ['ln', 'sq']),
    move: (step) => handler.updateDrag(dragEvent(5 + step, 1, [5, 0])),
    release: () => handler.endDrag(context),
    values: 'operation',
  },
  {
    name: 'a rotation',
    kind: 'feature',
    start: () => grab({ type: 'rotate' }, [20, 15], ['ln', 'sq']),
    move: (step) => handler.updateDrag(dragEvent(20 + step, 15, [20, 15])),
    release: () => handler.endDrag(context),
    values: 'operation',
  },
  {
    name: 'a resize',
    kind: 'feature',
    start: () => grab({ type: 'resize', handle: 'resize-se' }, [40, -1], ['ln', 'sq']),
    move: (step) => handler.updateDrag(dragEvent(40 + step, -1 - step, [40, -1])),
    release: () => handler.endDrag(context),
    values: 'operation',
  },
  {
    name: 'a drag of a vertex',
    kind: 'vertex',
    start: () =>
      grab({ type: 'vertex', featureId: 'ln', vertexRef: { ring: 0, index: 1 } }, [10, 0], ['ln']),
    move: (step) => handler.updateDrag(dragEvent(10 + step, 1, [10, 0])),
    release: () => handler.endDrag(context),
    values: 'vertices',
  },
  {
    name: 'a drag of a midpoint',
    kind: 'vertex',
    start: () =>
      grab({ type: 'midpoint', featureId: 'ln', vertexRef: { ring: 0, index: 0 } }, [5, 0], ['ln']),
    move: (step) => handler.updateDrag(dragEvent(5 + step, 1, [5, 0])),
    release: () => handler.endDrag(context),
    values: 'vertices',
    shownAtStart: true,
  },
  {
    name: 'a drag of the radius',
    kind: 'handle',
    start: () => grab({ type: 'radius', featureId: 'c1' }, [0.009, 0], ['c1']),
    move: (step) => handler.updateDrag(dragEvent(0.01 + step / 100, 0, [0.009, 0])),
    release: () => handler.endDrag(context),
    values: 'patch',
  },
  {
    name: 'a drag of a handle of a provider',
    kind: 'handle',
    start: () => {
      provide(lineTo);
      grab(handleOn('ln'), [5, 5], ['ln']);
    },
    move: (step) => handler.updateDrag(dragEvent(5 + step, 1, [5, 5])),
    release: () => handler.endDrag(context),
    values: 'patch',
  },
];

describe('the events of every kind of drag', () => {
  for (const kind of KINDS) {
    it(`${kind.name} writes nothing from the press to the release`, async () => {
      kind.start();
      kind.move(1);
      kind.move(2);
      expect(changes).toHaveLength(0);
      kind.release();
      await parts.bulkEdits.waitForWrites();
      expect(changes.length).toBeGreaterThan(0);
    });

    it(`${kind.name} announces its events in order, and writes as the operation of drag.started`, async () => {
      kind.start();
      kind.move(1);
      kind.move(2);
      kind.release();
      await parts.bulkEdits.waitForWrites();

      const order = log.filter((entry) => entry.startsWith('drag.') || entry.startsWith('write:'));
      const events = [
        'drag.started',
        ...(kind.shownAtStart ? ['drag.changed'] : []),
        'drag.changed',
        'drag.changed',
        'drag.ended',
      ];
      expect(order.slice(0, events.length)).toEqual(events);
      expect(order.slice(events.length).every((entry) => entry.startsWith('write:'))).toBe(true);
      const operationId = signals[0][1].operationId;
      for (const [, payload] of signals) expect(payload.operationId).toBe(operationId);
      for (const change of changes) expect(summaryOfChange(change)?.operationId).toBe(operationId);
    });

    it(`${kind.name} carries what its declaration says`, () => {
      const selected = () => store.getSelection();
      kind.start();
      const selection = selected();
      kind.move(1);
      kind.release();

      for (const [name, payload] of signals) {
        expect(payload.kind, name).toBe(kind.kind);
        expect(payload.selection.type, name).toBe(selection.type);
        expect(payload.selection.ids.toArray(), name).toEqual(selection.ids.toArray());
        expect(payload.featureIds.count(), name).toBeGreaterThan(0);
      }
      const changed = signals.find(([name]) => name === 'drag.changed')?.[1] as
        | EngineSignals['drag.changed']
        | undefined;
      expect(changed).toBeDefined();
      const { operation, vertices, patch } = changed as EngineSignals['drag.changed'];
      expect(operation !== null).toBe(kind.values === 'operation');
      expect(vertices !== null).toBe(kind.values === 'vertices');
      expect(patch !== null).toBe(kind.values === 'patch');
      const ended = signals[signals.length - 1][1] as EngineSignals['drag.ended'];
      expect(ended.operation).toEqual(kind.values === 'operation' ? operation : null);
      expect(ended.cancelled).toBe(false);
    });

    it(`${kind.name} changes its sketch before drag.changed, and is not written before drag.ended`, () => {
      const read: { sketched: boolean; written: number }[] = [];
      emitter.on('drag.changed', () => {
        read.push({ sketched: parts.sketches.list().length === 1, written: changes.length });
      });
      emitter.on('drag.ended', () => {
        read.push({ sketched: parts.sketches.list().length === 1, written: changes.length });
      });
      kind.start();
      const before = parts.sketches.revision;
      kind.move(1);
      const after = parts.sketches.revision;
      kind.release();

      expect(after).toBeGreaterThan(before);
      expect(read).toEqual([
        ...(kind.shownAtStart ? [{ sketched: true, written: 0 }] : []),
        { sketched: true, written: 0 },
        { sketched: true, written: 0 },
      ]);
    });
  }

  it('fires drag.changed once per move of the pointer, with no throttling', () => {
    grab({ type: 'move' }, [5, 0], ['ln']);
    for (let i = 1; i <= 10; i++) handler.updateDrag(dragEvent(5 + i / 10, 0, [5, 0]));
    handler.endDrag(context);

    expect(signals.filter(([name]) => name === 'drag.changed')).toHaveLength(10);
  });

  it('names the features a drag changes: not the locked ones, nor those that left it', () => {
    store.updateFeature('sq', { locked: true });
    grab({ type: 'move' }, [5, 0], ['ln', 'sq', 'c1']);
    handler.updateDrag(dragEvent(6, 0, [5, 0]));
    store.deleteFeature('c1');
    handler.updateDrag(dragEvent(7, 0, [5, 0]));
    handler.endDrag(context);

    // The deletion is told by a drag.changed of its own, without a move of the pointer
    expect(namedIds).toEqual([['ln', 'c1'], ['ln', 'c1'], ['ln'], ['ln'], ['ln']]);
  });

  it('carries the vertices placed of a drag of vertices, and the patch of a drag of a handle', () => {
    grab({ type: 'vertex', featureId: 'ln', vertexRef: { ring: 0, index: 1 } }, [10, 0], ['ln']);
    handler.updateDrag(dragEvent(11, 2, [10, 0]));
    handler.endDrag(context);
    provide(lineTo);
    grab(handleOn('ln'), [5, 5], ['ln']);
    handler.updateDrag(dragEvent(6, 1, [5, 5]));
    handler.endDrag(context);

    const changed = signals
      .filter(([name]) => name === 'drag.changed')
      .map(([, payload]) => payload as EngineSignals['drag.changed']);
    expect(changed[0].vertices).toEqual([
      { featureId: 'ln', vertex: { ring: 0, index: 1 }, position: [11, 2] },
    ]);
    expect(changed[1].patch).toEqual(lineTo(null, dragEvent(6, 1)));
  });
});

describe('what is left of the writes in the middle of a drag', () => {
  /** The files of the source, but the tests */
  async function sources(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      if ((await stat(path)).isDirectory()) out.push(...(await sources(path)));
      else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(path);
    }
    return out;
  }

  it('is nothing: no mark of an update in the middle, no discard of one, no record of them', async () => {
    const root = join(import.meta.dirname, '..', '..');
    const found: string[] = [];
    for (const file of await sources(root)) {
      const text = await readFile(file, 'utf8');
      if (/isIntermediate|abortIntermediateUpdates|IntermediateWrites/.test(text)) found.push(file);
    }
    expect(found).toEqual([]);
  });
});
