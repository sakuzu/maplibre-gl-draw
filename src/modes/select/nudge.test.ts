// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The arrow keys of the select mode drawn with a sketch and written once (6.6)
 *
 * - The presses of a hold change the operation of one sketch of the select mode (it holds set 1),
 *   and write nothing; letting the key go writes the move shown, as `features.translate` writes it,
 *   in one operation (written back as one)
 * - Without a press for 300 ms after a repeat of the key, the move is written as well (a release
 *   lost)
 * - A press after the write started shows another sketch, written in another operation
 * - With a layer of many points selected: a press reads no feature of the selection, writes no
 *   row (the rows move in the shader), and the write is one, each part of it touching as many rows
 *   as it wrote, at 2,000 and at 20,000 points
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import { createFeatures } from '../../api/impl/features.js';
import type { KeyNormalizedEvent } from '../../dispatcher/types.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store as RowStore } from '../../store/built-in/types.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Feature } from '../../store/types.js';
import {
  createCountedInstance,
  createResourceDeps,
  gridPoints,
  selectDragParts,
  testFeatureBulk,
  testTimeout,
  WORK_SCENES,
  workDuring,
} from '../../test-utils.js';
import { BulkFramesRenderer } from '../../view/ui/bulk-frames.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import type { EngineModeContext } from '../handler.js';
import { NUDGE_IDLE_MS, Nudges } from './nudge.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

/** A square of 1 degree from a corner */
function square(id: string, minX: number, minY: number): Feature {
  return {
    id,
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [minX, minY],
          [minX + 1, minY],
          [minX + 1, minY + 1],
          [minX, minY + 1],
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

/** A map that draws 1 degree as 10 pixels */
function makeMap() {
  return {
    getZoom: () => 10,
    triggerRepaint: vi.fn(),
    project: (lngLat: { lng: number; lat: number } | [number, number]) => {
      const [lng, lat] = Array.isArray(lngLat) ? lngLat : [lngLat.lng, lngLat.lat];
      return { x: lng * 10, y: -lat * 10 };
    },
    unproject: (p: { x: number; y: number } | [number, number]) => {
      const [x, y] = Array.isArray(p) ? p : [p.x, p.y];
      return { lng: x / 10, lat: -y / 10 };
    },
  };
}

describe('a hold of the arrow keys', () => {
  let rows: RowStore;
  let store: InstanceDocument;
  let parts: ReturnType<typeof selectDragParts>;
  let context: EngineModeContext;
  /** The features written through the Store, and the operations, one entry per change */
  let writes: string[][];
  let operations: number[];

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
    context = {
      store,
      map: makeMap(),
      plugins: undefined,
      selectionScope: createSelectionScope(),
      ...parts,
    } as unknown as EngineModeContext;
    store.createFeature(square('f1', 0, 0));
    store.createFeature(square('f2', 3, 0));
    writes = [];
    operations = [];
    rows.subscribe((change) => {
      if (change.rows) operations.push(change.operationId);
    });
    store.subscribe((changes) => {
      const updated = changes.features?.updated ?? [];
      if (updated.length > 0) writes.push(updated.map((u) => u.id));
    });
    store.setSelection('feature', ['f1', 'f2']);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function written(): Promise<void> {
    await parts.bulkEdits.waitForWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  /** The operation the sketch of the hold shows (null for no sketch) */
  function shown(): { operation: TransformOperation; id: string; marked: boolean } | null {
    const [sketch] = parts.sketches.list();
    if (!sketch) return null;
    if (sketch.edit.kind !== 'transform') throw new Error('not a move');
    return { operation: sketch.edit.operation, id: sketch.id, marked: !!sketch.isBeingWritten };
  }

  /** What `features.translate` writes to the two squares for an operation */
  async function publicWrite(
    operation: Extract<TransformOperation, { kind: 'translate' }>,
  ): Promise<Map<string, unknown>> {
    const twinRows = createStore();
    const twin = createDocumentAccess(twinRows);
    for (const layer of store.listLayers()) twin.createLayer(layer);
    twin.createFeature(square('f1', 0, 0));
    twin.createFeature(square('f2', 3, 0));
    const { bulkEdits } = selectDragParts(twin, twinRows);
    const pub = createFeatures(createResourceDeps(twin), testFeatureBulk(bulkEdits));
    await pub.translate(['f1', 'f2'], operation);
    return new Map(['f1', 'f2'].map((id) => [id, twin.getFeature(id)?.geometry]));
  }

  it('changes the operation of one sketch at each press, and writes it once when let go of', async () => {
    const nudges = new Nudges();
    for (let press = 0; press < 5; press++) {
      expect(nudges.press(context, 'ArrowRight', NO_MODIFIERS)).toBe(true);
    }
    expect(nudges.press(context, 'ArrowDown', { ...NO_MODIFIERS, shift: true })).toBe(true);
    await written();
    expect(writes, 'written while held').toEqual([]);
    const held = shown();
    expect(held?.marked).toBe(false);
    expect(held?.id.startsWith('maplibre-gl-draw:')).toBe(true);
    expect(parts.sketches.list()).toHaveLength(1);
    // Five pixels east and ten south, from the first position of the first feature
    expect(held?.operation).toEqual({ kind: 'translate', from: [0, 0], to: [0.5, -1] });

    nudges.release('ArrowRight');
    expect(shown()?.marked, 'marked while ArrowDown is down').toBe(false);
    nudges.release('ArrowDown');
    expect(shown()?.marked).toBe(true);
    await written();
    expect(writes).toEqual([['f1', 'f2']]);
    expect(new Set(operations).size, 'the operations written').toBe(1);
    const expected = await publicWrite({ kind: 'translate', from: [0, 0], to: [0.5, -1] });
    for (const id of ['f1', 'f2']) expect(store.getFeature(id)?.geometry).toEqual(expected.get(id));
    expect(shown(), 'the sketch once the write arrived').toBeNull();
  });

  it('writes the move before the release returns, for a page closed right after it', async () => {
    const nudges = new Nudges();
    nudges.press(context, 'ArrowRight', NO_MODIFIERS);
    nudges.release('ArrowRight');
    expect(writes).toEqual([['f1', 'f2']]);
    await written();
    expect(writes, 'written once').toEqual([['f1', 'f2']]);
    expect(shown()).toBeNull();
  });

  it('writes no part of a move of more features than one part writes, before the release returns', async () => {
    const ids = Array.from({ length: 1025 }, (_, i) => `many${i}`);
    for (const id of ids) store.createFeature(square(id, 0, 0));
    store.setSelection('feature', ids);
    const nudges = new Nudges();
    nudges.press(context, 'ArrowRight', NO_MODIFIERS);
    nudges.release('ArrowRight');
    expect(writes).toEqual([]);
    await written();
    expect(writes.flat()).toHaveLength(1025);
  });

  it('writes a move a blur ends while the Store tells a change, once it is told', async () => {
    const canvas = new EventTarget();
    Object.assign(context.map, { getCanvas: () => canvas });
    const nudges = new Nudges();
    nudges.press(context, 'ArrowRight', NO_MODIFIERS);
    const stop = rows.subscribe(() => canvas.dispatchEvent(new Event('blur')));
    store.updateLayer('l1', { name: 'renamed' });
    stop();
    expect(writes).toEqual([]);
    await written();
    expect(writes).toEqual([['f1', 'f2']]);
  });

  it('writes it after the edit under way, each in its turn', async () => {
    const nudges = new Nudges();
    const work = { writeFeature: (id: string) => void store.updateFeature(id, { visible: false }) };
    const first = parts.bulkEdits.start(['f1'], undefined, work as never);
    nudges.press(context, 'ArrowRight', NO_MODIFIERS);
    nudges.release('ArrowRight');
    expect(writes, 'waits for the edit before it').toEqual([]);
    await first;
    await written();
    expect(store.getFeature('f1')?.visible).toBe(false);
    const moved = await publicWrite({ kind: 'translate', from: [0, 0], to: [0.1, 0] });
    for (const id of ['f1', 'f2']) expect(store.getFeature(id)?.geometry).toEqual(moved.get(id));
  });

  it('writes the move of a selection that changes in a later task, not while it is told', async () => {
    const nudges = new Nudges();
    nudges.press(context, 'ArrowRight', NO_MODIFIERS);
    store.setSelection('feature', ['f1']);
    expect(writes).toEqual([]);
    await written();
    expect(writes).toEqual([['f1', 'f2']]);
  });

  it(`writes the move held when no arrow key was pressed for ${NUDGE_IDLE_MS} ms after a repeat`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const nudges = new Nudges();
    nudges.press(context, 'ArrowLeft', NO_MODIFIERS);
    await vi.advanceTimersByTimeAsync(NUDGE_IDLE_MS - 1);
    nudges.press(context, 'ArrowLeft', NO_MODIFIERS, true);
    await vi.advanceTimersByTimeAsync(NUDGE_IDLE_MS - 1);
    expect(shown()?.marked, 'marked while the presses come').toBe(false);
    expect(writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(nudges.holding).toBe(false);
    for (let wait = 0; wait < 100 && parts.sketches.list().length > 0; wait++) {
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(writes).toEqual([['f1', 'f2']]);
    vi.useRealTimers();
    expect(store.getFeature('f1')?.geometry).toEqual(
      (await publicWrite({ kind: 'translate', from: [0, 0], to: [-0.2, 0] })).get('f1'),
    );
  });

  it('shows another sketch for a press after the write started, written in another operation', async () => {
    const nudges = new Nudges();
    nudges.press(context, 'ArrowUp', NO_MODIFIERS);
    nudges.release('ArrowUp');
    const first = shown()?.id;
    nudges.press(context, 'ArrowUp', NO_MODIFIERS);
    const ids = parts.sketches.list().map((sketch) => sketch.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(first);
    expect(ids[1]).not.toBe(first);
    nudges.release('ArrowUp');
    await written();
    expect(new Set(operations).size).toBe(2);
    expect(parts.sketches.list()).toHaveLength(0);
  });

  it('leaves the key to the map when every feature selected is locked, or in read-only', () => {
    const nudges = new Nudges();
    store.setSelection('feature', ['f1']);
    store.updateFeature('f1', { locked: true });
    expect(nudges.press(context, 'ArrowLeft', NO_MODIFIERS)).toBe(false);
    store.setSelection('feature', ['f2']);
    store.setReadOnly(true);
    expect(nudges.press(context, 'ArrowLeft', NO_MODIFIERS)).toBe(false);
    expect(parts.sketches.list()).toHaveLength(0);
  });
});

type Instance = ReturnType<typeof createCountedInstance>;

describe(`${WORK_SCENES.releasePart}: a hold of the arrow keys over a layer of many points selected`, () => {
  const instances: Instance[] = [];
  let clock = 0;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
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

  function keyEvent(type: 'keydown' | 'keyup', key: string): KeyNormalizedEvent {
    return {
      type,
      key,
      code: key,
      modifiers: NO_MODIFIERS,
      originalEvent: { type, key, repeat: type === 'keydown', preventDefault: () => {} } as never,
    };
  }

  interface HoldWork {
    /** The features read and the rows written in place over the presses */
    featuresRead: number;
    rowsWrittenInPlace: number;
    /** The set of the sketch of the hold */
    set: number;
    parts: number;
    operations: number;
    /** The readings of the selection while the parts arrived */
    readings: number;
    /** The rows touched in a part and the frame after it, and the rows written in a part */
    rowsTouched: number;
    rowsWritten: number;
  }

  async function hold(size: number): Promise<HoldWork> {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine, counts } = instance;
    draw.features.createMany(gridPoints(size));
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    settle(instance);
    const renderer = frames.mock.contexts.at(-1) as BulkFramesRenderer;
    const document = engine.context.store;
    const getFeature = vi.spyOn(document, 'getFeature');
    const table = engine.customLayer.getTableRenderer();
    if (!table) throw new Error('no drawing of the rows');
    const inPlace = table.stats.rowsWrittenInPlace;
    for (let press = 0; press < 10; press++) {
      engine.inputRouter.dispatch(keyEvent('keydown', 'ArrowRight'));
      instance.map.render();
    }
    const holder = [1, 2, 3, 4, 5, 6, 7].find(
      (set) => engine.sketches.motionSets.holderOf(set)?.includes('nudge') === true,
    );
    const featuresRead = getFeature.mock.calls.length;
    const rowsWrittenInPlace = table.stats.rowsWrittenInPlace - inPlace;
    const operations = new Set<number>();
    instance.store.subscribe((change) => {
      if (change.rows) operations.add(change.operationId);
    });
    const update = document.updateFeature.bind(document);
    vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
      clock += 1;
      return update(...args);
    });
    const state = { done: false };
    engine.inputRouter.dispatch(keyEvent('keyup', 'ArrowRight'));
    void draw.waitForWrites().then(() => {
      state.done = true;
    });
    const total = { parts: 0, readings: 0, rowsTouched: 0, rowsWritten: 0 };
    while (!state.done) {
      if (total.parts > 1_000) throw new Error('the write did not end');
      const before = renderer.selection.readings;
      const work = workDuring(counts, () => {
        void vi.advanceTimersByTime(1);
      });
      await Promise.resolve();
      const frame = workDuring(counts, () => instance.map.render());
      // The last part: the sketch goes with it, and the selection is read again once then
      if (state.done || engine.sketches.list().length === 0) break;
      total.parts += 1;
      total.readings += renderer.selection.readings - before;
      total.rowsTouched += work.rowsTouched + frame.rowsTouched;
      total.rowsWritten += work.rowsWritten;
    }
    return {
      featuresRead,
      rowsWrittenInPlace,
      set: holder ?? 0,
      parts: total.parts,
      operations: operations.size,
      readings: total.readings,
      rowsTouched: total.rowsTouched / Math.max(total.parts, 1),
      rowsWritten: total.rowsWritten / Math.max(total.parts, 1),
    };
  }

  it('reads no feature and writes no row at the presses, and writes once, each part as many rows as it wrote', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await hold(2_000);
    const large = await hold(20_000);
    for (const [size, work] of [
      [2_000, small],
      [20_000, large],
    ] as const) {
      expect(work.set, `the set of the hold at ${size}`).toBe(1);
      expect(work.featuresRead, `the features read at the presses at ${size}`).toBeLessThan(4);
      expect(work.rowsWrittenInPlace, `rows written at the presses at ${size}`).toBe(0);
      expect(work.operations, `the operations written at ${size}`).toBe(1);
      expect(work.readings, `the readings of the selection in the parts at ${size}`).toBe(0);
      expect(work.parts).toBeGreaterThan(2);
    }
    expect(large.rowsWritten / small.rowsWritten).toBeLessThan(2);
    expect(large.rowsTouched / small.rowsTouched, 'rows touched in a part').toBeLessThan(2);
  });
});
