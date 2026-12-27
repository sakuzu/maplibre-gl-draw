// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of each part of the write after the release of a drag of features selected by their
 * IDs, or of a group selected, that stay selected, on an instance over 2,000 and over 20,000 points
 * (more than the features framed one by one at both sizes, `FEATURES_KEPT`): what a part and the
 * frame after it do grows less than twice (the rows of the Store read, the objects made, the rows
 * whose places the reading of the selection looks up), and the row groups whose instances of the
 * frames of the selection are made again after a part are those the part wrote. The groups the
 * whole box of the selection keeps follow the row groups swapped in and the parts of the deltas
 * that came, without the rows selected looked up again: the frames of every group that holds a
 * row are drawn after every part.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DrawnRows, drawnRowsOf, type RowGroup } from '../../store/built-in/drawn-rows.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
  WORK_SCENES,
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
  /** The places of rows looked up by the reading of the selection of many features */
  placesRead: number;
}

/**
 * Every row group and part of a delta of the layer that holds a row (every feature is selected) is
 * among the groups whose frames the last frame drew: those swapped in and come in too
 */
function expectEveryGroupFramed(
  instance: ReturnType<typeof createCountedInstance>,
  frames: { mock: { calls: unknown[][] } },
  part: number,
): void {
  const selected = frames.mock.calls.at(-1)?.[3] as ReadonlySet<RowGroup> | undefined;
  const rows = drawnRowsOf(instance.engine.context.store.getTables());
  const table = rows?.table(instance.draw.layers.list()[0].id);
  if (!selected || !rows || !table) throw new Error(`no frames drawn after part ${part}`);
  const groups: Array<{ group: RowGroup; gone?: Uint8Array }> = [];
  for (let g = 0; g < table.groupCount; g++) groups.push({ group: table.groupAt(g) });
  for (const part of rows.deltaParts(table)) groups.push({ group: part.group, gone: part.gone });
  for (const { group, gone } of groups) {
    const held = gone ? gone.some((mark) => mark === 0) : group.data.length > 0;
    if (held && !selected.has(group)) {
      throw new Error(`a group of the layer is not framed after part ${part}`);
    }
  }
}

/** How the features are selected */
type Selected = 'feature' | 'group';

/** The sizes compared: more features than are framed one by one at both (`FEATURES_KEPT`) */
const SMALL = 2_000;
const LARGE = 20_000;

/** Fails when an amount of work grows twice or more from the small size to the large one */
function expectLessThanTwice(small: number, large: number, what: string): void {
  const ratio = large / Math.max(small, 1);
  expect(ratio, `${what}: ${small} at ${SMALL}, ${large} at ${LARGE}`).toBeLessThan(2);
}

const measured = new Map<string, Promise<PartWork>>();

/**
 * A drag of the features selected let go of, the features kept selected: each part of its write,
 * then one frame
 */
function releaseKeptSelected(selected: Selected, size: number): Promise<PartWork> {
  const key = `${selected} ${size}`;
  let known = measured.get(key);
  if (!known) {
    known = measure(selected, size);
    measured.set(key, known);
  }
  return known;
}

async function measure(selected: Selected, size: number): Promise<PartWork> {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, counts } = instance;
  const ids = (draw.features.createMany(gridPoints(size)) ?? []).map((feature) => feature.id);
  const pressed = ids[5];
  if (!pressed) throw new Error('no feature to press');
  if (selected === 'feature') draw.selection.set('feature', ids);
  else {
    const group = draw.groups.create({ featureIds: ids });
    if (!group) throw new Error('no group made');
    draw.selection.set('group', [group.id]);
  }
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
  // The places of rows the reading of the selection looks up
  let placesRead = 0;
  const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  instance.map.render();
  const renderer = frames.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
  if (!renderer) throw new Error('the frames of the selection are not drawn');
  const selection = renderer.selection;
  const read = selection.read.bind(selection);
  vi.spyOn(selection, 'read').mockImplementation((store, rows) => {
    const reader = rows.reader as DrawnRows;
    const placeOf = reader.placeOf;
    reader.placeOf = (ref) => {
      placesRead += 1;
      return placeOf.call(reader, ref);
    };
    try {
      return read(store, rows);
    } finally {
      reader.placeOf = placeOf;
    }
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
  const total = {
    parts: 0,
    rowsTouched: 0,
    objectsCreated: 0,
    groupsFramed: 0,
    rowsWritten: 0,
    placesRead: 0,
  };
  const readings = selection.readings;
  while (!done) {
    if (total.parts > 1_000) throw new Error('the write did not end');
    framed = 0;
    placesRead = 0;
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
    total.placesRead += placesRead;
    if (!done) expectEveryGroupFramed(instance, frames, total.parts);
  }
  // Read once, when the sketch went
  if (selection.readings > readings + 1) throw new Error('the selection was read in a part');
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
    placesRead: total.placesRead / parts,
  };
}

for (const selected of ['feature', 'group'] as const) {
  describe(`${WORK_SCENES.releasePart}: the features kept selected, selected by ${selected}`, () => {
    it('writes as many rows in a part, in more parts for more features', {
      timeout: testTimeout(120_000),
    }, async () => {
      const small = await releaseKeptSelected(selected, SMALL);
      const large = await releaseKeptSelected(selected, LARGE);
      expect(large.parts).toBeGreaterThan(small.parts);
      expectLessThanTwice(small.rowsWritten, large.rowsWritten, 'the rows written in a part');
    });

    it('reads as many rows, looks up as many places and makes as many objects in a part and the frame after it', {
      timeout: testTimeout(120_000),
    }, async () => {
      const small = await releaseKeptSelected(selected, SMALL);
      const large = await releaseKeptSelected(selected, LARGE);
      for (const key of ['rowsTouched', 'objectsCreated', 'placesRead'] as const) {
        expectLessThanTwice(small[key], large[key], key);
      }
    });

    it('makes the frames of the row groups a part wrote again, not those of every group selected', {
      timeout: testTimeout(120_000),
    }, async () => {
      const work = await releaseKeptSelected(selected, LARGE);
      expect(work.groupsFramed, 'the groups framed again in a part').toBeGreaterThan(0);
      expect(work.groupsFramed, 'the groups framed again in a part').toBeLessThanOrEqual(2);
    });
  });
}
