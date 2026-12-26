// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A hold of the arrow keys in the select mode, through the input of an instance (6.6, user
 * decisions 10 and 13)
 *
 * - One write, written back in one step, per hold: nothing is written while a key is down, however long the
 *   system waits before its first repeat; the key let go of writes it. Once a repeat has come, a
 *   hold without a press for 300 ms is written too (a release lost); without a repeat, the window
 *   losing the focus or hidden writes it
 * - Each press steps from where the presses before moved the features, on the screen as it is at
 *   the press: a camera moved between two presses moves nothing
 * - An arrow key while a drag or a box selection goes on moves nothing
 * - A mouse press, a drag started, the mode left and a change of the selection (an Escape, a
 *   deletion, the API) write the hold; a whole document replaced drops it without a write
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureValues } from '../../api/model.js';
import type { KeyNormalizedEvent } from '../../dispatcher/types.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';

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

/** A key event, and whether its default was prevented */
function keyEvent(type: 'keydown' | 'keyup', key: string, repeat = false) {
  const state = { prevented: false };
  const event: KeyNormalizedEvent = {
    type,
    key,
    code: key,
    modifiers: NO_MODIFIERS,
    originalEvent: {
      type,
      key,
      repeat,
      preventDefault: () => {
        state.prevented = true;
      },
    } as never,
  };
  return { event, state };
}

/** An instance with 9 points selected by their IDs, the operations its rows were written in */
function scene(count = 9) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(count)) ?? []).map((f) => f.id);
  draw.options.update({ snapping: { enabled: false } });
  draw.selection.set('feature', ids);
  settle(instance);
  const operations: number[] = [];
  instance.store.subscribe((change) => {
    if (change.rows && !operations.includes(change.operationId)) {
      operations.push(change.operationId);
    }
  });
  const key = (type: 'keydown' | 'keyup', name: string, repeat = false) => {
    const made = keyEvent(type, name, repeat);
    engine.inputRouter.dispatch(made.event);
    return made.state;
  };
  const pointOf = (geometry: unknown): [number, number] => {
    if (!geometry) throw new Error('no such feature');
    return (geometry as GeoJSON.Point).coordinates as [number, number];
  };
  const at = (id: string) => pointOf(draw.features.get(id)?.geometry);
  const shown = (id: string) => pointOf(draw.rendered.get(id)?.geometry);
  const sketches = () => engine.sketches.list().map((sketch) => sketch.id);
  const marked = () => engine.sketches.list().some((sketch) => sketch.isBeingWritten === true);
  /** Lets the writes started arrive */
  const arrive = async (): Promise<void> => {
    for (let wait = 0; wait < 200 && engine.sketches.list().some((s) => s.isBeingWritten); wait++) {
      await vi.advanceTimersByTimeAsync(10);
    }
    await draw.waitForWrites();
    settle(instance);
  };
  /** The degrees of longitude of a number of pixels east of a position, on the screen now */
  const east = (from: [number, number], px: number) => {
    const p = engine.map.project(from);
    return engine.map.unproject([p.x + px, p.y]).lng - from[0];
  };
  return {
    instance,
    draw,
    engine,
    ids,
    operations,
    key,
    at,
    shown,
    sketches,
    marked,
    arrive,
    east,
  };
}

describe('one write per hold of an arrow key (user decision 13)', () => {
  it('writes nothing while the key is down, longer than the wait before the first repeat, and writes once when let go of', async () => {
    const { ids, operations, key, at, marked, arrive, east } = scene();
    const start = at(ids[0]);
    key('keydown', 'ArrowRight');
    // The system waits about 500 ms before its first repeat
    await vi.advanceTimersByTimeAsync(500);
    expect(marked(), 'written before the first repeat').toBe(false);
    for (let repeat = 0; repeat < 9; repeat++) {
      key('keydown', 'ArrowRight', true);
      await vi.advanceTimersByTimeAsync(33);
    }
    expect(marked()).toBe(false);
    expect(operations, 'the operations written while the key is down').toEqual([]);
    key('keyup', 'ArrowRight');
    await arrive();
    expect(operations, 'the operations of the hold').toHaveLength(1);
    expect(at(ids[0])[0] - start[0]).toBeCloseTo(east(start, 10), 9);
  });

  it('writes back a hold of many presses in one step, with the values before of its one operation', async () => {
    const { draw, ids, key, at, arrive } = scene();
    const before = ids.map(at);
    const values: Array<{ operationId: number; values: FeatureValues }> = [];
    const stop = draw.document.subscribe(
      (change) => {
        if (change.previousValues) {
          values.push({ operationId: change.operationId, values: change.previousValues });
        }
      },
      { previousValues: true },
    );
    key('keydown', 'ArrowDown');
    await vi.advanceTimersByTimeAsync(500);
    for (let repeat = 0; repeat < 5; repeat++) key('keydown', 'ArrowDown', true);
    key('keyup', 'ArrowDown');
    await arrive();
    stop();
    expect(ids.map(at)).not.toEqual(before);
    expect(new Set(values.map((each) => each.operationId)).size, 'the operations').toBe(1);
    const back = draw.features.restore(values.map((each) => each.values));
    await vi.advanceTimersByTimeAsync(100);
    await back;
    await arrive();
    expect(ids.map(at), 'every press written back by one step').toEqual(before);
  });

  it(`writes a hold whose release was lost ${300} ms after its last repeat`, async () => {
    const { operations, key, marked, arrive } = scene();
    key('keydown', 'ArrowLeft');
    await vi.advanceTimersByTimeAsync(500);
    key('keydown', 'ArrowLeft', true);
    key('keydown', 'ArrowLeft', true);
    await vi.advanceTimersByTimeAsync(299);
    expect(marked()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(marked(), 'written after the wait').toBe(true);
    await arrive();
    expect(operations).toHaveLength(1);
  });

  it('writes a hold without a repeat when the window loses the focus, or is hidden', async () => {
    for (const how of ['blur', 'hidden'] as const) {
      const { instance, operations, key, marked, arrive } = scene();
      const view = new EventTarget();
      const document = Object.assign(new EventTarget(), {
        defaultView: view,
        visibilityState: 'visible',
      });
      Object.assign(instance.map.map.getCanvas(), { ownerDocument: document });
      key('keydown', 'ArrowUp');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(marked(), `written before the ${how}`).toBe(false);
      if (how === 'blur') view.dispatchEvent(new Event('blur'));
      else {
        document.visibilityState = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
      }
      expect(marked(), `written at the ${how}`).toBe(true);
      // At once when the window is hidden (a tab closed); a script may blur in a listener
      expect(operations).toHaveLength(how === 'hidden' ? 1 : 0);
      await arrive();
      expect(operations).toHaveLength(1);
    }
  });
});

describe('a press of an arrow key moves the features by its steps alone', () => {
  it('steps from where the presses before moved them when the camera moved between two presses', async () => {
    const { engine, ids, key, at, arrive, east } = scene();
    const start = at(ids[0]);
    const expected = east(start, 2);
    key('keydown', 'ArrowRight');
    // The map pans by 200 pixels
    const map = engine.map as unknown as {
      project: (p: unknown) => { x: number; y: number };
      unproject: (p: unknown) => { lng: number; lat: number };
    };
    const project = map.project.bind(map);
    const unproject = map.unproject.bind(map);
    map.unproject = (p) => {
      const [x, y] = Array.isArray(p) ? p : [(p as { x: number }).x, (p as { y: number }).y];
      return unproject([x - 200, y]);
    };
    map.project = (p) => {
      const at = project(p);
      return { x: at.x + 200, y: at.y };
    };
    key('keydown', 'ArrowRight', true);
    key('keyup', 'ArrowRight');
    await arrive();
    const [x, y] = at(ids[0]);
    expect(x - start[0]).toBeCloseTo(expected, 9);
    expect(y).toBeCloseTo(start[1], 9);
  });

  it('moves nothing while a drag goes on, nor pans the map', async () => {
    for (const count of [9, 2_000]) {
      const { engine, ids, key, at, shown, sketches, arrive } = scene(count);
      const start = at(ids[0]);
      const drag = createSyntheticDrag(engine);
      drag.start(start);
      drag.move([start[0] + 0.3, start[1]]);
      settle(instances.at(-1) as Instance);
      const during = shown(ids[0]);
      const state = key('keydown', 'ArrowRight');
      settle(instances.at(-1) as Instance);
      expect(state.prevented, 'the map does not pan').toBe(true);
      expect(
        sketches().filter((id) => id.includes('nudge')),
        `sketches at ${count}`,
      ).toEqual([]);
      expect(shown(ids[0])).toEqual(during);
      drag.move([start[0] + 0.4, start[1]]);
      drag.end([start[0] + 0.4, start[1]]);
      key('keyup', 'ArrowRight');
      await arrive();
      expect(at(ids[0])[0]).toBeCloseTo(start[0] + 0.4, 9);
    }
  });

  it('moves nothing while a box selection goes on', () => {
    const { engine, key, sketches } = scene();
    engine.context.store.setBoxSelection({
      startPoint: [5, 5],
      endPoint: [6, 6],
    });
    const state = key('keydown', 'ArrowRight');
    expect(state.prevented).toBe(true);
    expect(sketches()).toEqual([]);
  });
});

describe('what writes a hold, and what drops it', () => {
  async function held(write: (s: ReturnType<typeof scene>) => void) {
    const s = scene();
    const start = s.at(s.ids[0]);
    s.key('keydown', 'ArrowRight');
    write(s);
    const marked = s.marked();
    await s.arrive();
    const now = s.draw.features.get(s.ids[0]) ? s.at(s.ids[0]) : null;
    return { marked, moved: now ? now[0] - start[0] : null, px: s.east(start, 1), s };
  }

  it('writes it at a mouse press', async () => {
    const { marked, moved, px } = await held(({ engine, at, ids }) => {
      createSyntheticDrag(engine).press([at(ids[8])[0] + 5, at(ids[8])[1] + 5]);
    });
    expect(marked).toBe(true);
    expect(moved).toBeCloseTo(px, 9);
  });

  it('writes it at the start of a drag', async () => {
    const { marked } = await held(({ engine, at, ids }) => {
      createSyntheticDrag(engine).begin(at(ids[0]));
    });
    expect(marked).toBe(true);
  });

  it('writes it when the mode is left', async () => {
    const { marked, moved, px } = await held(({ engine }) => {
      engine.modeManager.setMode('drawImage');
    });
    expect(marked).toBe(true);
    expect(moved).toBeCloseTo(px, 9);
  });

  it('writes it when the selection changes, and the next press moves the selection then', async () => {
    const { marked, moved, px, s } = await held(({ draw, ids }) => {
      draw.selection.set('feature', [ids[1]]);
    });
    expect(marked).toBe(true);
    expect(moved).toBeCloseTo(px, 9);
    const other = s.at(s.ids[1]);
    const first = s.at(s.ids[0]);
    s.key('keydown', 'ArrowRight');
    s.key('keyup', 'ArrowRight');
    await s.arrive();
    expect(s.at(s.ids[0]), 'no longer selected').toEqual(first);
    expect(s.at(s.ids[1])[0] - other[0]).toBeCloseTo(px, 9);
  });

  it('writes it at an Escape, before the selection is cleared', async () => {
    const { marked, moved, px, s } = await held(({ key }) => {
      key('keydown', 'Escape');
    });
    expect(marked).toBe(true);
    expect(moved).toBeCloseTo(px, 9);
    expect(s.draw.selection.get().ids.count()).toBe(0);
  });

  it('writes it at a deletion, before the features are deleted', async () => {
    const { marked, s } = await held(({ key }) => {
      key('keydown', 'Delete');
    });
    expect(marked).toBe(true);
    expect(s.operations, 'the move, then the deletion').toHaveLength(2);
    expect(s.draw.features.get(s.ids[0])).toBeUndefined();
  });

  it('drops it without a write when the whole document is replaced', async () => {
    const { marked, moved, s } = await held(({ engine }) => {
      engine.modeManager.notifyStateReset();
    });
    expect(marked).toBe(false);
    expect(moved).toBe(0);
    expect(s.sketches()).toEqual([]);
    expect(s.operations).toEqual([]);
  });
});
