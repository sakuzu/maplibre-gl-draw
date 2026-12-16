// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A row written in place while its group draws the cut before (its new cut being built), that a
 * sketch of another set still moves (crossed: written by the first write after a release, moved by
 * the second drag of a drag started again while that write arrives, 5.4; or by a sketch of an
 * extension added during the write), as its GPU frame is drawn: where the row is drawn, frame by
 * frame. A row written while its chunk is re-packed does not wait (6.6, user decision 14): it is
 * written into the batches drawn with the byte of the set that moves it, and drawn at the same
 * places in every frame
 *
 * - While its byte waits, the GPU draws the row from the shape its chunk held before the write,
 *   moved by the set it had before the write: the set of the first sketch, with the move of the
 *   second stacked over it (the bit and the shape written land in the same frame, 6.6, and the
 *   row does not jump, decision 9). Its frame is drawn there, from the box the row had before the
 *   write moved by that set (not from the box it was written with), and follows the second sketch
 *   as it moves
 * - When the second sketch goes while the row still waits, the row is drawn by the move of the
 *   first sketch alone, where the first write wrote it, and so is its frame
 * - Once its chunk is built, the row and its frame are drawn as written, moved by the set of the
 *   second sketch while it is there
 *
 * The points expected are the coordinates the row started with, plus the moves.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';
import { BulkFramesRenderer } from '../ui/bulk-frames.js';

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

/** The motions of the sets the program of the frames was given in its last draws */
interface FramesMotion {
  sets: number;
  operations: Array<TransformOperation | null>;
  /** The moves stacked under the operation of each set */
  unders: Array<readonly TransformOperation[]>;
}

/** What the frames hold, read in the tests */
interface FramesRenderer {
  gl: WebGL2RenderingContext;
  frames: Map<RowGroup, Frames>;
  motion: FramesMotion;
}

/** What the GPU draws the frames of a group from */
interface FramesWatched {
  /** The instances of a group as uploaded (null when none is) */
  of(group: RowGroup): { frames: Frames; data: Float32Array } | null;
  /** The motions of the sets the program of the frames reads (null before a draw) */
  motion(): FramesMotion | null;
}

/**
 * The data of the instances of the frames as they are uploaded to their buffers, whole or a range at
 * a time (`bufferSubData`, the rows written again in place), by the instances of a group: what the
 * GPU draws the frames from
 */
function watchFrames(): FramesWatched {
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
  return {
    of(group) {
      const frames = renderer?.frames.get(group);
      const data = frames?.buffer ? uploaded.get(frames.buffer) : undefined;
      return frames && data ? { frames, data } : null;
    },
    motion: () => renderer?.motion ?? null,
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
    unders: Array<readonly TransformOperation[]>;
  };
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

const FIRST = `${DRAW_PROPERTY_PREFIX}move`;
const SECOND = `${DRAW_PROPERTY_PREFIX}move2`;
const DX = 0.1;
const MOVE: TransformOperation = { kind: 'translate', from: [0, 0], to: [DX, 0] };
const DY = 0.05;
const MOVE_AGAIN: TransformOperation = { kind: 'translate', from: [0, 0], to: [0, DY] };
const DY_ON = 0.08;
const MOVE_ON: TransformOperation = { kind: 'translate', from: [0, 0], to: [0, DY_ON] };

/** How far an operation of translation moves (none for none) */
function shiftOf(operation: TransformOperation | null | undefined): [number, number] {
  if (!operation) return [0, 0];
  if (operation.kind !== 'translate') throw new Error('a translation only');
  return [operation.to[0] - operation.from[0], operation.to[1] - operation.from[1]];
}

/** How far the motion of a set moves: the moves stacked under its operation, then its operation */
function shiftOfSet(
  motion: {
    operations: Array<TransformOperation | null>;
    unders: Array<readonly TransformOperation[]>;
  },
  set: number,
): [number, number] {
  let [dx, dy] = shiftOf(motion.operations[set]);
  for (const under of motion.unders[set] ?? []) {
    const [x, y] = shiftOf(under);
    dx += x;
    dy += y;
  }
  return [dx, dy];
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
  const [dx, dy] = read ? shiftOfSet(renderer.motion, set) : [0, 0];
  return [
    gpu.data.origin[0] + mirror[first * 2] + dx,
    gpu.data.origin[1] + mirror[first * 2 + 1] + dy,
  ];
}

/** The instance of the frame of the row of a place as uploaded: its point and its kind */
function instanceOf(
  place: { group: RowGroup; row: number },
  frames: FramesWatched,
): { at: [number, number]; kind: number } | null {
  const made = frames.of(place.group);
  if (!made) return null;
  const { data } = made;
  for (let at = 0; at < data.length; at += 8) {
    if (data[at + 4] !== place.row) continue;
    const kind = data[at + 7];
    const origin = kind % 4 >= 2 ? made.frames.second : made.frames.origin;
    return { at: [origin[0] + data[at], origin[1] + data[at + 1]], kind };
  }
  return null;
}

/**
 * Where the GPU draws the frame of the row of a place, as the vertex shader of the frames places
 * it: the point of its instance, moved by the motion the program of the frames was given for the
 * set its byte names, unless its kind says its byte waits where it was written (bit 2)
 */
function frameDrawnAt(
  instance: Instance,
  place: { group: RowGroup; row: number },
  frames: FramesWatched,
): [number, number] | null {
  const made = instanceOf(place, frames);
  const motion = frames.motion();
  if (!made || !motion) return null;
  const set = made.kind >= 4 ? 0 : setOf(instance, place);
  const read = set !== 0 && (motion.sets & (1 << set)) !== 0;
  const [dx, dy] = read ? shiftOfSet(motion, set) : [0, 0];
  return [made.at[0] + dx, made.at[1] + dy];
}

/** The points of the layer: more than are read one by one, so that their frames are drawn on the GPU */
const COUNT = 1_200;

/**
 * A layer of points framed on the GPU (selected, or in a set framed in a color), moved by a sketch
 * of the select mode (set 1) marked as written, and by a second one over the same rows added after
 * (set 2: it moves the rows, the sketch added last); a row of it written by the first write (moved
 * by the first sketch) while its group is cut again (`recut`: the group draws its cut before until
 * the new one is built) or its chunk re-packed (`repack`), the builds stopped
 */
function crossedScene(framed: 'selection' | 'highlight', how: 'recut' | 'repack' = 'recut') {
  expect(COUNT).toBeGreaterThan(FEATURES_KEPT);
  const mirrors = watchCoords();
  const frames = watchFrames();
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
  const put = (id: string, operation: TransformOperation) =>
    engine.sketches.put({
      id,
      edit: { kind: 'transform', target: { layerIds: [layerId] }, operation },
    });
  put(FIRST, MOVE);
  settle(instance);
  engine.sketches.markBeingWritten(FIRST);
  put(SECOND, MOVE_AGAIN);
  settle(instance);
  expect(engine.sketches.motionSets.holderOf(1)).toBe(FIRST);
  expect(engine.sketches.motionSets.holderOf(2)).toBe(SECOND);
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
  // The first write writes the row where the first sketch draws it
  draw.features.update(id, { geometry: { type: 'Point', coordinates: [lng + DX, lat] } } as never);
  instance.map.render();
  /** Checks that the row is drawn at a point, and its frame where the row is */
  const expectFramed = (when: string, want: [number, number]): void => {
    const row = rowDrawnAt(instance, place, mirrors);
    const frame = frameDrawnAt(instance, place, frames);
    expect(row, `${when}: the row`).not.toBeNull();
    expect(frame, `${when}: the frame`).not.toBeNull();
    for (let i = 0; i < 2; i++) {
      const [r, f] = [(row as number[])[i], (frame as number[])[i]];
      expect(Math.abs(r - want[i]), `${when}: the row at ${row}, want ${want}`).toBeLessThan(1e-5);
      expect(Math.abs(f - r), `${when}: the frame at ${frame}, the row ${row}`).toBeLessThan(1e-5);
    }
  };
  return { instance, place, gate, put, frames, expectFramed, start: [lng, lat] as const };
}

/**
 * Lets the chunks be built and draws frames until none of the group of the row is being built,
 * checking the row and its frame at a point in each frame before; then the set its byte names
 */
function untilLanded(
  scene: ReturnType<typeof crossedScene>,
  want: [number, number],
  landedSet: number,
): void {
  const { instance, place, gate, expectFramed } = scene;
  gate.open = true;
  let landed = false;
  for (let frame = 0; frame < 20 && !landed; frame++) {
    instance.map.render();
    landed = !rendererOf(instance)
      .state.cacheOfGroup(place.group)
      ?.chunks?.some((c) => c.job);
    if (!landed) expectFramed(`building, frame ${frame}`, want);
  }
  expect(landed).toBe(true);
  settle(instance);
  expect(setOf(instance, place)).toBe(landedSet);
}

describe('the GPU frame of a row written that a sketch of another set moves while its chunk is built again', () => {
  for (const [framed, how] of [
    ['selection', 'recut'],
    ['highlight', 'recut'],
    ['selection', 'repack'],
    ['highlight', 'repack'],
  ] as const) {
    it(`is drawn where the row is, frame by frame, as the second sketch moves (${framed}, ${how})`, () => {
      const scene = crossedScene(framed, how);
      const { instance, place, put, frames, expectFramed, start } = scene;
      const [lng, lat] = start;
      // Waiting for the new cut: the GPU draws the row from where it was before the write, moved
      // by set 1 with the move of the second sketch stacked over it, where it was drawn before the
      // write. Re-packed, the row is written into the batches drawn with the byte of set 2 at once
      // (6.6): drawn as written, moved by the second sketch, at the same place
      expect(setOf(instance, place)).toBe(how === 'recut' ? 1 : 2);
      expect(instanceOf(place, frames)?.kind).toBeLessThan(4);
      expectFramed('the frame it was written in', [lng + DX, lat + DY]);
      for (let frame = 0; frame < 3; frame++) {
        instance.map.render();
        expectFramed(`waiting, frame ${frame}`, [lng + DX, lat + DY]);
      }
      // The second drag goes on: the row and its frame move with it
      put(SECOND, MOVE_ON);
      for (let frame = 0; frame < 3; frame++) {
        instance.map.render();
        expectFramed(`dragged on, frame ${frame}`, [lng + DX, lat + DY_ON]);
      }
      // Built: the row is drawn as written, moved by set 2, and its frame with it
      untilLanded(scene, [lng + DX, lat + DY_ON], 2);
      expectFramed('landed', [lng + DX, lat + DY_ON]);
    });
  }

  it('is drawn with the motion the drawing keeps when the second sketch goes while it waits', () => {
    const scene = crossedScene('selection');
    const { instance, expectFramed, start } = scene;
    const [lng, lat] = start;
    expectFramed('waiting', [lng + DX, lat + DY]);
    instance.engine.sketches.remove(SECOND);
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      expectFramed(`the second sketch gone, frame ${frame}`, [lng + DX, lat]);
    }
    // Its new cut built: the row is drawn as written (the first sketch wrote it), with no set
    untilLanded(scene, [lng + DX, lat], 0);
    expectFramed('landed', [lng + DX, lat]);
  });
});
