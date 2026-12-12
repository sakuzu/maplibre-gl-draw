// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The next versions of the row groups of a layer a sketch with a set of motion moves, as the parts
 * of the write after a release make them: the bytes of the state of a version that waits to be
 * swapped in are made again when the sets of motion changed since they were made, so that it is
 * swapped in with the sets of now; and at the swap no row of a set is told again (the states of
 * the groups put in are made with the sets of now), only the rows of those groups the drawing
 * packs as drawn (Circles too large for the drawing to place their rings about their centers moved,
 * `row-motion-ring.ts`) are written again.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK } from '../renderers/row-state.js';
import { TableMotion } from './table-motion.js';
import { TableRowState } from './table-row-state.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The rows of the layer */
const COUNT = 20_000;
/** One row of this many is a Circle */
const CIRCLE_EVERY = 10;
/** Metres: at the zoom of the scene, the bound of the gap of the rings of the set is about 10 px */
const CIRCLE_RADIUS = 200_000;

interface PendingCache {
  bytes: Uint16Array;
  stateVersion: number;
}

interface Scene {
  instance: Instance;
  id: string;
  /** The caches of the groups of the next versions that wait */
  pending(): PendingCache[];
  /** Writes 500 points of the layer, as a part of the write after a release does */
  writePart(part: number): void;
}

/** Moves a layer by a sketch of the select mode (it holds set 1) */
function putSketch(instance: Instance, id: string): void {
  instance.engine.sketches.put({
    id,
    edit: {
      kind: 'transform',
      target: { layerIds: [instance.draw.layers.list()[0].id] },
      operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
    },
  });
}

/**
 * A layer of points and Circles moved by a sketch of the select mode (it holds set 1), marked as
 * being written (none with `sketched` false)
 */
function scene(sketched = true): Scene {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const inputs: unknown[] = gridPoints(COUNT).map((point, i) =>
    i % CIRCLE_EVERY === 0
      ? {
          type: 'Circle',
          geometry: point.geometry,
          properties: { [`${DRAW_PROPERTY_PREFIX}radiusMeters`]: CIRCLE_RADIUS },
        }
      : point,
  );
  const ids = ((draw.features.createMany(inputs as never) ?? []) as Array<{ id: string }>).map(
    (f) => f.id,
  );
  const points = ids.filter((_, i) => i % CIRCLE_EVERY !== 0);
  settle(instance);
  const id = `${DRAW_PROPERTY_PREFIX}move`;
  if (sketched) {
    putSketch(instance, id);
    settle(instance);
    engine.sketches.markBeingWritten(id);
  }
  const renderer = engine.customLayer.getTableRenderer() as unknown as {
    pendingCaches: Map<unknown, PendingCache[]>;
  };
  return {
    instance,
    id,
    pending: () => [...renderer.pendingCaches.values()].flat(),
    writePart: (part) => {
      draw.features.updateMany(
        points.slice(part * 4_000, part * 4_000 + 500).map((fid, i) => ({
          id: fid,
          patch: { geometry: { type: 'Point', coordinates: [1 + i * 1e-4, part] } },
        })) as never,
      );
    },
  };
}

/**
 * Writes parts until one makes a next version whose bytes are made, the versions held waiting
 * (their chunks not yet built in view, say): the mock that holds them
 */
function waitingVersion({ instance, pending, writePart }: Scene) {
  const waits = vi.spyOn(TableRowState.prototype, 'versionUploaded').mockReturnValue(false);
  for (let part = 0; part < 8; part++) {
    writePart(part);
    for (let frame = 0; frame < 3; frame++) instance.map.render();
    if (pending().some((cache) => cache.stateVersion >= 0)) return waits;
  }
  throw new Error('no part made a next version');
}

/** The rows of the bytes of groups that name a set of motion */
function rowsWithSet(caches: readonly PendingCache[]): number {
  let n = 0;
  for (const { bytes } of caches) {
    for (const byte of bytes) if ((byte & ROW_STATE_MOTION_MASK) !== 0) n++;
  }
  return n;
}

describe('a next version of a row group of a layer a sketch with a set moves', () => {
  it('makes the bytes of a version that waits again when the sets changed', () => {
    const made = scene();
    const { instance, id, pending } = made;
    const waits = waitingVersion(made);
    const waiting = pending();
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((cache) => cache.stateVersion >= 0)).toBe(true);
    // Made with set 1: the rows of the layer not written
    expect(rowsWithSet(waiting)).toBeGreaterThan(0);
    // The sketch is removed: its rows leave the set. A byte written one at a time reaches the
    // groups drawn alone, so the version that waits makes its bytes again
    instance.engine.sketches.remove(id);
    instance.map.render();
    expect(pending()).toEqual(waiting);
    expect(rowsWithSet(waiting)).toBe(0);
    waits.mockRestore();
    settle(instance);
    expect(pending()).toEqual([]);
  });

  it('makes the bytes of a version that waits with the set of a sketch put while it waits', () => {
    const made = scene(false);
    const { instance, id, pending } = made;
    const waits = waitingVersion(made);
    const waiting = pending();
    expect(rowsWithSet(waiting)).toBe(0);
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    putSketch(instance, id);
    instance.map.render();
    expect(pending()).toEqual(waiting);
    // Every row of the version is moved by the set of the sketch (none of the layer is hidden)
    const rows = waiting.reduce((n, cache) => n + cache.bytes.length, 0);
    expect(rowsWithSet(waiting)).toBe(rows);
    waits.mockRestore();
    settle(instance);
    expect(swaps).toHaveBeenCalled();
    expect(rowsWithSet(waiting)).toBe(rows);
  });

  it('makes the bytes of a version that waits no more while the sets are the same', () => {
    const made = scene();
    const { instance, pending } = made;
    waitingVersion(made);
    expect(pending().length).toBeGreaterThan(0);
    const remakes = vi.spyOn(
      TableRowState.prototype as unknown as { remakeBytes(...args: unknown[]): void },
      'remakeBytes',
    );
    for (let frame = 0; frame < 3; frame++) instance.map.render();
    expect(remakes).not.toHaveBeenCalled();
  });

  it('tells no row of a set again at the swap, and writes again its rows packed as drawn', () => {
    const { instance, pending, writePart } = scene();
    const motion = instance.engine.customLayer.getTableRenderer()?.motion;
    if (!motion) throw new Error('the instance draws no rows');
    const circles = COUNT / CIRCLE_EVERY;
    // The Circles read no move (too large): they are packed as drawn, listed by their set
    expect(motion.cachedRowsOf(1).length).toBe(circles);
    const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
    // Private methods of the drawing of the sets: the rows told, the rows written again
    const spied = TableMotion.prototype as unknown as {
      statesWritten(refs: readonly number[]): void;
      writeRows(rows: Map<unknown, Set<number>>): void;
    };
    const told = vi.spyOn(spied, 'statesWritten');
    const rewritten = vi.spyOn(spied, 'writeRows');
    // The parts until one swaps a next version in: what the frames after that part did
    for (let part = 0; part < 8 && swaps.mock.calls.length === 0; part++) {
      vi.clearAllMocks();
      writePart(part);
      settle(instance);
    }
    expect(swaps).toHaveBeenCalled();
    expect(pending()).toEqual([]);
    // No row of the set the version put in is told: the 500 rows written alone, at most
    const refs = told.mock.calls.reduce((n, [written]) => n + written.length, 0);
    expect(refs).toBeLessThanOrEqual(500);
    // The rows written again are Circles of the groups put in
    const swapped = swaps.mock.calls.flatMap(([version]) => version.groups ?? []);
    let rows = 0;
    for (const [written] of rewritten.mock.calls) {
      for (const [group, held] of written) {
        expect(swapped).toContain(group);
        rows += held.size;
      }
    }
    const room = swapped.reduce((n, group) => n + Math.ceil(group.data.length / CIRCLE_EVERY), 0);
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThanOrEqual(room);
    // The lists forgot the groups taken out: every Circle is listed once still
    expect(motion.cachedRowsOf(1).length).toBe(circles);
  });
});
