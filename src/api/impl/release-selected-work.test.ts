// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of each part of the write after the release of a drag of a layer that stays selected,
 * on an instance over 1,000 and over 10,000 points: the parts write as many rows at both sizes
 * (each feature written takes its time), and what a part and the frame after it do grows less than
 * twice: the rows of the Store read and the objects made. And the row groups whose instances of
 * the frames of the selection are made again after a part are those the part wrote, not every
 * group selected, at 10,000 and at 20,000 points.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCountedInstance,
  createSyntheticDrag,
  expectNotProportional,
  gridPoints,
  testTimeout,
  WORK_SCENES,
  WORK_SIZES,
} from '../../test-utils.js';
import { BulkFramesRenderer } from '../../view/ui/bulk-frames.js';

const instances: ReturnType<typeof createCountedInstance>[] = [];

/** The frames of a group of the frames of a selection, read (made again when they changed) */
const proto = BulkFramesRenderer.prototype as unknown as {
  framesOf(entry: unknown, rows: unknown): unknown;
};
const framesOf = proto.framesOf;

/** The time the rows of a part take (ms per row written, on the clock of the test) */
const ROW_TIME = 1;
let clock = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** Draws frames until the drawing has no work left */
function settle(instance: ReturnType<typeof createCountedInstance>): void {
  for (let frame = 0; frame < 20; frame++) {
    if (!instance.draw.hasPendingWork()) return;
    instance.map.render();
  }
  throw new Error('the drawing still has work after 20 frames');
}

/** What a part and the frame after it did, on average over the parts */
interface PartWork {
  parts: number;
  /** The rows of the Store read */
  rowsTouched: number;
  objectsCreated: number;
  /** The row groups whose instances of the frames were made again */
  groupsFramed: number;
  /** The rows written */
  rowsWritten: number;
}

const measured = new Map<number, Promise<PartWork>>();

/**
 * A drag of a layer selected let go of, the layer kept selected: each part of its write, then one
 * frame
 */
function releaseKeptSelected(size: number): Promise<PartWork> {
  let known = measured.get(size);
  if (!known) {
    known = measure(size);
    measured.set(size, known);
  }
  return known;
}

async function measure(size: number): Promise<PartWork> {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, counts } = instance;
  const pressed = (draw.features.createMany(gridPoints(size)) ?? [])[5]?.id;
  if (!pressed) throw new Error('no feature to press');
  draw.selection.set('layer', [draw.layers.list()[0].id]);
  draw.options.update({ snapping: { enabled: false } });
  instance.map.render();
  settle(instance);
  const feature = draw.features.get(pressed);
  if (!feature) throw new Error('no feature to press');
  const at = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
  const drag = createSyntheticDrag(instance.engine);
  drag.start(at);
  drag.move([at[0] + 0.1, at[1]]);
  settle(instance);
  const document = instance.engine.context.store;
  const update = document.updateFeature.bind(document);
  vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
    clock += ROW_TIME;
    return update(...args);
  });
  // The groups whose instances are made again
  let framed = 0;
  vi.spyOn(proto, 'framesOf').mockImplementation(function (
    this: BulkFramesRenderer,
    ...args: [unknown, unknown]
  ) {
    const built = this.instancesBuilt;
    const out = framesOf.apply(this, args);
    if (this.instancesBuilt > built) framed += 1;
    return out;
  });
  let done = false;
  drag.end([at[0] + 0.1, at[1]]);
  void draw.waitForWrites().then(() => {
    done = true;
  });
  const total = { parts: 0, rowsTouched: 0, objectsCreated: 0, groupsFramed: 0, rowsWritten: 0 };
  while (!done) {
    if (total.parts > 1_000) throw new Error('the write did not end');
    framed = 0;
    const work = await (async () => {
      const before = { ...counts };
      await vi.advanceTimersByTimeAsync(1);
      instance.map.render();
      return {
        rowsTouched: counts.rowsTouched - before.rowsTouched,
        objectsCreated: counts.objectsCreated - before.objectsCreated,
        rowsWritten: counts.rowsWritten - before.rowsWritten,
      };
    })();
    total.parts += 1;
    total.rowsTouched += work.rowsTouched;
    total.objectsCreated += work.objectsCreated;
    total.rowsWritten += work.rowsWritten;
    total.groupsFramed += framed;
  }
  const moved = draw.features.get(pressed)?.geometry as GeoJSON.Point;
  if (moved.coordinates[0] === at[0]) throw new Error('the layer was not written');
  if (draw.selection.get().ids.count() === 0) throw new Error('the selection was not kept');
  const parts = total.parts;
  return {
    parts,
    rowsTouched: total.rowsTouched / parts,
    objectsCreated: total.objectsCreated / parts,
    groupsFramed: total.groupsFramed / parts,
    rowsWritten: total.rowsWritten / parts,
  };
}

describe(`${WORK_SCENES.releasePart}: the layer kept selected`, () => {
  it('writes as many rows in a part, in more parts for more features', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await releaseKeptSelected(WORK_SIZES.small);
    const large = await releaseKeptSelected(WORK_SIZES.large);
    expect(large.parts).toBeGreaterThan(small.parts);
    expectNotProportional(
      (size) => (size === WORK_SIZES.small ? small : large).rowsWritten,
      'the rows written in a part',
    );
  });

  it('reads as many rows of the Store and makes as many objects in a part and the frame after it', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await releaseKeptSelected(WORK_SIZES.small);
    const large = await releaseKeptSelected(WORK_SIZES.large);
    const of = (key: keyof PartWork) => (size: number) =>
      (size === WORK_SIZES.small ? small : large)[key];
    expectNotProportional(of('rowsTouched'), 'the rows read');
    expectNotProportional(of('objectsCreated'), 'the objects made');
  });

  it('makes the frames of the row groups a part wrote again, not those of every group selected', {
    timeout: testTimeout(120_000),
  }, async () => {
    // Selected by the frames of the rows (more than are framed one by one): the parts write about
    // 50 rows, in one or two groups, whatever the groups of the layer
    for (const size of [WORK_SIZES.large, 2 * WORK_SIZES.large]) {
      const work = await releaseKeptSelected(size);
      expect(work.groupsFramed, `the groups framed again in a part at ${size}`).toBeGreaterThan(0);
      expect(work.groupsFramed, `the groups framed again in a part at ${size}`).toBeLessThanOrEqual(
        2,
      );
    }
  });
});
