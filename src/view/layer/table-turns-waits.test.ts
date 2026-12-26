// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What of the drawing of the rows depends on the view of every copy of the world, or on how many
 * turns a chunk is drawn on: a chunk that is wide drawn once in a drag, the turns under stacked
 * moves, a group cut again and a next version that wait for the chunks of either side of the
 * antimeridian, a row written that waits for its chunk, a chunk whose row comes into the view by a
 * write, and the change between the flat map and the globe
 */

import type { CustomRenderMethodInput } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { gpuOf, lookAt, onTerrain, rowOf, settle } from '../../test-support/turns.js';
import { createCountedInstance, renderInput } from '../../test-utils.js';
import type { RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';
import type { TableDrawRecord } from './table-draw-types.js';
import type { TableLayerRenderer } from './table-retained.js';
import { TableRowState } from './table-row-state.js';

type LngLat = [number, number];
type Instance = ReturnType<typeof createCountedInstance>;

const ends: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const end of ends.splice(0).reverse()) end();
});

/** What the tests read of the drawing of the rows */
interface Internals {
  readonly rows: RowsRenderer;
  readonly rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<unknown> };
  readonly stats: TableLayerRenderer['stats'];
  readonly pendingCaches: Map<unknown, Array<{ chunks: unknown[] | null }>>;
  readonly motion: {
    readonly unders: unknown[][];
    readonly operations: Array<TransformOperation | null>;
    readonly writes: {
      waitingIn(groupCache: unknown): ReadonlyMap<number, number> | undefined;
    };
  };
}

function internalsOf(instance: Instance): Internals {
  return instance.engine.customLayer.getTableRenderer() as unknown as Internals;
}

/** An instance that shows a view, with features in one layer, the drawing settled */
function sceneOf(
  features: ReadonlyArray<readonly [type: string, coordinates: unknown]>,
  view: readonly [number, number],
  zoom: number,
  latitudes?: readonly [number, number],
  prepare?: (instance: Instance) => void,
) {
  const instance = createCountedInstance();
  ends.push(() => instance.draw.destroy());
  prepare?.(instance);
  lookAt(instance, view, zoom, undefined, latitudes);
  const ids = create(instance, features);
  settle(instance);
  return { instance, ids };
}

function create(
  { draw }: Instance,
  features: ReadonlyArray<readonly [type: string, coordinates: unknown]>,
): string[] {
  const made = draw.features.createMany(
    features.map(([type, coordinates]) => ({ type, geometry: { type, coordinates } })) as never,
  );
  expect(made).toHaveLength(features.length);
  return (made ?? []).map(({ id }) => id);
}

const points = (lngs: readonly number[], lat = 0) =>
  lngs.map((lng) => ['Point', [lng, lat]] as const);

/** The turns a frame draws the chunks of rows on, with the chunk of each draw */
function drawsOf(instance: Instance, input = renderInput()) {
  const out: Array<{ gpu: RowsChunk; turn: number }> = [];
  const { rows } = internalsOf(instance);
  const drawRange = rows.drawRange.bind(rows);
  const spy = vi.spyOn(rows, 'drawRange').mockImplementation((...args) => {
    const [gpu] = args;
    const origin = args[10]?.origin ?? gpu.data.origin;
    out.push({ gpu, turn: Math.round((origin[0] - gpu.data.origin[0]) / 360) });
    return drawRange(...args);
  });
  instance.map.render(input);
  spy.mockRestore();
  return out;
}

/** The rows a frame draws, each as often as it is drawn */
function rowsDrawn(instance: Instance): number {
  const renderer = instance.engine.customLayer.getTableRenderer();
  const record: TableDrawRecord[] = [];
  renderer?.recordDraws(record);
  instance.map.render();
  renderer?.recordDraws(null);
  return record.reduce((sum, { from, to }) => sum + to - from, 0);
}

/** Holds the builds of the chunks of rows, until it is opened */
function holdBuilds(instance: Instance): { open: boolean } {
  const gate = { open: false };
  const host = internalsOf(instance).rowsHost;
  const { startJob } = host;
  host.startJob = (...args) => {
    const job = startJob(...args);
    return {
      step: (...step) => gate.open && job.step(...step),
      take: () => job.take(),
      dispose: () => job.dispose(),
    };
  };
  return gate;
}

/** Moves features with a sketch (the one of the select mode holds the set 1) */
function sketch(
  { engine }: Instance,
  target: string[],
  degrees: number,
  id = `${DRAW_PROPERTY_PREFIX}move`,
): void {
  const operation: TransformOperation = { kind: 'translate', from: [0, 0], to: [degrees, 0] };
  engine.sketches.put({ id, edit: { kind: 'transform', target, operation } });
}

/** Moves features by a move stacked on another that is being written */
function stack(instance: Instance, ids: string[], first: number, second: number): void {
  const { sketches } = instance.engine;
  const id = `${DRAW_PROPERTY_PREFIX}drag-1`;
  sketches.put({
    id,
    edit: {
      kind: 'transform',
      target: ids,
      operation: { kind: 'translate', from: [0, 0], to: [first, 0] },
    },
    drag: { operationId: instance.store.createOperationId(), rows: null },
  });
  settle(instance);
  sketches.markBeingWritten(id);
  settle(instance);
  sketch(instance, ids, second, `${DRAW_PROPERTY_PREFIX}drag-2`);
  settle(instance);
}

const stackedSet = (instance: Instance): number =>
  internalsOf(instance).motion.unders.findIndex((under) => under.length > 0);

/** The views of the two copies of the world, and where rows are seen on one of them alone */
const ACROSS = [179, 181] as const;
const SIDES = [
  ['west of', 179.2],
  ['east of', -179.95],
] as const;

describe('a wide chunk with one of its rows moved, far from the antimeridian', () => {
  for (const width of [22, 62]) {
    it(`is drawn once in each frame of a drag: ${width} degrees wide`, () => {
      const { instance, ids } = sceneOf(
        points([139.7, 139.7 - width], 35),
        [139.6, 139.8],
        12,
        [34.9, 35.1],
      );
      expect(drawsOf(instance)).toHaveLength(1);
      for (let step = 1; step <= 5; step++) {
        sketch(instance, [ids[0]], 0.01 * step);
        expect(
          drawsOf(instance).map(({ turn }) => turn),
          `the frame ${step}`,
        ).toEqual([0]);
      }
    });
  }

  it('is drawn once under stacked moves too', () => {
    const { instance, ids } = sceneOf(
      points([139.7, 139.7 - 22], 35),
      [139.6, 139.8],
      12,
      [34.9, 35.1],
    );
    stack(instance, ids, 0.01, 0.01);
    expect(stackedSet(instance)).toBeGreaterThan(0);
    expect(drawsOf(instance).map(({ turn }) => turn)).toEqual([0]);
  });

  it('is drawn where stacked moves of more than a turn together bring its row into the view', () => {
    const { instance, ids } = sceneOf(points([-370]), [-1, 1], 8);
    stack(instance, ids, 185, 185);
    expect(stackedSet(instance)).toBeGreaterThan(0);
    const [{ gpu, turn }, ...others] = drawsOf(instance);
    expect(others).toHaveLength(0);
    // Moved by 370 degrees from where it is packed, it comes to the view on the turn drawn on
    expect(gpu.data.packedBounds[0] + 370 + 360 * turn).toBeCloseTo(0, 5);
  });

  it('is drawn on the turns of its other sets too, after those of a set with stacked moves', () => {
    // The rows of the second set come from more than a turn away
    const { instance, ids } = sceneOf(points([-290, -290.1]), [74, 76], 8);
    stack(instance, [ids[0]], 0.01, 0.01);
    const stacked = stackedSet(instance);
    const before = drawsOf(instance).map(({ turn }) => turn);
    sketch(instance, [ids[1]], 365, `${DRAW_PROPERTY_PREFIX}other`);
    settle(instance);
    const { operations } = internalsOf(instance).motion;
    const other = operations.findIndex(
      (operation) => operation?.kind === 'translate' && operation.to[0] === 365,
    );
    expect(other).toBeGreaterThan(stacked);
    // Moved, the row comes to 74.9 on the turn it is stored on, or is packed on
    const { gpu } = drawsOf(instance)[0];
    const seen = gpu.data.origin[0] < -180 ? 0 : -1;
    expect(before).not.toContain(seen);
    expect(drawsOf(instance).map(({ turn }) => turn)).toContain(seen);
  });
});

describe('a group with rows on one side of the antimeridian only, both copies in view', () => {
  for (const [side, lng] of SIDES) {
    const lngs = Array.from({ length: 300 }, (_, i) => lng + i * 1e-3);

    it(`draws every row in every frame while it is cut again: ${side} it`, () => {
      const { instance } = sceneOf(points(lngs), ACROSS, 8);
      expect(rowsDrawn(instance)).toBe(300);
      const gate = holdBuilds(instance);
      const { stats } = internalsOf(instance);
      const { chunksBuilt } = stats;
      const [{ id }] = instance.draw.layers.list();
      instance.draw.layers.update(id, {
        styleRule: { kind: 'single', color: '#ff0000' },
      });
      for (let frame = 0; frame < 4; frame++) {
        expect(rowsDrawn(instance), `the frame ${frame}, the builds held`).toBe(300);
      }
      expect(stats.chunksBuilt).toBe(chunksBuilt);
      gate.open = true;
      for (let frame = 0; frame < 4; frame++) {
        expect(rowsDrawn(instance), `the frame ${frame}`).toBe(300);
      }
      expect(stats.chunksBuilt).toBe(chunksBuilt + 1);
      expect(instance.draw.hasPendingWork()).toBe(false);
    });

    it(`comes over the frames the first time it is drawn: ${side} it`, () => {
      const instance = createCountedInstance();
      ends.push(() => instance.draw.destroy());
      lookAt(instance, ACROSS, 8);
      const all = Array.from({ length: 3_000 }, (_, i) => lng + i * 1e-4);
      const [{ id }] = instance.draw.layers.list();
      instance.draw.layers.update(id, { visible: false });
      const ids = create(instance, points(all));
      settle(instance);
      instance.draw.layers.update(id, { visible: true });
      let now = 1e6;
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
        now += 20;
        return now;
      });
      instance.map.render();
      expect(instance.draw.hasPendingWork()).toBe(true);
      settle(instance);
      clock.mockRestore();
      expect(rowOf(instance, ids[0]).chunk.batches).not.toBeNull();
    });

    it(`swaps no next version in before its chunks are built: ${side} it`, () => {
      const COUNT = 20_000;
      const all = Array.from({ length: COUNT }, (_, i) => lng + (i % 700) * 1e-3);
      const { instance, ids } = sceneOf(points(all), ACROSS, 8);
      const swaps = vi.spyOn(TableRowState.prototype, 'versionSwapped');
      const { pendingCaches } = internalsOf(instance);
      const gate = holdBuilds(instance);
      const waiting = () =>
        [...pendingCaches.values()].flat().some(({ chunks }) => (chunks?.length ?? 0) > 0);
      for (let part = 0; part < 8 && !waiting(); part++) {
        instance.draw.features.updateMany(
          ids.slice(part * 500, part * 500 + 500).map((id, i) => ({
            id,
            patch: { geometry: { type: 'Point', coordinates: [lng + i * 1e-3, 0.1] } },
          })) as never,
        );
        for (let frame = 0; frame < 3; frame++) instance.map.render();
      }
      expect(waiting()).toBe(true);
      for (let frame = 0; frame < 5; frame++) instance.map.render();
      expect(swaps).not.toHaveBeenCalled();
      gate.open = true;
      settle(instance);
      expect(swaps).toHaveBeenCalled();
    });

    it(`keeps the set of a row written until the chunk that holds it is built: ${side} it`, () => {
      const at = (from: number, length: number): LngLat[] => [
        [from, 0],
        [from + length, 0],
      ];
      const { instance, ids } = sceneOf(
        [
          ['LineString', at(lng, 1e-3)],
          ['LineString', at(lng + 0.1, 1e-3)],
        ],
        ACROSS,
        8,
        undefined,
        onTerrain,
      );
      // Moved out of the view: its chunk is seen where it is stored, not by the motion of its set.
      // Away from the antimeridian, as the extent of the chunk holds the rows moved too: the other
      // copy does not see it
      sketch(instance, ids, lng > 0 ? -5 : 5);
      settle(instance);
      instance.engine.sketches.markBeingWritten(`${DRAW_PROPERTY_PREFIX}move`);
      const gate = holdBuilds(instance);
      const { groupCache, row } = rowOf(instance, ids[0]);
      const before = gpuOf(instance, ids[0]);
      const { writes } = internalsOf(instance).motion;
      // On the terrain a line is drawn in stations, as many as its length took when its chunk was
      // built: written longer, it waits for the chunk built again
      instance.draw.features.update(ids[0], {
        geometry: { type: 'LineString', coordinates: at(lng, 0.05) },
      });
      for (let frame = 0; frame < 4; frame++) {
        instance.map.render();
        expect(writes.waitingIn(groupCache)?.has(row), `the frame ${frame}`).toBe(true);
        expect(gpuOf(instance, ids[0])).toBe(before);
      }
      gate.open = true;
      settle(instance);
      expect(writes.waitingIn(groupCache)?.has(row) ?? false).toBe(false);
      expect(gpuOf(instance, ids[0])).not.toBe(before);
    });
  }
});

describe('a chunk out of the view', () => {
  it('is built and drawn when one of its rows is written into the view, longer than it was', () => {
    const { instance, ids } = sceneOf(
      [
        [
          'LineString',
          [
            [160, 0],
            [161, 0],
          ],
        ],
        ...points([160.5]),
      ],
      [159, 162],
      8,
      undefined,
      onTerrain,
    );
    const before = gpuOf(instance, ids[0]);
    lookAt(instance, ACROSS, 8);
    settle(instance);
    expect(drawsOf(instance)).toHaveLength(0);
    instance.draw.features.update(ids[0], {
      geometry: {
        type: 'LineString',
        coordinates: [
          [179.1, 0],
          [180.7, 0],
        ],
      },
    });
    settle(instance);
    // The row is where it was (one that does not fit its place goes out of its group)
    expect(rowOf(instance, ids[0]).groupCache).toBe(rowOf(instance, ids[1]).groupCache);
    const gpu = gpuOf(instance, ids[0]);
    expect(gpu).not.toBe(before);
    expect(drawsOf(instance).some((draw) => draw.gpu === gpu)).toBe(true);
  });
});

describe('a chunk across the antimeridian', () => {
  it('is built once when the map changes to the globe, and once when it is flat again', () => {
    const { instance } = sceneOf(points([179, -179]), [178, 182], 4);
    const input = renderInput();
    const data = { ...input.defaultProjectionData, projectionTransition: 1 };
    const globe = {
      ...input,
      shaderData: { variantName: 'globe', vertexShaderPrelude: '', define: '' },
      defaultProjectionData: data,
      getProjectionData: () => data,
    } as unknown as CustomRenderMethodInput;
    const { stats } = internalsOf(instance);
    for (const given of [globe, undefined]) {
      const { chunksBuilt } = stats;
      settle(instance, () => instance.map.render(given));
      for (let frame = 0; frame < 5; frame++) instance.map.render(given);
      expect(stats.chunksBuilt).toBe(chunksBuilt + 1);
    }
  });
});
