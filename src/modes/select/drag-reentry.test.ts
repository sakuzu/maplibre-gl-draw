// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a drag leaves when the code outside it, called while it goes on, calls back into the
 * instance: one table of every place the code outside is called, every operation it may do
 * there, and every kind of drag, on an instance driven with the input of the pointer
 *
 * The operations include asking the hit test and the snap of the context of a plugin.
 *
 * The places, the operations and the kinds are the lists below, each written once; every
 * combination runs, those that cannot happen too: a run whose place is not reached does nothing,
 * and the table checks that the places a kind reaches are those it lists. Whatever is done where,
 * once the writes have arrived: no sketch of the drag is left (one added from outside stays),
 * the drag state and the vertices that follow it are cleared, the drag of the map is on again as
 * often as it was stopped, drag.started and drag.ended come as a pair (once each for a drag that
 * started), nothing of the drag comes after drag.ended, the end of an extension comes once for each
 * drag it took, nothing throws, and no drag starts once the mode was changed (the input after it
 * goes to the new mode).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { summaryOfChange } from '../../api/impl/document-access/summary.js';
import type {
  Draw,
  Feature,
  FeatureTypeDefinition,
  HandleProvider,
  PluginContext,
} from '../../index.js';
import {
  createCountedInstance,
  createDragScene,
  createSyntheticDrag,
  dragEventAt,
  featureOf,
  MAP_STUB_ZOOM,
} from '../../test-utils.js';

type Position = [number, number];

/** The places the code outside is called, in the order a drag reaches them */
const POINTS = [
  'onDragStart',
  'a change of the edit applied first',
  'the hit test of a feature type',
  'drag.started',
  'onDrag at a move',
  'drag.changed',
  'drag.ended',
  'onDrag at the release',
  'a change of the write',
  'onDragEnd',
  'a change of the document',
  'vertexSelection.changed',
  'the events of a drag.remove',
] as const;
type Point = (typeof POINTS)[number];

/** What the code outside does there, with the context of a plugin of the instance */
type Operation = (draw: Draw, featureId: string, ctx: PluginContext) => void;

/** The ID of the sketch an operation adds from outside, which stays once the drag ends */
const OUTSIDE_SKETCH = 'outside';

/** Writes the geometry of a feature moved a little, a vertex added in front of a line */
function reshape(draw: Draw, id: string): void {
  const feature = draw.features.get(id);
  if (!feature) return;
  const { geometry } = feature;
  if (geometry.type === 'LineString') {
    draw.features.update(id, {
      geometry: { type: 'LineString', coordinates: [[-0.5, 0], ...geometry.coordinates] },
    });
  } else if (geometry.type === 'Point') {
    const [x, y] = geometry.coordinates;
    draw.features.update(id, { geometry: { type: 'Point', coordinates: [x + 0.05, y] } });
  }
}

const OPERATIONS = {
  'turns the document read-only': (draw) => draw.setReadOnly(true),
  'deletes the feature grabbed': (draw, id) => {
    draw.features.delete(id);
  },
  'locks the feature grabbed': (draw, id) => {
    draw.features.update(id, { locked: true });
  },
  'changes the mode': (draw) => {
    draw.setMode('drawLine');
  },
  'changes the mode and back to select': (draw) => {
    draw.setMode('drawLine');
    draw.setMode('select');
  },
  'clears the selection': (draw) => draw.selection.clear(),
  'writes the feature grabbed as features.update': (draw, id) => {
    draw.features.update(id, { properties: { other: 1 } });
  },
  'reshapes the feature grabbed': reshape,
  'adds a sketch over the feature grabbed': (draw, id) => {
    draw.sketches.add({
      id: OUTSIDE_SKETCH,
      edit: {
        kind: 'transform',
        target: [id],
        operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
      },
    });
  },
  'removes the sketches of the select mode': (draw) => {
    for (const sketch of draw.sketches.list()) {
      if (sketch.id.startsWith('maplibre-gl-draw:')) draw.sketches.remove(sketch.id);
    }
  },
  'adds a sketch and removes it': (draw, id) => {
    draw.sketches.add({
      id: 'gone',
      edit: { kind: 'update', featureId: id, patch: { properties: { other: 2 } } },
      isBeingWritten: true,
    });
    draw.sketches.remove('gone');
  },
  'takes the feature grabbed out of the drag': (draw, id) => {
    draw.drag.remove([id]);
  },
  'takes another feature out of the drag': (draw, id) => {
    draw.drag.remove(['ln', 'pin', 'lk', 'c1'].filter((other) => other !== id));
  },
  'takes every feature out of the drag': (draw) => {
    draw.drag.remove(['ln', 'pin', 'lk', 'c1']);
  },
  'takes the vertices of the feature grabbed out of the drag': (draw, id) => {
    draw.drag.remove({
      featureId: id,
      vertices: [0, 1, 2, 3].map((index) => ({ ring: 0, index })),
    });
  },
  'reads the features as drawn': (draw, id) => {
    draw.rendered.get(id);
    draw.rendered.getMany(['ln', 'pin', 'lk', 'c1', 'none']);
  },
  'asks the hit test of a plugin': (_draw, id, ctx) => {
    for (const at of [
      [1, 0],
      [-1, 1],
      [0, -2],
    ] as Position[]) {
      const point = ctx.screen.project(at);
      ctx.hitTest(point);
      ctx.hitTest(point, { exceptIds: new Set([id]), datasets: false, tolerancePx: 8 });
    }
  },
  // Snapping is on for the asking alone, so that the snap providers read the features as drawn
  // while the drag changes or removes its sketches; the drag itself goes on without it
  'asks a snap of a plugin': (draw, _id, ctx) => {
    draw.options.update({ snapping: { enabled: true } });
    try {
      for (const at of [
        [1, 0],
        [-1, 1],
        [0, -2],
      ] as Position[])
        ctx.snap(ctx.screen.project(at));
    } finally {
      draw.options.update({ snapping: { enabled: false } });
    }
  },
} satisfies Record<string, Operation>;
type OperationName = keyof typeof OPERATIONS;

/** The operations that change the mode */
const MODE_CHANGES: ReadonlySet<OperationName> = new Set([
  'changes the mode',
  'changes the mode and back to select',
]);

/** A kind of drag: what is selected, where it is grabbed, and the places it reaches */
interface Kind {
  readonly name: string;
  /** The feature the operations name (the feature grabbed) */
  readonly featureId: string;
  /** What is selected before the drag */
  readonly selected: readonly string[];
  /** Where the pointer is pressed, moved twice and let go of */
  readonly path: readonly [Position, Position, Position, Position];
  /** What its events say it grabbed (null for a drag with no event) */
  readonly grabs: 'feature' | 'vertex' | 'handle' | null;
  /** The places it reaches when nothing is done there */
  readonly reaches: readonly Point[];
  /**
   * What `draw.drag.remove` takes out of it at its first drag.changed, for the place of the events
   * that tells (none for a drag with no event)
   */
  readonly leaves: string | null;
}

/** The kinds of drag (`drag-handler.ts`): those of the selection, of vertices and of handles */
const KINDS: readonly Kind[] = [
  {
    name: 'a move',
    leaves: 'ln',
    grabs: 'feature',
    featureId: 'pin',
    // A feature selected is locked: the feature pressed on is asked for
    selected: ['ln', 'pin', 'lk'],
    path: [
      [-1, 1],
      [-0.9, 1.1],
      [-0.8, 1.2],
      [-0.7, 1.3],
    ],
    reaches: [
      'the hit test of a feature type',
      'drag.started',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'a change of the write',
      'a change of the document',
    ],
  },
  {
    name: 'a resize',
    leaves: 'pin',
    grabs: 'feature',
    featureId: 'ln',
    selected: ['ln', 'pin'],
    path: [
      [2.1, 1.1],
      [2.2, 1.2],
      [2.3, 1.3],
      [2.4, 1.4],
    ],
    reaches: [
      'drag.started',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'a change of the write',
      'a change of the document',
    ],
  },
  {
    name: 'a rotation',
    leaves: 'pin',
    grabs: 'feature',
    featureId: 'ln',
    selected: ['ln', 'pin'],
    path: [
      [0.5, 1.114],
      [0.7, 1.1],
      [0.9, 1],
      [1, 0.9],
    ],
    reaches: [
      'drag.started',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'a change of the write',
      'a change of the document',
    ],
  },
  {
    name: 'a drag of a vertex',
    leaves: 'ln',
    grabs: 'vertex',
    featureId: 'ln',
    selected: ['ln'],
    path: [
      [1, 0],
      [1.1, 0.1],
      [1.2, 0.2],
      [1.3, 0.3],
    ],
    reaches: [
      'a change of the edit applied first',
      'drag.started',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'a change of the write',
      'a change of the document',
      'vertexSelection.changed',
    ],
  },
  {
    name: 'a drag of a midpoint',
    leaves: 'ln',
    grabs: 'vertex',
    featureId: 'ln',
    selected: ['ln'],
    path: [
      [0.5, 0],
      [0.5, 0.1],
      [0.5, 0.2],
      [0.5, 0.3],
    ],
    reaches: [
      'a change of the edit applied first',
      'drag.started',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'a change of the write',
      'a change of the document',
      'vertexSelection.changed',
    ],
  },
  {
    name: 'a drag of the radius of a circle',
    leaves: 'c1',
    grabs: 'handle',
    featureId: 'c1',
    selected: ['c1'],
    // The handle of the radius, to the south-east of the center
    path: [
      [0.0636, -2.0636],
      [0.08, -2.08],
      [0.09, -2.09],
      [0.1, -2.1],
    ],
    reaches: [
      'a change of the edit applied first',
      'drag.started',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'a change of the write',
      'a change of the document',
    ],
  },
  {
    name: 'a drag of a handle of a provider on a feature',
    leaves: 'ln',
    grabs: 'handle',
    featureId: 'ln',
    selected: ['ln'],
    path: [
      [1, 0.5],
      [1.1, 0.6],
      [1.2, 0.7],
      [1.3, 0.8],
    ],
    reaches: [
      'onDragStart',
      'a change of the edit applied first',
      'drag.started',
      'onDrag at a move',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'onDrag at the release',
      'a change of the write',
      'onDragEnd',
      'a change of the document',
    ],
  },
  {
    name: 'a drag of a handle of a feature type',
    leaves: 'pin',
    grabs: 'handle',
    featureId: 'pin',
    selected: ['pin'],
    path: [
      [-1, 1.5],
      [-0.9, 1.6],
      [-0.8, 1.7],
      [-0.7, 1.8],
    ],
    reaches: [
      'onDragStart',
      'a change of the edit applied first',
      'drag.started',
      'onDrag at a move',
      'drag.changed',
      'the events of a drag.remove',
      'drag.ended',
      'onDrag at the release',
      'a change of the write',
      'onDragEnd',
      'a change of the document',
    ],
  },
  {
    name: 'a drag of a handle that belongs to no feature',
    leaves: null,
    grabs: null,
    featureId: 'ln',
    selected: [],
    path: [
      [3, 2],
      [3.1, 2.1],
      [3.2, 2.2],
      [3.3, 2.3],
    ],
    reaches: [
      'onDragStart',
      'onDrag at a move',
      'onDrag at the release',
      'onDragEnd',
      'a change of the document',
    ],
  },
];

/** What a run saw */
interface Seen {
  /** The places reached, each once, in the order they were first reached */
  reached: Point[];
  /** Whether the operation was done */
  done: boolean;
  /** What drag.started said was grabbed (null when it was not told) */
  grabbed: string | null;
}

/** A renderer that draws nothing */
const renderer = { onAdd() {}, draw() {}, onRemove() {} };

/**
 * Builds an instance with the document of the table, runs a drag of a kind with the operation
 * done the first time the place is reached (nothing done when `point` is null), and checks what
 * it leaves
 */
async function run(kind: Kind, point: Point | null, operation: Operation | null): Promise<Seen> {
  const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
  const { draw, engine } = instance;
  const store = engine.context.store;
  // What the instance catches and logs, as a snap provider that throws, counts as thrown
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    draw.options.update({ snapping: { enabled: false } });
    // The drag of the map, counted each time it is stopped and started again
    let panEnabled = true;
    const pan = { stops: 0, starts: 0 };
    Object.assign(engine.map, {
      dragPan: {
        isEnabled: () => panEnabled,
        disable: () => {
          if (panEnabled) pan.stops += 1;
          panEnabled = false;
        },
        enable: () => {
          if (!panEnabled) pan.starts += 1;
          panEnabled = true;
        },
      },
    });

    const seen: Seen = { reached: [], done: false, grabbed: null };
    let starting = false;
    let started = false;
    let ended = false;
    let modeChanged = false;
    // A plugin whose context the operations ask
    let pluginContext: PluginContext | null = null;
    draw.extensions.plugins.add({
      name: 'asker',
      onAdd: (ctx) => {
        pluginContext = ctx;
      },
    });
    const call = (at: Point): void => {
      if (!seen.reached.includes(at)) seen.reached.push(at);
      if (at !== point || seen.done || !operation) return;
      seen.done = true;
      operation(draw, kind.featureId, pluginContext as unknown as PluginContext);
      if (MODE_CHANGES.has(operation as unknown as OperationName)) modeChanged = true;
    };
    let releasing = false;
    // Whether the events come from the drag.remove of the place of its events, and it was called:
    // those of the drag reach the listeners once the event it was called from has reached them
    let removing = false;
    let removed = false;
    let afterRemove = false;
    let accepted = 0;
    let finished = 0;
    const patchOf = (lngLat: Position) => ({
      geometry: {
        type: 'LineString' as const,
        coordinates: [[0, 0], [1, 0], lngLat],
      },
    });
    const provider: HandleProvider = {
      name: 'grips',
      listHandles: (feature: Feature) =>
        feature.id === 'ln' ? [{ id: 'h', position: [1, 0.5], kind: 'grip' }] : [],
      listGlobalHandles: () => [{ id: 'g', position: [3, 2], kind: 'grip' }],
      onDragStart: () => {
        accepted += 1;
        call('onDragStart');
        return true;
      },
      onDrag: (feature, _handle, event) => {
        call(releasing ? 'onDrag at the release' : 'onDrag at a move');
        return feature ? patchOf(event.lngLat as Position) : null;
      },
      onDragEnd: () => {
        finished += 1;
        call(removing ? 'the events of a drag.remove' : 'onDragEnd');
      },
    };
    const pin: FeatureTypeDefinition = {
      type: 'pin',
      geometry: 'Point',
      renderer,
      hitTest: (feature, ctx) => {
        if (starting) call('the hit test of a feature type');
        const [x, y] = ctx.screen.project(
          (feature.geometry as GeoJSON.Point).coordinates as Position,
        );
        const dx = x - ctx.point[0];
        const dy = y - ctx.point[1];
        const distancePx = Math.hypot(dx, dy);
        return distancePx <= ctx.tolerancePx + 6
          ? { kind: 'feature', id: feature.id, distancePx }
          : null;
      },
      listHandles: (feature) => {
        const [x, y] = (feature.geometry as GeoJSON.Point).coordinates;
        return [{ id: 't', position: [x, y + 0.5], kind: 'grip' }];
      },
      onHandleDragStart: () => {
        accepted += 1;
        call('onDragStart');
        return true;
      },
      onHandleDrag: (_feature, _handle, event) => {
        call(releasing ? 'onDrag at the release' : 'onDrag at a move');
        const [x, y] = event.lngLat as Position;
        return { geometry: { type: 'Point', coordinates: [x, y - 0.5] } };
      },
      onHandleDragEnd: () => {
        finished += 1;
        call(removing ? 'the events of a drag.remove' : 'onDragEnd');
      },
    };
    draw.extensions.handleProviders.add(provider);
    draw.extensions.featureTypes.add(pin);
    draw.features.createMany([
      {
        id: 'ln',
        type: 'LineString',
        geometry: {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
        },
      },
      { id: 'pin', type: 'pin', geometry: { type: 'Point', coordinates: [-1, 1] } },
      {
        id: 'lk',
        type: 'Point',
        geometry: { type: 'Point', coordinates: [1, -0.5] },
        locked: true,
      },
      {
        id: 'c1',
        type: 'Circle',
        geometry: { type: 'Point', coordinates: [0, -2] },
        properties: { 'maplibre-gl-draw:radiusMeters': 10_000 },
      },
    ]);
    if (kind.selected.length > 0) draw.selection.set('feature', [...kind.selected]);
    if (kind.name === 'a drag of a vertex') {
      draw.vertexSelection.set('ln', [{ ring: 0, index: 1 }]);
    } else if (kind.name === 'a drag of a midpoint') {
      draw.vertexSelection.set('ln', [{ ring: 0, index: 2 }]);
    }

    let operationId: number | null = null;
    const names: string[] = [];
    for (const name of ['drag.started', 'drag.changed', 'drag.ended'] as const) {
      draw.on(name, (payload) => {
        names.push(name);
        if (name === 'drag.started') {
          started = true;
          seen.grabbed = payload.kind;
          if (modeChanged) names.push('drag.started after the mode changed');
        }
        if (name === 'drag.ended') ended = true;
        operationId ??= payload.operationId;
        const fromRemove = removing || afterRemove;
        afterRemove = false;
        call(fromRemove ? 'the events of a drag.remove' : name);
        // The place of the events of a drag.remove: a part taken out at the first drag.changed
        if (point === 'the events of a drag.remove' && name === 'drag.changed' && kind.leaves) {
          if (!removed) {
            removed = true;
            removing = true;
            draw.drag.remove([kind.leaves]);
            removing = false;
            afterRemove = true;
          }
        }
      });
    }
    let vertexSelection = store.getVertexSelection();
    store.subscribe((change) => {
      const summary = summaryOfChange(change);
      if (summary) {
        if (starting && !started) call('a change of the edit applied first');
        if (summary.operationId === operationId) call('a change of the write');
      }
      if (store.getDragState() !== null) call('a change of the document');
      const next = store.getVertexSelection();
      if (next !== vertexSelection) {
        vertexSelection = next;
        call('vertexSelection.changed');
      }
    });

    const [from, first, second, release] = kind.path;
    const drag = createSyntheticDrag(engine);
    drag.press(from);
    // A move of the feature grabbed, started once it is pressed and written in parts after the
    // drag starts: the drags that apply the edits being written first apply it then
    void draw.features.translate([kind.featureId], { from: [0, 0], to: [0.001, 0] });
    starting = true;
    drag.begin(from);
    starting = false;
    drag.move(first);
    drag.move(second);
    releasing = true;
    drag.end(release);
    await vi.runAllTimersAsync();

    // A sketch added from outside stays; the drag leaves none
    const added =
      point !== null &&
      seen.done &&
      operation === OPERATIONS['adds a sketch over the feature grabbed'];
    expect(
      engine.sketches.list().map((sketch) => sketch.id),
      'the sketches',
    ).toEqual(added ? [OUTSIDE_SKETCH] : []);
    expect(store.getDragState(), 'the drag state').toBeNull();
    expect(store.getFollowedVertices(), 'the vertices that follow').toBeNull();
    expect(panEnabled, 'the drag of the map').toBe(true);
    expect(pan.starts, 'the drag of the map started again').toBe(pan.stops);
    const count = (name: string) => names.filter((n) => n === name).length;
    expect(count('drag.started after the mode changed'), 'a drag after the mode').toBe(0);
    expect(count('drag.ended'), 'drag.ended as drag.started').toBe(count('drag.started'));
    expect(count('drag.started'), 'drag.started').toBeLessThanOrEqual(1);
    expect(names.slice(names.indexOf('drag.ended') + 1), 'after drag.ended').toEqual([]);
    expect(finished, 'onDragEnd as onDragStart').toBe(accepted);
    expect(ended || !started, 'a drag started that ended').toBe(true);
    expect(errors, 'what was caught and logged').not.toHaveBeenCalled();
    return seen;
  } finally {
    draw.destroy();
    errors.mockRestore();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('what a drag leaves when the code outside calls back into the instance', () => {
  for (const kind of KINDS) {
    describe(kind.name, () => {
      it('reaches the places it lists, when nothing is done there', async () => {
        const seen = await run(kind, null, null);
        expect(seen.grabbed).toBe(kind.grabs);
        // The events of a drag.remove come only once one is called
        const reaches = kind.reaches.filter((at) => at !== 'the events of a drag.remove');
        expect([...seen.reached].sort()).toEqual([...reaches].sort());
      });
      for (const point of POINTS) {
        for (const name of Object.keys(OPERATIONS) as OperationName[]) {
          it(`${name} in ${point}`, async () => {
            const seen = await run(kind, point, OPERATIONS[name]);
            // A place the kind does not reach does nothing; one it reaches does the operation
            expect(seen.done).toBe(kind.reaches.includes(point));
          });
        }
      }
    });
  }
});

describe('a move pressed on a feature selected that the hit test of its type locks', () => {
  it('does not start', async () => {
    const move = KINDS.find((kind) => kind.name === 'a move') as Kind;
    const seen = await run(
      move,
      'the hit test of a feature type',
      OPERATIONS['locks the feature grabbed'],
    );
    expect(seen.done).toBe(true);
    expect(seen.grabbed).toBeNull();
  });
});

describe('a write of a drag refused when it is let go of', () => {
  it('loses its sketch at once, and makes no change of the operation of the drag', async () => {
    const RADIUS = 'maplibre-gl-draw:radiusMeters';
    const scene = createDragScene([
      featureOf(
        'c1',
        { type: 'Point', coordinates: [0, 0] },
        { type: 'Circle', properties: { [RADIUS]: 1000 } },
      ),
    ]);
    const { store, handler, context, emitter } = scene;
    let operationId = -1;
    emitter.on('drag.ended', (payload) => {
      operationId = payload.operationId;
      store.setReadOnly(true);
    });
    scene.grab({ type: 'radius', featureId: 'c1' }, [0.009, 0], ['c1']);
    handler.updateDrag(dragEventAt(0.012, 0, [0.009, 0]));
    handler.endDrag(context, dragEventAt(0.013, 0, [0.009, 0]));

    expect(scene.parts.sketches.list()).toEqual([]);
    expect(scene.changesOf(operationId)).toBe(0);
    expect((store.getFeature('c1') as Feature).properties[RADIUS]).toBe(1000);
  });
});
