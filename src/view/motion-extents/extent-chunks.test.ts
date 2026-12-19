// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The chunks the edge pass of the extents draws, and when it runs, for the rows moved by the CPU and
 * the stacks of operations that turn, on a counting GL (no picture: the values written are read in
 * `src/e2e/motion-frames.e2e.test.ts`)
 *
 * - A chunk of the cut before, drawn while the chunks of the new cut are built, is not drawn by the
 *   pass (it may hold an older shape of its rows)
 * - The chunk of the rows of a sketch that moves rows without a set is looked up from the rows the
 *   sketch names, and drawn with no set moved; the pass runs again as the sketch moves them, and not
 *   while it holds still. A chunk of the same layer without a row of the sketch is not drawn
 * - A rotation alone has nothing before its last scaling: no row is written, and nothing is made
 * - A scaling being written with a rotation stacked over it: the pass runs for the scaling, and not
 *   again as the angle changes (the part before is the same)
 * - The targets are released, and the ledger is as before, once the sketch goes
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { Draw, SketchInput, TransformOperation } from '../../index.js';
import { createStore } from '../../store/index.js';
import { createCountingGL, createDrawingMapStub, gridPoints } from '../../test-utils.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import { FLOATS_PER_ROW } from '../ui/bulk-frames-instances.js';
import { RowExtentPass } from './extent-pass.js';

const draws: Draw[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const draw of draws.splice(0)) draw.destroy();
});

/** An instance on a map stub that draws on a counting GL, and the chunks its edge pass draws */
function instanceOf() {
  const gl = createCountingGL();
  const map = createDrawingMapStub(gl.gl);
  const options = { store: createStore() };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  draws.push(draw);
  /** The chunks drawn by the pass since the last read, with the sets moved by the program */
  const passed: Array<{ chunk: RowsChunk; packed: number }> = [];
  const original = RowExtentPass.prototype.draw;
  vi.spyOn(RowExtentPass.prototype, 'draw').mockImplementation(function (
    this: RowExtentPass,
    ...args
  ) {
    passed.push({ chunk: args[0], packed: args[2].packed });
    return original.apply(this, args);
  });
  return { gl, map, engine, draw, passed };
}

type Instance = ReturnType<typeof instanceOf>;

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** `count` points of a grid, created, the drawing settled, every one selected */
function selectedPoints(instance: Instance, count: number): string[] {
  const ids = (instance.draw.features.createMany(gridPoints(count)) ?? []).map((f) => f.id);
  instance.draw.selection.set('feature', ids);
  settle(instance);
  return ids;
}

function runs(instance: Instance): number {
  return instance.engine.customLayer.getRowExtents()?.passRuns.edge ?? 0;
}

function extentBytes(instance: Instance): number {
  return instance.engine.customLayer.getGpuLedger().snapshot().byPart.motionExtents ?? 0;
}

const SCALE: TransformOperation = {
  kind: 'scale',
  center: [0, 0],
  eastFactor: 1.5,
  northFactor: 1.5,
  sizeFactor: 1.5,
};

const turnBy = (counterclockwiseDegrees: number): TransformOperation => ({
  kind: 'rotate',
  center: [0, 0],
  counterclockwiseDegrees,
});

const moveBy = (x: number): TransformOperation => ({ kind: 'translate', from: [0, 0], to: [x, 0] });

/** Adds or puts the sketch of an extension that moves features */
function sketch(
  instance: Instance,
  id: string,
  target: string[],
  operation: TransformOperation,
  isBeingWritten = false,
): void {
  instance.draw.sketches.add({
    id,
    edit: { kind: 'transform', target, operation },
    isBeingWritten,
  } as SketchInput);
}

interface Chunk {
  range: { from: number; to: number };
  batches: RowsChunk | null;
}

/** The internals of the drawing of the layers the scene of the cut reads */
interface Renderer {
  layers: Map<
    string,
    {
      generation: number;
      groups: Map<unknown, { chunks: Chunk[] | null; retiring: Chunk[] | null }>;
    }
  >;
  rowsHost: {
    startJob(...args: unknown[]): {
      step(deadline: number, now: () => number): boolean;
      take(): unknown;
      dispose(): void;
    };
  };
}

describe('the chunks the edge pass draws', () => {
  it('are not those of the cut before, drawn while the chunks of the new cut are built', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    sketch(instance, 'move', ids, moveBy(0.1));
    settle(instance);
    expect(instance.passed.length).toBeGreaterThan(0);

    const renderer = instance.engine.customLayer.getTableRenderer() as unknown as Renderer;
    const host = renderer.rowsHost;
    const start = host.startJob;
    let open = false;
    host.startJob = (...args) => {
      const job = start.apply(host, args);
      return {
        step: (deadline, now) => open && job.step(deadline, now),
        take: () => job.take(),
        dispose: () => job.dispose(),
      };
    };
    for (const layer of renderer.layers.values()) layer.generation++;
    instance.map.render();
    const cache = [...renderer.layers.values()].flatMap((layer) => [...layer.groups.values()])[0];
    const retiring = (cache?.retiring ?? []).map((chunk) => chunk.batches);
    expect(retiring.length).toBeGreaterThan(0);
    expect(retiring.every((chunk) => chunk?.uploaded && !chunk.disposed)).toBe(true);

    // The set moves on while the cut before is drawn: the pass runs, and draws none of its chunks
    instance.passed.length = 0;
    const before = runs(instance);
    for (const x of [0.2, 0.3]) {
      sketch(instance, 'move', ids, moveBy(x));
      instance.map.render();
    }
    expect(cache?.retiring).not.toBeNull();
    expect(runs(instance)).toBeGreaterThan(before);
    expect(instance.passed).toEqual([]);

    open = true;
    settle(instance);
    expect(cache?.retiring ?? null).toBeNull();
    const now = (cache?.chunks ?? []).map((chunk) => chunk.batches);
    expect(instance.passed.length).toBeGreaterThan(0);
    for (const { chunk } of instance.passed) {
      expect(retiring).not.toContain(chunk);
      expect(now).toContain(chunk);
    }
  });

  it('are those of the rows of a sketch without a set', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    expect(runs(instance)).toBe(0);
    const few = ids.slice(0, 3);
    sketch(instance, 'few', few, moveBy(0.01));
    expect(instance.engine.sketches.motionSets.any).toBe(false);
    settle(instance);
    expect(instance.passed.length).toBeGreaterThan(0);
    for (const { packed } of instance.passed) expect(packed).toBe(0);
    expect(extentBytes(instance)).toBeGreaterThan(0);

    // Held still, it does not run; moved on, it runs once
    let before = runs(instance);
    instance.map.render();
    expect(runs(instance)).toBe(before);
    for (const x of [0.02, 0.03]) {
      before = runs(instance);
      sketch(instance, 'few', few, moveBy(x));
      instance.map.render();
      expect(runs(instance) - before).toBe(1);
    }
    instance.draw.sketches.remove('few');
    settle(instance);
    expect(instance.engine.customLayer.getRowExtents()?.anchor).toBeNull();
  });

  it('are none for a sketch without a set of rows in another layer, not framed', () => {
    const instance = instanceOf();
    selectedPoints(instance, 200);
    const other = instance.draw.layers.create({ name: 'other' }) as { id: string };
    const made = instance.draw.features.createMany(
      gridPoints(5).map((point) => ({ ...point, layerId: other.id })),
    );
    settle(instance);
    sketch(
      instance,
      'few',
      (made ?? []).map((feature) => feature.id),
      moveBy(0.01),
    );
    settle(instance);
    expect(instance.passed).toEqual([]);
  });
});

describe('the edge pass on a stack of operations that turns', () => {
  it('writes nothing for a rotation alone', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    const held = extentBytes(instance);
    for (const angle of [10, 20]) {
      sketch(instance, 'turn', ids, turnBy(angle));
      settle(instance);
    }
    expect(instance.engine.sketches.motionSets.any).toBe(true);
    expect(runs(instance)).toBe(0);
    expect(instance.passed).toEqual([]);
    // No target of the rows: the instances the gathering pass reads alone
    expect(extentBytes(instance)).toBe(held + 200 * FLOATS_PER_ROW * 4);
  });

  it('runs for the part up to the last scaling, and not again as the angle over it changes', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    sketch(instance, 'scale', ids, SCALE);
    sketch(instance, 'scale', ids, SCALE, true);
    sketch(instance, 'turn', ids, turnBy(10));
    settle(instance);
    expect(instance.passed.length).toBeGreaterThan(0);
    const before = runs(instance);
    for (const angle of [20, 30]) {
      sketch(instance, 'turn', ids, turnBy(angle));
      settle(instance);
    }
    expect(runs(instance)).toBe(before);
    expect(extentBytes(instance)).toBeGreaterThan(0);

    for (const id of ['turn', 'scale']) instance.draw.sketches.remove(id);
    settle(instance);
    expect(instance.engine.customLayer.getRowExtents()?.anchor).toBeNull();
  });

  it('releases its targets with the sketch, the ledger as it was but for its program', () => {
    const instance = instanceOf();
    const ids = selectedPoints(instance, 200);
    sketch(instance, 'move', ids, moveBy(0.1));
    settle(instance);
    instance.draw.sketches.remove('move');
    settle(instance);
    const bytes = extentBytes(instance);
    const { objects } = instance.engine.customLayer.getGpuLedger().snapshot();
    sketch(instance, 'few', ids.slice(0, 3), moveBy(0.1));
    settle(instance);
    expect(extentBytes(instance)).toBeGreaterThan(bytes);
    instance.draw.sketches.remove('few');
    settle(instance);
    expect(extentBytes(instance)).toBe(bytes);
    expect(instance.engine.customLayer.getGpuLedger().snapshot().objects).toBe(objects);
  });
});
