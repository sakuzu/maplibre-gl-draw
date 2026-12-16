// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of a set of motion written in place during the write after a release, frame by frame
 * (`table-written-rows.ts`): a row written while its group draws the cut before (its new cut being
 * built) keeps its set while that cut is drawn, and takes its new shape and its byte without the
 * set in the frame the new cut is drawn; a row written while its chunk is re-packed is written into
 * the batches drawn with its byte, and again into the batches built (6.6, user decision 14); a row
 * whose shape no longer fits its place goes to the delta, and in no frame is a copy of it drawn
 * where it started, nor moved twice.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import {
  ROW_STATE_HIDDEN,
  ROW_STATE_MOTION_MASK,
  ROW_STATE_MOTION_SHIFT,
} from '../renderers/row-state.js';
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
}

function rendererOf(instance: Instance): Renderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer as unknown as Renderer;
}

/** A copy of a row as the GPU draws it: its set, its first position, and whether it is hidden */
interface Drawn {
  set: number;
  coords: number[];
  hidden: boolean;
  /** Whether the texture of the state holds the bytes */
  uploaded: boolean;
}

/** The copy of a row at a place, as drawn (null where no chunk built draws it) */
function drawnAt(
  instance: Instance,
  place: { group: RowGroup; row: number },
  mirrors: WeakMap<RowsChunk, Float32Array>,
): Drawn | null {
  const cache = rendererOf(instance).state.cacheOfGroup(place.group);
  // The chunks drawn: those of the cut before while the group draws it
  const chunk = (cache?.retiring ?? cache?.chunks)?.find(
    (each) => place.row >= each.range.from && place.row < each.range.to,
  );
  const gpu = chunk?.batches;
  const mirror = gpu ? mirrors.get(gpu) : undefined;
  if (!cache || !chunk || !gpu || !mirror) return null;
  const first = gpu.data.coordFirst[place.row - (chunk as Chunk).range.from];
  const byte = cache.bytes[place.row];
  return {
    set: (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT,
    // Offsets from the origin of the chunk: where it is drawn, the origin added
    coords: [
      Math.fround(gpu.data.origin[0] + mirror[first * 2]),
      Math.fround(gpu.data.origin[1] + mirror[first * 2 + 1]),
    ],
    hidden: (byte & ROW_STATE_HIDDEN) !== 0,
    uploaded: !cache.dirty,
  };
}

/** The place of the row of a feature now */
function placeOf(instance: Instance, id: string) {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error('the feature has no row');
  return { group: place.group, row: place.row };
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

/** A layer of points moved by a sketch of the select mode (it holds set 1), marked as written */
function movedScene(extra: unknown[] = []) {
  const mirrors = watchCoords();
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const made = draw.features.createMany([
    ...gridPoints(64),
    ...extra,
  ] as never) as unknown as Array<{
    id: string;
  }>;
  const ids = made.map((feature) => feature.id);
  settle(instance);
  engine.sketches.put({
    id: SKETCH,
    edit: {
      kind: 'transform',
      target: { layerIds: [draw.layers.list()[0].id] },
      operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
    },
  });
  settle(instance);
  engine.sketches.markBeingWritten(SKETCH);
  return { instance, ids, mirrors };
}

/** Moves the row of a feature where the sketch draws it (a part of the write) */
function writeMoved(instance: Instance, id: string): void {
  const feature = instance.draw.features.get(id) as unknown as {
    geometry: { coordinates: [number, number] };
  };
  const [lng, lat] = feature.geometry.coordinates;
  instance.draw.features.update(id, {
    geometry: { type: 'Point', coordinates: [lng + 0.1, lat] },
  } as never);
}

describe('a row of a set written while its chunk is being built again', () => {
  it('keeps its set until the new cut of its group is drawn, and then lands with its byte', () => {
    const { instance, ids, mirrors } = movedScene();
    const id = ids[9];
    const place = placeOf(instance, id);
    const start = drawnAt(instance, place, mirrors);
    expect(start?.set).toBe(1);
    // The group is cut again: it draws the chunks of the cut before until the new ones are built
    const gate = gateBuilds(instance);
    gate.open = false;
    const renderer = rendererOf(instance);
    for (const layer of renderer.layers.values()) layer.generation++;
    instance.map.render();
    expect(renderer.state.cacheOfGroup(place.group)?.retiring, 'the cut before').not.toBeNull();
    // A part of the write writes the row where the sketch draws it
    const [x, y] = start?.coords ?? [0, 0];
    writeMoved(instance, id);
    const held: Drawn[] = [];
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      held.push(drawnAt(instance, place, mirrors) as Drawn);
    }
    // Drawn from the cut before: moved by its set from where it started
    for (const each of held) {
      expect(each.set).toBe(1);
      expect(each.coords).toEqual([x, y]);
      expect(each.uploaded).toBe(true);
    }
    gate.open = true;
    instance.map.render();
    expect(renderer.state.cacheOfGroup(place.group)?.retiring, 'the new cut drawn').toBeNull();
    const landed = drawnAt(instance, place, mirrors) as Drawn;
    // The frame that draws the new cut: the new shape and the byte without the set
    expect(landed.set).toBe(0);
    expect(landed.coords).not.toEqual([x, y]);
    expect(landed.uploaded).toBe(true);
    settle(instance);
    expect(drawnAt(instance, place, mirrors)).toEqual(landed);
  });

  it('writes its byte with its shape at once while its chunk is re-packed, and is drawn there once the build lands', () => {
    const { instance, ids, mirrors } = movedScene();
    const id = ids[9];
    const place = placeOf(instance, id);
    const start = drawnAt(instance, place, mirrors) as Drawn;
    expect(start.set).toBe(1);
    // The chunk of the row is re-packed: it draws its batches until the build lands
    const gate = gateBuilds(instance);
    gate.open = false;
    const renderer = rendererOf(instance);
    const chunk = renderer.state
      .cacheOfGroup(place.group)
      ?.chunks?.find((each) => place.row >= each.range.from && place.row < each.range.to);
    if (!chunk) throw new Error('the row has no chunk');
    const kept = chunk.batches;
    renderer.invalidate(chunk, true);
    instance.map.render();
    expect(chunk.job).not.toBeNull();
    writeMoved(instance, id);
    const written: Drawn[] = [];
    for (let frame = 0; frame < 3; frame++) {
      instance.map.render();
      expect(chunk.batches, 'the batches kept').toBe(kept);
      written.push(drawnAt(instance, place, mirrors) as Drawn);
    }
    // Written into the batches drawn, with its byte without the set (6.6)
    for (const each of written) {
      expect(each.set).toBe(0);
      expect(each.coords).not.toEqual(start.coords);
      expect(each.uploaded).toBe(true);
    }
    expect(written[1]).toEqual(written[0]);
    gate.open = true;
    instance.map.render();
    expect(chunk.job, 'built').toBeNull();
    expect(chunk.batches, 'the batches built').not.toBe(kept);
    expect(drawnAt(instance, place, mirrors)).toEqual(written[0]);
    settle(instance);
    expect(drawnAt(instance, place, mirrors)).toEqual(written[0]);
  });

  it('writes its byte at once when its chunk is not being built again', () => {
    const { instance, ids, mirrors } = movedScene();
    const id = ids[9];
    const place = placeOf(instance, id);
    const start = drawnAt(instance, place, mirrors) as Drawn;
    const feature = instance.draw.features.get(id) as unknown as {
      geometry: { coordinates: [number, number] };
    };
    const [lng, lat] = feature.geometry.coordinates;
    instance.draw.features.update(id, {
      geometry: { type: 'Point', coordinates: [lng + 0.1, lat] },
    } as never);
    instance.map.render();
    const landed = drawnAt(instance, place, mirrors) as Drawn;
    expect(landed.set).toBe(0);
    expect(landed.coords).not.toEqual(start.coords);
    expect(landed.uploaded).toBe(true);
  });
});

describe('a row of a set written that goes to the delta', () => {
  it('is drawn in no frame where it started, nor moved twice', () => {
    const line = {
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0.5, 0.5],
          [0.6, 0.5],
        ],
      },
    };
    const { instance, ids, mirrors } = movedScene([line]);
    const id = ids[ids.length - 1];
    const before = placeOf(instance, id);
    const start = drawnAt(instance, before, mirrors) as Drawn;
    expect(start.set).toBe(1);
    // Written where the sketch draws it, with more positions than its place holds
    const coordinates = Array.from({ length: 40 }, (_, i) => [
      0.6 + i * 0.0025,
      0.5 + (i % 2) * 0.01,
    ]);
    instance.draw.features.update(id, {
      geometry: { type: 'LineString', coordinates },
    } as never);
    const frames: Array<Array<Drawn | null>> = [];
    for (let frame = 0; frame < 30; frame++) {
      instance.map.render();
      frames.push([
        drawnAt(instance, before, mirrors),
        drawnAt(instance, placeOf(instance, id), mirrors),
      ]);
      if (!instance.draw.hasPendingWork()) break;
    }
    const after = placeOf(instance, id);
    expect(after.group).not.toBe(before.group);
    const written = drawnAt(instance, after, mirrors) as Drawn;
    expect(written.set).toBe(0);
    expect(written.coords).not.toEqual(start.coords);
    for (const [k, copies] of frames.entries()) {
      const shown = copies.filter((copy): copy is Drawn => copy !== null && !copy.hidden);
      expect(shown.length, `a copy drawn in frame ${k}`).toBeGreaterThan(0);
      for (const copy of shown) {
        const moved = copy.set === 1 && copy.coords[0] === start.coords[0];
        const landed = copy.set === 0 && copy.coords[0] === written.coords[0];
        expect(moved || landed, `frame ${k}: ${JSON.stringify(copy)}`).toBe(true);
      }
    }
  });
});
