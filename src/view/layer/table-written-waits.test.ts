// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A row of a set of motion written in place while its group draws the cut before (its new cut being
 * built) waits for the new cut, its set kept (`table-written-rows.ts`), whatever else writes the
 * bytes meanwhile, frame by frame:
 *
 * - The sketch goes (the last part of the write arrived): the row keeps its set, the drawing keeps
 *   the motion of the set, and a sketch added does not take the set until the row lands
 * - The bytes of the group are made again (another row hidden, a row gone to the delta): the row
 *   keeps its set
 *
 * A row written while its chunk is re-packed does not wait (6.6, user decision 14): it is written
 * into the batches drawn with its byte. When the camera leaves the chunk and comes back while it is
 * re-packed, the row stays drawn where it was written.
 *
 * In every frame the row is drawn at the place written: from where it started moved by the motion
 * of its set, or where it was written without a set; or not drawn while its chunk has no batches.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';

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

interface Chunk {
  range: { from: number; to: number };
  batches: RowsChunk | null;
  job: unknown;
  stale: boolean;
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

/** The bounds of a map, as maplibre gives them */
function boundsOf(west: number, south: number, east: number, north: number) {
  return {
    getWest: () => west,
    getEast: () => east,
    getSouth: () => south,
    getNorth: () => north,
    getSouthWest: () => ({ lng: west, lat: south }),
    getNorthEast: () => ({ lng: east, lat: north }),
  };
}

/** Shows a box of the map from now on */
function view(instance: Instance, box: [number, number, number, number]): void {
  Object.assign(instance.map.map as object, { getBounds: () => boundsOf(...box) });
}

const SKETCH = `${DRAW_PROPERTY_PREFIX}move`;
const DX = 0.1;
const MOVE: TransformOperation = { kind: 'translate', from: [0, 0], to: [DX, 0] };

/** How the GPU draws the row of a place */
type Drawn =
  /** From where it started, moved by the move of its set */
  | 'moved'
  /** Where it was written, without a set */
  | 'written'
  /** Not drawn: its chunk has no batches */
  | 'none'
  | string;

/** Where the row of a place is drawn now, against where it started and where it was written */
function drawnAt(
  instance: Instance,
  place: { group: RowGroup; row: number },
  mirrors: WeakMap<RowsChunk, Float32Array>,
  start: readonly number[],
  written: readonly number[],
): Drawn {
  const renderer = rendererOf(instance);
  const cache = renderer.state.cacheOfGroup(place.group);
  const chunk = cache ? chunkOf(instance, place) : undefined;
  const gpu = chunk?.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!cache || !chunk || !gpu || !mirror) return 'none';
  const first = gpu.data.coordFirst[place.row - chunk.range.from];
  const at = [
    Math.fround(gpu.data.origin[0] + mirror[first * 2]),
    Math.fround(gpu.data.origin[1] + mirror[first * 2 + 1]),
  ];
  const set = (cache.bytes[place.row] & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
  const near = (a: readonly number[], b: readonly number[]) =>
    Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
  const what = JSON.stringify({ set, at, uploaded: !cache.dirty });
  if (cache.dirty) return `not uploaded ${what}`;
  if (set === 0) return near(at, written) ? 'written' : `unmoved ${what}`;
  const { drawMotion, operations } = renderer.motion;
  const operation = operations[set];
  const read = (drawMotion.sets & (1 << set)) !== 0;
  const moves =
    read &&
    operation?.kind === 'translate' &&
    operation.to[0] - operation.from[0] === DX &&
    operation.to[1] === operation.from[1];
  return moves && near(at, start)
    ? 'moved'
    : `set ${what} read ${read} ${JSON.stringify(operation)}`;
}

/**
 * A layer of points moved by a sketch of the select mode (it holds set 1), marked as written, and
 * a row of it written while its group is cut again (`recut`: the group draws its cut before until
 * the new one is built) or its chunk re-packed (`repack`), the builds stopped
 */
function waitingScene(how: 'recut' | 'repack' = 'recut') {
  const mirrors = watchCoords();
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const made = draw.features.createMany(gridPoints(64) as never) as unknown as Array<{
    id: string;
  }>;
  const ids = made.map((feature) => feature.id);
  settle(instance);
  engine.sketches.put({
    id: SKETCH,
    edit: { kind: 'transform', target: { layerIds: [draw.layers.list()[0].id] }, operation: MOVE },
  });
  settle(instance);
  engine.sketches.markBeingWritten(SKETCH);
  const id = ids[9];
  const place = placeOf(instance, id);
  const feature = draw.features.get(id) as unknown as {
    geometry: { coordinates: [number, number] };
  };
  const [lng, lat] = feature.geometry.coordinates;
  const start = [Math.fround(lng), Math.fround(lat)];
  const written = [Math.fround(lng + DX), Math.fround(lat)];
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
  const at = () => drawnAt(instance, place, mirrors, start, written);
  instance.map.render();
  // Re-packed, the row is written into the batches drawn with its byte (6.6)
  expect(at()).toBe(how === 'recut' ? 'moved' : 'written');
  return { instance, ids, place, gate, at, chunk };
}

describe('a row of a set written that waits for its chunk', () => {
  it('keeps its set and its motion when the sketch goes, and the set is not taken until it lands', () => {
    const { instance, gate, at } = waitingScene();
    const { engine } = instance;
    // The last part arrived: the sketch goes, its set given back
    engine.sketches.remove(SKETCH);
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      expect(at(), `frame ${frame} after the sketch went`).toBe('moved');
    }
    // A drag started now takes the other set of the select mode
    const next = `${DRAW_PROPERTY_PREFIX}next`;
    engine.sketches.put({
      id: next,
      edit: { kind: 'transform', target: ['none'], operation: MOVE },
    });
    expect(engine.sketches.motionSets.holderOf(1)).toBeNull();
    expect(engine.sketches.motionSets.holderOf(2)).toBe(next);
    instance.map.render();
    expect(at()).toBe('moved');
    engine.sketches.remove(next);
    gate.open = true;
    instance.map.render();
    expect(at(), 'the frame the chunk built is drawn').toBe('written');
    settle(instance);
    expect(at()).toBe('written');
    // Landed: the set is given again
    const again = `${DRAW_PROPERTY_PREFIX}again`;
    engine.sketches.put({
      id: again,
      edit: { kind: 'transform', target: ['none'], operation: MOVE },
    });
    expect(engine.sketches.motionSets.holderOf(1)).toBe(again);
  });

  it('keeps its set when the bytes of its group are made again for a row hidden', () => {
    const { instance, ids, gate, at } = waitingScene();
    instance.draw.features.update(ids[40], { visible: false } as never);
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      expect(at(), `frame ${frame} after a row was hidden`).toBe('moved');
    }
    gate.open = true;
    instance.map.render();
    expect(at()).toBe('written');
  });

  it('keeps its set when the bytes of its group are made again for a row gone to the delta', () => {
    const { instance, ids, place, gate, at } = waitingScene();
    const other = placeOf(instance, ids[50]);
    expect(other.group).toBe(place.group);
    const stateVersion = place.group.stateVersion;
    // A row that does not fit its place is put into the delta (as the writes in place do)
    const base = drawnRowsOf(instance.engine.context.store.getTables());
    base?.toDelta([base.refOf(other.group, other.row)]);
    expect(place.group.stateVersion).not.toBe(stateVersion);
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      expect(at(), `frame ${frame} after a row went to the delta`).toBe('moved');
    }
    expect(placeOf(instance, ids[50]).group).not.toBe(place.group);
    gate.open = true;
    instance.map.render();
    expect(at()).toBe('written');
  });

  it('is drawn where it was written when the camera leaves its chunk being re-packed and comes back', () => {
    const { instance, gate, at, chunk } = waitingScene('repack');
    const { engine } = instance;
    view(instance, [100, 0, 101, 1]);
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      expect(at(), `frame ${frame} out of the view`).toBe('written');
    }
    // No row waits: the set is free once the sketch goes
    expect(chunk.job, 'still being re-packed').not.toBeNull();
    engine.sketches.remove(SKETCH);
    const next = `${DRAW_PROPERTY_PREFIX}next`;
    engine.sketches.put({
      id: next,
      edit: { kind: 'transform', target: ['none'], operation: MOVE },
    });
    expect(engine.sketches.motionSets.holderOf(1)).toBe(next);
    engine.sketches.remove(next);
    // Back in the view, the builds stopped: drawn from the batches kept, where it was written
    view(instance, [-1, -1, 1, 1]);
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      expect(at(), `frame ${frame} back in the view`).toBe('written');
    }
    gate.open = true;
    instance.map.render();
    expect(chunk.job, 'built').toBeNull();
    expect(at(), 'the frame the chunk built is drawn').toBe('written');
  });

  it('is drawn at the place written in the frame the camera comes back, the chunk built in it', () => {
    const { instance, gate, at } = waitingScene('repack');
    view(instance, [100, 0, 101, 1]);
    instance.map.render();
    instance.map.render();
    gate.open = true;
    view(instance, [-1, -1, 1, 1]);
    instance.map.render();
    expect(at()).toBe('written');
  });
});
