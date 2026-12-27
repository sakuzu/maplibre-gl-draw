// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The time the CPU takes for a drag of a layer selected, on a real instance over the GL that
 * counts its calls (no GPU): the press and the start of the drag up to the first frame drawn
 * moved, the frames of the drag, and the write after the release with the layer kept selected,
 * against a translate of the layer with nothing selected. The layer holds points, solid lines and
 * polygons, a third of each.
 *
 * It measures only when `RECORD_BULK_MOTION` is set, to the scenes to run separated by commas, each
 * `<scene>@<features>` (`1` runs `drag@10000`): `drag`, `release`, `translate`, and the scenes of
 * the end (10.6): `rotate` and `scale` (a handle of the frame pressed, dragged and let go of),
 * `releaseFeatures` and `releaseGroup` (the drag and the write with every feature selected by its
 * ID, or as one group), `mixed` (a layer of points, Circles, dashed lines and polygons with dashed
 * or dotted outlines, dragged and let go of), `translateMixed` (the translate of that layer), `regrab` (a drag started again while the write of
 * the one before arrives: the press and the frames during that write), `nudge` (an arrow key
 * held, then let go of) and `others` (another person moving 20 of the features selected: their
 * sketch, then their write made outside the instance).
 * It prints the times and checks none of them. With `RECORD_BULK_MOTION_SPLIT=1`, the drag also
 * prints the time spent in some methods of the drawing in each step (each wrapped, so the totals
 * grow a little). With `RECORD_BULK_MOTION_PROFILE=<directory>`, it writes there a CPU profile
 * of the drag (from the press) or of the write (`<scene>-<features>.cpuprofile`). Run it alone, in
 * one process:
 *
 *     RECORD_BULK_MOTION=drag@10000 npx vitest run --no-file-parallelism \
 *       src/view/layer/bulk-motion-measure.test.ts
 *
 * It stops (throws) when the process passes 3 GB or the scene 110 seconds.
 */

import { writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Draw } from '../../api/draw.js';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine, type Engine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { DrawOptions } from '../../api/options.js';
import type { KeyNormalizedEvent } from '../../dispatcher/types.js';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import { applyMarginToBoundingBox } from '../../shared/math/index.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { Store as RowStore } from '../../store/built-in/types.js';
import { runClock } from '../../test-support/clock.js';
import {
  createCountingGL,
  createDrawingMapStub,
  createSyntheticDrag,
  testTimeout,
} from '../../test-utils.js';
import { Sketches } from '../sketch/sketches.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';
import { SelectedRows } from '../ui/bulk-selection.js';
import { computeResizeHandles, computeRotateHandle } from '../ui/handles.js';
import type { BoundingBoxCoords } from '../ui/selection-ui/index.js';

// It takes the time of the machine
runClock();

/** The radius of a Circle, in its properties */
const RADIUS_KEY = 'maplibre-gl-draw:radiusMeters';

const RECORD = process.env.RECORD_BULK_MOTION ?? '';
const SPLIT = process.env.RECORD_BULK_MOTION_SPLIT === '1';
const PROFILE = process.env.RECORD_BULK_MOTION_PROFILE ?? '';

/** The process may not pass this size (bytes) */
const RSS_LIMIT = 3 * 1024 ** 3;
/** A scene may not run longer (ms) */
const TIME_LIMIT_MS = 110_000;
/** The moves of the pointer of the drag, one per frame */
const MOVES = 20;
/** The moves before the release of the scenes of the write */
const RELEASE_MOVES = 10;
/** How far the pointer moves in a move, in degrees (6 px on the map stub, as the bench) */
const STEP_DEG = 0.06;

const KINDS = [
  'drag',
  'release',
  'translate',
  'rotate',
  'scale',
  'releaseFeatures',
  'releaseGroup',
  'mixed',
  'translateMixed',
  'regrab',
  'nudge',
  'others',
] as const;

interface Scene {
  kind: (typeof KINDS)[number];
  n: number;
}

function scenesOf(record: string): Scene[] {
  if (record === '') return [];
  if (record === '1') return [{ kind: 'drag', n: 10_000 }];
  return record.split(',').map((item) => {
    const [kind, n] = item.trim().split('@');
    const known = KINDS.find((each) => each === kind);
    if (!known) throw new Error(`RECORD_BULK_MOTION: no scene ${kind}`);
    return { kind: known, n: Number(n) };
  });
}

type Instance = ReturnType<typeof instanceOf>;

const instances: Instance[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** An instance as `createDraw` builds it, over its own Store, on the map stub that draws */
function instanceOf(): {
  draw: Draw;
  engine: Engine;
  map: ReturnType<typeof createDrawingMapStub>;
  store: RowStore;
} {
  const gl = createCountingGL();
  const map = createDrawingMapStub(gl.gl);
  // The Store is kept, for the writes made outside the instance (`others`)
  const store = createStore();
  const options: DrawOptions = { defaultMode: 'select', store };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    {
      deferDefaultMode: true,
    },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  const instance = { draw, engine, map, store };
  instances.push(instance);
  return instance;
}

/**
 * `n` features on a grid from (-1, -1) to (1, 1): a point, a line of 5 points and a square in
 * turn, and the middle of a square near the middle of the grid (where the drag presses)
 */
function layerFeatures(n: number): { features: unknown[]; middle: [number, number] } {
  const side = Math.ceil(Math.sqrt(n));
  const cell = 2 / side;
  const s = cell * 0.8;
  const features: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const x = -1 + (i % side) * cell;
    const y = -1 + Math.floor(i / side) * cell;
    if (i % 3 === 0) {
      features.push({
        type: 'Point',
        geometry: { type: 'Point', coordinates: [x + s / 2, y + s / 2] },
      });
    } else if (i % 3 === 1) {
      const line = [0, 0.25, 0.5, 0.75, 1].map((t, k) => [x + s * t, y + (k % 2) * s]);
      features.push({ type: 'LineString', geometry: { type: 'LineString', coordinates: line } });
    } else {
      const ring = [
        [x, y],
        [x + s, y],
        [x + s, y + s],
        [x, y + s],
        [x, y],
      ];
      features.push({ type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } });
    }
  }
  const near = Math.floor(side / 2) * side + Math.floor(side / 2);
  const square = Math.min(near - (near % 3) + 2, n - 1 - ((n - 1) % 3) - 1);
  const middle: [number, number] = [
    -1 + (square % side) * cell + s / 2,
    -1 + Math.floor(square / side) * cell + s / 2,
  ];
  return { features, middle };
}

/** The guards of a scene: the largest size of the process seen, the start */
const guard = { peak: 0, started: 0 };

function sample(): void {
  const rss = process.memoryUsage.rss();
  if (rss > guard.peak) guard.peak = rss;
  if (rss > RSS_LIMIT) throw new Error(`the process passed 3 GB (${mb(rss)} MB): stopped`);
  if (performance.now() - guard.started > TIME_LIMIT_MS) {
    throw new Error(`the scene passed ${TIME_LIMIT_MS / 1000} s: stopped`);
  }
}

const mb = (bytes: number): number => Math.round(bytes / 1024 ** 2);
const ms = (value: number): string => value.toFixed(1);

/** Lets the promises settled run (a task of the real event loop) */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Runs the input given, the promises it settled and the timers due, timed (ms) */
async function timedInput(fn: () => void): Promise<number> {
  const start = performance.now();
  fn();
  await flush();
  while (vi.getTimerCount() > 0 && vi.isFakeTimers()) {
    vi.advanceTimersToNextTimer();
    await flush();
  }
  const time = performance.now() - start;
  sample();
  return time;
}

/**
 * Runs the input given and the promises it settled, timed (ms): the timers due are left (a write
 * in parts under way, the wait of a hold of a key)
 */
async function timedAlone(fn: () => void): Promise<number> {
  const start = performance.now();
  fn();
  await flush();
  const time = performance.now() - start;
  sample();
  return time;
}

/** Draws one frame, timed (ms) */
function timedFrame(instance: Instance): number {
  const start = performance.now();
  instance.map.render();
  const time = performance.now() - start;
  sample();
  return time;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 2_000; frame++) {
    instance.map.render();
    sample();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 2,000 frames');
}

/** How the features of a scene are selected: the layer, none, each by its ID, or as one group */
type Selected = boolean | 'features' | 'group';

/** An instance with the layer of `n` features drawn, and the features selected or not */
function prepared(
  n: number,
  selected: Selected,
  made: { features: unknown[]; middle: [number, number] } = layerFeatures(n),
): { instance: Instance; middle: [number, number]; ids: string[] } {
  const instance = instanceOf();
  const { features, middle } = made;
  const start = performance.now();
  const ids = (instance.draw.features.createMany(features as never) ?? []).map(({ id }) => id);
  const created = performance.now() - start;
  settle(instance);
  const layerId = instance.draw.layers.list()[0].id;
  if (selected === true) instance.draw.selection.set('layer', [layerId]);
  if (selected === 'features') instance.draw.selection.set('feature', ids);
  if (selected === 'group') {
    const group = instance.draw.groups.create({ featureIds: ids });
    if (!group) throw new Error('no group made');
    instance.draw.selection.set('group', [group.id]);
  }
  settle(instance);
  const ready = performance.now() - start;
  log(
    `  prepared n=${n}: created ${ms(created)} ms, drawn ${ms(ready)} ms, rss ${mb(guard.peak)} MB`,
  );
  return { instance, middle, ids };
}

/** Runs `fn` under the CPU profiler when RECORD_BULK_MOTION_PROFILE names a directory */
async function profiled<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (PROFILE === '') return fn();
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 200 });
  await session.post('Profiler.start');
  try {
    return await fn();
  } finally {
    const { profile } = await session.post('Profiler.stop');
    await writeFile(`${PROFILE}/${name}.cpuprofile`, JSON.stringify(profile));
    session.disconnect();
  }
}

function log(line: string): void {
  process.stdout.write(`[bulk-motion] ${line}\n`);
}

// ============================================================================
// The time in some methods of the drawing (RECORD_BULK_MOTION_SPLIT=1)
// ============================================================================

/** The time spent in each method wrapped since the last `takeSplit` (ms, by name) */
const spent = new Map<string, number>();
const restores: Array<() => void> = [];

/** Wraps the methods of a prototype that it has, to add their time to `spent` */
function wrap(proto: object | null | undefined, label: string, names: readonly string[]): void {
  if (!proto) return;
  const target = proto as Record<string, unknown>;
  for (const name of names) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    const key = `${label}.${name}`;
    target[name] = function (this: unknown, ...args: unknown[]): unknown {
      const start = performance.now();
      try {
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } finally {
        spent.set(key, (spent.get(key) ?? 0) + performance.now() - start);
      }
    };
    restores.push(() => {
      target[name] = original;
    });
  }
}

function wrapDrawing(instance: Instance): void {
  wrap(Sketches.prototype, 'Sketches', ['put']);
  wrap(SelectedRows.prototype, 'SelectedRows', ['read']);
  wrap(BulkFramesRenderer.prototype, 'BulkFrames', ['framesOf']);
  const renderer = instance.engine.customLayer.getTableRenderer() as unknown as Record<
    string,
    unknown
  > | null;
  if (!renderer) return;
  wrap(Object.getPrototypeOf(renderer), 'Table', [
    'prerender',
    'prepareUploads',
    'rowsWritten',
    'buildVersions',
    'applyWrites',
    'drawLayer',
    'uploadStates',
  ]);
  if (renderer.state) wrap(Object.getPrototypeOf(renderer.state), 'RowState', ['uploadStates']);
  if (renderer.motion)
    wrap(Object.getPrototypeOf(renderer.motion), 'Motion', ['frame', 'applyStates']);
}

/** The time spent since the last call, over 0.5 ms, as text */
function takeSplit(): string {
  const parts = [...spent]
    .filter(([, time]) => time >= 0.5)
    .map(([name, time]) => `${name} ${ms(time)}`);
  spent.clear();
  return parts.length > 0 ? ` [${parts.join(', ')}]` : '';
}

function unwrap(): void {
  for (const restore of restores.splice(0).reverse()) restore();
}

// ============================================================================
// The scenes
// ============================================================================

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

/** (a) and (b): the press, the start of the drag and the frames of the drag of the layer selected */
async function dragScene(n: number): Promise<void> {
  const { instance, middle } = prepared(n, true);
  if (SPLIT) wrapDrawing(instance);
  takeSplit();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const drag = createSyntheticDrag(instance.engine);
  const at = (step: number): [number, number] => [middle[0] + STEP_DEG * step, middle[1]];
  const frames: number[] = [];
  const splits: string[] = [];
  const move = async (step: number): Promise<{ input: number; render: number }> => {
    const input = await timedInput(() => drag.move(at(step)));
    const render = timedFrame(instance);
    frames.push(input + render);
    splits.push(`${ms(input)}+${ms(render)}${takeSplit()}`);
    return { input, render };
  };
  // The profile, when asked for, holds the press and the first 3 frames of the drag
  const start = await profiled(`drag-${n}`, async () => {
    const press = await timedInput(() => drag.press(at(0)));
    const pressSplit = takeSplit();
    const pressFrame = timedFrame(instance);
    const pressFrameSplit = takeSplit();
    const begin = await timedInput(() => drag.begin(at(0)));
    const beginSplit = takeSplit();
    const first = await move(1);
    await move(2);
    await move(3);
    return { press, pressSplit, pressFrame, pressFrameSplit, begin, beginSplit, first };
  });
  for (let step = 4; step <= MOVES; step++) await move(step);
  const { press, pressSplit, pressFrame, pressFrameSplit, begin, beginSplit, first } = start;
  const firstMove = first.input;
  const firstRender = first.render;
  const pending = instance.draw.hasPendingWork();
  vi.useRealTimers();
  unwrap();
  const oneTime = press + pressFrame + begin + firstMove + firstRender;
  log(
    `drag n=${n}: press ${ms(press)}${pressSplit}, frame after press ${ms(pressFrame)}` +
      `${pressFrameSplit}, dragstart ${ms(begin)}${beginSplit}, first move ${ms(firstMove)}, ` +
      `its frame ${ms(firstRender)}; to the first frame moved ${ms(oneTime)} ms`,
  );
  log(
    `drag n=${n}: frames 1-3 ${frames.slice(0, 3).map(ms).join(', ')} ms; median of frames ` +
      `4-${MOVES} ${ms(median(frames.slice(3)))} ms, max ${ms(Math.max(...frames.slice(3)))} ms; ` +
      `work left after the last frame: ${pending}; rss peak ${mb(guard.peak)} MB`,
  );
  if (SPLIT) for (const [k, split] of splits.entries()) log(`  frame ${k + 1}: ${split}`);
}

/** The blocks of a write in parts: each task of a part (with its promises) and the frame after */
interface Write {
  total: number;
  blocks: number;
  longest: { task: number; frame: number };
  /** The time of the tasks, and of the frames, summed */
  tasks: number;
  frames: number;
  /** The blocks over 100 ms */
  over100: number;
  /** The time of each block, in order */
  each: number[];
}

/**
 * Runs the tasks of the write started by `begin` one at a time, a frame after each, until the
 * write is done and the drawing has no work left
 */
async function writeInParts(instance: Instance, begin: () => Promise<unknown>): Promise<Write> {
  let done = false;
  const start = performance.now();
  let taskStart = performance.now();
  void begin().then(() => {
    done = true;
  });
  await flush();
  let task = performance.now() - taskStart;
  let frame = timedFrame(instance);
  const write: Write = {
    total: 0,
    blocks: 0,
    longest: { task, frame },
    tasks: 0,
    frames: 0,
    over100: 0,
    each: [],
  };
  const add = (): void => {
    write.blocks++;
    write.tasks += task;
    write.frames += frame;
    write.each.push(task + frame);
    if (task + frame > 100) write.over100++;
    if (task + frame > write.longest.task + write.longest.frame) write.longest = { task, frame };
  };
  add();
  let idle = 0;
  while (!done || vi.getTimerCount() > 0 || instance.draw.hasPendingWork()) {
    const ran = vi.getTimerCount() > 0;
    taskStart = performance.now();
    if (ran) vi.advanceTimersToNextTimer();
    await flush();
    task = performance.now() - taskStart;
    frame = timedFrame(instance);
    add();
    idle = ran || instance.draw.hasPendingWork() ? 0 : idle + 1;
    if (idle > 100) throw new Error('the write waits for nothing it can run');
  }
  write.total = performance.now() - start;
  return write;
}

function logWrite(what: string, n: number, write: Write, extra = ''): void {
  const { task, frame } = write.longest;
  log(
    `${what} n=${n}: done in ${ms(write.total)} ms (tasks ${ms(write.tasks)}, frames ` +
      `${ms(write.frames)}), ${write.blocks} blocks, ${write.over100} over 100 ms; longest block ` +
      `${ms(task + frame)} ms (task ${ms(task)} + frame ${ms(frame)})${extra}; ` +
      `rss peak ${mb(guard.peak)} MB`,
  );
  log(`  blocks: ${write.each.map((time) => Math.round(time)).join(' ')}`);
}

/** (c): the layer selected, dragged and let go of, kept selected, until the writes are done */
async function releaseScene(n: number): Promise<void> {
  const { instance, middle } = prepared(n, true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const drag = createSyntheticDrag(instance.engine);
  const at = (step: number): [number, number] => [middle[0] + STEP_DEG * step, middle[1]];
  await timedInput(() => drag.press(at(0)));
  timedFrame(instance);
  await timedInput(() => drag.begin(at(0)));
  for (let step = 1; step <= RELEASE_MOVES; step++) {
    await timedInput(() => drag.move(at(step)));
    timedFrame(instance);
  }
  const write = await profiled(`release-${n}`, () =>
    writeInParts(instance, () => {
      drag.end(at(RELEASE_MOVES));
      return instance.draw.waitForWrites();
    }),
  );
  const selected = instance.draw.selection.get().ids.count();
  logWrite('release kept selected', n, write, `; selected after ${selected}`);
}

/**
 * (c): `draw.features.translate` of the layer with nothing selected, until it is written (of the
 * layer of `mixed` when it is given)
 */
async function translateScene(
  n: number,
  made?: { features: unknown[]; middle: [number, number] },
): Promise<void> {
  const { instance, middle } = prepared(n, false, made);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const layerId = instance.draw.layers.list()[0].id;
  const to: [number, number] = [middle[0] + STEP_DEG * RELEASE_MOVES, middle[1]];
  const write = await profiled(`translate${made ? '-mixed' : ''}-${n}`, () =>
    writeInParts(instance, () =>
      instance.draw.features.translate({ layerIds: [layerId] }, { from: middle, to }),
    ),
  );
  logWrite(`translate${made ? ' of the mixed layer' : ''}, nothing selected`, n, write);
}

// ============================================================================
// The scenes of the end (10.6)
// ============================================================================

/** The press, the start and the frames of a drag from `at(0)`, timed, then its write timed */
async function draggedAndWritten(
  what: string,
  n: number,
  instance: Instance,
  at: (step: number) => [number, number],
): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const drag = createSyntheticDrag(instance.engine);
  // The profile, when asked for, holds the press up to the first frame moved
  const { press, pressFrame, begin, frames } = await profiled(
    `${what.replaceAll(' ', '-')}-pressed-${n}`,
    async () => {
      const press = await timedInput(() => drag.press(at(0)));
      const pressFrame = timedFrame(instance);
      const begin = await timedInput(() => drag.begin(at(0)));
      const input = await timedInput(() => drag.move(at(1)));
      return { press, pressFrame, begin, frames: [input + timedFrame(instance)] };
    },
  );
  for (let step = 2; step <= MOVES; step++) {
    const input = await timedInput(() => drag.move(at(step)));
    frames.push(input + timedFrame(instance));
  }
  log(
    `${what} n=${n}: press ${ms(press)}, frame after press ${ms(pressFrame)}, dragstart ` +
      `${ms(begin)}, to the first frame moved ${ms(press + pressFrame + begin + frames[0])} ms; ` +
      `frames: median ${ms(median(frames.slice(1)))} ms, p95 ${ms(p95(frames.slice(1)))} ms, ` +
      `max ${ms(Math.max(...frames.slice(1)))} ms`,
  );
  const write = await profiled(`${what.replaceAll(' ', '-')}-written-${n}`, () =>
    writeInParts(instance, () => {
      drag.end(at(MOVES));
      return instance.draw.waitForWrites();
    }),
  );
  logWrite(`${what} let go of`, n, write);
}

const p95 = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? Number.NaN;
};

/** The frame of the selection of many features as the select mode draws it, with its margin */
function frameOfSelection(instance: Instance): BoundingBoxCoords {
  const bbox = instance.engine.customLayer.getManySelection()?.bbox;
  if (!bbox) throw new Error('no reading of the selection');
  const zoom = instance.engine.map.getZoom();
  return {
    ...applyMarginToBoundingBox(bbox, DEFAULT_SELECTION_CONFIG.boundingBox.margin, zoom),
    center: bbox.center,
  };
}

/** `rotate` and `scale`: the layer selected, a handle of its frame dragged and let go of */
async function handleScene(n: number, kind: 'rotate' | 'scale'): Promise<void> {
  const { instance } = prepared(n, true);
  const frame = frameOfSelection(instance);
  let from: [number, number];
  if (kind === 'rotate') {
    const { distance } = DEFAULT_SELECTION_CONFIG.rotateHandle;
    const { position } = computeRotateHandle(frame, distance, instance.engine.map.getZoom());
    from = [position[0], position[1]];
  } else {
    const handle = computeResizeHandles(frame).find((each) => each.type === 'resize-ne');
    if (!handle) throw new Error('no handle');
    from = [handle.position[0], handle.position[1]];
  }
  // A rotation sweeps the handle sideways; a scaling pulls the corner out
  const at = (step: number): [number, number] =>
    kind === 'rotate'
      ? [from[0] + STEP_DEG * step, from[1]]
      : [from[0] + (STEP_DEG / 2) * step, from[1] + (STEP_DEG / 2) * step];
  await draggedAndWritten(kind, n, instance, at);
}

/** `releaseFeatures`, `releaseGroup` and `mixed`: the features selected, dragged and let go of */
async function selectedScene(
  n: number,
  selected: Selected,
  made?: { features: unknown[]; middle: [number, number] },
): Promise<void> {
  const { instance, middle } = prepared(n, selected, made);
  const at = (step: number): [number, number] => [middle[0] + STEP_DEG * step, middle[1]];
  const what = made ? 'mixed layer' : `${String(selected)} selected`;
  await draggedAndWritten(what, n, instance, at);
}

/**
 * The features of `layerFeatures` with a Circle in place of every second point, the lines dashed,
 * and the outlines of every second polygon dotted
 */
function mixedFeatures(n: number): { features: unknown[]; middle: [number, number] } {
  const { features, middle } = layerFeatures(n);
  let points = 0;
  let polygons = 0;
  const mixed = features.map((each) => {
    const feature = each as { type: string; geometry: unknown };
    if (feature.type === 'Point' && points++ % 2 === 0) {
      return { ...feature, type: 'Circle', properties: { [RADIUS_KEY]: 500 } };
    }
    if (feature.type === 'LineString') return { ...feature, style: { lineStyle: 'dashed' } };
    if (feature.type === 'Polygon') {
      const lineStyle = polygons++ % 2 === 0 ? 'dashed' : 'dotted';
      return { ...feature, style: { lineStyle } };
    }
    return feature;
  });
  return { features: mixed, middle };
}

/**
 * `regrab`: the layer selected, dragged and let go of, and dragged again while its write arrives
 * (5.4): the press, and the frames of the second drag between the parts of the first write
 */
async function regrabScene(n: number): Promise<void> {
  const { instance, middle } = prepared(n, true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const drag = createSyntheticDrag(instance.engine);
  const at = (step: number): [number, number] => [middle[0] + STEP_DEG * step, middle[1]];
  await timedInput(() => drag.press(at(0)));
  timedFrame(instance);
  await timedInput(() => drag.begin(at(0)));
  for (let step = 1; step <= RELEASE_MOVES; step++) {
    await timedInput(() => drag.move(at(step)));
    timedFrame(instance);
  }
  let done = false;
  const grab = at(RELEASE_MOVES);
  drag.end(grab);
  void instance.draw.waitForWrites().then(() => {
    done = true;
  });
  // A few parts of the first write
  for (let part = 0; part < 3 && !done; part++) {
    if (vi.getTimerCount() > 0) vi.advanceTimersToNextTimer();
    await flush();
    timedFrame(instance);
  }
  const second = createSyntheticDrag(instance.engine);
  // The profile, when asked for, holds the second press up to the end of the first write
  const { press, pressFrame, begin, first, firstFrame, blocks } = await profiled(
    `regrab-${n}`,
    async () => {
      const press = await timedAlone(() => second.press(grab));
      const pressFrame = timedFrame(instance);
      const begin = await timedAlone(() => second.begin(grab));
      const first = await timedAlone(() => second.move([grab[0], grab[1] + STEP_DEG]));
      const firstFrame = timedFrame(instance);
      const blocks: number[] = [];
      /** The task, the move and the frame of each block over 100 ms */
      const over: string[] = [];
      let step = 1;
      while (!done || vi.getTimerCount() > 0) {
        if (blocks.length > 5_000) throw new Error('the first write did not end');
        const start = performance.now();
        if (vi.getTimerCount() > 0) vi.advanceTimersToNextTimer();
        await flush();
        const task = performance.now() - start;
        step++;
        const move = await timedAlone(() => second.move([grab[0], grab[1] + STEP_DEG * step]));
        const frame = timedFrame(instance);
        blocks.push(task + move + frame);
        if (task + move + frame > 100) over.push(`${ms(task)}+${ms(move)}+${ms(frame)}`);
      }
      log(`  blocks: ${blocks.map((time) => Math.round(time)).join(' ')}`);
      if (over.length > 0) log(`  over 100 ms (task+move+frame): ${over.join(', ')}`);
      return { press, pressFrame, begin, first, firstFrame, blocks };
    },
  );
  log(
    `regrab n=${n}: press ${ms(press)}, frame after press ${ms(pressFrame)}, dragstart ` +
      `${ms(begin)}, first move ${ms(first)} + its frame ${ms(firstFrame)}; to the first frame ` +
      `moved ${ms(press + pressFrame + begin + first + firstFrame)} ms`,
  );
  log(
    `regrab n=${n}: ${blocks.length} parts of the first write, each with a move and a frame of ` +
      `the second drag: median ${ms(median(blocks))} ms, p95 ${ms(p95(blocks))} ms, max ` +
      `${ms(Math.max(...blocks))} ms, ${blocks.filter((b) => b > 100).length} over 100 ms; rss ` +
      `peak ${mb(guard.peak)} MB`,
  );
}

/** A key event of the input router */
function keyEvent(type: 'keydown' | 'keyup', key: string): KeyNormalizedEvent {
  return {
    type,
    key,
    code: key,
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    originalEvent: { type, key, repeat: type === 'keydown', preventDefault: () => {} } as never,
  };
}

/** `nudge`: the layer selected, an arrow key held for 10 presses (a frame each), then let go of */
async function nudgeScene(n: number): Promise<void> {
  const { instance } = prepared(n, true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { inputRouter } = instance.engine;
  const presses: number[] = [];
  // The profile, when asked for, holds the first press and its frame
  await profiled(`nudge-pressed-${n}`, async () => {
    const input = await timedAlone(() => inputRouter.dispatch(keyEvent('keydown', 'ArrowRight')));
    presses.push(input + timedFrame(instance));
  });
  for (let press = 1; press < 10; press++) {
    const input = await timedAlone(() => inputRouter.dispatch(keyEvent('keydown', 'ArrowRight')));
    presses.push(input + timedFrame(instance));
  }
  log(
    `nudge n=${n}: presses with their frames ${presses.map(ms).join(', ')} ms (the first reads ` +
      `the selection and puts the sketch)`,
  );
  const write = await writeInParts(instance, () => {
    inputRouter.dispatch(keyEvent('keyup', 'ArrowRight'));
    return instance.draw.waitForWrites();
  });
  logWrite('nudge let go of', n, write);
}

/**
 * `others`: the layer selected, another person moves 20 of its features: their sketch put at 20
 * moves (a frame each), then their write, made outside the instance, and their sketch gone
 */
async function othersScene(n: number): Promise<void> {
  const { instance, ids } = prepared(n, true);
  const { engine, store } = instance;
  // Points (every third feature), spread over the layer
  const picked = Array.from({ length: 20 }, (_, k) => ids[Math.floor((k * ids.length) / 60) * 3]);
  const frames: number[] = [];
  for (let move = 1; move <= MOVES; move++) {
    const start = performance.now();
    engine.sketches.put({
      id: 'another-person:drag',
      edit: {
        kind: 'transform',
        target: picked,
        operation: { kind: 'translate', from: [0, 0], to: [0, STEP_DEG * move] },
      },
    });
    const input = performance.now() - start;
    frames.push(input + timedFrame(instance));
  }
  // Their write, the 20 features moved where their sketch drew them last
  const refs = Int32Array.from(picked.map((id) => store.tables.getRowRef(id) as number));
  const coordinates: number[] = [];
  for (const id of picked) {
    const feature = instance.draw.features.get(id);
    if (!feature) throw new Error(`no feature ${id}`);
    const first = (feature.geometry as { coordinates: unknown }).coordinates;
    if (feature.geometry.type !== 'Point') throw new Error('a feature picked is not a point');
    const [x, y] = first as [number, number];
    coordinates.push(x, y + STEP_DEG * MOVES);
  }
  const starts = Int32Array.from({ length: picked.length + 1 }, (_, i) => i);
  const start = performance.now();
  store.writeRows({
    rows: refs,
    fields: new Map(),
    geometry: {
      types: new Uint8Array(picked.length),
      coordinates: Float64Array.from(coordinates),
      valuesPerPosition: 2,
      partStarts: starts,
      ringStarts: starts,
      positionStarts: starts,
    },
  });
  engine.sketches.remove('another-person:drag');
  const written = performance.now() - start + timedFrame(instance);
  log(
    `others n=${n}: moves of their sketch with a frame each: median ${ms(median(frames))} ms, ` +
      `max ${ms(Math.max(...frames))} ms; their write of 20 rows with the frame after ` +
      `${ms(written)} ms; rss peak ${mb(guard.peak)} MB`,
  );
}

const scenes = scenesOf(RECORD);

describe('the time of a drag of a layer selected (recorded)', () => {
  // Without RECORD_BULK_MOTION, nothing is measured: the instances of 100,000 features are heavy
  if (scenes.length === 0) {
    it('measures nothing unless RECORD_BULK_MOTION names the scenes', () => {
      expect(RECORD).toBe('');
    });
  }
  for (const scene of scenes) {
    it(`${scene.kind} of ${scene.n} features`, { timeout: testTimeout(120_000) }, async () => {
      guard.peak = process.memoryUsage.rss();
      guard.started = performance.now();
      const run = {
        drag: dragScene,
        release: releaseScene,
        translate: translateScene,
        rotate: (n: number) => handleScene(n, 'rotate'),
        scale: (n: number) => handleScene(n, 'scale'),
        releaseFeatures: (n: number) => selectedScene(n, 'features'),
        releaseGroup: (n: number) => selectedScene(n, 'group'),
        mixed: (n: number) => selectedScene(n, true, mixedFeatures(n)),
        translateMixed: (n: number) => translateScene(n, mixedFeatures(n)),
        regrab: regrabScene,
        nudge: nudgeScene,
        others: othersScene,
      }[scene.kind];
      await run(scene.n);
      const max = process.resourceUsage().maxRSS * 1024;
      log(`${scene.kind} n=${scene.n}: max rss of the process ${mb(max)} MB`);
    });
  }
});
