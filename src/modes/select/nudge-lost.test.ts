// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A hold of the arrow keys in the select mode when what ends it is not told as the select mode
 * tells it (6.6, user decision 13), through the input of an instance
 *
 * - The whole document replaced through the store (a change with `reset`) drops the hold without a
 *   write, even when the selection it changes would write it
 * - The map losing the focus writes the hold (its keys are listened to on the map: a key let go of
 *   elsewhere is not told)
 * - A key whose release was lost does not hold the move unwritten: the key pressed last let go of
 *   writes it
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyNormalizedEvent } from '../../dispatcher/types.js';
import { createCountedInstance, gridPoints, rowWrites } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

const instances: Instance[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** An instance with 9 points selected by their IDs, and the local operations its rows were written in */
function scene() {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(9)) ?? []).map((f) => f.id);
  draw.options.update({ snapping: { enabled: false } });
  draw.selection.set('feature', ids);
  settle(instance);
  const local: number[] = [];
  instance.store.subscribe((change) => {
    if (change.rows && change.source === 'local' && !local.includes(change.operationId)) {
      local.push(change.operationId);
    }
  });
  const key = (type: 'keydown' | 'keyup', name: string, repeat = false) => {
    const event: KeyNormalizedEvent = {
      type,
      key: name,
      code: name,
      modifiers: NO_MODIFIERS,
      originalEvent: { type, key: name, repeat, preventDefault: () => {} } as never,
    };
    engine.inputRouter.dispatch(event);
  };
  const at = (id: string) => {
    const geometry = draw.features.get(id)?.geometry as GeoJSON.Point | undefined;
    if (!geometry) throw new Error(`${id} is not in the document`);
    return geometry.coordinates;
  };
  const nudges = () =>
    engine.sketches
      .list()
      .map((sketch) => sketch.id)
      .filter((id) => id.includes('nudge'));
  const marked = () => engine.sketches.list().some((sketch) => sketch.isBeingWritten === true);
  /** Lets the writes started arrive */
  const arrive = async (): Promise<void> => {
    for (let wait = 0; wait < 200 && engine.sketches.list().some((s) => s.isBeingWritten); wait++) {
      await vi.advanceTimersByTimeAsync(10);
    }
    await draw.waitForWrites();
    settle(instance);
  };
  return { instance, draw, engine, ids, local, key, at, nudges, marked, arrive };
}

describe('a hold of the arrow keys ended where the select mode is not told', () => {
  it('is dropped when the whole document is replaced through the store with some selected features back', async () => {
    const { instance, draw, ids, local, key, at, nudges, marked, arrive } = scene();
    const layerId = draw.layers.list()[0].id;
    key('keydown', 'ArrowRight');
    key('keydown', 'ArrowRight', true);
    expect(nudges()).toHaveLength(1);
    const { store } = instance;
    store.transact(() => {
      store.clear();
      store.createLayer({
        id: layerId,
        name: 'l',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
      });
      const rows = rowWrites(store);
      for (const id of ids.slice(0, 2)) {
        rows.createFeature({
          id,
          type: 'Point',
          geometry: { type: 'Point', coordinates: [0.5, 0.5] },
          properties: {},
          layerId,
          groupId: undefined,
          style: {},
          visible: true,
          locked: false,
        });
      }
    }, 'remote');
    expect(marked(), 'marked at the replacement').toBe(false);
    expect(nudges(), 'the sketch of the hold').toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    await arrive();
    expect(local, 'the local writes').toEqual([]);
    expect(at(ids[0])).toEqual([0.5, 0.5]);
    expect(at(ids[1])).toEqual([0.5, 0.5]);
  });

  it('is written without a repeat when the map loses the focus', async () => {
    const { instance, local, key, marked, arrive } = scene();
    // The map stub keeps its listeners apart: the hold listens to an event target from now
    const canvas = instance.map.map.getCanvas() as unknown as Record<string, unknown>;
    const target = new EventTarget();
    Object.assign(canvas, {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    });
    key('keydown', 'ArrowUp');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(marked(), 'written before the map loses the focus').toBe(false);
    target.dispatchEvent(new Event('blur'));
    expect(marked(), 'written when the map loses the focus').toBe(true);
    await arrive();
    expect(local).toHaveLength(1);
  });

  it('is written when the key pressed last is let go of, the release of a key before it lost', async () => {
    const { ids, local, key, at, nudges, marked, arrive } = scene();
    const start = at(ids[0]);
    key('keydown', 'ArrowRight');
    await vi.advanceTimersByTimeAsync(1_000);
    for (let tap = 0; tap < 3; tap++) {
      key('keydown', 'ArrowLeft');
      key('keyup', 'ArrowLeft');
      expect(marked(), `written at the release of tap ${tap + 1}`).toBe(true);
      await arrive();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    // The hold of the key lost moved one step each way: it writes nothing; each tap after it does
    expect(local, 'a write per tap after the first').toHaveLength(2);
    expect(nudges()).toEqual([]);
    expect(at(ids[0])[0]).toBeLessThan(start[0]);
  });
});
