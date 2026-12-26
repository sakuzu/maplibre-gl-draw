// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the chunks of rows on their turns (`TableTurns`), on the GL that counts its calls:
 * on which turns each pass draws a chunk and what it gives the draw, where the rows come out as the
 * shaders compute them, which of the two passes keeps them, and that no view across the
 * antimeridian has a chunk built again once it stands still
 */

import type { CustomRenderMethodInput } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import {
  fromCenter,
  fromLine,
  gpuOf,
  lookAt,
  type Mirrors,
  type PackedPosition,
  positionsOnGpu,
  rowOf,
  settle,
  storedPosition,
  watchUploads,
} from '../../test-support/turns.js';
import { createCountedInstance, renderInput } from '../../test-utils.js';
import { MotionUniformValues, motionSlotOf, moveOffsetFloat32 } from '../renderers/row-motion.js';
import type { RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { RowsPass } from '../renderers/rows/rows-turns.js';
import type { RowsMotion } from '../renderers/rows/rows-uniforms.js';
import type { RetainedChunkJob } from '../retained/chunk-scheduler.js';
import { ProjectionUniformManager } from '../shaders/projection.js';
import type { TerrainContext } from '../terrain/context.js';
import { copyShares, type ViewRange } from '../viewport.js';
import type { TableDrawRecord } from './table-draw-types.js';
import type { TableMotion } from './table-motion.js';
import type { TableLayerRenderer } from './table-retained.js';

type LngLat = [number, number];
type Instance = ReturnType<typeof createCountedInstance>;

const f = Math.fround;

const ends: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const end of ends.splice(0).reverse()) end();
});

/** What the tests read of the drawing of the rows */
interface Internals {
  readonly rows: Omit<RowsRenderer, 'terrain' | 'originShift' | 'originShifts'> & {
    readonly terrain: TerrainContext;
    readonly originShift: readonly number[];
    readonly originShifts: Float32Array;
  };
  readonly motion: TableMotion;
  readonly rowsHost: { startJob(...args: unknown[]): RetainedChunkJob<unknown> };
  readonly stats: TableLayerRenderer['stats'];
}

function internalsOf(instance: Instance): Internals {
  return instance.engine.customLayer.getTableRenderer() as unknown as Internals;
}

/** A feature given by its type and its coordinates */
type Made = readonly [type: string, coordinates: unknown];

const point = (lng: number, lat = 0): Made => ['Point', [lng, lat]];

/** An instance that shows a view, with features in one layer, the drawing settled */
function sceneOf(features: readonly Made[], view: readonly [number, number], zoom: number) {
  const watched = watchUploads();
  ends.push(watched.restore);
  const instance = createCountedInstance();
  ends.push(() => instance.draw.destroy());
  lookAt(instance, view, zoom);
  const ids = (
    instance.draw.features.createMany(
      features.map(([type, coordinates]) => ({ type, geometry: { type, coordinates } })) as never,
    ) ?? []
  ).map(({ id }) => id);
  expect(ids).toHaveLength(features.length);
  settle(instance);
  return { instance, ids, mirrors: watched.mirrors };
}

type Scene = ReturnType<typeof sceneOf>;

/** A draw of a chunk of rows: what it was given (kept as it was then) */
interface Drawn {
  readonly gpu: RowsChunk;
  readonly pass: RowsPass;
  /** The turn drawn on, from the origin of the pass */
  readonly turn: number;
  /** The shifts of the origin written for the turns -4 to 3, two floats each */
  readonly shifts: Float32Array;
  readonly motion: RowsMotion;
  /** The offsets written for the motions, from the origin of the pass */
  readonly offsets: Float32Array | null;
}

/** The draws of the chunks of rows of a frame, in order */
function drawsOf(instance: Instance, input = renderInput()): Drawn[] {
  const { rows } = internalsOf(instance);
  const out: Drawn[] = [];
  const drawRange = rows.drawRange.bind(rows);
  const spy = vi.spyOn(rows, 'drawRange').mockImplementation((...args) => {
    const drawn = drawRange(...args);
    const [gpu] = args;
    const [motion, pass] = [args[9] as RowsMotion, args[10]];
    if (!pass) throw new Error('drawn without a pass');
    out.push({
      gpu,
      pass: { ...pass, origin: [...pass.origin] },
      turn: Math.round((pass.origin[0] - gpu.data.origin[0]) / 360),
      shifts: rows.originShifts.slice(),
      motion,
      offsets: motion.values?.offsets.slice() ?? null,
    });
    return drawn;
  });
  instance.map.render(input);
  spy.mockRestore();
  return out;
}

/** The turns drawn on, by the side of the antimeridian kept */
function turnsBySide(draws: readonly Drawn[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const { pass, turn } of draws) {
    out[pass.side] ??= [];
    out[pass.side].push(turn);
  }
  return out;
}

/** The chunks built in some frames */
function builtIn(instance: Instance, frames = 5): number {
  const { stats } = internalsOf(instance);
  const before = stats.chunksBuilt;
  for (let frame = 0; frame < frames; frame++) instance.map.render();
  return stats.chunksBuilt - before;
}

/** Whether a pass keeps what lies at a longitude from the antimeridian (`rowsOtherSide`) */
function keeps({ side }: RowsPass, v: number): boolean {
  return side === 0 || (side < 0 ? v < 0 : v >= 0);
}

/** Where a draw puts a position of a row not moved, from the antimeridian */
const placeOf = ({ pass }: Drawn, { x }: PackedPosition): number => fromLine(x, pass.b);

/** Where a draw puts a position of a row of the set 1 that keeps its shape, from the center */
function movedPlace({ motion, offsets }: Drawn, at: PackedPosition): [number, number] {
  if (!motion.values || !offsets) throw new Error('drawn without a motion');
  expect(motion.sets & 0b10).toBe(0b10);
  const values = { ...motion.values, offsets } as MotionUniformValues;
  return moveOffsetFloat32(values, motionSlotOf(1, true), [at.x, at.y]);
}

/** Moves features with the sketch of the select mode (it holds the set 1) */
function sketch(
  { instance }: Scene,
  target: string[],
  operation: TransformOperation,
  id = `${DRAW_PROPERTY_PREFIX}move`,
): void {
  instance.engine.sketches.put({ id, edit: { kind: 'transform', target, operation } });
}

/** A move to the east along the equator */
const eastBy = (degrees: number): TransformOperation => ({
  kind: 'translate',
  from: [0, 0],
  to: [degrees, 0],
});

/** A view of the two copies of the world about the antimeridian, its center west of it */
const ACROSS = [179.984, 180.01] as const;

describe('the turns the passes draw a chunk on', () => {
  /** Expects the draws of a frame to be those of the turns of the packed boxes, and their values */
  function expectPasses(instance: Instance, view: readonly [number, number]): void {
    const record: TableDrawRecord[] = [];
    const renderer = instance.engine.customLayer.getTableRenderer();
    renderer?.recordDraws(record);
    const draws = drawsOf(instance);
    renderer?.recordDraws(null);
    // A range is recorded for each turn drawn
    expect(record).toHaveLength(draws.length);
    const [west, east] = view;
    const shares = copyShares({ west, east, south: -1, north: 1 });
    const center = f((west + east) / 2);
    const chunks = new Set(draws.map(({ gpu }) => gpu));
    expect(chunks.size).toBeGreaterThan(0);
    for (const gpu of chunks) {
      const wanted = shares.flatMap((share) =>
        [-3, -2, -1, 0, 1, 2, 3].flatMap((turn) => {
          const [from, , to] = gpu.data.packedBounds;
          const met = from + 360 * turn <= share.east && to + 360 * turn >= share.west;
          // The west does not draw what only begins on the line
          const only = share.side < 0 && from + 360 * turn === share.east;
          return met && !only ? [{ share, turn }] : [];
        }),
      );
      const drawn = draws.filter((draw) => draw.gpu === gpu);
      expect(drawn.map(({ turn, pass }) => [pass.side, turn])).toEqual(
        wanted.map(({ share, turn }) => [share.side, turn]),
      );
      const [lng, lat] = gpu.data.origin;
      drawn.forEach(({ pass }, i) => {
        const { share, turn } = wanted[i];
        const line = share.side < 0 ? share.east : share.west;
        expect(pass.origin).toEqual([lng + 360 * turn, lat]);
        expect(pass.mode).toBe('copies');
        expect(pass.b).toBe(share.side === 0 ? 0 : lng + 360 * turn - line);
        expect(pass.kMinusB).toBe(share.side === 0 ? 0 : center - line);
        // The camera is the one of the stored copy, whichever copy is drawn
        expect(pass.baseCamera.offsetUniforms.centerLngLat[0]).toBe(center);
      });
    }
  }

  it('are those of its packed box in the part of each, with the origin and the line of each', () => {
    const { instance } = sceneOf([point(179.9999), point(-179.9998)], ACROSS, 14);
    expectPasses(instance, ACROSS);
    expect(turnsBySide(drawsOf(instance))).toMatchObject({
      [-1]: [expect.any(Number)],
      1: [expect.any(Number)],
    });
    // One copy, the stored one and the next
    for (const view of [
      [179.98, 179.9999],
      [180, 180.02],
    ] as const) {
      lookAt(instance, view, 14);
      settle(instance);
      expectPasses(instance, view);
    }
  });

  it('are three for a polygon cut at the antimeridian, each side at its place, not built again', () => {
    const square = (west: number, east: number): LngLat[][] => [
      [
        [west, 0],
        [east, 0],
        [east, 0.5],
        [west, 0.5],
        [west, 0],
      ],
    ];
    const view = [179, 181] as const;
    const { instance, ids } = sceneOf(
      [['MultiPolygon', [square(100, 180), square(-180, -100)]]],
      view,
      8,
    );
    const { data } = gpuOf(instance, ids[0]);
    expect(data.origin[0]).toBe(0);
    expect(data.turns[0]).toBe(0);
    // The east draws the side that ends on the line too
    expect(turnsBySide(drawsOf(instance))).toEqual({ [-1]: [0], 1: [0, 1] });
    expectPasses(instance, view);
    expect(builtIn(instance)).toBe(0);
  });

  it('hold the one of a row written over the antimeridian, from the other side', () => {
    const line: LngLat[] = [
      [170, 0],
      [190, 0],
    ];
    const { instance } = sceneOf([['LineString', line]], [-179, -175], 5);
    const draws = drawsOf(instance);
    expect(turnsBySide(draws)).toEqual({ 0: [-1] });
    expect(draws[0].pass.origin[0]).toBe(-180);
  });

  it('are none for a chunk out of the latitudes of the view', () => {
    const { instance } = sceneOf([point(0, 0.5)], [-1, 1], 8);
    expect(drawsOf(instance)).toHaveLength(1);
    lookAt(instance, [-1, 1], 8, 0, [2, 4]);
    expect(drawsOf(instance)).toHaveLength(0);
  });

  it('are the turn 0 or none for a chunk drawn by kind or at once, and without a range', () => {
    const scene = sceneOf([point(179.9999), point(179.9998)], ACROSS, 14);
    const { instance, ids } = scene;
    const { motion } = internalsOf(instance);
    const range: ViewRange = {
      west: ACROSS[0],
      east: ACROSS[1],
      south: -1,
      north: 1,
      center: 180,
      mode: 'copies',
      box: { minX: ACROSS[0], minY: -1, maxX: ACROSS[1], maxY: 1 },
    };
    const turnsOf = (chunk: unknown, frame: Parameters<TableMotion['turnsOf']>[2]) => [
      ...motion.turnsOf(rowOf(instance, ids[0]).groupCache as never, chunk as never, frame),
    ];
    const world = [-180, -90, 180, 90] as [number, number, number, number];
    const west = [ACROSS[0], -1, ACROSS[1], 1] as typeof world;
    const east = [ACROSS[0] - 360, -1, ACROSS[1] - 360, 1] as typeof world;
    // A chunk of rows without a range: compared with the box alone
    const { chunk } = rowOf(instance, ids[0]);
    expect(chunk.type).toBe('rows');
    expect(turnsOf(chunk, { bounds: west })).toEqual([0]);
    expect(turnsOf(chunk, { bounds: east })).toEqual([]);
    const immediate = { type: 'immediate', range: chunk.range };
    expect(turnsOf(immediate, { bounds: east, range, shift: 360 })).toEqual([0]);

    instance.engine.customLayer.getTableRenderer()?.setDrawingByKind(true);
    settle(instance);
    const byKind = rowOf(instance, ids[0]).chunk;
    expect(byKind.type).toBe('retained');
    // Seen on the copy west of the line alone; before the passes, on any of the copies
    expect(turnsOf(byKind, { bounds: west, range, shift: 0 })).toEqual([0]);
    expect(turnsOf(byKind, { bounds: east, range, shift: 360 })).toEqual([]);
    expect(turnsOf(byKind, { bounds: east, range })).toEqual([0]);
    expect(turnsOf(byKind, { bounds: world })).toEqual([0]);
  });
});

describe('where a draw puts the rows', () => {
  it('is where a draw without a pass puts them, to the bit', () => {
    const LNG = 139.123456789;
    expect(f(LNG)).not.toBe(LNG);
    const places = Array.from({ length: 40 }, (_, i) => point(LNG + (i - 20) * 1.3e-5, i * 1e-5));
    const { instance, ids, mirrors } = sceneOf(places, [LNG - 0.001, LNG + 0.001], 18);
    const [drawn] = drawsOf(instance);
    const { rows } = internalsOf(instance);
    const spy = vi.spyOn(rows, 'drawRange');
    instance.map.render();
    const given = spy.mock.calls[0].slice(0, 10) as Parameters<typeof rows.drawRange>;
    spy.mockRestore();
    const shift = [...rows.originShift];
    expect(rows.drawRange(...given)).toBe(true);
    expect([...rows.originShift]).toEqual(shift);
    // The shift is from the center as the projection rounds it
    const [lng] = drawn.gpu.data.origin;
    expect(shift[0]).toBe(f(lng - f(LNG)));
    expect(shift[0]).not.toBe(f(lng - LNG));
    const center: LngLat = [f(LNG), 0];
    for (const id of ids) {
      for (const at of positionsOnGpu(instance, id, mirrors)) {
        const withPass = fromCenter(at, drawn.pass.origin, center, 'copies');
        expect(withPass[0]).toBe(f(at.x + shift[0]));
        expect(withPass[0]).toBe(f(at.x + drawn.shifts[(at.k + 4) * 2]));
      }
    }
  });

  it('is kept by one of the two passes, just west of the line, on it and just east of it', () => {
    const near = [0, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3];
    const { instance, ids, mirrors } = sceneOf(
      [
        ...near.map((d) => point(180 - d)),
        ...near.map((d) => point(-180 + d)),
        point(180 - 0.005),
        point(-180 + 0.003),
      ],
      ACROSS,
      16,
    );
    const draws = drawsOf(instance);
    expect(new Set(draws.map(({ pass }) => pass.side))).toEqual(new Set([-1, 1]));
    for (const id of ids) {
      for (const at of positionsOnGpu(instance, id, mirrors)) {
        const kept = draws.filter((draw) => {
          const v = placeOf(draw, at);
          return Math.abs(v) < 1 && keeps(draw.pass, v);
        });
        expect(kept, `the row ${at.row}`).toHaveLength(1);
        // Where the document holds it: the west keeps nothing of the line itself
        const [lng] = storedPosition(kept[0].gpu.data.origin, at);
        if (Math.abs(180 - Math.abs(lng)) > 2e-6) {
          expect(kept[0].pass.side).toBe(lng > 0 ? -1 : 1);
        }
      }
    }
    // The two passes give a turn both draw the same line
    const west = new Map(draws.flatMap((d) => (d.pass.side < 0 ? [[d.turn, d.pass]] : [])));
    for (const { pass, turn } of draws) {
      const other = west.get(turn);
      if (!other) continue;
      expect([pass.b, pass.kMinusB]).toEqual([other.b, other.kMinusB]);
    }
  });

  for (const [name, edge] of [
    ['a point', point(180 - 1e-7)],
    [
      'the edge of a polygon',
      [
        'Polygon',
        [
          [
            [179, 0],
            [180 - 1e-7, 0],
            [180 - 1e-7, 0.5],
            [179, 0.5],
            [179, 0],
          ],
        ],
      ],
    ],
  ] as Array<[string, Made]>) {
    it(`is on the line for ${name} rounded onto it, which the pass east of it draws`, () => {
      const { instance, ids, mirrors } = sceneOf([point(170), edge], [179.99, 180.01], 14);
      const { data } = gpuOf(instance, ids[1]);
      expect(data.origin[0]).toBeCloseTo(175, 5);
      expect(data.packedBounds[2]).toBeLessThan(180);
      const draws = drawsOf(instance);
      expect(turnsBySide(draws)).toEqual({ [-1]: [0], 1: [0] });
      const held = positionsOnGpu(instance, ids[1], mirrors);
      const onLine = held.filter((at) => placeOf(draws[1], at) === 0);
      expect(onLine.length).toBeGreaterThan(0);
      for (const at of onLine) {
        expect(keeps(draws[0].pass, placeOf(draws[0], at))).toBe(false);
        expect(keeps(draws[1].pass, placeOf(draws[1], at))).toBe(true);
      }
    });
  }
});

describe('the origin of a chunk across the antimeridian', () => {
  it('is one for both passes, and the chunk is not built again once the view stands still', () => {
    const scene = sceneOf([point(179.9999), point(-179.9998)], [100, 110], 18);
    const { instance, ids } = scene;
    for (const [view, zoom] of [
      [[179.998, 180.002], 18],
      [[-180.002, -179.998], 18],
      [ACROSS, 14],
      [[-180.01, -179.99], 14],
    ] as const) {
      lookAt(instance, view, zoom);
      expect(builtIn(instance, 2), `the builds for ${view}`).toBeLessThanOrEqual(1);
      const { origin } = gpuOf(instance, ids[0]).data;
      for (let frame = 0; frame < 3; frame++) {
        const draws = drawsOf(instance);
        expect(draws).toHaveLength(2);
        for (const { gpu } of draws) expect(gpu.data.origin).toEqual(origin);
      }
      expect(builtIn(instance)).toBe(0);
    }
  });

  it('stands still for a chunk with a part around the world too', () => {
    const world: LngLat[] = [
      [-180, -80],
      [180, -80],
      [180, 80],
      [-180, 80],
      [-180, -80],
    ];
    const { instance } = sceneOf(
      [['Polygon', [world]], point(179.9999), point(-179.9998)],
      ACROSS,
      14,
    );
    expect(drawsOf(instance).length).toBeGreaterThanOrEqual(2);
    expect(builtIn(instance)).toBe(0);
  });

  it('moves once when the seam of its turns is in view, its rows drawn on two turns until then', () => {
    const lngs = Array.from({ length: 360 }, (_, i) => -179.5 + i);
    const scene = sceneOf(
      lngs.map((lng) => point(lng)),
      [178.9, 179.1],
      18,
    );
    const { instance, ids, mirrors } = scene;
    expect(gpuOf(instance, ids[0]).data.origin[0]).toBeCloseTo(179, 1);
    // The builds held, to see the frames before the chunk is built again
    const internals = internalsOf(instance);
    const startJob = internals.rowsHost.startJob;
    const held = { on: true };
    internals.rowsHost.startJob = (...args) => {
      const job = startJob(...args);
      return {
        step: (...step) => !held.on && job.step(...step),
        take: () => job.take(),
        dispose: () => job.dispose(),
      };
    };
    const { chunksBuilt } = internals.stats;
    lookAt(instance, [-30, 30], 5);
    const draws = drawsOf(instance);
    expect(turnsBySide(draws)).toEqual({ 0: [-1, 0] });
    lngs.forEach((lng, i) => {
      if (Math.abs(lng) > 30) return;
      const [at] = positionsOnGpu(instance, ids[i], mirrors);
      const seen = draws.filter(({ pass }) => Math.abs(pass.origin[0] + at.x) <= 30);
      expect(
        seen.map(({ turn }) => turn),
        `the row at ${lng}`,
      ).toEqual([lng < -1 ? -1 : 0]);
      expect(seen[0].pass.origin[0] + at.x).toBeCloseTo(lng, 4);
    });
    expect(internals.stats.chunksBuilt).toBe(chunksBuilt);
    held.on = false;
    settle(instance);
    expect(internals.stats.chunksBuilt).toBe(chunksBuilt + 1);
    expect(turnsBySide(drawsOf(instance))).toEqual({ 0: [0] });
    expect(builtIn(instance)).toBe(0);
  });
});

describe('the rows moved by a set', () => {
  /** Expects each draw of the frame to put the rows of a set where the operation moves them */
  function expectMoved(
    { instance, ids, mirrors }: Scene,
    draws: readonly Drawn[],
    moved: ReadonlyArray<readonly [number, number]>,
    line: number,
  ): void {
    moved.forEach(([i, landed]) => {
      const [at] = positionsOnGpu(instance, ids[i], mirrors);
      const kept = draws.filter((draw) => {
        const [x] = movedPlace(draw, at);
        const v = f(x + f(draw.pass.kMinusB));
        // The longitude from the center of the camera of the stored copy, and from the line
        const wanted = landed + 360 * (at.k + draw.turn);
        const fromCamera = wanted - draw.pass.baseCamera.offsetUniforms.centerLngLat[0];
        if (Math.abs(fromCamera) > 1) {
          expect(Math.abs(x)).toBeGreaterThan(1);
          return false;
        }
        expect(x).toBeCloseTo(fromCamera, 5);
        if (draw.pass.side !== 0) expect(v).toBeCloseTo(wanted - line, 5);
        return keeps(draw.pass, v);
      });
      expect(kept, `the row ${i}`).toHaveLength(1);
    });
  }

  for (const [name, view, sides] of [
    ['one copy a turn east of the stored one', [180.001, 180.021], [0]],
    ['two copies', ACROSS, [-1, 1]],
  ] as const) {
    it(`are drawn from the center of the stored copy, written once a frame: ${name}`, () => {
      const scene = sceneOf([point(-179.999), point(-179.998)], view, 14);
      const { instance, ids } = scene;
      instance.draw.selection.set('feature', ids);
      sketch(scene, ids, eastBy(1e-3));
      settle(instance);
      expect(new Set(drawsOf(instance).map(({ pass }) => pass.side))).toEqual(new Set(sides));
      // The values of the drawing are written once in a frame of a drag
      const { motion } = internalsOf(instance);
      const { values } = motion as unknown as { values: MotionUniformValues };
      const write = vi.spyOn(MotionUniformValues.prototype, 'writeSet');
      sketch(scene, ids, eastBy(2e-3));
      const draws = drawsOf(instance);
      expect(write.mock.contexts.filter((of) => of === values)).toHaveLength(1);
      write.mockRestore();
      expectMoved(
        scene,
        draws,
        [
          [0, -179.997],
          [1, -179.996],
        ],
        180,
      );
    });
  }

  it('are drawn by the pass of the side they come to, over the line from out of the view', () => {
    const scene = sceneOf([point(175)], [179, 181], 8);
    const { instance, ids } = scene;
    expect(drawsOf(instance)).toHaveLength(0);
    sketch(scene, ids, eastBy(5.5));
    settle(instance);
    const draws = drawsOf(instance);
    expect(draws.some(({ pass }) => pass.side === 1)).toBe(true);
    expectMoved(scene, draws, [[0, 180.5]], 180);
  });

  it('are drawn by the pass of the side they come to under stacked moves', () => {
    const scene = sceneOf(
      Array.from({ length: 300 }, (_, i) => point(175 + i * 1e-4)),
      [179, 181],
      8,
    );
    const { instance, ids } = scene;
    const { sketches } = instance.engine;
    const first = `${DRAW_PROPERTY_PREFIX}drag-1`;
    sketches.put({
      id: first,
      edit: { kind: 'transform', target: ids, operation: eastBy(3) },
      drag: { operationId: instance.store.createOperationId(), rows: null },
    });
    settle(instance);
    sketches.markBeingWritten(first);
    settle(instance);
    sketch(scene, ids, eastBy(2.5), `${DRAW_PROPERTY_PREFIX}drag-2`);
    settle(instance);
    const { unders } = internalsOf(instance).motion as unknown as { unders: unknown[][] };
    expect(unders.some((under) => under.length > 0)).toBe(true);
    const draws = drawsOf(instance);
    const [at] = positionsOnGpu(instance, ids[0], scene.mirrors);
    const set = unders.findIndex((under) => under.length > 0);
    const kept = draws.filter((draw) => {
      const values = { ...draw.motion.values, offsets: draw.offsets } as MotionUniformValues;
      const [x] = moveOffsetFloat32(values, motionSlotOf(set, true), [at.x, at.y]);
      const v = f(x + f(draw.pass.kMinusB));
      return Math.abs(v - 0.5) < 1e-3 && keeps(draw.pass, v);
    });
    expect(kept).toHaveLength(1);
    expect(kept[0].pass.side).toBe(1);
  });

  it('do not have their chunk built again in a drag when they alone come into the view', () => {
    const scene = sceneOf([point(139.7), point(-179.9)], [179.6, 180.4], 14);
    const { instance, ids } = scene;
    sketch(scene, [ids[1]], eastBy(-0.01));
    settle(instance);
    const { origin } = gpuOf(instance, ids[1]).data;
    const { stats } = internalsOf(instance);
    const { chunksBuilt } = stats;
    for (let step = 2; step < 30; step++) {
      sketch(scene, [ids[1]], eastBy(-0.01 * step));
      const draws = drawsOf(instance);
      for (const { gpu } of draws) expect(gpu.data.origin).toEqual(origin);
      expectMoved(scene, draws, [[1, -179.9 - 0.01 * step]], 180);
    }
    expect(stats.chunksBuilt).toBe(chunksBuilt);
  });
});

describe('a frame drawn once', () => {
  /** A render input of the globe (1), or on the way to it (below 1) */
  function globeInput(projectionTransition: number): CustomRenderMethodInput {
    const input = renderInput();
    const data = { ...input.defaultProjectionData, projectionTransition };
    return {
      ...input,
      shaderData: { variantName: 'globe', vertexShaderPrelude: '', define: '' },
      defaultProjectionData: data,
      getProjectionData: () => data,
    } as unknown as CustomRenderMethodInput;
  }

  /** Expects one draw of the chunk on the turn 0, the turn of each part taken back */
  function expectOnce(scene: Scene, input: CustomRenderMethodInput, lngs: readonly number[]) {
    const { instance, ids, mirrors } = scene;
    const draws = drawsOf(instance, input);
    expect(draws).toHaveLength(1);
    const [{ gpu, pass, turn, shifts }] = draws;
    expect(pass).toMatchObject({ mode: 'once', side: 0, b: 0, kMinusB: 0 });
    expect(turn).toBe(0);
    const [center] = pass.baseCamera.offsetUniforms.centerLngLat;
    const [lng] = gpu.data.origin;
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((i) => shifts[i * 2])).toEqual(
      [-4, -3, -2, -1, 0, 1, 2, 3].map((k) => f(lng - 360 * k - center)),
    );
    const turns = lngs.map((stored, i) => {
      const [at] = positionsOnGpu(instance, ids[i], mirrors as Mirrors);
      expect(f(at.x + shifts[(at.k + 4) * 2])).toBeCloseTo(stored - center, 4);
      return at.k;
    });
    return { gpu, turns };
  }

  const LNGS = [179.9999, -179.9998];

  it('draws a chunk packed across the antimeridian once, not built again: the whole world', () => {
    const scene = sceneOf(
      LNGS.map((lng) => point(lng)),
      ACROSS,
      16,
    );
    const { instance, ids } = scene;
    const before = gpuOf(instance, ids[0]);
    lookAt(instance, [-400, 400], 0);
    const { gpu, turns } = expectOnce(scene, renderInput(), LNGS);
    expect(gpu).toBe(before);
    expect(new Set(turns).size).toBe(2);
    expect(builtIn(instance)).toBe(0);
  });

  it('draws it once on the globe, and in two copies on the way to it, not built again between them', () => {
    const scene = sceneOf(
      LNGS.map((lng) => point(lng)),
      ACROSS,
      16,
    );
    const { instance, ids } = scene;
    // The rows are packed again for the globe when it comes, then about the ones west of the line
    settle(instance, () => instance.map.render(globeInput(0.5)));
    lookAt(instance, [179.99, 179.9999], 16);
    settle(instance, () => instance.map.render(globeInput(0.5)));
    expect(gpuOf(instance, ids[0]).data.origin[0]).toBeCloseTo(180, 1);
    lookAt(instance, ACROSS, 16);
    settle(instance, () => instance.map.render(globeInput(0.5)));
    const { stats } = internalsOf(instance);
    const { chunksBuilt } = stats;
    // The flat map mixed in has copies of the world (the globe alone has none)
    const half = drawsOf(instance, globeInput(0.5));
    expect(half).toHaveLength(2);
    expect(half.map(({ pass }) => pass.mode)).toEqual(['copies', 'copies']);
    const whole = expectOnce(scene, globeInput(1), LNGS);
    expect(new Set(whole.turns).size).toBe(2);
    expect(half.map(({ gpu }) => gpu)).toEqual([whole.gpu, whole.gpu]);
    expect(stats.chunksBuilt).toBe(chunksBuilt);
  });
});

describe('the terrain of the camera the rows are projected from', () => {
  it('is on while a pass of another copy draws them, and the one of the copy comes back', () => {
    const { instance } = sceneOf([point(179.9999), point(-179.9998)], ACROSS, 14);
    Object.assign(instance.map.map as object, {
      terrain: {
        exaggeration: 1,
        meshSize: 32,
        tileManager: {
          getRenderableTiles: () =>
            [
              [127, 0],
              [0, 1],
            ].map(([x, wrap]) => ({
              tileID: { canonical: { x, y: 63, z: 7 }, key: `7/${x}/63`, wrap },
            })),
        },
        getTerrainData: () => ({
          texture: {},
          u_terrain_matrix: new Float64Array(16).fill(1),
          u_terrain_unpack: [6553.6, 25.6, 0.1, 10000],
          u_terrain_dim: 512,
        }),
      },
      queryTerrainElevation: () => 100,
    });
    settle(instance);
    const { rows } = internalsOf(instance);
    const seen: Array<{ side: number; before: unknown; during: unknown[]; after: unknown }> = [];
    let during: unknown[] = [];
    const setUniforms = ProjectionUniformManager.prototype.setUniforms;
    vi.spyOn(ProjectionUniformManager.prototype, 'setUniforms').mockImplementation(function (
      this: ProjectionUniformManager,
      ...args
    ) {
      during.push(rows.terrain.renderState);
      return setUniforms.apply(this, args);
    });
    const drawRange = rows.drawRange.bind(rows);
    const bases = new Set<unknown>();
    vi.spyOn(rows, 'drawRange').mockImplementation((...args) => {
      const before = rows.terrain.renderState;
      during = [];
      const drawn = drawRange(...args);
      bases.add(args[10]?.baseCamera.terrainState);
      seen.push({
        side: args[10]?.side ?? 0,
        before,
        during: during.slice(),
        after: rows.terrain.renderState,
      });
      return drawn;
    });
    instance.map.render();
    expect(bases.size).toBe(1);
    const [base] = bases;
    expect(seen.map(({ side }) => side)).toEqual([-1, 1]);
    for (const { before, during: held, after } of seen) {
      expect(held.length).toBeGreaterThan(0);
      for (const state of held) expect(state).toBe(base);
      expect(after).toBe(before);
    }
    // The copy a turn east has a terrain of its own, placed from its camera
    expect(seen[0].before).toBe(base);
    expect(seen[1].before).not.toBe(base);
  });
});
