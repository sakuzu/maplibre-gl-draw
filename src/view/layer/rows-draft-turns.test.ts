// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns the parts of the rows are packed on, and the box of the parts on them: how the arrays
 * of a chunk take them while it is packed, how a chunk keeps them and takes those of a row written
 * into it, and when a write of the positions alone is refused
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BBox } from '../../geometry/types.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createCountedInstance, createCountingGL } from '../../test-utils.js';
import { GpuLedger } from '../gpu-ledger.js';
import {
  ROWS_KIND,
  ROWS_TURNS_MIXED,
  RowsPalette,
  readRowsInstance,
} from '../renderers/rows/rows-format.js';
import { RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { RowCoordsDraft, RowsDraft } from './rows-draft.js';

const EMPTY = [Infinity, Infinity, -Infinity, -Infinity];

/** Adds a point to a row, with its coordinate */
function point(draft: RowsDraft, row: number): void {
  draft.instance(ROWS_KIND.point, row, draft.coord(0, 0), -1, -1, -1);
}

/** Ends a row of a draft, as its packing does */
function endRow(draft: RowsDraft, row: number): void {
  const at = row - draft.rowBase + 1;
  draft.rowFirst[at] = draft.instanceCount;
  draft.coordFirst[at] = draft.coordCount;
}

/** A draft of rows whose parts are one point each, on the turns given */
function draftOf(
  rowBase: number,
  rows: ReadonlyArray<ReadonlyArray<{ k: number; box: BBox | null }>>,
  palette: RowsPalette,
): RowsDraft {
  const draft = new RowsDraft(rows.length, rowBase, undefined, palette);
  rows.forEach((parts, i) => {
    for (const { k, box } of parts) {
      draft.part(k, box);
      point(draft, rowBase + i);
    }
    endRow(draft, rowBase + i);
  });
  return draft;
}

/** The turns of the instances of a chunk packed */
function turnsOfInstances(data: { instances: Float32Array; instanceCount: number }): number[] {
  return Array.from(
    { length: data.instanceCount },
    (_, i) => readRowsInstance(data.instances, i).k,
  );
}

describe('the turns of the rows packed', () => {
  it('are carried by the instances after each part, and are those of the rows', () => {
    const palette = new RowsPalette();
    const draft = new RowsDraft(4, 10, undefined, palette);
    draft.part(1, null);
    point(draft, 10);
    point(draft, 10);
    draft.part(-4, null);
    point(draft, 11);
    // (the row 12 has no instance)
    draft.part(3, null);
    point(draft, 13);
    const data = draft.finish([0, 0], palette);
    expect(turnsOfInstances(data)).toEqual([1, 1, -4, 3]);
    expect([...data.turns]).toEqual([1, -4, 0, 3]);
  });

  it('are marked as mixed for a row whose parts are on more than one turn', () => {
    const palette = new RowsPalette();
    const part = (k: number) => ({ k, box: null });
    const data = draftOf(
      0,
      [[part(0), part(1)], [part(1), part(0), part(1)], [part(1)], [part(-1), part(-1)]],
      palette,
    ).finish([0, 0], palette);
    expect(turnsOfInstances(data)).toEqual([0, 1, 1, 0, 1, 1, -1, -1]);
    expect([...data.turns]).toEqual([ROWS_TURNS_MIXED, ROWS_TURNS_MIXED, 1, -1]);
    expect(ROWS_TURNS_MIXED).toBe(-128);
  });

  it('are 0 when no part is given', () => {
    const palette = new RowsPalette();
    const draft = new RowsDraft(2, 5, undefined, palette);
    point(draft, 5);
    point(draft, 6);
    const data = draft.finish([0, 0], palette);
    expect(turnsOfInstances(data)).toEqual([0, 0]);
    expect([...data.turns]).toEqual([0, 0]);
  });
});

describe('the box of the parts packed', () => {
  it('is that of the boxes given, with half of the width of the widest', () => {
    const palette = new RowsPalette();
    const draft = new RowsDraft(1, 0, undefined, palette);
    draft.part(0, [170, -5, 180, 10]);
    draft.part(1, [181, -20, 185, 0]);
    draft.part(1, null);
    const data = draft.finish([180, 0], palette);
    expect([...data.packedBounds]).toEqual([170, -20, 185, 10]);
    expect(data.partHalfWidth).toBe(5);
  });

  it('is empty when no part gives one', () => {
    const palette = new RowsPalette();
    const draft = new RowsDraft(1, 0, undefined, palette);
    draft.part(1, null);
    const data = draft.finish([0, 0], palette);
    expect([...data.packedBounds]).toEqual(EMPTY);
    expect(data.partHalfWidth).toBe(0);
  });
});

describe('a row written into a chunk', () => {
  /** A renderer, and a chunk of three rows from the row 7: of two points, one point and one */
  function chunkOfRows() {
    const rows = new RowsRenderer(createCountingGL().gl, new GpuLedger());
    const palette = new RowsPalette();
    const box: BBox = [10, 0, 12, 1];
    const data = draftOf(
      7,
      [
        [
          { k: 0, box },
          { k: 0, box },
        ],
        [{ k: 0, box }],
        [{ k: -1, box }],
      ],
      palette,
    ).finish([0, 0], palette);
    const chunk = rows.createChunk(data);
    /** Writes the row 7, or the row of the number given */
    const write = (parts: ReadonlyArray<{ k: number; box: BBox | null }>, row = 7) =>
      rows.patchRows(chunk, row - 7, draftOf(row, [parts], palette).finish([0, 0], palette));
    return { data, chunk, write, rows, palette };
  }

  it('starts from what the rows were packed with', () => {
    const { chunk, data } = chunkOfRows();
    expect([...chunk.data.turns]).toEqual([0, 0, -1]);
    expect([...chunk.data.packedBounds]).toEqual([10, 0, 12, 1]);
    expect(chunk.data.partHalfWidth).toBe(1);
    expect(chunk.data.turns).toBe(data.turns);
    expect(chunk.data.packedBounds).toBe(data.packedBounds);
  });

  it('gives the chunk its turn, and widens the box of the parts and the half width', () => {
    const { chunk, data, write } = chunkOfRows();
    const bounds = chunk.data.packedBounds;
    const two = [
      { k: 1, box: [180, -3, 190, 0] as BBox },
      { k: 1, box: null },
    ];
    expect(write(two)).toBe(true);
    expect([...chunk.data.turns]).toEqual([1, 0, -1]);
    expect(chunk.data.packedBounds).toBe(bounds);
    expect([...bounds]).toEqual([10, -3, 190, 1]);
    expect(chunk.data.partHalfWidth).toBe(5);
    expect(turnsOfInstances(data)).toEqual([1, 1, 0, -1]);
    // A narrower box inside leaves both as they are
    expect(write([{ k: 2, box: [20, 0, 21, 0] }], 8)).toBe(true);
    expect([...chunk.data.turns]).toEqual([1, 2, -1]);
    expect([...bounds]).toEqual([10, -3, 190, 1]);
    expect(chunk.data.partHalfWidth).toBe(5);
  });

  it('gives the chunk the turn of each row when more than one is written at once', () => {
    const { chunk, data, rows, palette } = chunkOfRows();
    // The rows 7 (with one point fewer than its place holds) and 8
    const patch = draftOf(
      7,
      [[{ k: 2, box: [700, 0, 704, 1] }], [{ k: -4, box: [-1_440, -8, -1_438, 0] }]],
      palette,
    ).finish([0, 0], palette);
    expect(rows.patchRows(chunk, 0, patch)).toBe(true);
    expect([...chunk.data.turns]).toEqual([2, -4, -1]);
    expect(turnsOfInstances(data)).toEqual([2, 2, -4, -1]);
    expect([...chunk.data.packedBounds]).toEqual([-1_440, -8, 704, 1]);
    expect(chunk.data.partHalfWidth).toBe(2);
  });

  it('marks a row whose parts are on more than one turn', () => {
    const { chunk, write } = chunkOfRows();
    const parts = [
      { k: 0, box: null },
      { k: 1, box: null },
    ];
    expect(write(parts)).toBe(true);
    expect([...chunk.data.turns]).toEqual([ROWS_TURNS_MIXED, 0, -1]);
  });

  it('gives its turn to the instances it no longer fills', () => {
    const { data, write } = chunkOfRows();
    expect(write([{ k: 3, box: null }])).toBe(true);
    expect(readRowsInstance(data.instances, 0)).toMatchObject({ kind: ROWS_KIND.point, k: 3 });
    expect(readRowsInstance(data.instances, 1)).toMatchObject({
      kind: ROWS_KIND.fill,
      row: 7,
      k: 3,
    });
  });

  it('leaves its instances and its turn at 0 when it has none any more', () => {
    const { chunk, data, write } = chunkOfRows();
    expect(write([], 9)).toBe(true);
    expect(readRowsInstance(data.instances, 3)).toMatchObject({
      kind: ROWS_KIND.fill,
      row: 9,
      k: 0,
    });
    expect([...chunk.data.turns]).toEqual([0, 0, 0]);
  });

  it('changes nothing when it does not fit its place', () => {
    const { chunk, write } = chunkOfRows();
    const part = { k: 1, box: [180, -3, 190, 0] as BBox };
    expect(write([part, part], 8)).toBe(false);
    expect([...chunk.data.turns]).toEqual([0, 0, -1]);
    expect([...chunk.data.packedBounds]).toEqual([10, 0, 12, 1]);
    expect(chunk.data.partHalfWidth).toBe(1);
  });
});

describe('a write of the positions of a row alone', () => {
  /** Packs parts of two coordinates each, and gives what is handed on of their coordinates */
  function written(turns: readonly number[], turnHeld?: number) {
    const handed: number[] = [];
    const draft = new RowCoordsDraft(0, turns.length * 2, (n) => handed.push(n), turnHeld);
    let source = 0;
    for (const k of turns) {
      draft.part(k, [k * 360, 0, k * 360 + 2, 1]);
      draft.coord(0, 0, source++);
      draft.coord(1, 1, source++);
    }
    return { handed, draft };
  }

  it('hands on the coordinates of parts on the turn of the row, with their box', () => {
    const { handed, draft } = written([1, 1], 1);
    expect(draft.refused).toBe(false);
    expect(handed).toEqual([0, 1, 2, 3]);
    expect([...draft.packedBounds]).toEqual([360, 0, 362, 1]);
    expect(draft.partHalfWidth).toBe(1);
  });

  it('is refused from the first part on another turn, whatever follows', () => {
    const { handed, draft } = written([0, 1, 0], 0);
    expect(draft.refused).toBe(true);
    expect(handed).toEqual([0, 1]);
  });

  it('is refused whole for a row on more than one turn', () => {
    const { handed, draft } = written([0, 1], ROWS_TURNS_MIXED);
    expect(draft.refused).toBe(true);
    expect(handed).toEqual([]);
  });

  it('is not refused when the turn of the row is not given', () => {
    const { handed, draft } = written([0, 1]);
    expect(draft.refused).toBe(false);
    expect(handed).toEqual([0, 1, 2, 3]);
  });
});

describe('the parts of the rows of each type', () => {
  let destroy: (() => void) | null = null;

  afterEach(() => {
    destroy?.();
    destroy = null;
    vi.restoreAllMocks();
  });

  /** The parts, the coordinates and the instances of a feature in the order it packs them */
  function packingOf(type: string, geometry: object, properties: object = {}): string {
    const calls: string[] = [];
    const proto = RowsDraft.prototype;
    for (const [name, letter] of [
      ['part', 'P'],
      ['coord', 'c'],
      ['instance', 'i'],
    ] as const) {
      const original = proto[name] as (...args: unknown[]) => unknown;
      vi.spyOn(proto, name).mockImplementation(function (this: RowsDraft, ...args: unknown[]) {
        calls.push(letter);
        return original.apply(this, args);
      } as never);
    }
    const instance = createCountedInstance();
    destroy = () => instance.draw.destroy();
    instance.draw.features.createMany([{ type, geometry, properties }] as never);
    for (let frame = 0; frame < 60; frame++) {
      instance.map.render();
      if (!instance.draw.hasPendingWork()) break;
    }
    // Each run of coordinates and of instances as one
    return calls.join('').replace(/c+/g, 'c').replace(/i+/g, 'i');
  }

  const square = (x: number) => [
    [
      [x, 0],
      [x + 0.1, 0],
      [x + 0.1, 0.1],
      [x, 0],
    ],
  ];

  it('start before their coordinates: each point, each line, each polygon', () => {
    const line = [
      [0, 0],
      [0.1, 0.1],
    ];
    const cases: Array<[string, object, string]> = [
      ['Point', { type: 'Point', coordinates: [0, 0] }, 'Pci'],
      ['MultiPoint', { type: 'MultiPoint', coordinates: line }, 'PciPci'],
      ['LineString', { type: 'LineString', coordinates: line }, 'Pci'],
      ['MultiLineString', { type: 'MultiLineString', coordinates: [line, line] }, 'PciPci'],
      ['Polygon', { type: 'Polygon', coordinates: square(0) }, 'Pci'],
      ['MultiPolygon', { type: 'MultiPolygon', coordinates: [square(0), square(0.2)] }, 'PciPci'],
    ];
    for (const [type, geometry, packing] of cases) {
      expect([type, packingOf(type, geometry)]).toEqual([type, packing]);
      destroy?.();
      destroy = null;
      vi.restoreAllMocks();
    }
  });

  it('are one for a Circle, started before its center', () => {
    const radius = { [`${DRAW_PROPERTY_PREFIX}radiusMeters`]: 300 };
    expect(packingOf('Circle', { type: 'Point', coordinates: [0, 0] }, radius)).toBe('Pci');
  });
});
