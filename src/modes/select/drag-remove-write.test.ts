// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.drag.remove` with `write`: what is taken out is written where the drag shows it first
 *
 * - A part of a drag (features of a move, a rotation or a scaling, vertices of a drag of vertices)
 *   taken out is written where the drag showed it, as an operation other than that of the drag;
 *   it is drawn there from then on, and the drag goes on and writes the rest alone when it is let
 *   go of
 * - All of a drag (of features, of vertices, of a handle) taken out ends it as when it is let go
 *   of: all of it written as the operation of the drag, `drag.ended` not cancelled, and
 *   `drag.written` once the last change of the write has arrived (in parts for more features than
 *   a part writes)
 * - A sketch added afterwards over what is being written moves it from where it is drawn: over a
 *   part taken out, over all of a drag taken out, and over a sketch of an extension marked as
 *   being written (with a sketch of an extension, and with a drag of the select mode added over
 *   it). Where each feature is drawn does not move while the parts of the write arrive
 * - A drag that shows nothing yet writes nothing of what is taken out; one of vertices left with
 *   nothing ends as when it is let go of, whether it is taken out by its feature or its vertices
 * - Taken out from a listener of an event of the drag, the write's changes arrive after the events
 *   told before it have reached every listener: the rest of `drag.changed`, then `drag.ended` for
 *   all of a drag
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BULK_BATCH_MAX } from '../../api/impl/bulk-edits.js';
import type { Draw, Feature, TransformOperation } from '../../index.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  MAP_STUB_ZOOM,
} from '../../test-utils.js';

type Position = [number, number];
type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  for (const { draw } of instances.splice(0)) draw.destroy();
  vi.useRealTimers();
});

/** A line from (0, 0) to (1, 0) to (2, 0) */
const LINE = {
  type: 'LineString' as const,
  coordinates: [
    [0, 0],
    [1, 0],
    [2, 0],
  ],
};

/** An instance with the lines `a` and `b` and the circle `c` in layer L */
function scene(): Instance {
  const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
  instances.push(instance);
  const { draw } = instance;
  draw.options.update({ snapping: { enabled: false } });
  draw.layers.create({ id: 'L', name: 'L' });
  draw.layers.setActive('L');
  draw.features.createMany([
    { id: 'a', type: 'LineString', geometry: LINE },
    {
      id: 'b',
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 1],
          [1, 1],
        ],
      },
    },
    {
      id: 'c',
      type: 'Circle',
      geometry: { type: 'Point', coordinates: [0, -2] },
      properties: { 'maplibre-gl-draw:radiusMeters': 1000 },
    },
  ]);
  return instance;
}

/** An instance with points `p0`, `p1`, ... in layer L, more than a part of a write writes */
function manyScene(size: number): Instance {
  const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
  instances.push(instance);
  const { draw } = instance;
  draw.options.update({ snapping: { enabled: false } });
  draw.layers.create({ id: 'L', name: 'L' });
  draw.layers.setActive('L');
  draw.features.createMany(gridPoints(size).map((input, i) => ({ ...input, id: `p${i}` })));
  return instance;
}

/** The kind each drag tells in `drag.started` */
const KINDS: Record<string, 'feature' | 'vertex' | 'handle'> = {
  'a move': 'feature',
  'a rotation': 'feature',
  'a resize': 'feature',
  'a drag of vertices': 'vertex',
  'a drag of the radius of a circle': 'handle',
};

/** The kind of the operation each drag of the selection shows */
const OPERATIONS: Partial<Record<string, TransformOperation['kind']>> = {
  'a move': 'translate',
  'a rotation': 'rotate',
  'a resize': 'scale',
};

/** The drags, by what is selected and where it is pressed and moved */
const DRAGS = {
  'a move': {
    selected: ['a', 'b'],
    vertices: null,
    path: [
      [1, 0],
      [1.1, 0.05],
      [1.2, 0.1],
    ],
  },
  'a rotation': {
    selected: ['a', 'b'],
    vertices: null,
    path: [
      [1, 1.2],
      [0.9, 1.21],
      [0.8, 1.22],
    ],
  },
  'a resize': {
    selected: ['a', 'b'],
    vertices: null,
    path: [
      [2.1, 1.1],
      [2.2, 1.2],
      [2.3, 1.3],
    ],
  },
  'a drag of vertices': {
    selected: ['a'],
    vertices: [
      { ring: 0, index: 1 },
      { ring: 0, index: 2 },
    ],
    path: [
      [1, 0],
      [1.1, 0.1],
      [1.2, 0.2],
    ],
  },
  'a drag of the radius of a circle': {
    selected: ['c'],
    vertices: null,
    path: [
      [0.0064, -2.0064],
      [0.008, -2.008],
      [0.009, -2.009],
    ],
  },
} as const;

type DragName = keyof typeof DRAGS;

/** What the events of a drag told, and the features each operation wrote */
interface Watched {
  kinds: string[];
  operationId: number;
  ended: { cancelled: boolean; operation: TransformOperation | null } | null;
  written: number;
  /** The events, in order, with the changes of the document between them */
  order: string[];
  /** The features each operation updated */
  updated: Map<number, Set<string>>;
}

function watch(draw: Draw): Watched {
  const seen: Watched = {
    kinds: [],
    operationId: -1,
    ended: null,
    written: 0,
    order: [],
    updated: new Map(),
  };
  draw.on('drag.started', ({ kind, operationId }) => {
    seen.kinds.push(kind);
    seen.operationId = operationId;
    seen.order.push('drag.started');
  });
  draw.on('drag.ended', ({ cancelled, operation }) => {
    seen.ended = { cancelled, operation };
    seen.order.push('drag.ended');
  });
  draw.on('drag.written', () => {
    seen.written += 1;
    seen.order.push('drag.written');
  });
  draw.document.subscribe((change) => {
    const set = seen.updated.get(change.operationId) ?? new Set<string>();
    for (const id of change.features.updated.iterate()) set.add(id);
    seen.updated.set(change.operationId, set);
    seen.order.push(`change ${change.operationId === seen.operationId ? 'of the drag' : 'other'}`);
  });
  return seen;
}

/**
 * Starts a drag of a kind on the scene and moves it once
 *
 * @param shift - How far north the features are drawn from where the document holds them
 */
function startDrag(instance: Instance, name: DragName, shift = 0) {
  const { draw, engine } = instance;
  const { selected, vertices, path } = DRAGS[name];
  draw.selection.set('feature', [...selected]);
  if (vertices) draw.vertexSelection.set('a', [...vertices]);
  const [from, first, last] = (path as unknown as readonly Position[]).map(
    ([x, y]): Position => [x, y + shift],
  );
  const drag = createSyntheticDrag(engine);
  const operations: TransformOperation['kind'][] = [];
  const stop = draw.on('drag.changed', ({ operation }) => {
    if (operation) operations.push(operation.kind);
  });
  drag.start(from);
  drag.move(first);
  stop();
  // The drag is of the kind named
  const kind = OPERATIONS[name];
  if (kind) expect(operations, name).toEqual([kind]);
  return { drag, last };
}

/** Lets the writes started arrive */
async function settle(draw: Draw): Promise<void> {
  await vi.runAllTimersAsync();
  await draw.waitForWrites();
}

/** The positions of a feature, flattened */
function positionsOf(feature: Feature | undefined): number[] {
  const out: number[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'number') out.push(value);
    else if (Array.isArray(value)) for (const child of value) visit(child);
  };
  visit((feature?.geometry as { coordinates?: unknown } | undefined)?.coordinates);
  return out;
}

/** Expects two features at the same positions, within the error of the computation */
function expectSamePlace(actual: Feature | undefined, expected: Feature | undefined, what: string) {
  const a = positionsOf(actual);
  const b = positionsOf(expected);
  expect(a.length, what).toBe(b.length);
  for (let i = 0; i < a.length; i++) expect(a[i], `${what} [${i}]`).toBeCloseTo(b[i], 9);
}

/**
 * Expects a feature drawn north of another by about the move of `OVER` (a move on the plane of
 * the map, not of the degrees: within a thousandth of a degree)
 */
function expectMovedNorth(actual: Feature | undefined, from: Feature | undefined, what: string) {
  const a = positionsOf(actual);
  const b = positionsOf(from);
  expect(a.length, what).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    expect(a[i], `${what} [${i}]`).toBeCloseTo(i % 2 === 0 ? b[i] : b[i] + 0.2, 3);
  }
}

describe('a part of a drag taken out with its write', () => {
  const PARTS: Partial<Record<DragName, unknown>> = {
    'a move': ['a'],
    'a rotation': ['a'],
    'a resize': ['a'],
    'a drag of vertices': { featureId: 'a', vertices: [{ ring: 0, index: 1 }] },
  };
  for (const [name, target] of Object.entries(PARTS) as [DragName, unknown][]) {
    it(`is written where the drag showed it, apart from the drag: ${name}`, async () => {
      const instance = scene();
      const { draw } = instance;
      const seen = watch(draw);
      const { drag, last } = startDrag(instance, name);
      const shown = draw.rendered.get('a');
      expect(positionsOf(shown)).not.toEqual(positionsOf(draw.features.get('a')));
      expect(draw.drag.remove(target as never, { write: true })).toBe(true);
      // Drawn where the drag showed it, before and after its write arrives
      expectSamePlace(draw.rendered.get('a'), shown, 'drawn once taken out');
      await settle(draw);
      if (name === 'a drag of vertices') {
        // The vertex taken out written where it was shown, the one left in the drag not written
        const written = positionsOf(draw.features.get('a'));
        expect(written.slice(2, 4)).toEqual(positionsOf(shown).slice(2, 4));
        expect(written.slice(4, 6)).toEqual([2, 0]);
      } else {
        expectSamePlace(draw.features.get('a'), shown, 'written');
      }
      expectSamePlace(draw.rendered.get('a'), shown, 'drawn once written');
      const others = [...seen.updated.keys()].filter((id) => id !== seen.operationId);
      expect(others.length).toBe(1);
      expect(seen.updated.get(seen.operationId)).toBeUndefined();
      // The drag goes on with the rest
      drag.move(last);
      if (name === 'a drag of vertices') {
        // The vertex left moves on; the vertex taken out stays where it was written
        const moved = positionsOf(draw.rendered.get('a'));
        expect(moved.slice(2, 4)).toEqual(positionsOf(shown).slice(2, 4));
        expect(moved.slice(4, 6)).not.toEqual(positionsOf(shown).slice(4, 6));
      } else {
        expectSamePlace(draw.rendered.get('a'), shown, 'drawn while the drag goes on');
      }
      const rest = name === 'a drag of vertices' ? null : draw.rendered.get('b');
      drag.end(last);
      await settle(draw);
      expect(seen.ended?.cancelled).toBe(false);
      expect(seen.written).toBe(1);
      if (rest) {
        expect([...(seen.updated.get(seen.operationId) ?? [])]).toEqual(['b']);
        expectSamePlace(draw.features.get('b'), rest, 'the rest written');
        expectSamePlace(draw.features.get('a'), shown, 'the part taken out left as written');
      } else {
        const a = positionsOf(draw.features.get('a'));
        expect(a.slice(2, 4)).toEqual(positionsOf(shown).slice(2, 4));
      }
      expect(draw.sketches.list()).toEqual([]);
    });
  }

  it('writes nothing of it when the drag shows nothing yet', async () => {
    const instance = scene();
    const { draw, engine } = instance;
    const seen = watch(draw);
    draw.selection.set('feature', ['a', 'b']);
    const drag = createSyntheticDrag(engine);
    let removed = false;
    draw.on('drag.started', () => {
      removed = draw.drag.remove(['a'], { write: true });
    });
    drag.start([1, 0]);
    drag.move([1.1, 0]);
    expect(removed).toBe(true);
    drag.end([1.2, 0]);
    await settle(draw);
    expect([...seen.updated.keys()]).toEqual([seen.operationId]);
    expect([...(seen.updated.get(seen.operationId) ?? [])]).toEqual(['b']);
    expect(draw.features.get('a')?.geometry).toEqual(LINE);
  });

  const SELECTIONS = {
    'a layer': (draw: Draw) => draw.selection.set('layer', ['L']),
    'a group': (draw: Draw) => {
      draw.groups.create({ id: 'g1', name: 'G', featureIds: ['a', 'b', 'c'] });
      draw.selection.set('group', ['g1']);
    },
  } as const;
  for (const [name, select] of Object.entries(SELECTIONS)) {
    it(`is written where the drag showed it, apart from a move of ${name}`, async () => {
      const instance = scene();
      const { draw, engine } = instance;
      // Watched once the group is made: making it is a change of its own
      select(draw);
      const seen = watch(draw);
      const drag = createSyntheticDrag(engine);
      drag.start([1, 0]);
      drag.move([1.1, 0.05]);
      const shown = draw.rendered.get('a');
      expect(positionsOf(shown)).not.toEqual(positionsOf(draw.features.get('a')));
      expect(draw.drag.remove(['a'], { write: true })).toBe(true);
      expectSamePlace(draw.rendered.get('a'), shown, 'drawn once taken out');
      await settle(draw);
      expectSamePlace(draw.features.get('a'), shown, 'written');
      const others = [...seen.updated.keys()].filter((id) => id !== seen.operationId);
      expect(others.length).toBe(1);
      expect([...(seen.updated.get(others[0]) ?? [])]).toEqual(['a']);
      drag.move([1.2, 0.1]);
      expectSamePlace(draw.rendered.get('a'), shown, 'drawn while the drag goes on');
      const rest = ['b', 'c'].map((id) => draw.rendered.get(id));
      drag.end([1.2, 0.1]);
      await settle(draw);
      expect(seen.ended?.cancelled).toBe(false);
      expect(seen.written).toBe(1);
      expect([...(seen.updated.get(seen.operationId) ?? [])].sort()).toEqual(['b', 'c']);
      expectSamePlace(draw.features.get('b'), rest[0], 'b written by the drag');
      expectSamePlace(draw.features.get('c'), rest[1], 'c written by the drag');
      expectSamePlace(draw.features.get('a'), shown, 'the part taken out left as written');
      expect(draw.sketches.list()).toEqual([]);
    });
  }
});

describe('all of a drag taken out with its write', () => {
  for (const name of Object.keys(DRAGS) as DragName[]) {
    const all = name === 'a drag of the radius of a circle' ? ['c'] : [...DRAGS[name].selected];
    it(`ends the drag as when it is let go of: ${name}`, async () => {
      const instance = scene();
      const { draw } = instance;
      const seen = watch(draw);
      startDrag(instance, name);
      expect(seen.kinds).toEqual([KINDS[name]]);
      const shown = all.map((id) => draw.rendered.get(id));
      expect(draw.drag.remove(all, { write: true })).toBe(true);
      expect(seen.ended?.cancelled).toBe(false);
      if (name !== 'a drag of vertices' && name !== 'a drag of the radius of a circle') {
        expect(seen.ended?.operation).not.toBeNull();
      }
      await settle(draw);
      expect(seen.written).toBe(1);
      expect([...seen.updated.keys()]).toEqual([seen.operationId]);
      expect(seen.order.at(-1)).toBe('drag.written');
      all.forEach((id, i) => {
        expectSamePlace(draw.features.get(id), shown[i], id);
      });
      if (name === 'a drag of the radius of a circle') {
        expect(draw.features.get('c')?.properties['maplibre-gl-draw:radiusMeters']).not.toBe(1000);
      }
      expect(draw.sketches.list()).toEqual([]);
    });
  }

  it('ends a drag of vertices when every vertex of it is taken out', async () => {
    const instance = scene();
    const { draw } = instance;
    const seen = watch(draw);
    startDrag(instance, 'a drag of vertices');
    const shown = draw.rendered.get('a');
    const target = { featureId: 'a', vertices: [...DRAGS['a drag of vertices'].vertices] };
    expect(draw.drag.remove(target, { write: true })).toBe(true);
    expect(seen.ended?.cancelled).toBe(false);
    await settle(draw);
    expect(seen.written).toBe(1);
    expectSamePlace(draw.features.get('a'), shown, 'a');
  });

  it(`tells drag.written after the last part of a write of more than ${BULK_BATCH_MAX} features`, async () => {
    const size = BULK_BATCH_MAX * 3;
    const instance = manyScene(size);
    const { draw, engine } = instance;
    const ids = Array.from({ length: size }, (_, i) => `p${i}`);
    const seen = watch(draw);
    draw.selection.set('feature', ids);
    const at = positionsOf(draw.features.get('p0')) as Position;
    const drag = createSyntheticDrag(engine);
    drag.start(at);
    drag.move([at[0] + 0.1, at[1]]);
    const shown = draw.rendered.get(`p${size - 1}`);
    expect(draw.drag.remove(ids, { write: true })).toBe(true);
    await settle(draw);
    const changes = seen.order.filter((event) => event === 'change of the drag').length;
    expect(changes).toBeGreaterThan(1);
    expect(seen.order.at(-1)).toBe('drag.written');
    expect(seen.updated.get(seen.operationId)?.size).toBe(size);
    expectSamePlace(draw.features.get(`p${size - 1}`), shown, 'the last');
    drag.end([at[0] + 0.2, at[1]]);
  });
});

/** A move of a sketch of an extension added over the features */
const OVER: TransformOperation = { kind: 'translate', from: [0, 0], to: [0, 0.2] };

/**
 * Checks, at each part of the writes until they are all there, that the features are drawn where
 * they are drawn once they are (sampled)
 */
async function expectNoJump(draw: Draw, ids: readonly string[], parts: { count: number }) {
  const sample = ids.filter((_, i) => i % 97 === 0);
  const during: (Feature | undefined)[][] = [];
  for (let step = 0; step < 200; step++) {
    during.push(sample.map((id) => draw.rendered.get(id)));
    if (vi.getTimerCount() === 0) break;
    await vi.advanceTimersToNextTimerAsync();
  }
  await settle(draw);
  parts.count = during.length;
  const after = sample.map((id) => draw.rendered.get(id));
  for (const drawn of during) {
    drawn.forEach((feature, i) => {
      expectSamePlace(feature, after[i], sample[i]);
    });
  }
}

describe('a drag of vertices that has not moved, taken out with its write', () => {
  const TARGETS = {
    'by its feature': ['a'],
    'by its vertices': {
      featureId: 'a',
      vertices: [
        { ring: 0, index: 1 },
        { ring: 0, index: 2 },
      ],
    },
  } as const;
  for (const [name, target] of Object.entries(TARGETS)) {
    it(`ends as when it is let go of, ${name}`, async () => {
      const instance = scene();
      const { draw, engine } = instance;
      const seen = watch(draw);
      draw.selection.set('feature', ['a']);
      draw.vertexSelection.set('a', [...TARGETS['by its vertices'].vertices]);
      let removed = false;
      draw.on('drag.started', () => {
        removed = draw.drag.remove(target as never, { write: true });
      });
      const drag = createSyntheticDrag(engine);
      drag.start([1, 0]);
      drag.move([1.1, 0.1]);
      expect(removed).toBe(true);
      expect(seen.kinds).toEqual(['vertex']);
      expect(seen.ended).toEqual({ cancelled: false, operation: null });
      await settle(draw);
      expect(seen.written).toBe(1);
      expect(seen.updated.size).toBe(0);
      expect(draw.features.get('a')?.geometry).toEqual(LINE);
      expect(draw.sketches.list()).toEqual([]);
    });
  }
});

describe('a drag taken out with its write from a listener of the drag', () => {
  const CASES = {
    'all of a move': { drag: 'a move', target: ['a', 'b'] },
    'a part of a move': { drag: 'a move', target: ['a'] },
    'all of a drag of vertices': {
      drag: 'a drag of vertices',
      target: {
        featureId: 'a',
        vertices: [
          { ring: 0, index: 1 },
          { ring: 0, index: 2 },
        ],
      },
    },
    'a part of a drag of vertices': {
      drag: 'a drag of vertices',
      target: { featureId: 'a', vertices: [{ ring: 0, index: 1 }] },
    },
  } as const;
  for (const [name, { drag: dragName, target }] of Object.entries(CASES)) {
    it(`tells the events before it before its write: ${name}`, async () => {
      const instance = scene();
      const { draw, engine } = instance;
      const seen = watch(draw);
      const { selected, vertices, path } = DRAGS[dragName];
      draw.selection.set('feature', [...selected]);
      if (vertices) draw.vertexSelection.set('a', [...vertices]);
      let removed: boolean | null = null;
      draw.on('drag.changed', () => {
        seen.order.push('drag.changed (first listener)');
        if (removed === null) {
          removed = draw.drag.remove(target as never, { write: true });
          seen.order.push('removed');
        }
      });
      draw.on('drag.changed', () => {
        seen.order.push('drag.changed (last listener)');
      });
      const [from, first] = path as unknown as readonly Position[];
      const drag = createSyntheticDrag(engine);
      drag.start(from);
      drag.move(first);
      await settle(draw);
      expect(removed).toBe(true);
      const all = name.startsWith('all');
      expect(seen.order).toEqual(
        all
          ? [
              'drag.started',
              'drag.changed (first listener)',
              'removed',
              'drag.changed (last listener)',
              'drag.ended',
              'change of the drag',
              'drag.written',
            ]
          : [
              'drag.started',
              'drag.changed (first listener)',
              'removed',
              'drag.changed (last listener)',
              'drag.changed (first listener)',
              'drag.changed (last listener)',
              'change other',
            ],
      );
      if (all) expect(seen.ended?.cancelled).toBe(false);
      else drag.end(first);
      await settle(draw);
      expect(draw.sketches.list()).toEqual([]);
    });
  }
});

describe('a sketch added over what is being written', () => {
  const size = BULK_BATCH_MAX * 3;

  /** Starts a move of every point, moved once */
  function moving(instance: Instance) {
    const { draw, engine } = instance;
    const ids = Array.from({ length: size }, (_, i) => `p${i}`);
    draw.selection.set('feature', ids);
    const at = positionsOf(draw.features.get('p0')) as Position;
    const drag = createSyntheticDrag(engine);
    drag.start(at);
    drag.move([at[0] + 0.1, at[1]]);
    return { ids, drag, at };
  }

  it('moves a part taken out of a drag from where it is drawn, while its write arrives', async () => {
    const instance = manyScene(size);
    const { draw } = instance;
    const { ids, drag, at } = moving(instance);
    const taken = ids.slice(0, BULK_BATCH_MAX * 2);
    const before = draw.rendered.get('p0');
    expect(draw.drag.remove(taken, { write: true })).toBe(true);
    expectSamePlace(draw.rendered.get('p0'), before, 'taken out');
    draw.sketches.add({ id: 'over', edit: { kind: 'transform', target: taken, operation: OVER } });
    expectMovedNorth(draw.rendered.get('p0'), before, 'moved over');
    const parts = { count: 0 };
    await expectNoJump(draw, taken, parts);
    expect(parts.count).toBeGreaterThan(1);
    expectSamePlace(draw.features.get('p0'), before, 'written');
    drag.end([at[0] + 0.2, at[1]]);
  });

  it('moves all of a drag taken out from where it is drawn, while its write arrives', async () => {
    const instance = manyScene(size);
    const { draw } = instance;
    const { ids } = moving(instance);
    const before = draw.rendered.get('p0');
    expect(draw.drag.remove(ids, { write: true })).toBe(true);
    draw.sketches.add({ id: 'over', edit: { kind: 'transform', target: ids, operation: OVER } });
    expectMovedNorth(draw.rendered.get('p0'), before, 'moved over');
    const parts = { count: 0 };
    await expectNoJump(draw, ids, parts);
    expect(parts.count).toBeGreaterThan(1);
  });

  it('moves the features of a sketch of an extension marked as being written', () => {
    const instance = scene();
    const { draw } = instance;
    const first: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.1, 0] };
    draw.sketches.add({
      id: 'first',
      edit: { kind: 'transform', target: ['a'], operation: first },
      isBeingWritten: true,
    });
    const before = draw.rendered.get('a');
    draw.sketches.add({ id: 'over', edit: { kind: 'transform', target: ['a'], operation: OVER } });
    expectMovedNorth(draw.rendered.get('a'), before, 'moved over');
  });

  for (const name of ['a move', 'a rotation'] as const) {
    it(`moves by ${name} of the select mode started over a sketch of an extension marked as being written`, () => {
      const first: TransformOperation = { kind: 'translate', from: [0, 0], to: [0, 0.5] };
      const marked = (draw: Draw) =>
        draw.sketches.add({
          id: 'first',
          edit: { kind: 'transform', target: ['a', 'b'], operation: first },
          isBeingWritten: true,
        });
      const instance = scene();
      const { draw } = instance;
      marked(draw);
      const seen: TransformOperation[] = [];
      draw.on('drag.changed', ({ operation }) => {
        if (operation) seen.push(operation);
      });
      const before = draw.rendered.get('a');
      // Pressed where the features are drawn
      startDrag(instance, name, 0.5);
      const operation = seen.at(-1);
      expect(operation, 'the drag moved').toBeDefined();
      const drawn = draw.rendered.get('a');
      expect(positionsOf(drawn)).not.toEqual(positionsOf(before));
      // Drawn as a sketch of an extension with the operation of the drag added over the first
      const other = scene();
      marked(other.draw);
      other.draw.sketches.add({
        id: 'over',
        edit: { kind: 'transform', target: ['a'], operation: operation as TransformOperation },
      });
      expectSamePlace(drawn, other.draw.rendered.get('a'), 'stacked');
    });
  }
});

describe('the options of draw.drag.remove', () => {
  const WRONG = {
    'options that are not an object': 3,
    'an unknown key': { write: true, other: 1 },
    'a write that is not a boolean': { write: 'yes' },
  };
  for (const [name, options] of Object.entries(WRONG)) {
    it(`are refused: ${name}`, () => {
      const { draw } = scene();
      expect(() => draw.drag.remove(['a'], options as never)).toThrow(
        expect.objectContaining({ code: 'invalidInput' }),
      );
    });
  }

  it('take nothing out without a write when write is false', async () => {
    const instance = scene();
    const { draw } = instance;
    const seen = watch(draw);
    startDrag(instance, 'a move');
    expect(draw.drag.remove(['a', 'b'], { write: false })).toBe(true);
    expect(seen.ended?.cancelled).toBe(true);
    await settle(draw);
    expect(seen.updated.size).toBe(0);
  });
});
