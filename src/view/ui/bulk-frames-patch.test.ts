// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The instances of the frames of a selection of many features written again in place (6.6):
 *
 * - `patchFrameInstances` writes the instances of the rows told written as a build of the group
 *   would make them, from the second origin for a row on the other side of the antimeridian; it
 *   asks for the group made again whole (null) when a row would take an origin the group has not,
 *   when a row comes into the frames or leaves them, and when more than half of them were written
 * - `patchedFrames` writes each run of instances to its range of the buffer, and refuses (null)
 *   while a row of the group waits for its chunk, or the key changed
 * - `FrameKeys` logs the rows written of a group whose instances are made, up to the rows it logs
 *   (more change its key: the group is made again whole), and keeps nothing of a group never made
 *   or let go of
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type DrawnRows,
  drawnRowsOf,
  ROW_WRITE_GEOMETRY,
  type RowGroup,
  type RowGroupHandle,
} from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { DrawnRowGroup } from '../layer/table-group-cache.js';
import type { WaitingRows } from '../layer/table-written-rows.js';
import { BulkFramesRenderer, type GroupFrames, patchedFrames } from './bulk-frames.js';
import {
  type BulkFrameRows,
  buildFrameInstances,
  FLOATS_PER_ROW,
  type FramedGroup,
  patchFrameInstances,
} from './bulk-frames-instances.js';
import { FrameKeys } from './bulk-frames-motion.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

const point = (x: number, y: number) => ({
  type: 'Point',
  geometry: { type: 'Point', coordinates: [x, y] },
});
const line = (coordinates: number[][]) => ({
  type: 'LineString',
  geometry: { type: 'LineString', coordinates },
});

/** A layer of features in one row group, and how its frames read its rows */
function layerOf(features: unknown[]) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  const ids = (draw.features.createMany(features as never) ?? []).map((f: { id: string }) => f.id);
  settle(instance);
  const reader = (): DrawnRows => {
    const rows = drawnRowsOf(instance.engine.context.store.getTables());
    if (!rows) throw new Error('no rows');
    return rows;
  };
  const rows = (): BulkFrameRows => ({
    reader: reader(),
    revision: 'r',
    framedByFeature: () => false,
    pointExtent: () => [5, 5],
  });
  const placeOf = (id: string) => {
    const r = reader();
    const place = r.placeOf(r.refOfId(id) as number);
    if (!place) throw new Error(`${id} has no row`);
    return place;
  };
  const group = placeOf(ids[0]).group;
  const entryOf = (group: RowGroup): FramedGroup => ({
    group,
    layerId: placeOf(ids[0]).layerId,
    drawnAtOnce: () => false,
  });
  const build = () => buildFrameInstances(entryOf(placeOf(ids[0]).group), rows());
  /** Writes a feature again in place, and gives its row (its group the same) */
  const write = (id: string, geometry: unknown): number => {
    draw.features.update(id, { geometry } as never);
    settle(instance);
    const place = placeOf(id);
    expect(place.group, 'written in place').toBe(group);
    return place.row;
  };
  return { instance, ids, group, entry: entryOf(group), rows, build, write, placeOf };
}

/** The instance of a row in the data of a group */
function instanceOf(data: Float32Array, count: number, row: number): Float32Array | null {
  for (let at = 0; at < count; at++) {
    if (data[at * FLOATS_PER_ROW + 4] === row) {
      return data.subarray(at * FLOATS_PER_ROW, (at + 1) * FLOATS_PER_ROW);
    }
  }
  return null;
}

describe('the instances of the rows told written, written again in place', () => {
  it('writes each as a build makes it, from the second origin across the antimeridian', () => {
    const features = [];
    for (let i = 0; i < 6; i++) features.push(point(179.9 + i * 0.01, i * 0.01));
    for (let i = 0; i < 6; i++) features.push(point(-179.9 - i * 0.01, i * 0.01));
    const { ids, entry, rows, build, write } = layerOf(features);
    const made = build();
    expect(made.second, 'two origins').not.toEqual(made.origin);
    const east = write(ids[1], { type: 'Point', coordinates: [179.95, 0.5] });
    const west = write(ids[8], { type: 'Point', coordinates: [-179.7, 0.4] });
    const patched = patchFrameInstances(made, entry, rows(), [east, west]);
    expect(patched, 'written in place').not.toBeNull();
    const fresh = build();
    for (const row of [east, west]) {
      expect(instanceOf(made.data, made.count, row)).toEqual(
        instanceOf(fresh.data, fresh.count, row),
      );
    }
    // The row of the west is from the second origin (bit 1 of its kind)
    const kind = instanceOf(made.data, made.count, west)?.[7] ?? 0;
    expect(Math.floor(kind / 2) % 2, 'from the second origin').toBe(1);
  });

  it('asks for the group made again for a row taking an origin the group has not', () => {
    const features = [];
    for (let i = 0; i < 6; i++) features.push(point(-10 + i * 0.01, 0));
    const { ids, entry, rows, build, write } = layerOf(features);
    const made = build();
    expect(made.second).toEqual(made.origin);
    const row = write(ids[2], { type: 'Point', coordinates: [175, 0] });
    expect(patchFrameInstances(made, entry, rows(), [row])).toBeNull();
  });

  it('asks for the group made again for a row that comes into the frames or leaves them', () => {
    const zero = [
      [0, 0],
      [0, 0],
    ];
    const features = [
      line(zero),
      line([
        [1, 1],
        [2, 2],
      ]),
    ];
    for (let i = 0; i < 6; i++)
      features.push(
        line([
          [i, 0],
          [i + 0.5, 0.5],
        ]),
      );
    const { ids, entry, rows, build, write } = layerOf(features);
    const made = build();
    expect(made.count, 'the line of zeros has no frame').toBe(features.length - 1);
    const comes = write(ids[0], {
      type: 'LineString',
      coordinates: [
        [3, 3],
        [4, 4],
      ],
    });
    expect(patchFrameInstances(made, entry, rows(), [comes])).toBeNull();
    const again = build();
    const leaves = write(ids[1], { type: 'LineString', coordinates: zero });
    expect(patchFrameInstances(again, entry, rows(), [leaves])).toBeNull();
  });

  it('asks for the group made again when more than half of its instances were written', () => {
    const features = [];
    for (let i = 0; i < 6; i++) features.push(point(i * 0.1, 0));
    const { ids, entry, rows, build, write } = layerOf(features);
    const made = build();
    const written = ids
      .slice(0, 4)
      .map((id, i) => write(id, { type: 'Point', coordinates: [i * 0.1, 0.2] }));
    expect(patchFrameInstances(made, entry, rows(), written)).toBeNull();
    expect(patchFrameInstances(made, entry, rows(), written.slice(0, 3))).not.toBeNull();
  });
});

describe('the instances written to the buffer of a group', () => {
  /** A context that keeps the ranges written */
  function context() {
    const writes: Array<[number, number]> = [];
    const gl = {
      ARRAY_BUFFER: 1,
      bindBuffer: () => {},
      bufferSubData: (_target: number, offset: number, data: Float32Array) => {
        writes.push([offset, data.length]);
      },
    } as unknown as WebGL2RenderingContext;
    return { gl, writes };
  }

  function scene() {
    const features = [];
    for (let i = 0; i < 10; i++) features.push(point(i * 0.1, 0));
    const s = layerOf(features);
    const made = s.build();
    const known: GroupFrames = {
      revision: 'k',
      styleWrites: null,
      valueWrites: null,
      waiting: undefined,
      waits: 0,
      data: made.data,
      buffer: {} as WebGLBuffer,
      vao: {} as WebGLVertexArrayObject,
      origin: made.origin,
      second: made.second,
      count: made.count,
      longest: made.longest,
    };
    const written = [0, 1, 4].map((k) =>
      s.write(s.ids[k], { type: 'Point', coordinates: [k * 0.1, 0.3] }),
    );
    const entry = (waiting?: WaitingRows) =>
      ({ group: s.group, waiting, drawnAtOnce: () => false }) as unknown as DrawnRowGroup;
    return { ...s, known, written, entry };
  }

  const KEY = { key: 'k', styles: 0, values: 0 };
  const STRIDE = FLOATS_PER_ROW * 4;

  it('writes each run of instances that follow each other to its range', () => {
    const { known, written, entry, rows } = scene();
    const { gl, writes } = context();
    expect(patchedFrames(gl, known, KEY, entry(), rows(), written)).not.toBeNull();
    const rowsAt = (row: number) => {
      for (let at = 0; at < known.count; at++) {
        if (known.data[at * FLOATS_PER_ROW + 4] === row) return at;
      }
      return -1;
    };
    const [a, b, c] = written.map(rowsAt);
    expect(b).toBe(a + 1);
    expect(writes).toEqual([
      [a * STRIDE, 2 * FLOATS_PER_ROW],
      [c * STRIDE, FLOATS_PER_ROW],
    ]);
  });

  it('refuses while a row of the group waits for its chunk, or the key changed', () => {
    const { known, written, entry, rows } = scene();
    const { gl, writes } = context();
    const waiting = Object.assign(new Map<number, number>(), {
      changes: 1,
      crossed: new Set<number>(),
    }) as unknown as WaitingRows;
    expect(
      patchedFrames(gl, known, KEY, entry(waiting), rows(), written),
      'the entry waits',
    ).toBeNull();
    expect(
      patchedFrames(gl, { ...known, waiting }, KEY, entry(), rows(), written),
      'the instances were made while a row waited',
    ).toBeNull();
    expect(
      patchedFrames(gl, known, { ...KEY, key: 'other' }, entry(), rows(), written),
      'another key',
    ).toBeNull();
    expect(writes).toEqual([]);
  });
});

describe('the rows written a group logs', () => {
  /** Rows as placed that tell their writes */
  function placed() {
    const listeners: Array<(layerId: string, writes: unknown[]) => void> = [];
    const reader = {
      motionOf: () => 0,
      onRowsWritten: (listener: (typeof listeners)[number]) => {
        listeners.push(listener);
        return () => {};
      },
      onDeltaChanged: () => () => {},
      placeOf: () => null,
    } as unknown as DrawnRows;
    const tell = (group: RowGroupHandle, rows: number[]) => {
      for (const listener of listeners) {
        listener(
          'l',
          rows.map((row) => ({ group, row, what: ROW_WRITE_GEOMETRY })),
        );
      }
    };
    return { rows: { reader, revision: 'r', classification: 'c' }, tell };
  }

  const entryOf = (handle: number) =>
    ({ group: { handle } as unknown as RowGroup, generation: 1 }) as Pick<
      DrawnRowGroup,
      'group' | 'generation'
    >;

  it('logs the rows of a group made up to the rows it logs, and changes its key past them', () => {
    const keys = new FrameKeys(4);
    const { rows, tell } = placed();
    const entry = entryOf(1);
    const key = keys.of(rows, entry).key;
    keys.made(1 as RowGroupHandle);
    tell(1 as RowGroupHandle, [3, 5, 7]);
    expect(keys.of(rows, entry).key).toBe(key);
    expect(keys.take(1 as RowGroupHandle)).toEqual([3, 5, 7]);
    tell(1 as RowGroupHandle, [1, 2, 3, 4, 5]);
    expect(keys.take(1 as RowGroupHandle), 'more than it logs').toEqual([]);
    expect(keys.of(rows, entry).key, 'made again whole').not.toBe(key);
  });

  it('keeps nothing of a group never made, or let go of', () => {
    const keys = new FrameKeys();
    const { rows, tell } = placed();
    keys.of(rows, entryOf(1));
    keys.made(1 as RowGroupHandle);
    for (let handle = 2; handle < 50; handle++) tell(handle as RowGroupHandle, [0, 1]);
    expect(keys.groupsKept, 'groups never made').toBe(0);
    tell(1 as RowGroupHandle, [0]);
    expect(keys.groupsKept).toBe(1);
    keys.forget(1 as RowGroupHandle);
    expect(keys.groupsKept, 'a group let go of').toBe(0);
    tell(1 as RowGroupHandle, [0]);
    expect(keys.take(1 as RowGroupHandle)).toEqual([]);
  });

  it('still counts the writes of a group of a next version that kept the handle of the group it replaced', () => {
    const renderer = new BulkFramesRenderer({} as WebGL2RenderingContext);
    const keys = new FrameKeys();
    const inside = renderer as unknown as {
      keys: FrameKeys;
      frames: Map<RowGroup, unknown>;
      drawn: Set<RowGroup>;
    };
    inside.keys = keys;
    const { rows, tell } = placed();
    const replaced = entryOf(1).group;
    const next = entryOf(1).group;
    const gone = entryOf(2).group;
    keys.of(rows, entryOf(1));
    for (const group of [replaced, next, gone]) {
      keys.made(group.handle);
      inside.frames.set(group, { buffer: null, vao: null, count: 0 });
    }
    inside.drawn.add(next);
    renderer.endFrame();
    expect([...inside.frames.keys()]).toEqual([next]);
    tell(1 as RowGroupHandle, [4]);
    tell(2 as RowGroupHandle, [4]);
    expect(keys.take(1 as RowGroupHandle), 'the handle a group framed holds').toEqual([4]);
    expect(keys.take(2 as RowGroupHandle), 'the handle no group framed holds').toEqual([]);
  });

  it('lets go of the groups of a layer no longer framed: its writes are not kept', async () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw } = instance;
    const first = (draw.features.createMany(gridPoints(2_000)) ?? []).map((f) => f.id);
    const [a] = draw.layers.list();
    const b = draw.layers.create({ name: 'b' });
    if (!b) throw new Error('no second layer');
    draw.features.createMany(
      gridPoints(2_000).map((input) => ({ ...input, layerId: b.id })) as never,
    );
    const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    draw.selection.set('layer', [a.id]);
    settle(instance);
    const renderer = frames.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
    if (!renderer) throw new Error('the frames of the selection are not drawn');
    frames.mockRestore();
    const keys = (renderer as unknown as { keys: FrameKeys }).keys;
    draw.selection.set('layer', [b.id]);
    settle(instance);
    for (let k = 0; k < 5; k++) {
      draw.features.update(first[k], { geometry: { type: 'Point', coordinates: [k, 3] } });
    }
    settle(instance);
    expect(keys.groupsKept, 'groups of the layer no longer framed').toBe(0);
  });
});
