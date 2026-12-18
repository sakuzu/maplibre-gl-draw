// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The log of the rows updated while sketches are shown (`updated-rows.ts`), and what the sizes of
 * the rows of a target read of it (`drawn-hits.ts`): after a change that only updated rows, the
 * rows it updated alone are read again; after a change that breaks the log (rows created), or once
 * the log let go of the changes since the sizes were counted (more rows than it holds), the sizes
 * are counted again whole.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../index.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { SketchChange, SketchLayerChange } from './sketches.js';
import { UpdatedRows } from './updated-rows.js';

/** A change that wrote rows of one layer */
function change(
  updated: number[],
  created: number[] = [],
  options: { reset?: boolean; createsFeatures?: boolean } = {},
): SketchChange {
  const layer = {
    created: Int32Array.from(created),
    updated: Int32Array.from(updated),
    deleted: new Int32Array(0),
  } as unknown as SketchLayerChange;
  return {
    operationId: 1,
    reset: options.reset ?? false,
    createsFeatures: options.createsFeatures ?? false,
    layers: () => [layer],
  };
}

const rowsOf = (logged: readonly Int32Array[] | null) =>
  logged === null ? null : logged.flatMap((refs) => [...refs]).sort((a, b) => a - b);

describe('the log of the rows updated', () => {
  it('gives the rows updated after a mark', () => {
    const log = new UpdatedRows();
    const start = log.mark;
    log.read(change([1, 2]));
    const between = log.mark;
    log.read(change([3]));
    expect(rowsOf(log.since(start))).toEqual([1, 2, 3]);
    expect(rowsOf(log.since(between))).toEqual([3]);
    expect(rowsOf(log.since(log.mark))).toEqual([]);
  });

  it('gives nothing from before a change that created rows, brought rows back or replaced the document', () => {
    for (const breaking of [
      change([], [9]),
      change([4], [], { createsFeatures: true }),
      change([4], [], { reset: true }),
    ]) {
      const log = new UpdatedRows();
      const start = log.mark;
      log.read(change([1]));
      log.read(breaking);
      expect(log.since(start), 'from before the break').toBeNull();
      const after = log.mark;
      log.read(change([5]));
      expect(rowsOf(log.since(after))).toEqual([5]);
    }
  });

  it('lets go of the oldest changes past the rows it holds', () => {
    const log = new UpdatedRows(4);
    const start = log.mark;
    log.read(change([1, 2]));
    const second = log.mark;
    log.read(change([3, 4]));
    expect(rowsOf(log.since(start))).toEqual([1, 2, 3, 4]);
    log.read(change([5]));
    expect(log.since(start), 'the first change let go of').toBeNull();
    expect(rowsOf(log.since(second))).toEqual([3, 4, 5]);
  });
});

type Instance = ReturnType<typeof createCountedInstance>;

describe('the sizes of the rows of a target after the changes the log holds or not', () => {
  const instances: Instance[] = [];
  afterEach(() => {
    for (const instance of instances.splice(0)) instance.draw.destroy();
  });

  const SIZE = 1_000;
  const MOVE: TransformOperation = { kind: 'translate', from: [0, 0], to: [0.01, 0] };

  function scene(kept?: number) {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const ids = (draw.features.createMany(gridPoints(SIZE)) ?? []).map((f) => f.id);
    if (kept !== undefined) Object.assign(engine.sketches, { updates: new UpdatedRows(kept) });
    const layerIds = [draw.layers.list()[0].id];
    draw.sketches.add({
      id: 'move',
      edit: { kind: 'transform', target: { layerIds }, operation: MOVE },
    });
    const index = engine.context.drawnIndex;
    const away = () => index.findInBounds({ minX: 30, minY: 30, maxX: 31, maxY: 31 });
    away();
    /** The rows whose sizes were read by a query after `fn` */
    const readAfter = (fn: () => void): number => {
      fn();
      const before = index.work.sizeRowsRead;
      away();
      return index.work.sizeRowsRead - before;
    };
    let writes = 0;
    const update = (from: number, count: number) =>
      draw.transact(() => {
        for (let k = from; k < from + count; k++) {
          draw.features.update(ids[k], { properties: { k, written: ++writes } });
        }
      });
    return { draw, ids, readAfter, update };
  }

  it('reads the rows updated alone after a change that only updated rows', () => {
    const { readAfter, update } = scene();
    expect(readAfter(() => update(0, 3))).toBe(3);
  });

  it('counts the sizes whole after a change that created rows', () => {
    const { draw, readAfter } = scene();
    const read = readAfter(() => {
      draw.features.create({ type: 'Point', geometry: { type: 'Point', coordinates: [5, 5] } });
    });
    expect(read).toBe(SIZE);
  });

  it('counts the sizes whole once the log let go of the changes since they were counted', () => {
    const { readAfter, update } = scene(4);
    expect(
      readAfter(() => update(0, 3)),
      'within the log',
    ).toBe(3);
    expect(
      readAfter(() => update(0, 6)),
      'past the log',
    ).toBe(SIZE);
  });
});
