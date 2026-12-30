// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How the chunks of a set of rows are cut, looked at, built and drawn (`RowChunks`), over rows held
 * in a list: the ranges given whose rows are not looked at yet, the camera moving, the budget, a set
 * of one side and a set of two sides going from one drawing to another, the pictures of the points,
 * and the order of the drawing by kind
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it, vi } from 'vitest';
import type { Feature } from '../../store/types.js';
import { GpuLedger } from '../gpu-ledger.js';
import { NEUTRAL_DRAW_FACTORS } from '../renderers/draw-factors.js';
import type { RowStateTexture } from '../renderers/row-state.js';
import { type RowsChunkData, RowsPalette } from '../renderers/rows/rows-format.js';
import type { DrawnPictures } from '../renderers/rows/rows-pictures.js';
import { DRAPED_ROWS_PART, type RowsChunk } from '../renderers/rows/rows-renderer.js';
import { createChunkBuildBudget } from '../retained/chunk-scheduler.js';
import {
  type PreparedRanges,
  RowChunks,
  type RowChunksEnv,
  type RowChunksPass,
} from './row-chunks.js';
import {
  newRowSetSide,
  type RowChunk,
  type RowSet,
  RowSetDrawn,
  type RowsCut,
} from './row-sets.js';
import type { RowsToDraw } from './rows-to-draw.js';
import type { RowsStyles } from './table-collect.js';
import type { TableRunKind } from './table-partition.js';
import { listTurns } from './table-view-turns.js';

/** A row: its type, its place, and the kind it is drawn as where the drape does not paint */
interface Row {
  readonly type: string;
  readonly at: readonly [number, number];
  readonly kind: TableRunKind;
  /** The number of its picture (none when omitted) */
  readonly picture?: number;
}

interface Group {
  readonly rows: readonly Row[];
}

interface TestSet extends RowSet<Group> {
  readonly ranges: PreparedRanges | null;
  cut: RowsCut;
}

function point(x: number, kind: TableRunKind = 'rows'): Row {
  return { type: 'Point', at: [x, 0], kind };
}

/** What is drawn of the rows, from the list */
const ROWS: RowsToDraw<Group> = {
  lengthOf: (group) => group.rows.length,
  typeOf: (group, row) => group.rows[row].type,
  hasGeometry: () => true,
  geometryOf: (group, row) => ({
    reader: {
      type: 'Point',
      depth: 0,
      coords: Float64Array.from(group.rows[row].at),
      stride: 2,
      offsets: [],
      vertexStart: (at) => at,
      position: () => [...group.rows[row].at],
      coordinatesOf: () => group.rows[row].at,
    },
    at: 0,
  }),
  boxOf: (group, row, out) => {
    const [x, y] = group.rows[row].at;
    out.set([x, y, x, y]);
    return true;
  },
  numberOf: () => undefined,
  attributeOf: () => undefined,
  styleNumberOf: () => 0,
  styleOf: () => undefined,
  styleEpochOf: () => 0,
  pictureNumberOf: (group, row) => group.rows[row].picture ?? 0,
  featureIdOf: (_group, row) => String(row),
};

const BLACK = [0, 0, 0, 1];

/** The view the frames are drawn in: the rows from x = -10 to x = 10 */
const VIEW: BBox = [-10, -10, 10, 10];

/** Ranges of rows with the box of each (x from, x to; null for a range without a geometry) */
function rangesOf(
  offsets: readonly number[],
  boxes: readonly (readonly [number, number] | null)[],
): PreparedRanges {
  return {
    offsets,
    bounds: boxes.flatMap((box) => (box ? [box[0], 0, box[1], 0] : new Array(4).fill(Number.NaN))),
  };
}

/** The chunks of one set of rows, with what their drawing did */
function scene(
  rows: readonly Row[],
  ranges: PreparedRanges | null = null,
  sides: Pick<RowChunksEnv, 'bothSides'> = { bothSides: false },
  pictures?: DrawnPictures,
) {
  const drawn: string[] = [];
  const looked: number[] = [];
  const live = new Set<RowsChunk>();
  const picturesGiven: unknown[] = [];
  const queued = new Set<RowsChunk>();
  /** Whether the chunks of the frames the drape paints find no room */
  const refusing = { on: false };
  const renderer = {
    createChunk: (data: RowsChunkData, part = 'rows') => {
      const gpu = {
        data,
        part,
        uploaded: false,
        refused: refusing.on && part !== 'rows' ? 1 : 0,
        disposed: false,
      };
      live.add(gpu as unknown as RowsChunk);
      queued.add(gpu as unknown as RowsChunk);
      return gpu;
    },
    flushUploads: () => {
      for (const gpu of queued) gpu.uploaded = true;
      queued.clear();
    },
    disposeChunk: (gpu: RowsChunk) => {
      gpu.disposed = true;
      live.delete(gpu);
    },
    drawRange: ({ data }: RowsChunk, from: number, to: number, ...rest: unknown[]) => {
      drawn.push(`rows ${data.rowBase + from}-${data.rowBase + to}`);
      // (the pictures are the last of the parameters)
      picturesGiven.push(rest[8]);
    },
  } as unknown as RowChunksPass['rows'];
  const renderers = {
    styles: {
      getPointStyle: () => ({ fillColor: BLACK, strokeColor: BLACK, radius: 1, strokeWidth: 0 }),
    },
    point: {
      buildRetained: (points: unknown[], shape: string) => ({ points, shape }),
      drawRetained: ({ points, shape }: { points: unknown[]; shape: string }) => {
        drawn.push(`${shape} ${points.length}`);
      },
      disposeRetained: () => {},
    },
  } as unknown as RowChunksPass['renderers'];
  const styles = {
    slots: {
      point: () => ({ shape: 'circle', packed: new Float64Array(10).fill(5) }),
      ruleColorOf: () => null,
      // Nothing of a polygon is seen: it is packed without instances
      polygon: () => ({ hasStroke: false, fillColor: [0, 0, 0, 0] }),
    },
    palette: new RowsPalette(),
    point: () => null,
    marker: () => -1,
  } as unknown as RowsStyles<Group>;
  const set: TestSet = {
    ...newRowSetSide(),
    group: { rows },
    other: null,
    drawnIn: new RowSetDrawn(),
    ranges,
    cut: { drawing: 'one-draw', surfaceKind: 'flat', generation: 0 },
  };
  const stats = { rowsPacked: 0, chunksBuilt: 0 };
  const chunks = new RowChunks<Group, TestSet>(
    {
      rows: ROWS,
      cutOf: ({ cut }) => cut,
      rangesOf: (asked) => asked.ranges,
      kindOf: ({ group }, row) => {
        looked.push(row);
        return group.rows[row].kind;
      },
      stylesOf: () => styles,
      featureOf: ({ group }, row) =>
        ({
          id: String(row),
          type: 'Point',
          geometry: { type: 'Point', coordinates: group.rows[row].at },
          properties: {},
        }) as unknown as Feature,
      hidden: () => false,
      inView: ({ group }, row) => Math.abs(group.rows[row].at[0]) <= VIEW[2],
      textureOf: () => ({}) as RowStateTexture,
      turnsOf: (_set, chunk, frame) => {
        const out: number[] = [];
        listTurns(chunk, frame, null, out);
        return out;
      },
      motionOf: () => undefined,
      built: () => true,
      drawOne: (_set, row) => drawn.push(`one ${row}`),
      endOnes: () => {},
      ...(pictures && { picturesOf: () => pictures }),
    },
    { ledger: new GpuLedger(), stats, ...sides },
  );
  const pass = (bounds: BBox, ms: number, settled: boolean): void => {
    chunks.beginPass({
      projectionData: {} as RowChunksPass['projectionData'],
      zoom: 4,
      bounds,
      factors: NEUTRAL_DRAW_FACTORS,
      budget: createChunkBuildBudget(ms),
      settled,
      rows: renderer,
      renderers,
    });
    chunks.advance(set);
    for (const chunk of chunks.drawnChunks(set)) {
      chunks.drawRange(set, chunk, chunk.range.from, chunk.range.to);
    }
  };
  /** Draws a frame, a pass for each copy of the world in view, and gives what it drew */
  const frame = ({
    settled = true,
    ms = Number.POSITIVE_INFINITY,
    bounds = VIEW,
    copies = null as readonly BBox[] | null,
  } = {}): string[] => {
    drawn.length = 0;
    chunks.beginFrame();
    for (const copy of copies ?? [bounds]) pass(copy, ms, settled);
    return [...drawn];
  };
  return { chunks, set, frame, looked, live, stats, picturesGiven, refusing };
}

/** The rows of each chunk of a set, and whether they were looked at */
function rangesHeld(set: TestSet): string[] {
  return (set.chunks ?? []).map((chunk: RowChunk) => {
    const unseen = chunk.type === 'rows' && !chunk.seen;
    return `${unseen ? 'unseen' : chunk.range.kind} ${chunk.range.from}-${chunk.range.to}`;
  });
}

describe('the ranges given for a set', () => {
  const rows = [point(1), point(2, 'immediate'), point(3), point(100), point(101)];

  it('are looked at when they are in view, and give their place to the chunks of their rows', () => {
    const { frame, set, looked } = scene(
      rows,
      rangesOf(
        [0, 3, 5],
        [
          [1, 3],
          [100, 101],
        ],
      ),
    );
    expect(frame()).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
    expect(rangesHeld(set)).toEqual(['rows 0-1', 'immediate 1-2', 'rows 2-3', 'unseen 3-5']);
    expect(looked).toEqual([0, 1, 2]);
    // They are not looked at again
    expect(frame()).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
    expect(looked).toEqual([0, 1, 2]);
  });

  it('are the rows of the set: a range starts where it is given', () => {
    const { frame, set } = scene(
      rows,
      rangesOf(
        [0, 2, 3],
        [
          [100, 100],
          [3, 3],
        ],
      ),
    );
    expect(frame()).toEqual(['rows 2-3']);
    expect(rangesHeld(set)).toEqual(['unseen 0-2', 'rows 2-3']);
  });

  it('are left out when they hold no geometry', () => {
    const { frame, set } = scene(rows, rangesOf([0, 1, 3], [null, [2, 3]]));
    expect(frame()).toEqual(['one 1', 'rows 2-3']);
    expect(rangesHeld(set)).toEqual(['immediate 1-2', 'rows 2-3']);
  });

  it('are looked at and built a step at a time within the budget', () => {
    const { frame, chunks, looked } = scene(
      rows,
      rangesOf(
        [0, 3, 5],
        [
          [1, 3],
          [100, 101],
        ],
      ),
    );
    // One step in each frame: the look, then the build of each chunk
    expect(frame({ ms: 0 })).toEqual(['one 1']);
    expect(looked).toEqual([0, 1, 2]);
    expect(chunks.pending).toBe(true);
    expect(frame({ ms: 0 })).toEqual(['rows 0-1', 'one 1']);
    expect(chunks.pending).toBe(true);
    expect(frame({ ms: 0 })).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
    expect(frame({ ms: 0 })).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
    expect(chunks.pending).toBe(false);
  });
});

describe('while the camera moves', () => {
  it('nothing is looked at or built, and work is left', () => {
    const { frame, chunks, set, looked, stats } = scene(
      [point(1), point(2)],
      rangesOf([0, 2], [[1, 2]]),
    );
    expect(frame({ settled: false })).toEqual([]);
    expect(looked).toEqual([]);
    expect(rangesHeld(set)).toEqual(['unseen 0-2']);
    expect(chunks.pending).toBe(true);
    expect(frame()).toEqual(['rows 0-2']);
    expect(chunks.pending).toBe(false);
    // What is built is drawn
    expect(frame({ settled: false })).toEqual(['rows 0-2']);
    expect(stats.chunksBuilt).toBe(1);
  });

  it('a chunk to be built again is drawn as it was', () => {
    const { frame, chunks, set, stats, live } = scene([point(1)]);
    frame();
    chunks.invalidate(set, true);
    expect(frame({ settled: false })).toEqual(['rows 0-1']);
    expect(stats.chunksBuilt).toBe(1);
    expect(frame()).toEqual(['rows 0-1']);
    expect(stats.chunksBuilt).toBe(2);
    expect(live.size).toBe(1);
  });
});

describe('a surface that changes', () => {
  it('has the rows of the chunks checked against it once the camera is still', () => {
    const { frame, chunks } = scene([point(1)]);
    frame();
    let checks = 0;
    chunks.cuts.outdated = () => checks === 0;
    chunks.cuts.check = () => {
      checks++;
      return 'same';
    };
    expect(frame({ settled: false })).toEqual(['rows 0-1']);
    expect(checks).toBe(0);
    expect(chunks.pending).toBe(true);
    expect(frame()).toEqual(['rows 0-1']);
    expect(checks).toBe(1);
    expect(chunks.pending).toBe(false);
  });
});

describe('a set that goes from one drawing to another', () => {
  const rows = [point(1), { ...point(2), type: 'Polygon' }, point(3, 'immediate')];
  const draped: RowsCut = { drawing: 'draped', surfaceKind: 'terrain', generation: 1 };

  it('of one side draws the chunks before until those of the other drawing are built', () => {
    const { frame, set, chunks, live } = scene(rows, rangesOf([0, 3], [[1, 3]]));
    expect(frame()).toEqual(['rows 0-2', 'one 2']);
    const [before] = live;
    set.cut = draped;
    expect(frame({ settled: false })).toEqual(['rows 0-2', 'one 2']);
    expect(live).toEqual(new Set([before]));
    expect(chunks.pending).toBe(true);
    expect(frame()).toEqual(['rows 0-2', 'one 2']);
    expect(set.retiring).toBeNull();
    expect(set.other).toBeNull();
    expect(before.disposed).toBe(true);
    expect(live.size).toBe(1);
    // A chunk of a set of one side is not under the part that gives way
    expect([...live][0].part).toBe('rows');
  });

  it('of one side goes on drawing the chunks built when it changes again before the new are', () => {
    const { frame, set, live } = scene(rows, rangesOf([0, 3], [[1, 3]]));
    frame();
    const [before] = live;
    set.cut = draped;
    frame({ settled: false });
    set.cut = { drawing: 'one-draw', surfaceKind: 'flat', generation: 2 };
    expect(frame({ settled: false })).toEqual(['rows 0-2', 'one 2']);
    set.cut = { ...set.cut, generation: 3 };
    expect(frame({ settled: false })).toEqual(['rows 0-2', 'one 2']);
    expect(live).toEqual(new Set([before]));
    expect(frame()).toEqual(['rows 0-2', 'one 2']);
    expect(before.disposed).toBe(true);
    expect(live.size).toBe(1);
  });

  it('of one side lets go of the new chunks built when it is cut again before the others are', () => {
    const { frame, set, live } = scene([point(1), point(2, 'immediate'), point(3)]);
    frame();
    const before = [...live];
    set.cut = { ...set.cut, generation: 1 };
    // The cut is a step, then the build of each chunk is
    frame({ ms: 0 });
    frame({ ms: 0 });
    expect(live.size).toBe(3);
    set.cut = { ...set.cut, generation: 2 };
    expect(frame({ settled: false })).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
    expect([...live]).toEqual(before);
    expect(frame()).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
    expect(before.every(({ disposed }) => disposed)).toBe(true);
    expect(live.size).toBe(2);
  });

  it('of one side not built in view yet draws the new chunks as they are built', () => {
    const { frame, set, live } = scene([point(1), point(2, 'immediate'), point(3)]);
    frame({ ms: 0 });
    const before = [...live];
    expect(before).toHaveLength(1);
    set.cut = { ...set.cut, generation: 1 };
    for (let i = 0; i < 2; i++) frame({ ms: 0 });
    expect(before[0].disposed).toBe(true);
    expect(set.retiring).toBeNull();
    // One of the two new chunks is built, and drawn
    expect(live.size).toBe(1);
    expect(frame({ settled: false })).toEqual(['rows 0-1', 'one 1']);
    expect(frame()).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
  });

  it('of one side not built in view yet keeps what is built while the camera moves', () => {
    const { frame, set, live } = scene([point(1), point(2, 'immediate'), point(3)]);
    frame({ ms: 0 });
    const before = [...live];
    set.cut = { ...set.cut, generation: 1 };
    expect(frame({ settled: false })).toEqual(['rows 0-1', 'one 1']);
    expect([...live]).toEqual(before);
    expect(frame()).toEqual(['rows 0-1', 'one 1', 'rows 2-3']);
    expect(before[0].disposed).toBe(true);
  });

  it('of two sides keeps the chunks of each, and builds none again', () => {
    const { frame, set, chunks, live, stats } = scene(rows, null, { bothSides: true });
    const flat = set.cut;
    expect(frame()).toEqual(['rows 0-2', 'one 2']);
    set.cut = { ...draped, generation: 0 };
    expect(frame()).toEqual(['rows 0-2', 'one 2']);
    expect([...live].map(({ part }) => part)).toEqual(['rows', DRAPED_ROWS_PART]);
    set.cut = flat;
    frame();
    expect(stats.chunksBuilt).toBe(2);
    chunks.releaseDraped(set, false);
    expect(set.other).toBeNull();
    expect([...live].map(({ part }) => part)).toEqual(['rows']);
    chunks.release(set);
    expect(live.size).toBe(0);
  });
});

describe('a set of two sides', () => {
  const rows = [point(1), point(2, 'immediate'), point(3)];
  const whole = ['rows 0-1', 'one 1', 'rows 2-3'];

  it('is cut and built the first time within the budget', () => {
    const { frame, set, chunks } = scene(rows, null, { bothSides: true });
    // One step a frame: the cut, then a chunk at a time
    frame({ ms: 0 });
    expect(chunks.pending).toBe(true);
    expect(set.shown).toBe(false);
    let frames = 1;
    while (chunks.pending && frames < 10) {
      frame({ ms: 0 });
      frames++;
    }
    expect(frames).toBeGreaterThan(1);
    expect(set.shown).toBe(true);
    expect(frame({ ms: 0 })).toEqual(whole);
  });

  it('is built whole, whatever the budget, on the side that takes over from the one shown', () => {
    const { frame, set } = scene(rows, null, { bothSides: true });
    const flat = set.cut;
    frame();
    expect(set.shown).toBe(true);
    set.cut = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 };
    expect(frame({ ms: 0 })).toEqual(whole);
    expect(set.shown).toBe(true);
    set.cut = flat;
    expect(frame({ ms: 0 })).toEqual(whole);
  });

  it('is built whole on the side that takes over while the other is built: some rows were drawn', () => {
    const { frame, set } = scene(rows, null, { bothSides: true });
    frame({ ms: 0 });
    expect(frame({ ms: 0 })).not.toEqual([]);
    expect(set.shown).toBe(false);
    set.cut = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 };
    expect(frame({ ms: 0 })).toEqual(whole);
  });

  it('is built whole when the drape stops painting rows of it, cut for the drape or not', () => {
    const area: Row = { ...point(2), type: 'Polygon' };
    const draped = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 } as const;
    const flat = { drawing: 'one-draw', surfaceKind: 'flat', generation: 0 } as const;
    const painted = scene([area, ...rows], null, { bothSides: true });
    painted.set.cut = draped;
    painted.frame({ ms: 0 });
    painted.set.cut = flat;
    painted.frame({ ms: 0 });
    expect(painted.set.shown).toBe(true);
    // The points were not drawn yet, and the drape paints none
    const pointsOnly = scene([point(1), point(3)], null, { bothSides: true });
    pointsOnly.set.cut = draped;
    pointsOnly.frame({ ms: 0 });
    pointsOnly.set.cut = flat;
    pointsOnly.frame({ ms: 0 });
    expect(pointsOnly.set.shown).toBe(false);
  });

  it('is built whole when the chunks of the frames the drape paints are let go', () => {
    const { frame, set, chunks } = scene(rows, null, { bothSides: true });
    set.cut = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 };
    frame();
    set.cut = { drawing: 'one-draw', surfaceKind: 'terrain', generation: 0 };
    chunks.releaseDraped(set, true);
    expect(frame({ ms: 0 })).toEqual(whole);
  });

  const draped = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 } as const;
  const flat = { drawing: 'one-draw', surfaceKind: 'flat', generation: 0 } as const;
  const there: BBox = [90, -10, 110, 10];
  /** Rows here and there, in chunks of their own */
  const apart = [point(1), point(2, 'immediate'), point(100), point(3, 'immediate'), point(101)];

  it('is built whole on a side built for another view, when it takes over in this one', () => {
    const { frame, set } = scene(apart, null, { bothSides: true });
    frame();
    set.cut = draped;
    frame();
    expect(frame({ bounds: there })).toContain('rows 2-3');
    set.cut = flat;
    const back = frame({ ms: 0, bounds: there });
    expect(back).toContain('rows 2-3');
    expect(back).toContain('rows 4-5');
  });

  it('is built whole on a side left in the middle of a new cut', () => {
    const { frame, set } = scene(rows, null, { bothSides: true });
    frame();
    const onTerrain = { drawing: 'one-draw', surfaceKind: 'terrain', generation: 1 } as const;
    set.cut = onTerrain;
    frame({ ms: 0 });
    expect(set.retiring).not.toBeNull();
    set.cut = { ...draped, generation: 1 };
    expect(frame()).toEqual(whole);
    set.cut = onTerrain;
    expect(frame({ ms: 0 })).toEqual(whole);
  });

  it('goes on with the side built before, when that of the drape is let go', () => {
    const { frame, set, chunks, stats } = scene(rows, null, { bothSides: true });
    frame();
    set.cut = draped;
    frame();
    const { chunksBuilt } = stats;
    set.cut = flat;
    chunks.releaseDraped(set, true);
    expect(frame({ ms: 0 })).toEqual(whole);
    expect(stats.chunksBuilt).toBe(chunksBuilt);
    set.cut = draped;
    expect(frame({ ms: 0 })).toEqual(whole);
  });

  it('is cut within the budget when the drape painted rows out of view only', () => {
    const far = { ...point(100), type: 'Polygon' as const };
    const { frame, set } = scene([far, point(101)], null, { bothSides: true });
    set.cut = draped;
    frame({ ms: 0 });
    set.cut = flat;
    const cut = vi.spyOn(set.drawnIn, 'onOtherSide');
    frame({ ms: 0 });
    expect(cut.mock.results.map(({ value }) => value)).toEqual([false]);
  });

  it('builds the other side within the budget for a chunk refused before it was drawn', () => {
    const near = [point(1), point(2, 'immediate'), point(3)];
    const { frame, set, refusing } = scene(near, null, { bothSides: true });
    set.cut = draped;
    // The first chunk is drawn, the second finds no room
    let drawn = frame({ ms: 0 });
    for (let i = 0; i < 9 && !drawn.includes('rows 0-1'); i++) drawn = frame({ ms: 0 });
    expect(drawn).not.toContain('rows 2-3');
    refusing.on = true;
    expect(frame({ ms: 0 })).not.toContain('rows 2-3');
  });

  it('draws a chunk of a new cut refused from the other side at once: its rows were drawn', () => {
    const { frame, set, refusing } = scene([point(1), point(3)], null, { bothSides: true });
    set.cut = draped;
    expect(frame()).toEqual(['rows 0-2']);
    set.cut = { ...draped, generation: 1 };
    refusing.on = true;
    for (let i = 0; i < 6; i++) expect(frame({ ms: 0 })).toEqual(['rows 0-2']);
    expect(set.retiring).toBeNull();
  });

  it('goes on with the chunks of a whole cut while two newer ones follow each other', () => {
    const { frame, set } = scene(rows, null, { bothSides: true });
    frame();
    for (let generation = 1; generation < 4; generation++) {
      set.cut = { ...flat, generation };
      expect(frame({ ms: 0 })).toEqual(whole);
      expect(frame({ ms: 0 })).toEqual(whole);
    }
    expect(frame()).toEqual(whole);
    expect(set.retiring).toBeNull();
  });

  it('draws chunks refused after they were drawn from the other side, on both copies', () => {
    const { frame, set, live } = scene(apart, null, { bothSides: true });
    const copies = [VIEW, there];
    set.cut = draped;
    const all = frame({ copies });
    expect(all).toEqual(expect.arrayContaining(['rows 0-1', 'rows 2-3', 'rows 4-5']));
    for (const gpu of live) Object.assign(gpu, { refused: 1 });
    expect(frame({ ms: 0, copies })).toEqual(all);
  });

  it('is built whole on the other side for a set built whole, refused before it was drawn', () => {
    const { frame, set, chunks, refusing } = scene([point(1), point(3)], null, { bothSides: true });
    set.cut = draped;
    refusing.on = true;
    // A first pass gives what the chunks are built with
    chunks.beginFrame();
    frame({ bounds: there });
    chunks.release(set);
    chunks.buildWhole(set);
    expect(frame({ ms: 0 })).toEqual(['rows 0-2']);
  });

  it('is built whole when it takes the place of rows drawn on the other side', () => {
    const { frame, set } = scene(rows, null, { bothSides: true });
    set.drawnIn.tookPlace(0, false, []);
    set.cut = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 };
    expect(frame({ ms: 0 })).toEqual(whole);
  });

  it('draws a chunk refused from the other side, within the budget unless it was drawn', () => {
    const draped = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 } as const;
    const refuse = (live: Set<RowsChunk>) => {
      for (const gpu of live) if (gpu.part !== 'rows') Object.assign(gpu, { refused: 1 });
    };
    const points = [point(1), point(3)];
    // Refused in the first frame it would be drawn in
    const first = scene(points, null, { bothSides: true });
    first.set.cut = draped;
    first.refusing.on = true;
    first.frame({ ms: 0 });
    first.frame({ ms: 0 });
    expect(first.set.other?.shown ?? false).toBe(false);
    // Drawn, then refused
    const later = scene(points, null, { bothSides: true });
    later.set.cut = draped;
    expect(later.frame()).toEqual(['rows 0-2']);
    refuse(later.live);
    expect(later.frame({ ms: 0 })).toEqual(['rows 0-2']);
    expect(later.set.other?.shown).toBe(true);
  });

  it('is built within the budget on a side that takes over from one that drew nothing', () => {
    const { frame, set } = scene([point(1), point(3)], null, { bothSides: true });
    frame({ ms: 0 });
    expect(set.shown).toBe(false);
    set.cut = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 };
    expect(frame({ ms: 0 })).toEqual([]);
    expect(frame()).toEqual(['rows 0-2']);
  });
});

describe('the pictures of the points', () => {
  const rows: Row[] = [
    { ...point(1), picture: 3 },
    { ...point(2), type: 'Polygon' },
    { ...point(3), picture: 1 },
    { ...point(100), picture: 2 },
  ];
  const one = { bothSides: false };

  it('are given to the draws of the chunks, by the host that has any', () => {
    const pictures = {} as DrawnPictures;
    const pictured = scene(rows, null, one, pictures);
    pictured.frame();
    expect(pictured.picturesGiven).toHaveLength(1);
    expect(pictured.picturesGiven[0]).toBe(pictures);
    const plain = scene(rows);
    plain.frame();
    expect(plain.picturesGiven).toEqual([null]);
  });

  it('are listed by the chunks, those of the frames the drape paints too', () => {
    const { frame, set, live } = scene(rows, null, one, {} as DrawnPictures);
    const listed = () => [...live].map(({ data }) => [...(data.pictures?.numbers ?? [])]);
    frame();
    expect(listed()).toEqual([[3, 1, 2]]);
    set.cut = { drawing: 'draped', surfaceKind: 'terrain', generation: 1 };
    frame();
    expect(listed()).toEqual([[3, 1, 2]]);
  });

  it('are asked for by the chunks built in the view of the pass', () => {
    const ranges = rangesOf(
      [0, 2, 3, 4],
      [
        [1, 2],
        [3, 3],
        [100, 100],
      ],
    );
    const { frame, set, chunks, live } = scene(rows, ranges);
    frame({ settled: false });
    expect(chunks.chunksInView(set)).toEqual([]);
    frame();
    expect(chunks.chunksInView(set)).toEqual([...live]);
    expect(chunks.chunksInView(set).map(({ data }) => [...(data.pictures?.numbers ?? [])])).toEqual(
      [[3], [1]],
    );
    // Built, and out of the view of another pass
    frame({ bounds: [2.5, -10, 10, 10] });
    expect(chunks.chunksInView(set).map(({ data }) => [...(data.pictures?.numbers ?? [])])).toEqual(
      [[1]],
    );
    expect(live.size).toBe(2);
  });

  it('are those of the chunks a chunk that cannot be drawn borrows from the other side', () => {
    const { frame, set, chunks, live } = scene(
      [point(1), { ...point(3), picture: 2 }],
      null,
      { bothSides: true },
      {} as DrawnPictures,
    );
    const drawnFrom = () => chunks.chunksToDraw(set);
    set.cut = { drawing: 'draped', surfaceKind: 'terrain', generation: 0 };
    expect(frame()).toEqual(['rows 0-2']);
    const own = [...live].filter(({ part }) => part !== 'rows');
    expect(own).toHaveLength(1);
    expect(drawnFrom()).toEqual(own);
    // Refused after it was drawn: its rows are drawn from the chunks of the pass over the map
    Object.assign(own[0], { refused: 1 });
    expect(frame({ ms: 0 })).toEqual(['rows 0-2']);
    const lent = [...live].filter(({ part }) => part === 'rows');
    expect(lent).toHaveLength(1);
    expect(drawnFrom()).toEqual(lent);
    expect([...(lent[0].data.pictures?.numbers ?? [])]).toEqual([2]);
  });
});

describe('the drawing by kind', () => {
  it('draws the runs of rows of each kind in the order of the rows', () => {
    const rows = [
      point(1, 'point-circle'),
      point(2, 'point-circle'),
      point(3, 'immediate'),
      point(4, 'point-square'),
      point(5, 'point-circle'),
    ];
    const { frame, set } = scene(rows, rangesOf([0, 5], [[1, 5]]));
    set.cut = { drawing: 'by-kind', surfaceKind: 'flat', generation: 0 };
    expect(frame()).toEqual(['circle 2', 'one 2', 'square 1', 'circle 1']);
    expect(frame({ settled: false })).toEqual(['circle 2', 'one 2', 'square 1', 'circle 1']);
  });
});
