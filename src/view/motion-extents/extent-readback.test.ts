// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Change 202: the readback of the extents of the aggregates (`GlExtentReadback`,
 * `extent-readback.ts`) on a small GL written here, whose fence passes when the test says so and
 * whose buffer gives the bytes the test decides: when a reading starts and ends, that one is under
 * way at a time, that what was gathered meanwhile is read without the gathering pass, when another
 * frame is asked for, the box of a line in degrees, and what is held in the ledger and given back
 */

import { describe, expect, it, vi } from 'vitest';
import { GpuLedger } from '../gpu-ledger.js';
import { type GatheredFrame, GlExtentReadback } from './extent-readback.js';
import {
  AGGREGATE_LINE,
  AGGREGATE_TARGET_LINES,
  AGGREGATE_TARGET_WIDTH,
  aggregateLineOfSet,
  EXTENT_FAR_DEPTH,
  extentDepthOf,
  MOTION_AGGREGATES_PART,
} from './extent-targets.js';

const TIMEOUT_EXPIRED = 0x911b;
const CONDITION_SATISFIED = 0x911c;
const WAIT_FAILED = 0x911d;
const PIXEL_PACK_BUFFER = 0x88eb;

/** The bytes of the target of the aggregates, and of what it is packed into and read through */
const TARGET_BYTES = AGGREGATE_TARGET_WIDTH * AGGREGATE_TARGET_LINES * 4;

/** The GL of the tests: what it holds, and what the test decides */
interface FakeGL {
  gl: WebGL2RenderingContext;
  /** What asking for the fence gives */
  status: number;
  /** The values `getBufferSubData` writes, texel by texel */
  values: Float32Array;
  /** The calls so far, in order, by their names */
  readonly calls: string[];
  /** The buffer bound to read pixels into */
  packBuffer: unknown;
  /** Whether the GL makes a fence */
  fences: boolean;
}

function fakeGL(): FakeGL {
  const fake: FakeGL = {
    gl: null as unknown as WebGL2RenderingContext,
    status: TIMEOUT_EXPIRED,
    values: new Float32Array(AGGREGATE_TARGET_WIDTH * AGGREGATE_TARGET_LINES),
    calls: [],
    packBuffer: null,
    fences: true,
  };
  const constants: Record<string, number> = {
    TIMEOUT_EXPIRED,
    CONDITION_SATISFIED,
    WAIT_FAILED,
    ALREADY_SIGNALED: 0x911a,
    PIXEL_PACK_BUFFER,
  };
  const functions: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: () => ({}),
    getParameter: () => 0,
    bindBuffer: (target, buffer) => {
      if (target === PIXEL_PACK_BUFFER) fake.packBuffer = buffer;
    },
    fenceSync: () => (fake.fences ? {} : null),
    clientWaitSync: () => fake.status,
    getBufferSubData: (_target, _offset, out) => {
      const view = new DataView((out as Uint8Array).buffer);
      fake.values.forEach((value, i) => {
        view.setFloat32(i * 4, value, true);
      });
    },
  };
  let next = 1;
  fake.gl = new Proxy(
    {},
    {
      get(_target, name) {
        if (typeof name !== 'string') return undefined;
        if (/^[A-Z0-9_]+$/.test(name)) {
          constants[name] ??= next++;
          return constants[name];
        }
        return (...args: unknown[]) => {
          fake.calls.push(name);
          const made = functions[name];
          if (made) return made(...args);
          return name.startsWith('create') ? {} : undefined;
        };
      },
    },
  ) as unknown as WebGL2RenderingContext;
  return fake;
}

/** A readback over the GL of the tests, with a target of the aggregates held */
function readbackOf(fake: FakeGL) {
  const ledger = new GpuLedger();
  const requestRepaint = vi.fn();
  const source = {
    gather: {
      held: { texture: {}, width: AGGREGATE_TARGET_WIDTH, height: AGGREGATE_TARGET_LINES } as {
        texture: WebGLTexture;
        width: number;
        height: number;
      } | null,
    },
    passRuns: { edge: 1, gather: 1, compact: 0 },
    passDraws: { edge: 1, gather: 1, compact: 0 },
  };
  const readback = new GlExtentReadback(fake.gl, ledger, source, requestRepaint);
  return { ledger, requestRepaint, source, readback };
}

/** What a run of the gathering pass from a reference point wrote */
function frameAt(x: number, y = 0): GatheredFrame {
  return { anchor: [x, y], parts: [null], aggregates: [], selection: null, sets: [] };
}

/** Writes the box of a line as the passes hold it, from a reference point */
function writeBox(
  fake: FakeGL,
  line: number,
  box: readonly [number, number, number, number],
  anchor: readonly [number, number],
): void {
  const [west, south, east, north] = box;
  fake.values.set(
    [
      extentDepthOf(anchor[0] - west),
      extentDepthOf(east - anchor[0]),
      extentDepthOf(anchor[1] - south),
      extentDepthOf(north - anchor[1]),
    ],
    line * AGGREGATE_TARGET_WIDTH,
  );
}

describe('the readback of the extents of the aggregates', () => {
  it('does nothing while nothing was gathered', () => {
    const fake = fakeGL();
    const { ledger, requestRepaint, readback } = readbackOf(fake);
    for (let frame = 0; frame < 3; frame++) readback.step();
    expect(fake.calls).toEqual([]);
    expect(ledger.snapshot().bytes).toBe(0);
    expect(requestRepaint).not.toHaveBeenCalled();
    expect(readback.latest()).toBeNull();
  });

  it('asks for a frame in each frame while the reading is under way, and no more after', () => {
    const fake = fakeGL();
    const { source, requestRepaint, readback } = readbackOf(fake);
    readback.gathered(frameAt(10));
    for (let frame = 1; frame <= 4; frame++) {
      readback.step();
      expect(requestRepaint).toHaveBeenCalledTimes(frame);
      expect(readback.latest()).toBeNull();
    }
    expect(source.passRuns.compact).toBe(1);
    fake.status = CONDITION_SATISFIED;
    readback.step();
    expect(readback.latest()).not.toBeNull();
    for (let frame = 0; frame < 3; frame++) readback.step();
    expect(requestRepaint).toHaveBeenCalledTimes(4);
    expect(source.passRuns).toEqual({ edge: 1, gather: 1, compact: 1 });
  });

  it('never waits for the fence, and reads the pixels into the buffer alone', () => {
    const fake = fakeGL();
    const read = vi.fn();
    const wait = vi.fn();
    const gl = new Proxy(fake.gl, {
      get(target, name) {
        const value = Reflect.get(target, name) as (...args: unknown[]) => unknown;
        if (name === 'readPixels') return read;
        if (name !== 'clientWaitSync') return value;
        return (...args: unknown[]) => {
          wait(...args);
          return value(...args);
        };
      },
    });
    const { source, ledger } = readbackOf(fake);
    const watched = new GlExtentReadback(gl, ledger, source, () => {});
    watched.gathered(frameAt(0));
    watched.step();
    watched.step();
    expect(read).toHaveBeenCalledTimes(1);
    // The offset in the buffer stands where the bytes to write would
    expect(read.mock.calls[0].at(-1)).toBe(0);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(wait.mock.calls[0].at(-1)).toBe(0);
    // Nothing is left bound for the next readPixels of the page
    expect(fake.packBuffer).toBeNull();
  });

  it('reads what was gathered during a reading after it, without the gathering pass', () => {
    const fake = fakeGL();
    const { source, requestRepaint, readback } = readbackOf(fake);
    readback.gathered(frameAt(10));
    readback.step();
    // Two more runs of the gathering pass while the first is being read
    for (const x of [11, 12]) {
      source.passRuns.gather++;
      readback.gathered(frameAt(x));
      readback.step();
    }
    expect(source.passRuns).toEqual({ edge: 1, gather: 3, compact: 1 });
    fake.status = CONDITION_SATISFIED;
    readback.step();
    // The first came, and the newest is being read: from the packing on
    expect(readback.latest()?.frame.anchor).toEqual([10, 0]);
    expect(source.passRuns).toEqual({ edge: 1, gather: 3, compact: 2 });
    expect(requestRepaint).toHaveBeenCalledTimes(4);
    readback.step();
    expect(readback.latest()?.frame.anchor).toEqual([12, 0]);
    expect(source.passRuns).toEqual({ edge: 1, gather: 3, compact: 2 });
    expect(requestRepaint).toHaveBeenCalledTimes(4);
  });

  it('gives what was told of the last run since it ran to the values of that run alone', () => {
    const fake = fakeGL();
    const { source, requestRepaint, readback } = readbackOf(fake);
    const set = { set: 'other' } as unknown as GatheredFrame['sets'][number];
    const told = { ...frameAt(11), sets: [set] };
    const again = { ...frameAt(11), sets: [set, set] };
    readback.gathered(frameAt(10));
    readback.step();
    // A second run waits while the first is being read, and something beside it changes
    readback.gathered(frameAt(11));
    readback.stands(told);
    readback.step();
    fake.status = CONDITION_SATISFIED;
    readback.step();
    expect(readback.latest()?.frame).toEqual(frameAt(10));
    // Beside the second, being read now, and then beside its values that came
    fake.status = TIMEOUT_EXPIRED;
    readback.stands(again);
    readback.step();
    expect(readback.latest()?.frame).toEqual(frameAt(10));
    fake.status = CONDITION_SATISFIED;
    readback.step();
    expect(readback.latest()?.frame).toBe(again);
    const asked = requestRepaint.mock.calls.length;
    const runs = { ...source.passRuns };
    readback.stands(told);
    expect(readback.latest()?.frame).toBe(told);
    readback.step();
    expect(readback.latest()?.frame).toBe(told);
    expect(source.passRuns).toEqual(runs);
    expect(requestRepaint).toHaveBeenCalledTimes(asked);
    // Nothing stands once the sketch is gone
    readback.release();
    readback.stands(told);
    readback.step();
    expect(readback.latest()).toBeNull();
    expect(requestRepaint).toHaveBeenCalledTimes(asked);
  });

  it('gives the box of a line in degrees, from the reference point of its values', () => {
    const fake = fakeGL();
    const { readback } = readbackOf(fake);
    const anchor = [139.7, 35.6] as const;
    const box = [139.5, 35.5, 140.25, 35.75] as const;
    writeBox(fake, AGGREGATE_LINE.selection, box, anchor);
    writeBox(fake, aggregateLineOfSet(255), [139.7, 35.6, 139.7, 35.6], anchor);
    fake.values.fill(EXTENT_FAR_DEPTH, aggregateLineOfSet(7) * 4, aggregateLineOfSet(7) * 4 + 4);
    fake.status = CONDITION_SATISFIED;
    readback.gathered(frameAt(anchor[0], anchor[1]));
    readback.step();
    readback.step();
    const read = readback.latest();
    const whole = read?.boxAt(AGGREGATE_LINE.selection);
    whole?.forEach((side, i) => {
      expect(Math.abs(side - box[i])).toBeLessThan(1e-5);
    });
    expect(whole).toHaveLength(4);
    // A box of one position at the reference point
    const point = read?.boxAt(aggregateLineOfSet(255));
    expect(point?.map((side) => Number(side.toFixed(9)))).toEqual([139.7, 35.6, 139.7, 35.6]);
    // A line nothing was written in, and one out of reach of the mapping
    expect(read?.boxAt(AGGREGATE_LINE.areas)).toBeNull();
    expect(read?.boxAt(aggregateLineOfSet(7))).toBeNull();
  });

  it('holds its target and its buffer from the first reading until the sketch is gone', () => {
    const fake = fakeGL();
    const { ledger, source, readback } = readbackOf(fake);
    readback.gathered(frameAt(1));
    readback.step();
    expect(ledger.snapshot().byPart[MOTION_AGGREGATES_PART]).toBe(2 * TARGET_BYTES);
    expect(ledger.ceilingOf(MOTION_AGGREGATES_PART)).toBe(3 * TARGET_BYTES);
    const { allocations } = ledger.snapshot();
    fake.status = CONDITION_SATISFIED;
    for (let x = 2; x < 6; x++) {
      readback.gathered(frameAt(x));
      readback.step();
    }
    // One target and one buffer, however many are read
    expect(ledger.snapshot().allocations).toBe(allocations);
    source.gather.held = null;
    readback.release();
    expect(ledger.snapshot().bytes).toBe(0);
    expect(readback.latest()).toBeNull();
    // The program stays, for the next sketch
    expect(Object.keys(ledger.snapshot().objectsByKind)).toEqual(['program']);
    readback.dispose();
    expect(ledger.snapshot().objects).toBe(0);
    expect(ledger.audit()).toBe(true);
  });

  it('gives up the fence of a reading the sketch of which is gone', () => {
    const fake = fakeGL();
    const { requestRepaint, readback } = readbackOf(fake);
    readback.gathered(frameAt(1));
    readback.step();
    readback.release();
    expect(fake.calls.filter((name) => name === 'deleteSync')).toHaveLength(1);
    fake.status = CONDITION_SATISFIED;
    readback.step();
    expect(readback.latest()).toBeNull();
    expect(fake.calls).not.toContain('getBufferSubData');
    expect(requestRepaint).toHaveBeenCalledTimes(1);
  });

  it('asks for no frame for a fence that fails, or that is not made', () => {
    const fake = fakeGL();
    const { requestRepaint, readback } = readbackOf(fake);
    readback.gathered(frameAt(1));
    readback.step();
    expect(requestRepaint).toHaveBeenCalledTimes(1);
    fake.status = WAIT_FAILED;
    readback.step();
    expect(readback.latest()).toBeNull();
    fake.fences = false;
    readback.gathered(frameAt(2));
    for (let frame = 0; frame < 3; frame++) readback.step();
    expect(readback.latest()).toBeNull();
    expect(requestRepaint).toHaveBeenCalledTimes(1);
  });
});
