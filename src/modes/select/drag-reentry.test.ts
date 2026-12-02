// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a drag leaves when the code outside it, called while it goes on, calls back into the
 * instance: every listener of the drag events and of the document, and every callback of an
 * extension and of a feature type, tried with every operation that may end or change the drag
 *
 * Whatever is called where, once the writes have arrived: no sketch is left, the drag state and
 * the vertices that follow it are cleared, the drag of the map is on again, drag.started and
 * drag.ended come as a pair (once each for a drag that started), no drag.changed comes after
 * drag.ended, the end of an extension is called once, at most one change carries the number of
 * the operation of the drag, and nothing throws.
 */

import { describe, expect, it } from 'vitest';
import { summaryOfChange } from '../../api/impl/document-access/summary.js';
import { writePatch } from '../../api/impl/feature-patches.js';
import type { FeaturePatch } from '../../api/model.js';
import type { Coordinate, Feature } from '../../store/types.js';
import {
  createDragScene,
  type DragName,
  type DragScene,
  dragEventAt,
  featureOf,
} from '../../test-utils.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';

const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** A circle of 1 km */
const CIRCLE = featureOf(
  'c1',
  { type: 'Point', coordinates: [0, 0] },
  { type: 'Circle', properties: { [RADIUS]: 1000 } },
);
/** A line of three vertices */
const LINE = featureOf('ln', {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [10, 0],
    [20, 0],
  ],
});

/** Where the code outside is called */
type Point =
  | 'onDragStart'
  | 'drag.started'
  | 'onDrag at a move'
  | 'drag.changed'
  | 'drag.ended'
  | 'onDrag at the release'
  | 'a change of the write'
  | 'onDragEnd'
  | 'a change of the document'
  | 'vertexSelection.changed';

/** What the code outside does there */
type Operation = (scene: DragScene, featureId: string) => void;

const OPERATIONS: Record<string, Operation> = {
  'turns the document read-only': ({ store }) => store.setReadOnly(true),
  'deletes the feature grabbed': ({ store }, id) => {
    store.deleteFeature(id);
  },
  'locks the feature grabbed': ({ store }, id) => {
    store.updateFeature(id, { locked: true });
  },
  'changes the mode': ({ handler, context }) => handler.cancel(context),
  'clears the selection': ({ store }) => store.setSelection(null, []),
  'writes the feature grabbed as features.update': ({ store }, id) => {
    const feature = store.getFeature(id);
    if (feature) writePatch(store, feature, { properties: { other: 1 } });
  },
  'reshapes the feature grabbed': ({ store }, id) => {
    const feature = store.getFeature(id);
    if (feature?.geometry.type !== 'LineString') return;
    store.updateFeature(id, {
      geometry: { type: 'LineString', coordinates: [[-5, 0], ...feature.geometry.coordinates] },
    });
  },
};

/** A kind of drag: how it starts, where the pointer goes, and the callbacks it has */
interface Kind {
  readonly name: string;
  readonly featureId: string;
  readonly points: readonly Point[];
  readonly operations: readonly string[];
  /** Makes the document ready before anything is watched (the vertices selected) */
  prepare?(scene: DragScene): void;
  /**
   * Starts it; `call` is called at each point of a callback of an extension, and `releasing`
   * tells whether the pointer is being let go of
   */
  start(scene: DragScene, call: (point: Point) => void, releasing: () => boolean): void;
  /** The positions of the pointer: where it starts, two moves and the release */
  readonly path: readonly [Coordinate, Coordinate, Coordinate, Coordinate];
}

/** The handles of an extension: a provider of handles, or the handles of a feature type */
function extensionHandle(name: string, typed: boolean): Kind {
  return {
    name,
    featureId: 'ln',
    points: [
      'onDragStart',
      'drag.started',
      'onDrag at a move',
      'drag.changed',
      'drag.ended',
      'onDrag at the release',
      'a change of the write',
      'onDragEnd',
    ],
    operations: [
      'turns the document read-only',
      'deletes the feature grabbed',
      'locks the feature grabbed',
      'changes the mode',
      'clears the selection',
      'writes the feature grabbed as features.update',
    ],
    start(scene, call, releasing) {
      const id = typed ? '\u0000type:LineString' : 'grips';
      scene.provide({
        name: id,
        handles: () => [{ id: 'h', position: [20, 0], kind: 'end' }],
        onDragStart: () => {
          call('onDragStart');
          return true;
        },
        // A feature type is asked only for a handle on a feature
        onDrag: (feature, _handle, event): FeaturePatch | null => {
          if (typed && !feature) return null;
          call(releasing() ? 'onDrag at the release' : 'onDrag at a move');
          const [lng, lat] = event.lngLat;
          return {
            geometry: {
              type: 'LineString',
              coordinates: [
                [0, 0],
                [10, 0],
                [lng, lat],
              ],
            },
          };
        },
        onDragEnd: () => call('onDragEnd'),
      });
      const hit: HandleHitResult = {
        type: 'auxiliary',
        featureId: 'ln',
        auxiliary: { providerId: id, handleId: 'h', featureId: 'ln' },
      };
      scene.grab(hit, [20, 0], ['ln']);
    },
    path: [
      [20, 0],
      [21, 1],
      [22, 2],
      [23, 3],
    ],
  };
}

const HANDLE_KINDS: readonly Kind[] = [
  {
    name: 'a drag of the radius of a circle',
    featureId: 'c1',
    points: ['drag.started', 'drag.changed', 'drag.ended', 'a change of the write'],
    operations: Object.keys(OPERATIONS).filter((name) => name !== 'reshapes the feature grabbed'),
    start: (scene) => scene.grab({ type: 'radius', featureId: 'c1' }, [0.009, 0], ['c1']),
    path: [
      [0.009, 0],
      [0.011, 0],
      [0.012, 0],
      [0.013, 0],
    ],
  },
  extensionHandle('a drag of a handle of a provider', false),
  extensionHandle('a drag of a handle of a feature type', true),
];

const VERTEX_POINTS: readonly Point[] = [
  'drag.started',
  'drag.changed',
  'drag.ended',
  'a change of the document',
  'vertexSelection.changed',
];
const VERTEX_OPERATIONS = [
  'deletes the feature grabbed',
  'locks the feature grabbed',
  'reshapes the feature grabbed',
  'clears the selection',
  'turns the document read-only',
  'changes the mode',
];

const VERTEX_KINDS: readonly Kind[] = [
  {
    name: 'a drag of a vertex',
    featureId: 'ln',
    points: VERTEX_POINTS,
    operations: VERTEX_OPERATIONS,
    // The vertex grabbed is selected: its selection follows the changes of the line
    prepare: ({ store }) =>
      store.setSelectedVertices({ featureId: 'ln', vertices: [{ ring: 0, index: 1 }] }),
    start: (scene) => {
      scene.grab(
        { type: 'vertex', featureId: 'ln', vertexRef: { ring: 0, index: 1 } },
        [10, 0],
        ['ln'],
      );
    },
    path: [
      [10, 0],
      [11, 1],
      [12, 2],
      [13, 3],
    ],
  },
  {
    name: 'a drag of a midpoint',
    featureId: 'ln',
    points: VERTEX_POINTS,
    operations: VERTEX_OPERATIONS,
    // The selection of the vertices of the line ends when the drag of its midpoint starts
    prepare: ({ store }) =>
      store.setSelectedVertices({ featureId: 'ln', vertices: [{ ring: 0, index: 2 }] }),
    start: (scene) => {
      scene.grab(
        { type: 'midpoint', featureId: 'ln', vertexRef: { ring: 0, index: 0 } },
        [5, 0],
        ['ln'],
      );
    },
    path: [
      [5, 0],
      [6, 1],
      [7, 2],
      [8, 3],
    ],
  },
];

/**
 * Runs a drag of a kind, the operation done once at the point given (the first time the point
 * is reached), and checks what it leaves
 */
async function runWith(kind: Kind, point: Point, operation: Operation): Promise<void> {
  const scene = createDragScene([CIRCLE, LINE]);
  const { store, handler, context, emitter, events } = scene;
  kind.prepare?.(scene);
  let done = false;
  let operationId: number | null = null;
  let ends = 0;
  const call = (at: Point): void => {
    if (at === 'onDragEnd') ends += 1;
    if (at !== point || done) return;
    done = true;
    operation(scene, kind.featureId);
  };
  for (const name of ['drag.started', 'drag.changed', 'drag.ended'] as const) {
    emitter.on(name, (payload) => {
      operationId ??= payload.operationId;
      call(name);
    });
  }
  let vertexSelection = store.getVertexSelection();
  store.subscribe((change) => {
    const summary = summaryOfChange(change);
    if (summary && summary.operationId === operationId) call('a change of the write');
    if (handler.isActive()) call('a change of the document');
    const next = store.getVertexSelection();
    if (next !== vertexSelection) {
      vertexSelection = next;
      call('vertexSelection.changed');
    }
  });

  const [from, first, second, release] = kind.path;
  let releasing = false;
  kind.start(scene, call, () => releasing);
  handler.updateDrag(dragEventAt(first[0], first[1], from));
  handler.updateDrag(dragEventAt(second[0], second[1], from));
  releasing = true;
  handler.endDrag(context, dragEventAt(release[0], release[1], from));
  await scene.settle();

  expect(scene.parts.sketches.list(), 'the sketches').toEqual([]);
  expect(store.getDragState(), 'the drag state').toBeNull();
  expect(store.getFollowedVertices(), 'the vertices that follow').toBeNull();
  expect(scene.map.dragPan.isEnabled(), 'the drag of the map').toBe(true);
  expect(handler.isActive(), 'a drag going on').toBe(false);
  const names = events.map(([name]) => name);
  const count = (name: DragName) => names.filter((n) => n === name).length;
  // A drag given up before drag.started told it (in onDragStart, or by a listener of the state
  // written when it starts) tells neither
  expect(count('drag.ended'), 'drag.ended as drag.started').toBe(count('drag.started'));
  expect(count('drag.started'), 'drag.started').toBeLessThanOrEqual(1);
  expect(names.slice(names.indexOf('drag.ended') + 1), 'after drag.ended').toEqual([]);
  if (kind.points.includes('onDragEnd')) expect(ends, 'onDragEnd').toBe(1);
  if (operationId !== null) {
    expect(scene.changesOf(operationId), 'the changes of the drag').toBeLessThanOrEqual(1);
  }
}

describe('what a drag leaves when the code outside calls back into the instance', () => {
  for (const kind of [...HANDLE_KINDS, ...VERTEX_KINDS]) {
    describe(kind.name, () => {
      for (const point of kind.points) {
        for (const name of kind.operations) {
          it(`${name} in ${point}`, async () => {
            await expect(runWith(kind, point, OPERATIONS[name])).resolves.toBeUndefined();
          });
        }
      }
    });
  }
});

describe('a write of a drag refused when it is let go of', () => {
  it('loses its sketch at once, and makes no change of the operation of the drag', async () => {
    const scene = createDragScene([CIRCLE, LINE]);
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
