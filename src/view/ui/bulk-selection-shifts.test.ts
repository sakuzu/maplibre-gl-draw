// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of the whole box of a layer of many features selected, held while the sketches hold its
 * sets (6.6), when other sketches change (`SketchShifts`):
 *
 * - A drag started again while the write of the one before arrives (5.4): each part of the first
 *   write reads the selection not again, and looks up the places of the rows it wrote only (as
 *   many at 2,000 and at 20,000 features); the selection is read once, when the first sketch goes.
 *   The box is the box of the features as drawn in every part (`draw.rendered`)
 * - A sketch without a set added, put again at every move and removed over a feature not selected
 *   (the small drag of another person) reads the selection not again; over a feature selected, the
 *   reading follows the row of that feature alone, and the box is the box of the features as drawn
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DrawnRows } from '../../store/built-in/drawn-rows.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
  WORK_SCENES,
} from '../../test-utils.js';
import { BulkFramesRenderer } from './bulk-frames.js';
import type { SelectedRows } from './bulk-selection.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = [number, number, number, number];

const instances: Instance[] = [];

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
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** The whole box of the selection the select mode answers from, `[west, south, east, north]` */
function wholeBox(instance: Instance): Box | null {
  const bbox = instance.engine.customLayer.getManySelection()?.bbox;
  if (!bbox) return null;
  const xs = [bbox.topLeft[0], bbox.topRight[0], bbox.bottomRight[0], bbox.bottomLeft[0]];
  const ys = [bbox.topLeft[1], bbox.topRight[1], bbox.bottomRight[1], bbox.bottomLeft[1]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The box of the points as they are drawn (`draw.rendered`) */
function renderedBox(instance: Instance, ids: readonly string[]): Box {
  const box: Box = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const id of ids) {
    const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Point | undefined;
    if (!geometry) throw new Error(`${id} is not drawn`);
    const [x, y] = geometry.coordinates;
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/**
 * The box of the selection moved is the box of the corners of the box the document holds moved
 * (6.7), within a few ten-thousandths of a degree of the box of the points moved one by one for
 * these moves; a box left where rows were lies a row of the grid off, or a whole move
 */
const NEAR = 1e-3;

function expectDrawnBox(instance: Instance, ids: readonly string[], when: string): void {
  const box = wholeBox(instance);
  const want = renderedBox(instance, ids);
  expect(box, when).not.toBeNull();
  for (let i = 0; i < 4; i++) {
    const off = Math.abs((box as Box)[i] - want[i]);
    expect(off, `${when}: side ${i} of ${box}, drawn ${want}`).toBeLessThan(NEAR);
  }
}

/** The moves of the first drag and of the second (north too: rows leave the south edge) */
const DX = 0.5;
const LIFT = 0.5;
const DY = 0.3;

/**
 * A layer of points selected, dragged (its sketch holds a set), the reading of the selection of the
 * frames, and the places it looks up (counted from the start)
 */
function draggedScene(size: number) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const ids = (draw.features.createMany(gridPoints(size)) ?? []).map((f) => f.id);
  const layerId = draw.layers.list()[0].id;
  const other = draw.layers.create({ name: 'other' });
  if (!other) throw new Error('no layer made');
  const lone = draw.features.create({
    type: 'Point',
    geometry: { type: 'Point', coordinates: [50, 50] },
    layerId: other.id,
  } as never) as unknown as { id: string };
  draw.selection.set('layer', [layerId]);
  draw.options.update({ snapping: { enabled: false } });
  settle(instance);
  const pressed = draw.features.get(ids[5]);
  if (!pressed) throw new Error('no feature to press');
  const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
  const drag = createSyntheticDrag(engine);
  drag.start(at);
  drag.move([at[0] + DX, at[1] + LIFT]);
  const frames = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  settle(instance);
  const renderer = frames.mock.contexts.at(-1) as BulkFramesRenderer | undefined;
  if (!renderer) throw new Error('the frames of the selection are not drawn');
  const selection: SelectedRows = renderer.selection;
  const places = { read: 0 };
  const read = selection.read.bind(selection);
  vi.spyOn(selection, 'read').mockImplementation((store, rows) => {
    const reader = rows.reader as DrawnRows;
    const placeOf = reader.placeOf;
    reader.placeOf = (ref) => {
      places.read += 1;
      return placeOf.call(reader, ref);
    };
    try {
      return read(store, rows);
    } finally {
      reader.placeOf = placeOf;
    }
  });
  expectDrawnBox(instance, ids, 'the drag');
  return { instance, ids, at, drag, selection, places, lone: lone.id };
}

/** What each part of the first write under the second drag did, on average */
interface PartWork {
  parts: number;
  /** The readings of the selection while the parts arrived, and after the write */
  readings: number;
  readingsAfter: number;
  /** The places of rows the reading looked up in a part and the frame after it */
  placesRead: number;
  /** The rows written in a part */
  rowsWritten: number;
}

const measured = new Map<number, Promise<PartWork>>();

/** A drag let go of, grabbed again while its write arrives (5.4): measured once per size */
function regrabbed(size: number, box = false): Promise<PartWork> {
  let known = measured.get(size);
  if (!known) {
    known = measure(size, box);
    measured.set(size, known);
  }
  return known;
}

async function measure(size: number, box: boolean): Promise<PartWork> {
  const { instance, ids, at, drag, selection, places } = draggedScene(size);
  const { draw, engine, counts } = instance;
  const document = engine.context.store;
  const update = document.updateFeature.bind(document);
  vi.spyOn(document, 'updateFeature').mockImplementation((...args) => {
    clock += ROW_TIME;
    return update(...args);
  });
  const state = { done: false };
  const grab: [number, number] = [at[0] + DX, at[1] + LIFT];
  drag.end(grab);
  void draw.waitForWrites().then(() => {
    state.done = true;
  });
  // A few parts of the write: the row of the feature pressed is written by then
  for (let part = 0; part < 3; part++) {
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
  }
  expect(state.done).toBe(false);
  const second = createSyntheticDrag(engine);
  second.start(grab);
  second.move([grab[0], grab[1] + DY]);
  instance.map.render();
  expect(engine.sketches.motionSets.holderOf(2)).not.toBeNull();
  const readings = selection.readings;
  const total = { parts: 0, placesRead: 0, rowsWritten: 0, readings: 0 };
  for (;;) {
    if (total.parts > 1_000) throw new Error('the write did not end');
    places.read = 0;
    const written = counts.rowsWritten;
    const before = selection.readings;
    await vi.advanceTimersByTimeAsync(1);
    instance.map.render();
    // The last part: the first sketch goes with it
    if (state.done) break;
    // A frame of the second drag between the parts
    second.move([grab[0], grab[1] + DY + total.parts * 1e-4]);
    instance.map.render();
    total.parts += 1;
    total.readings += selection.readings - before;
    total.placesRead += places.read;
    total.rowsWritten += counts.rowsWritten - written;
    if (box) expectDrawnBox(instance, ids, `part ${total.parts}`);
  }
  const during = total.readings;
  instance.map.render();
  if (box) expectDrawnBox(instance, ids, 'the first sketch gone');
  return {
    parts: total.parts,
    readings: during,
    readingsAfter: selection.readings - readings - during,
    placesRead: total.placesRead / total.parts,
    rowsWritten: total.rowsWritten / total.parts,
  };
}

/** The sizes compared: more features than are framed one by one at both (`FEATURES_KEPT`) */
const SMALL = 2_000;
const LARGE = 20_000;

/** Fails when an amount of work grows twice or more from the small size to the large one */
function expectLessThanTwice(small: number, large: number, what: string): void {
  const ratio = large / Math.max(small, 1);
  expect(ratio, `${what}: ${small} at ${SMALL}, ${large} at ${LARGE}`).toBeLessThan(2);
}

describe(`${WORK_SCENES.releasePart}: a drag started again while the write of the one before arrives (5.4)`, () => {
  it('reads the selection in no part, and once when the first sketch goes; the box is drawn where the features are', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await regrabbed(SMALL, true);
    expect(small.parts).toBeGreaterThan(2);
    expect(small.readings, 'the readings while the parts arrived').toBe(0);
    expect(small.readingsAfter, 'the readings when the first sketch went').toBe(1);
    const large = await regrabbed(LARGE);
    expect(large.parts).toBeGreaterThan(small.parts);
    expect(large.readings, 'the readings while the parts arrived').toBe(0);
    expect(large.readingsAfter, 'the readings when the first sketch went').toBe(1);
  });

  it('looks up the places of as many rows in a part as the part wrote', {
    timeout: testTimeout(120_000),
  }, async () => {
    const small = await regrabbed(SMALL, true);
    const large = await regrabbed(LARGE);
    expectLessThanTwice(small.rowsWritten, large.rowsWritten, 'the rows written in a part');
    expectLessThanTwice(small.placesRead, large.placesRead, 'the places looked up in a part');
    expect(large.placesRead).toBeLessThanOrEqual(2 * large.rowsWritten);
  });
});

describe('the whole box of a layer selected while it is dragged and a sketch without a set moves', () => {
  /** A sketch without a set of motion (it names fewer features than are kept) */
  const OTHER = 'another-person-moves';
  const putOther = (instance: Instance, target: string[], dy: number) =>
    instance.engine.sketches.put({
      id: OTHER,
      edit: {
        kind: 'transform',
        target,
        operation: { kind: 'translate', from: [0, 0], to: [0, dy] },
      },
    });

  it('reads the selection not again when the sketch names no feature selected', () => {
    const { instance, ids, at, drag, selection, lone } = draggedScene(5_000);
    const readings = selection.readings;
    for (let move = 0; move < 20; move++) {
      putOther(instance, [lone], move * 0.01);
      drag.move([at[0] + DX, at[1] + LIFT + move * 1e-4]);
      instance.map.render();
    }
    expect(instance.engine.sketches.motionSets.held & ~0b110).toBe(0);
    instance.engine.sketches.remove(OTHER);
    drag.move([at[0] + DX, at[1] + LIFT]);
    instance.map.render();
    expect(selection.readings - readings, 'the readings of the selection').toBe(0);
    expectDrawnBox(instance, ids, 'the sketch elsewhere gone');
  });

  it('follows the feature selected the sketch names, reading the selection not again, and the box is drawn', () => {
    const { instance, ids, at, drag, selection } = draggedScene(5_000);
    const readings = selection.readings;
    const followed = selection.followed;
    // The feature of the north-east corner, moved north out of the box of the others
    const corner = ids[ids.length - 1];
    for (let move = 1; move <= 3; move++) {
      putOther(instance, [corner], move * 0.1);
      drag.move([at[0] + DX, at[1] + LIFT]);
      instance.map.render();
      expectDrawnBox(instance, ids, `the sketch over a feature selected, move ${move}`);
    }
    expect(selection.readings - readings, 'the readings of the selection').toBe(0);
    // The row of the feature named, once a move
    expect(selection.followed - followed, 'the rows followed').toBeLessThanOrEqual(3);
    instance.engine.sketches.remove(OTHER);
    instance.map.render();
    expectDrawnBox(instance, ids, 'the sketch over a feature selected gone');
    expect(selection.readings - readings, 'the readings, the sketch gone').toBe(0);
  });
});
