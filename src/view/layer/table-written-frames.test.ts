// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A row of a set of motion written in place while its group draws the cut before (its new cut being
 * built), whose byte waits with its set (`table-written-rows.ts`), as the other parts of the drawing
 * see it:
 *
 * - The GPU frame of the row (of the selection of many features, and of a set framed in a color,
 *   drawn from the same instances) is drawn where the row is drawn, frame by frame: while it waits
 *   with its sketch still there, once it lands, and when a sketch added later moves it again (its
 *   instance made again when it stops waiting). So it is for a row written while its chunk is
 *   re-packed, which does not wait (6.6, user decision 14)
 * - The drawing of the rows made again (refreshed, as for a style swapped or a context lost) gives
 *   back the sets the rows waiting kept
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';
import { placedOf } from '../ui/bulk-frames-motion.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];
const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The coordinates of every chunk as uploaded, with the writes in place uploaded after */
function watchCoords(): WeakMap<RowsChunk, Float32Array> {
  const coords = new WeakMap<RowsChunk, Float32Array>();
  const proto = RowsRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const upload = proto.uploadChunk;
  proto.uploadChunk = function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const data = chunk.packed as RowsChunkData | null;
    if (data && !chunk.disposed) coords.set(chunk, data.coords.slice(0, data.coordCount * 2));
    return upload.apply(this, args);
  };
  const patches = proto.uploadPatches;
  proto.uploadPatches = function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const mirror = coords.get(chunk);
    if (mirror && chunk.writes && chunk.uploaded && !chunk.disposed) {
      chunk.writes.coords.forEach((texel: number, values: Float32Array, at: number) => {
        mirror[texel * 2] = values[at];
        mirror[texel * 2 + 1] = values[at + 1];
      });
    }
    return patches.apply(this, args);
  };
  restores.push(() => {
    proto.uploadChunk = upload;
    proto.uploadPatches = patches;
  });
  return coords;
}

/** The instances of the frames of a group as made */
interface Frames {
  origin: [number, number];
  second: [number, number];
  buffer: WebGLBuffer | null;
}

/** What the frames hold, read in the tests */
interface FramesRenderer {
  gl: WebGL2RenderingContext;
  frames: Map<RowGroup, Frames>;
}

/**
 * The data of the instances of the frames as they are uploaded to their buffers, whole or a range at
 * a time (`bufferSubData`, the rows written again in place), by the instances of a group: what the
 * GPU draws the frames from
 */
function watchFrames(): (group: RowGroup) => { frames: Frames; data: Float32Array } | null {
  const uploaded = new WeakMap<WebGLBuffer, Float32Array>();
  const watched = new WeakSet<FramesRenderer>();
  let renderer: FramesRenderer | null = null;
  const proto = BulkFramesRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const framesOf = proto.framesOf;
  proto.framesOf = function (this: FramesRenderer, ...args: unknown[]) {
    if (!watched.has(this)) {
      watched.add(this);
      const gl = this.gl;
      let bound: WebGLBuffer | null = null;
      this.gl = new Proxy(gl, {
        get(target, prop) {
          const real = Reflect.get(target, prop) as (...a: unknown[]) => unknown;
          if (prop === 'bindBuffer') {
            return (...given: unknown[]) => {
              bound = given[1] as WebGLBuffer | null;
              return real.apply(target, given);
            };
          }
          if (prop === 'bufferData') {
            return (...given: unknown[]) => {
              if (bound && given[1] instanceof Float32Array) uploaded.set(bound, given[1].slice());
              return real.apply(target, given);
            };
          }
          if (prop === 'bufferSubData') {
            return (...given: unknown[]) => {
              const mirror = bound ? uploaded.get(bound) : undefined;
              if (mirror && given[2] instanceof Float32Array) {
                mirror.set(given[2], (given[1] as number) / 4);
              }
              return real.apply(target, given);
            };
          }
          return typeof real === 'function' ? real.bind(target) : real;
        },
      });
    }
    renderer = this;
    return framesOf.apply(this, args);
  };
  restores.push(() => {
    proto.framesOf = framesOf;
  });
  return (group) => {
    const frames = renderer?.frames.get(group);
    const data = frames?.buffer ? uploaded.get(frames.buffer) : undefined;
    return frames && data ? { frames, data } : null;
  };
}

interface Chunk {
  range: { from: number; to: number };
  batches: RowsChunk | null;
  job: unknown;
}

interface Renderer {
  state: {
    cacheOfGroup(
      group: RowGroup,
    ):
      | { bytes: Uint16Array; dirty: boolean; chunks: Chunk[] | null; retiring: Chunk[] | null }
      | undefined;
  };
  layers: Map<string, { generation: number }>;
  rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<RowsChunk> };
  invalidate(chunk: Chunk, keepDrawing: boolean): void;
  motion: {
    drawMotion: { sets: number };
    operations: Array<TransformOperation | null>;
  };
  rowsRead: DrawnRows;
}

function rendererOf(instance: Instance): Renderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer as unknown as Renderer;
}

/** The place of the row of a feature now */
function placeOf(instance: Instance, id: string) {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error('the feature has no row');
  return { group: place.group, row: place.row };
}

/** The chunk of a row drawn (of the cut before while the group draws it) */
function chunkOf(instance: Instance, place: { group: RowGroup; row: number }): Chunk {
  const cache = rendererOf(instance).state.cacheOfGroup(place.group);
  const chunk = (cache?.retiring ?? cache?.chunks)?.find(
    (each) => place.row >= each.range.from && place.row < each.range.to,
  );
  if (!chunk) throw new Error('the row has no chunk');
  return chunk;
}

/** The builds of the chunks of rows finish only while the gate is open */
function gateBuilds(instance: Instance): { open: boolean } {
  const gate = { open: true };
  const host = rendererOf(instance).rowsHost;
  const start = host.startJob;
  host.startJob = (...args: unknown[]) => {
    const job = start(...args);
    return {
      step: (deadline, now) => gate.open && job.step(deadline, now),
      take: () => job.take(),
      dispose: () => job.dispose(),
    };
  };
  restores.push(() => {
    host.startJob = start;
  });
  return gate;
}

const SKETCH = `${DRAW_PROPERTY_PREFIX}move`;
const DX = 0.1;
const MOVE: TransformOperation = { kind: 'translate', from: [0, 0], to: [DX, 0] };
const DY = 0.05;
const MOVE_AGAIN: TransformOperation = { kind: 'translate', from: [0, 0], to: [0, DY] };

/** How far an operation of translation moves (none for none) */
function shiftOf(operation: TransformOperation | null | undefined): [number, number] {
  if (!operation) return [0, 0];
  if (operation.kind !== 'translate') throw new Error('a translation only');
  return [operation.to[0] - operation.from[0], operation.to[1] - operation.from[1]];
}

/** The set the byte of a row names */
function setOf(instance: Instance, place: { group: RowGroup; row: number }): number {
  const cache = rendererOf(instance).state.cacheOfGroup(place.group);
  return ((cache?.bytes[place.row] ?? 0) & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
}

/** Where the GPU draws the row of a place: its coordinates uploaded, moved by its set when read */
function rowDrawnAt(
  instance: Instance,
  place: { group: RowGroup; row: number },
  mirrors: WeakMap<RowsChunk, Float32Array>,
): [number, number] | null {
  const renderer = rendererOf(instance);
  const chunk = chunkOf(instance, place);
  const gpu = chunk.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!gpu || !mirror) return null;
  const first = gpu.data.coordFirst[place.row - chunk.range.from];
  const set = setOf(instance, place);
  const read = set !== 0 && (renderer.motion.drawMotion.sets & (1 << set)) !== 0;
  const [dx, dy] = read ? shiftOf(renderer.motion.operations[set]) : [0, 0];
  return [
    gpu.data.origin[0] + mirror[first * 2] + dx,
    gpu.data.origin[1] + mirror[first * 2 + 1] + dy,
  ];
}

/**
 * Where the GPU draws the frame of the row of a place, as the vertex shader of the frames places
 * it: the point of its instance from the origin its kind names, moved by the set its byte names
 * (as the frames read the sets, from the rows as placed) unless its kind says its byte waits
 */
function frameDrawnAt(
  instance: Instance,
  place: { group: RowGroup; row: number },
  framesOf: ReturnType<typeof watchFrames>,
): [number, number] | null {
  const made = framesOf(place.group);
  if (!made) return null;
  const { frames, data } = made;
  for (let at = 0; at < data.length; at += 8) {
    if (data[at + 4] !== place.row) continue;
    const kind = data[at + 7];
    const origin = kind % 4 >= 2 ? frames.second : frames.origin;
    const waits = kind >= 4;
    const set = waits ? 0 : setOf(instance, place);
    const placed = placedOf(rendererOf(instance).rowsRead);
    const [dx, dy] = set === 0 ? [0, 0] : shiftOf(placed?.setMotionOf(set)?.operation);
    return [origin[0] + data[at] + dx, origin[1] + data[at + 1] + dy];
  }
  return null;
}

/** The points of the layer: more than are read one by one, so that their frames are drawn on the GPU */
const COUNT = 1_200;

/**
 * A layer of points framed on the GPU (selected, or in a set framed in a color) moved by a sketch
 * of the select mode (it holds set 1), marked as written, and a row of it written while its group
 * is cut again (`recut`: the group draws its cut before until the new one is built) or its chunk
 * re-packed (`repack`), the builds stopped
 */
function framedScene(framed: 'selection' | 'highlight', how: 'recut' | 'repack' = 'recut') {
  expect(COUNT).toBeGreaterThan(FEATURES_KEPT);
  const mirrors = watchCoords();
  const framesOf = watchFrames();
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const made = draw.features.createMany(gridPoints(COUNT) as never) as unknown as Array<{
    id: string;
  }>;
  const ids = made.map((feature) => feature.id);
  const layerId = draw.layers.list()[0].id;
  if (framed === 'selection') draw.selection.set('layer', [layerId]);
  else draw.highlights.set({ id: 'all', target: ids, color: '#ff0000' });
  settle(instance);
  engine.sketches.put({
    id: SKETCH,
    edit: { kind: 'transform', target: { layerIds: [layerId] }, operation: MOVE },
  });
  settle(instance);
  expect(engine.sketches.motionSets.holderOf(1)).toBe(SKETCH);
  engine.sketches.markBeingWritten(SKETCH);
  const id = ids[9];
  const place = placeOf(instance, id);
  const feature = draw.features.get(id) as unknown as {
    geometry: { coordinates: [number, number] };
  };
  const [lng, lat] = feature.geometry.coordinates;
  const gate = gateBuilds(instance);
  gate.open = false;
  const chunk = chunkOf(instance, place);
  const renderer = rendererOf(instance);
  if (how === 'recut') {
    // The rows of the layer classified again: the group is cut again, and draws the cut before
    for (const layer of renderer.layers.values()) layer.generation++;
    instance.map.render();
    expect(renderer.state.cacheOfGroup(place.group)?.retiring, 'the cut before').toContain(chunk);
  } else {
    renderer.invalidate(chunk, true);
    instance.map.render();
    expect(chunk.job).not.toBeNull();
  }
  draw.features.update(id, { geometry: { type: 'Point', coordinates: [lng + DX, lat] } } as never);
  instance.map.render();
  /** Checks that the frame of the row is drawn where the row is, at a place */
  const expectFramed = (when: string, want: [number, number]): void => {
    const row = rowDrawnAt(instance, place, mirrors);
    const frame = frameDrawnAt(instance, place, framesOf);
    expect(row, `${when}: the row`).not.toBeNull();
    expect(frame, `${when}: the frame`).not.toBeNull();
    for (let i = 0; i < 2; i++) {
      const [r, f] = [(row as number[])[i], (frame as number[])[i]];
      expect(Math.abs(r - want[i]), `${when}: the row at ${row}, want ${want}`).toBeLessThan(1e-5);
      expect(Math.abs(f - r), `${when}: the frame at ${frame}, the row ${row}`).toBeLessThan(1e-5);
    }
  };
  return { instance, place, gate, expectFramed, written: [lng + DX, lat] as [number, number] };
}

describe('the GPU frame of a row of a set written while its chunk is built again', () => {
  for (const [framed, how] of [
    ['selection', 'recut'],
    ['highlight', 'recut'],
    ['selection', 'repack'],
    ['highlight', 'repack'],
  ] as const) {
    it(`is drawn where the row is, frame by frame (${framed}, ${how})`, () => {
      const { instance, place, gate, expectFramed, written } = framedScene(framed, how);
      const { engine } = instance;
      // Waiting for the new cut, its sketch still there: the row is drawn from where it started,
      // moved by set 1. Re-packed, it is written with its byte at once (6.6)
      expect(setOf(instance, place)).toBe(how === 'recut' ? 1 : 0);
      expectFramed('the frame it was written in', written);
      for (let frame = 0; frame < 3; frame++) {
        instance.map.render();
        expectFramed(`waiting, frame ${frame}`, written);
      }
      // The chunk built: the row lands without a set, its frame with it
      gate.open = true;
      let landed = false;
      for (let frame = 0; frame < 20 && !landed; frame++) {
        instance.map.render();
        expectFramed(`building, frame ${frame}`, written);
        landed = setOf(instance, place) === 0;
      }
      expect(landed).toBe(true);
      engine.sketches.remove(SKETCH);
      settle(instance);
      expectFramed('the sketch gone', written);
      // A sketch added later moves the row by its set: its frame moves with it
      const layerId = instance.draw.layers.list()[0].id;
      engine.sketches.put({
        id: SKETCH,
        edit: { kind: 'transform', target: { layerIds: [layerId] }, operation: MOVE_AGAIN },
      });
      settle(instance);
      expect(setOf(instance, place)).not.toBe(0);
      expectFramed('moved again', [written[0], written[1] + DY]);
    });
  }
});

describe('the drawing of the rows made again while a row waits', () => {
  it('gives back the set the row kept', () => {
    const { instance } = framedScene('selection');
    const { engine } = instance;
    const sets = engine.sketches.motionSets;
    // The set the row waits with is kept from a sketch added meanwhile
    engine.sketches.remove(SKETCH);
    const other = `${DRAW_PROPERTY_PREFIX}other`;
    const put = (id: string) =>
      engine.sketches.put({ id, edit: { kind: 'transform', target: ['none'], operation: MOVE } });
    put(other);
    expect(sets.holderOf(1)).toBeNull();
    expect(sets.holderOf(2)).toBe(other);
    engine.sketches.remove(other);
    // Refreshed (as for a style swapped or a context lost): the drawing made in its place packs
    // the row as written, and the set is given again
    instance.engine.customLayer.refresh();
    settle(instance);
    put(`${DRAW_PROPERTY_PREFIX}a`);
    put(`${DRAW_PROPERTY_PREFIX}b`);
    expect(sets.holderOf(1)).toBe(`${DRAW_PROPERTY_PREFIX}a`);
    expect(sets.holderOf(2)).toBe(`${DRAW_PROPERTY_PREFIX}b`);
  });
});
