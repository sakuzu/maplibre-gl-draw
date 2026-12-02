// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features a drag changes, as its events name them
 *
 * - A drag holds the features it started with (the locked ones too) as a set of their rows that
 *   never grows. Its events name those of them that are there, not locked and not left out by the
 *   drag, as a set that does not change once given: a lock, a deletion or a feature created
 *   afterwards leaves a set received as it was, the ID of a feature deleted included
 * - The next event names the features as they are then: not those locked or deleted, not those
 *   created, and again those unlocked
 * - A drag left with no feature it changes is given up: drag.ended once, cancelled, nothing
 *   written, no sketch left. One feature left keeps it going
 */

import { describe, expect, it } from 'vitest';
import type { IdSet } from '../../api/model.js';
import type { Coordinate, Feature, SelectionType } from '../../store/types.js';
import { createDragScene, type DragScene, dragEventAt, featureOf } from '../../test-utils.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';

const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** Two lines that share the vertex [10, 0], and a circle, in the group g1 of the layer l1 */
const LINE = featureOf(
  'ln',
  {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [10, 0],
      [20, 0],
    ],
  },
  { groupId: 'g1' },
);
const OTHER = featureOf(
  'lm',
  {
    type: 'LineString',
    coordinates: [
      [10, 0],
      [10, 10],
    ],
  },
  { groupId: 'g1' },
);
const CIRCLE = featureOf(
  'c1',
  { type: 'Point', coordinates: [30, 0] },
  { type: 'Circle', properties: { [RADIUS]: 1000 }, groupId: 'g1' },
);

/** A scene of the three features, with the vertices shared by the lines moved together */
function sceneOf(): DragScene {
  const scene = createDragScene([LINE, OTHER, CIRCLE]);
  (scene.context.topology as { sharedVertexDrag: boolean }).sharedVertexDrag = true;
  return scene;
}

/** What is read of a set of IDs */
function readSet(ids: IdSet): { count: number; has: boolean[]; ids: string[] } {
  return {
    count: ids.count(),
    has: ['ln', 'lm', 'c1', 'new'].map((id) => ids.has(id)),
    ids: [...ids.iterate()],
  };
}

/** A kind of drag: what it grabs, where the pointer goes, and the feature changed besides */
interface Kind {
  readonly name: string;
  readonly hit: HandleHitResult;
  readonly from: Coordinate;
  readonly to: Coordinate;
  /** The feature a change of one feature changes (one the drag changes) */
  readonly other: string;
  /** The features it changes when it starts */
  readonly features: readonly string[];
}

const KINDS: readonly Kind[] = [
  {
    name: 'a drag of the features',
    hit: { type: 'move' },
    from: [5, 0],
    to: [6, 1],
    other: 'lm',
    features: ['ln', 'lm', 'c1'],
  },
  {
    name: 'a drag of a vertex',
    hit: { type: 'vertex', featureId: 'ln', vertexRef: { ring: 0, index: 1 } },
    from: [10, 0],
    to: [11, 1],
    other: 'lm',
    features: ['ln', 'lm'],
  },
  {
    name: 'a drag of a handle',
    hit: { type: 'radius', featureId: 'c1' },
    from: [30.009, 0],
    to: [30.012, 0],
    other: 'c1',
    features: ['c1'],
  },
];

/** The selections, each of the three features */
const SELECTIONS: readonly [SelectionType, string[]][] = [
  ['feature', ['ln', 'lm', 'c1']],
  ['group', ['g1']],
  ['layer', ['l1']],
];

/** The changes made while a drag goes on */
const CHANGES: readonly [string, (scene: DragScene, other: string) => void][] = [
  ['locks one', ({ store }, other) => store.updateFeature(other, { locked: true })],
  ['deletes one', ({ store }, other) => store.deleteFeature(other)],
  [
    'creates one in the layer selected',
    ({ store }) => store.createFeature(featureOf('new', { type: 'Point', coordinates: [50, 0] })),
  ],
];

describe('the features a drag names, as a set that does not change once given', () => {
  for (const kind of KINDS) {
    for (const [type, ids] of SELECTIONS) {
      for (const [change, make] of CHANGES) {
        it(`${kind.name}, a ${type} selected, ${change}`, () => {
          const scene = sceneOf();
          scene.grab(kind.hit, kind.from, ids, type);
          scene.handler.updateDrag(dragEventAt(kind.to[0], kind.to[1], kind.from));
          const started = scene.eventsNamed('drag.started')[0].featureIds;
          const changed = scene.eventsNamed('drag.changed')[0].featureIds;
          const before = [readSet(started), readSet(changed)];
          expect(before[0].ids).toEqual(kind.features);

          make(scene, kind.other);

          expect([readSet(started), readSet(changed)]).toEqual(before);
        });
      }
    }
  }
});

describe('the features the next event of a drag names', () => {
  /** The features each drag.changed named since the call */
  const namedFrom = (scene: DragScene): (() => string[][]) => {
    const from = scene.eventsNamed('drag.changed').length;
    return () =>
      scene
        .eventsNamed('drag.changed')
        .slice(from)
        .map((payload) => payload.featureIds.toArray());
  };

  it('leaves out a feature locked and a feature deleted, and names one unlocked again', () => {
    const scene = sceneOf();
    const { store, handler } = scene;
    scene.grab({ type: 'move' }, [5, 0], ['l1'], 'layer');
    handler.updateDrag(dragEventAt(6, 1, [5, 0]));
    const named = namedFrom(scene);

    store.updateFeature('lm', { locked: true });
    store.deleteFeature('c1');
    store.createFeature(featureOf('new', { type: 'Point', coordinates: [50, 0] }));
    store.updateFeature('lm', { locked: false });
    handler.updateDrag(dragEventAt(7, 1, [5, 0]));

    // Each change that changes them is told without a move of the pointer; a feature created is
    // not one of them
    expect(named()).toEqual([['ln', 'c1'], ['ln'], ['ln', 'lm'], ['ln', 'lm']]);
  });

  it('carries the set it started with while none is left out', () => {
    const scene = sceneOf();
    scene.grab({ type: 'move' }, [5, 0], ['l1'], 'layer');
    scene.handler.updateDrag(dragEventAt(6, 1, [5, 0]));
    scene.store.createFeature(featureOf('new', { type: 'Point', coordinates: [50, 0] }));
    scene.handler.updateDrag(dragEventAt(7, 1, [5, 0]));

    const started = scene.eventsNamed('drag.started')[0].featureIds;
    for (const { featureIds } of scene.eventsNamed('drag.changed')) {
      expect(featureIds).toBe(started);
    }
  });
});

/** A kind of drag that may be left with nothing */
interface EmptiedKind {
  readonly name: string;
  readonly hit: HandleHitResult;
  readonly from: Coordinate;
  readonly to: Coordinate;
  /** The features it changes */
  readonly features: readonly string[];
}

const EMPTIED_KINDS: readonly EmptiedKind[] = [
  { name: 'a move', hit: { type: 'move' }, from: [5, 0], to: [6, 1], features: ['ln', 'lm'] },
  {
    name: 'a rotation',
    hit: { type: 'rotate' },
    from: [20, 10],
    to: [21, 12],
    features: ['ln', 'lm'],
  },
  {
    name: 'a resize',
    hit: { type: 'resize', handle: 'resize-se' },
    from: [20, 0],
    to: [22, -1],
    features: ['ln', 'lm'],
  },
  {
    name: 'a drag of a vertex',
    hit: { type: 'vertex', featureId: 'ln', vertexRef: { ring: 0, index: 1 } },
    from: [10, 0],
    to: [11, 1],
    features: ['ln', 'lm'],
  },
  {
    name: 'a drag of a handle',
    hit: { type: 'radius', featureId: 'c1' },
    from: [30.009, 0],
    to: [30.012, 0],
    features: ['c1'],
  },
];

/** How a drag is left with nothing: every feature it changes, or the layer */
const EMPTYINGS: readonly [string, (scene: DragScene, ids: readonly string[]) => void][] = [
  [
    'deleting them all',
    ({ store }, ids) => {
      for (const id of ids) store.deleteFeature(id);
    },
  ],
  [
    'locking them all',
    ({ store }, ids) => {
      for (const id of ids) store.updateFeature(id, { locked: true });
    },
  ],
  ['locking their layer', ({ store }) => store.updateLayer('l1', { locked: true })],
];

describe('a drag left with no feature it changes', () => {
  for (const kind of EMPTIED_KINDS) {
    for (const [emptying, make] of EMPTYINGS) {
      it(`${kind.name} ends cancelled, ${emptying}`, async () => {
        const scene = sceneOf();
        const { store, handler, context } = scene;
        const selected = kind.hit.type === 'radius' ? ['c1'] : ['ln', 'lm'];
        scene.grab(kind.hit, kind.from, selected);
        handler.updateDrag(dragEventAt(kind.to[0], kind.to[1], kind.from));
        const before = new Map<string, Feature['geometry'] | undefined>(
          kind.features.map((id) => [id, store.getFeature(id)?.geometry]),
        );
        const operationId = scene.eventsNamed('drag.started')[0].operationId;

        make(scene, kind.features);
        expect(handler.isActive()).toBe(false);
        handler.endDrag(context, dragEventAt(kind.to[0], kind.to[1], kind.from));
        await scene.settle();

        const ended = scene.eventsNamed('drag.ended');
        expect(ended).toHaveLength(1);
        expect(ended[0].cancelled).toBe(true);
        expect(scene.changesOf(operationId)).toBe(0);
        expect(scene.parts.sketches.list()).toEqual([]);
        for (const [id, geometry] of before) {
          const now = store.getFeature(id);
          if (now) expect(now.geometry, id).toEqual(geometry);
        }
      });
    }

    if (kind.features.length > 1) {
      it(`${kind.name} goes on with one feature left`, () => {
        const scene = sceneOf();
        scene.grab(kind.hit, kind.from, ['ln', 'lm']);
        scene.handler.updateDrag(dragEventAt(kind.to[0], kind.to[1], kind.from));

        scene.store.updateFeature('lm', { locked: true });

        expect(scene.handler.isActive()).toBe(true);
        expect(scene.eventsNamed('drag.ended')).toHaveLength(0);
        expect(scene.parts.sketches.list()).toHaveLength(1);
      });
    }
  }
});

describe('a drag of a vertex whose feature changes while the pointer is still', () => {
  it('tells drag.changed once, with the vertex at its index after a vertex added before it', () => {
    const scene = sceneOf();
    const { store, handler } = scene;
    scene.grab(
      { type: 'vertex', featureId: 'lm', vertexRef: { ring: 0, index: 1 } },
      [10, 10],
      ['lm'],
    );
    handler.updateDrag(dragEventAt(12, 11, [10, 10]));
    const from = scene.eventsNamed('drag.changed').length;

    store.updateFeature('lm', {
      geometry: {
        type: 'LineString',
        coordinates: [
          [10, 0],
          [10, 5],
          [10, 10],
        ],
      },
    });

    const told = scene.eventsNamed('drag.changed').slice(from);
    expect(told).toHaveLength(1);
    expect(told[0].vertices).toEqual([
      { featureId: 'lm', vertex: { ring: 0, index: 2 }, position: [12, 11] },
    ]);
  });
});
