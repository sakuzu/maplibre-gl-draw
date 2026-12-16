// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of a selection of many features and its whole box while sketches move its rows
 *
 * The instances of the frames are made from the rows as placed: a row of a set of motion where the
 * document holds it (the program of the frames moves it by the set written into its state), a row
 * moved by a sketch without a set where it is drawn, made again when that sketch moves it. The
 * whole box is the box of the corners of the box of the rows of each set moved by its operation,
 * with the rows that do not move (the locked features) where they are.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SketchEdit, TransformOperation } from '../../index.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import type { DrawnRowGroup } from '../layer/table-retained.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import type { RowsChunkData } from '../renderers/rows/rows-format.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { movedPositions } from '../sketch/drawn-inverse.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';
import { type BulkFrameRows, BulkFramesRenderer, buildFrameInstances } from './bulk-frames.js';
import { movedCorners } from './bulk-frames-motion.js';

/** The floats of an instance: its box, its row, the half extent of its marker, its kind */
const FLOATS = 8;

/** The features of the scenes: more than are framed one by one */
const COUNT = 1_100;

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

function instanceOf(): Instance {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle({ map, draw }: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

/** A move of features to the east (a target of IDs, or of the layers given) */
function moveOf(target: string[] | { layerIds: string[] }, x: number): SketchEdit {
  return { kind: 'transform', target, operation: { kind: 'translate', from: [0, 0], to: [x, 0] } };
}

/** Watches the draws of the frames of the rows */
function watchFrames() {
  const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  return {
    /** The renderer of the frames of the last draw */
    renderer(): BulkFramesRenderer {
      const renderer = draws.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
      if (!renderer) throw new Error('no frame of the rows was drawn');
      return renderer;
    },
    /** What the frames of the rows were drawn from in the last draw */
    rows(): BulkFrameRows {
      const call = draws.mock.calls.at(-1);
      if (!call) throw new Error('no frame of the rows was drawn');
      return call[1] as BulkFrameRows;
    },
  };
}

/** The point the instance of the row of each feature frames, by the ID of its feature */
function framedPoints(instance: Instance, rows: BulkFrameRows): Map<string, [number, number]> {
  const groups: DrawnRowGroup[] = [];
  instance.engine.customLayer.getTableRenderer()?.forEachDrawnGroup((entry) => {
    groups.push(entry);
  });
  const out = new Map<string, [number, number]>();
  for (const entry of groups) {
    const built = buildFrameInstances(entry.group, rows, (row) => entry.drawnAtOnce(row));
    for (let i = 0; i < built.count; i++) {
      const values = built.data.subarray(i * FLOATS, (i + 1) * FLOATS);
      const ref = rows.reader.refOf(entry.group, values[4]);
      if (rows.reader.placeOf(ref)?.group !== entry.group) continue;
      const from = values[7] >= 2 ? built.second : built.origin;
      out.set(rows.reader.idOf(ref) as string, [values[0] + from[0], values[1] + from[1]]);
    }
  }
  return out;
}

/** Where a feature is drawn */
function renderedAt(instance: Instance, id: string): [number, number] {
  const geometry = instance.draw.rendered.get(id)?.geometry as unknown as {
    coordinates: [number, number];
  };
  return geometry.coordinates;
}

/** Where the document holds a feature */
function heldAt(instance: Instance, id: string): [number, number] {
  const feature = instance.draw.features.get(id);
  if (!feature) throw new Error(`no feature ${id}`);
  return (feature.geometry as GeoJSON.Point).coordinates as [number, number];
}

/** The set of motion the drawing of the rows wrote into the state of the row of a feature */
function writtenSet(instance: Instance, id: string): number {
  const renderer = instance.engine.customLayer.getTableRenderer();
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  if (!renderer || !base) throw new Error('the instance draws no rows');
  const place = base.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error('the feature has no row');
  const state = (
    renderer as unknown as {
      state: { cacheOfGroup(group: RowGroup): { bytes: Uint16Array } | undefined };
    }
  ).state;
  const byte = state.cacheOfGroup(place.group)?.bytes[place.row] ?? 0;
  return (byte & ROW_STATE_MOTION_MASK) >> ROW_STATE_MOTION_SHIFT;
}

function expectAt(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined();
  // The instance holds Float32 offsets from its origin
  for (let i = 0; i < 2; i++) expect(actual?.[i]).toBeCloseTo(expected[i], 5);
}

/** A layer of points, all of it selected and drawn with the frames of the rows */
function selectedLayer() {
  const instance = instanceOf();
  const { draw } = instance;
  const ids = idsOf(draw.features.createMany(gridPoints(COUNT) as never));
  const layerIds = [draw.layers.list()[0].id];
  settle(instance);
  const frames = watchFrames();
  draw.selection.set('layer', layerIds);
  settle(instance);
  return { instance, ids, layerIds, frames };
}

/**
 * The instances a renderer of the frames made or wrote again in place (the rows a sketch without a
 * set moves are written again in place in the buffers of their groups)
 */
function instancesWritten(renderer: BulkFramesRenderer): number {
  return renderer.instancesBuilt + renderer.instancesPatched;
}

describe('the frames of a selection of many features moved by a sketch without a set', () => {
  it('are made again where the sketch draws the rows, at each move of the sketch', () => {
    const { instance, ids, frames } = selectedLayer();
    const sketches = instance.engine.sketches;
    const moved = ids.slice(0, 10);
    const before = instancesWritten(frames.renderer());
    // An extension that names fewer features than are kept takes no set
    sketches.put({ id: 'few', edit: moveOf(moved, 0.3) });
    settle(instance);
    expect(sketches.motionSets.holderOf(3)).toBeNull();
    const built = instancesWritten(frames.renderer());
    expect(built).toBeGreaterThan(before);
    let framed = framedPoints(instance, frames.rows());
    for (const id of moved) {
      expect(renderedAt(instance, id)[0]).toBeCloseTo(heldAt(instance, id)[0] + 0.3, 6);
      expectAt(framed.get(id), renderedAt(instance, id));
    }
    expectAt(framed.get(ids[20]), heldAt(instance, ids[20]));

    sketches.put({ id: 'few', edit: moveOf(moved, 0.5) });
    settle(instance);
    expect(instancesWritten(frames.renderer())).toBeGreaterThan(built);
    framed = framedPoints(instance, frames.rows());
    for (const id of moved) {
      expect(renderedAt(instance, id)[0]).toBeCloseTo(heldAt(instance, id)[0] + 0.5, 6);
      expectAt(framed.get(id), renderedAt(instance, id));
    }
  });

  it('are not made again at a move of a sketch that holds a set', () => {
    const { instance, ids, layerIds, frames } = selectedLayer();
    const sketches = instance.engine.sketches;
    sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.3) });
    settle(instance);
    expect(sketches.motionSets.holderOf(3)).toBe('many');
    const built = instancesWritten(frames.renderer());
    sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.5) });
    settle(instance);
    expect(instancesWritten(frames.renderer())).toBe(built);
    // Made where the document holds the rows: the program of the frames moves them by the set
    const framed = framedPoints(instance, frames.rows());
    for (const id of [ids[0], ids[500], ids[COUNT - 1]]) {
      expect(writtenSet(instance, id)).toBe(3);
      expectAt(framed.get(id), heldAt(instance, id));
    }
  });
});

describe('the frames of a selection of many features after the sets of their rows are written again', () => {
  it('frame a row covered by a later sketch without a set where that sketch draws it', () => {
    const { instance, ids, layerIds, frames } = selectedLayer();
    const sketches = instance.engine.sketches;
    sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.3) });
    settle(instance);
    const covered = ids.slice(0, 5);
    const built = instancesWritten(frames.renderer());
    sketches.put({ id: 'few', edit: moveOf(covered, 0.5) });
    settle(instance);
    expect(instancesWritten(frames.renderer())).toBeGreaterThan(built);
    let framed = framedPoints(instance, frames.rows());
    for (const id of covered) {
      expect(writtenSet(instance, id)).toBe(0);
      expectAt(framed.get(id), renderedAt(instance, id));
    }
    expect(writtenSet(instance, ids[10])).toBe(3);
    expectAt(framed.get(ids[10]), heldAt(instance, ids[10]));

    // The later sketch removed: the rows are in the set of the first again
    sketches.remove('few');
    settle(instance);
    framed = framedPoints(instance, frames.rows());
    for (const id of covered) {
      expect(writtenSet(instance, id)).toBe(3);
      expectAt(framed.get(id), heldAt(instance, id));
    }
  });

  it('frame a row locked where it stays, and moved by its set once unlocked', () => {
    const { instance, ids, layerIds, frames } = selectedLayer();
    const { draw, engine } = instance;
    engine.sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.3) });
    settle(instance);
    const id = ids[7];
    draw.features.update(id, { locked: true });
    settle(instance);
    expect(writtenSet(instance, id)).toBe(0);
    expect(renderedAt(instance, id)).toEqual(heldAt(instance, id));
    expectAt(framedPoints(instance, frames.rows()).get(id), heldAt(instance, id));
    draw.features.update(id, { locked: false });
    settle(instance);
    expect(writtenSet(instance, id)).toBe(3);
    expectAt(framedPoints(instance, frames.rows()).get(id), heldAt(instance, id));
  });
});

/** The box of a selection of many features, as `[west, south, east, north]` */
function wholeBoxOf(instance: Instance): number[] {
  const box = instance.engine.customLayer.getManySelection()?.bbox;
  if (!box) throw new Error('no box of a selection of many features');
  return [box.topLeft[0], box.bottomRight[1], box.bottomRight[0], box.topLeft[1]];
}

/** The box of points, as `[west, south, east, north]` */
function boxOfPoints(points: readonly (readonly number[])[]): number[] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

describe('the whole box of a selection of many features with locked features', () => {
  it('is the box of the moved extreme positions of the features that move and of the locked ones', async () => {
    const instance = instanceOf();
    const { draw, engine } = instance;
    const points = gridPoints(COUNT);
    const ids = idsOf(draw.features.createMany(points as never));
    // The column on the west: locked, it stays where the others move from
    const side = Math.ceil(Math.sqrt(COUNT));
    const locked = new Set(ids.filter((_, i) => i % side === 0));
    draw.transact(() => {
      for (const id of locked) draw.features.update(id, { locked: true });
    });
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    const at = points[5].geometry.coordinates;
    instance.input.move(at);
    const drag = createSyntheticDrag(engine);
    drag.start(at);
    const to: [number, number] = [at[0] + 0.3, at[1] + 0.2];
    drag.move(to);
    settle(instance);

    const holder = engine.sketches.motionSets.holderOf(1);
    const edit = holder ? engine.sketches.get(holder)?.edit : undefined;
    if (edit?.kind !== 'transform') throw new Error('the drag holds no set');
    const movingPoints = points
      .filter((_, i) => !locked.has(ids[i]))
      .map((p) => p.geometry.coordinates);
    const moving = boxOfPoints(movingPoints);
    // Under a move, the extreme positions of the points moved (user decision 20: not the corners of
    // their box): along each side of their box, the two points at its ends
    const along = [0, 1, 2, 3].flatMap((side) => {
      const on = movingPoints.filter((p) => p[side % 2] === moving[side]);
      const across = on.map((p) => p[1 - (side % 2)]);
      const [low, high] = [Math.min(...across), Math.max(...across)];
      return on.filter((p) => p[1 - (side % 2)] === low || p[1 - (side % 2)] === high);
    });
    const movedAlong = movedPositions(edit.operation, Float64Array.from(along.flat()), false);
    const alongPoints = along.map((_, k) => [movedAlong[k * 2], movedAlong[k * 2 + 1]]);
    const stays = boxOfPoints([...locked].map((id) => heldAt(instance, id)));
    const expected = boxOfPoints([...alongPoints, [stays[0], stays[1]], [stays[2], stays[3]]]);
    const during = wholeBoxOf(instance);
    for (let k = 0; k < 4; k++) expect(during[k]).toBeCloseTo(expected[k], 9);
    // The locked column keeps the west where it was, the others move the east
    expect(during[0]).toBeCloseTo(-1, 9);
    expect(during[2]).toBeGreaterThan(moving[2] + 0.29);

    drag.end(to);
    await draw.waitForWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settle(instance);
    // Written: the box of the features as written, within a pixel of the box during the drag
    const written = boxOfPoints(ids.map((id) => heldAt(instance, id)));
    const after = wholeBoxOf(instance);
    for (let k = 0; k < 4; k++) {
      expect(after[k]).toBeCloseTo(written[k], 9);
      expect(Math.abs(after[k] - during[k])).toBeLessThan(1e-5);
    }
  });
});

describe('the sets of the pictures of a move of many features', () => {
  it('leave the move without a set after five extensions that name many features', () => {
    const { instance, layerIds } = selectedLayer();
    const sketches = instance.engine.sketches;
    for (let k = 0; k < 5; k++) sketches.put({ id: `filler-${k}`, edit: moveOf({ layerIds }, 0) });
    sketches.put({ id: 'move', edit: moveOf({ layerIds }, 0.3) });
    expect([3, 4, 5, 6, 7].map((set) => sketches.motionSets.holderOf(set))).toEqual(
      [0, 1, 2, 3, 4].map((k) => `filler-${k}`),
    );
    sketches.remove('filler-0');
    // A set freed: the move added without one keeps none
    expect(sketches.motionSets.holderOf(3)).toBeNull();
  });
});

/** The coordinates of every chunk as uploaded, with the writes in place uploaded after */
function watchCoords(): WeakMap<RowsChunk, Float32Array> {
  const coords = new WeakMap<RowsChunk, Float32Array>();
  const proto = RowsRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const upload = proto.uploadChunk;
  vi.spyOn(proto, 'uploadChunk').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const data = chunk.packed as RowsChunkData | null;
    if (data && !chunk.disposed) coords.set(chunk, data.coords.slice(0, data.coordCount * 2));
    return upload.apply(this, args);
  });
  const patches = proto.uploadPatches;
  vi.spyOn(proto, 'uploadPatches').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const chunk = args[0] as RowsChunk;
    const mirror = coords.get(chunk);
    if (mirror && chunk.writes && chunk.uploaded && !chunk.disposed) {
      chunk.writes.coords.forEach((texel: number, values: Float32Array, at: number) => {
        mirror[texel * 2] = values[at];
        mirror[texel * 2 + 1] = values[at + 1];
      });
    }
    return patches.apply(this, args);
  });
  return coords;
}

/** What the chunks of an instance hold: the coordinates of each, as on the GPU */
function chunkCoords(instance: Instance, mirrors: WeakMap<RowsChunk, Float32Array>): number[][] {
  const renderer = instance.engine.customLayer.getTableRenderer() as unknown as {
    layers: Map<
      string,
      {
        groups: Map<unknown, { chunks: Array<{ batches: RowsChunk | null }> | null }>;
        extras: Map<unknown, { chunks: Array<{ batches: RowsChunk | null }> | null }>;
      }
    >;
  };
  const out: number[][] = [];
  for (const layer of renderer.layers.values()) {
    for (const group of [...layer.groups.values(), ...layer.extras.values()]) {
      for (const chunk of group.chunks ?? []) {
        if (!chunk.batches) continue;
        const mirror = mirrors.get(chunk.batches);
        if (!mirror) throw new Error('a chunk was not uploaded');
        out.push([...mirror]);
      }
    }
  }
  return out;
}

describe('a row of a set covered by a later sketch, once that sketch is removed', () => {
  /**
   * Moves the layer selected with a sketch that holds a set, covers the first features with a
   * later sketch, removes it, and gives what the chunks held with the set alone, with the later
   * sketch and after it, and the instances of the frames made at its removal
   */
  function coveredThenRemoved(
    cover: (sketches: Instance['engine']['sketches'], ids: string[]) => void,
  ) {
    const mirrors = watchCoords();
    const { instance, ids, layerIds, frames } = selectedLayer();
    const sketches = instance.engine.sketches;
    sketches.put({ id: 'many', edit: moveOf({ layerIds }, 0.1) });
    settle(instance);
    expect(sketches.motionSets.holderOf(3)).toBe('many');
    const alone = chunkCoords(instance, mirrors);
    cover(sketches, ids);
    settle(instance);
    const covered = chunkCoords(instance, mirrors);
    const built = instancesWritten(frames.renderer());
    sketches.remove('few');
    settle(instance);
    return {
      instance,
      ids,
      frames,
      alone,
      covered,
      after: chunkCoords(instance, mirrors),
      built: instancesWritten(frames.renderer()) - built,
    };
  }

  it('holds the shape the document holds again, after a sketch without a set', () => {
    const scene = coveredThenRemoved((sketches, ids) => {
      sketches.put({ id: 'few', edit: moveOf(ids.slice(0, 3), 0.5) });
      expect(sketches.motionSets.holderOf(4)).toBeNull();
    });
    const { instance, ids, frames } = scene;
    // Covered: the rows held where the later sketch draws them, with no set
    expect(scene.covered).not.toEqual(scene.alone);
    // Removed: the rows held where the document holds them, moved by the set of the first
    expect(scene.after).toEqual(scene.alone);
    expect(writtenSet(instance, ids[0])).toBe(3);
    expect(renderedAt(instance, ids[0])[0]).toBeCloseTo(heldAt(instance, ids[0])[0] + 0.1, 6);
    // The frames of their group are made again, where the document holds the rows
    expect(scene.built).toBeGreaterThan(0);
    expectAt(framedPoints(instance, frames.rows()).get(ids[0]), heldAt(instance, ids[0]));
  });

  it('holds the shape the document holds again, after a patch of its geometry', () => {
    const scene = coveredThenRemoved((sketches, ids) => {
      sketches.put({
        id: 'few',
        edit: {
          kind: 'update',
          featureId: ids[0],
          patch: { geometry: { type: 'Point', coordinates: [3.35, 3.5] } },
        },
      });
    });
    const { instance, ids, frames } = scene;
    expect(scene.covered).not.toEqual(scene.alone);
    expect(scene.after).toEqual(scene.alone);
    expect(writtenSet(instance, ids[0])).toBe(3);
    expect(renderedAt(instance, ids[0])[0]).toBeCloseTo(heldAt(instance, ids[0])[0] + 0.1, 6);
    expect(scene.built).toBeGreaterThan(0);
    expectAt(framedPoints(instance, frames.rows()).get(ids[0]), heldAt(instance, ids[0]));
  });
});

/** The box the instance of the row of each feature frames, as `[west, south, east, north]` */
function framedBoxes(instance: Instance, rows: BulkFrameRows): Map<string, number[]> {
  const out = new Map<string, number[]>();
  instance.engine.customLayer.getTableRenderer()?.forEachDrawnGroup((entry) => {
    const built = buildFrameInstances(entry.group, rows, (row) => entry.drawnAtOnce(row));
    for (let i = 0; i < built.count; i++) {
      const values = built.data.subarray(i * FLOATS, (i + 1) * FLOATS);
      const ref = rows.reader.refOf(entry.group, values[4]);
      if (rows.reader.placeOf(ref)?.group !== entry.group) continue;
      const from = values[7] >= 2 ? built.second : built.origin;
      out.set(rows.reader.idOf(ref) as string, [
        values[0] + from[0],
        values[1] + from[1],
        values[2] + from[0],
        values[3] + from[1],
      ]);
    }
  });
  return out;
}

/** The box around the corners of a box moved by an operation, as `[west, south, east, north]` */
function movedHull(operation: TransformOperation, box: readonly number[]): number[] {
  const moved = movedCorners(operation, box[0], box[1], box[2], box[3]);
  const corners = [0, 1, 2, 3].map((k) => [moved[k * 2], moved[k * 2 + 1]]);
  return boxOfPoints(corners);
}

/** The box of the outer ring of an area as it is drawn */
function drawnBox(instance: Instance, id: string): number[] {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Polygon | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  return boxOfPoints(geometry.coordinates[0]);
}

function expectBox(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined();
  // The instance holds Float32 offsets from its origin
  for (let i = 0; i < 4; i++) expect(actual?.[i]).toBeCloseTo(expected[i], 5);
}

describe('the frames of rows moved by a sketch without a set, from the boxes the document holds', () => {
  /** A layer of points selected, with a diamond, a Circle and a square among them */
  function shapesScene() {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = idsOf(draw.features.createMany(gridPoints(COUNT) as never));
    const [diamond, circle, square] = idsOf(
      draw.features.createMany([
        {
          type: 'Polygon',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0.2, 0],
                [0.3, 0.1],
                [0.2, 0.2],
                [0.1, 0.1],
                [0.2, 0],
              ],
            ],
          },
        },
        {
          type: 'Circle',
          geometry: { type: 'Point', coordinates: [0.5, 0.1] },
          properties: { 'maplibre-gl-draw:radiusMeters': 2_000 },
        },
        {
          type: 'Polygon',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0.6, 0.3],
                [0.7, 0.3],
                [0.7, 0.4],
                [0.6, 0.4],
                [0.6, 0.3],
              ],
            ],
          },
        },
      ] as never),
    );
    settle(instance);
    const frames = watchFrames();
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    settle(instance);
    return { instance, ids, diamond, circle, square, frames };
  }

  it('frame a turned row by the box around the corners of its box turned', () => {
    const { instance, diamond, frames } = shapesScene();
    const operation: TransformOperation = {
      kind: 'rotate',
      center: [0.2, 0.1],
      counterclockwiseDegrees: 45,
    };
    instance.engine.sketches.put({
      id: 'few',
      edit: { kind: 'transform', target: [diamond], operation },
    });
    settle(instance);
    expect(instance.engine.sketches.motionSets.holderOf(3)).toBeNull();
    const framed = framedBoxes(instance, frames.rows()).get(diamond);
    expectBox(framed, movedHull(operation, [0.1, 0, 0.3, 0.2]));
    // Wider than the box of the diamond turned, which is about the box it had
    const drawn = drawnBox(instance, diamond);
    expect((framed?.[2] ?? 0) - (framed?.[0] ?? 0)).toBeGreaterThan(drawn[2] - drawn[0] + 0.05);
  });

  it('frame a Circle moved by the box of its circle moved', () => {
    const { instance, circle, frames } = shapesScene();
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.3, 0] };
    const box = new Float64Array(4);
    const reader = frames.rows().reader as PlacedRows;
    const base = drawnRowsOf(instance.engine.context.store.getTables());
    const place = base?.placeOf(base.refOfId(circle) as number);
    if (!place) throw new Error('the circle has no row');
    // The box the document holds it in covers its circle
    expect(reader.documentBoxOf(place.group, place.row, box)).toBe(true);
    const held = [...box];
    expect(held[2] - held[0]).toBeGreaterThan(0.03);
    instance.engine.sketches.put({
      id: 'few',
      edit: { kind: 'transform', target: [circle], operation },
    });
    settle(instance);
    expect(reader.movingSketchOf(place.group, place.row)?.id).toBe('few');
    expectBox(framedBoxes(instance, frames.rows()).get(circle), movedHull(operation, held));
  });

  it('frame a row under a patch where it is drawn, its move applied under the patch', () => {
    const { instance, square, frames } = shapesScene();
    const sketches = instance.engine.sketches;
    const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.3, 0] };
    sketches.put({ id: 'few', edit: { kind: 'transform', target: [square], operation } });
    sketches.put({
      id: 'patch',
      edit: { kind: 'update', featureId: square, patch: { style: { strokeColor: '#ff00ff' } } },
    });
    settle(instance);
    const reader = frames.rows().reader as PlacedRows;
    const base = drawnRowsOf(instance.engine.context.store.getTables());
    const place = base?.placeOf(base.refOfId(square) as number);
    if (!place) throw new Error('the square has no row');
    expect(reader.movingSketchOf(place.group, place.row)).toBeNull();
    const drawn = drawnBox(instance, square);
    expect(drawn[0]).toBeCloseTo(0.9, 3);
    expectBox(framedBoxes(instance, frames.rows()).get(square), drawn);
  });
});
