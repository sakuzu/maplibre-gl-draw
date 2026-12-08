// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a large set kept from the few rows of it that change
 *
 * - A feature made or deleted that no set holds reads no box again: only the list of the items of
 *   its layer changed, which the rows tell
 * - A feature of a large set moved, hidden, shown, deleted, brought back or dragged gives the box
 *   and the count of the whole set read, and the whole set is read again only when the feature
 *   set a side of the box and moved it in or is no longer drawn
 * - Too many rows of a set written at once read the whole set again
 * - Changes made at random give, each time, the box and the count of the whole set read
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { DocumentChange } from '../../api/events.js';
import { createHighlights } from '../../api/impl/highlights.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountedInstance, createSyntheticDrag, gridPoints } from '../../test-utils.js';
import type { RowHighlights } from '../layer/row-highlights.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = [number, number, number, number];

/** The features of the large set: more than are read from their features */
const SIZE = FEATURES_KEPT + 100;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

/**
 * Draws frames until the drawing has no work left, or 30 frames: a feature moved to a hidden
 * layer leaves work that never ends (as before the boxes were kept from rows read alone)
 */
function drawFrames(instance: Instance): void {
  for (let frame = 0; frame < 30 && instance.draw.hasPendingWork(); frame++) instance.map.render();
  instance.map.render();
}

/** An instance with a grid of points, the set `a` of the first `SIZE` of them, and their IDs */
function made(extra = 10) {
  const instance = createCountedInstance();
  instances.push(instance);
  const points = gridPoints(SIZE + extra);
  const made = instance.draw.features.createMany(points as never) as Array<{ id: string }>;
  const ids = made.map((feature) => feature.id);
  settle(instance);
  const highlights = createHighlights(instance.engine.highlights, {
    store: instance.engine.context.store,
  });
  const members = ids.slice(0, SIZE);
  highlights.set({ id: 'a', target: members, color: '#ff0000' });
  settle(instance);
  return { instance, ids, members, highlights, points };
}

/** The box and the count of the set `a` as drawn (null box for none) */
function drawnOf(instance: Instance): { box: Box | null; count: number } {
  const boxes = instance.engine.customLayer.getSetBoxes();
  if (!boxes) throw new Error('the instance has no sets');
  const box = instance.engine.customLayer.getHighlightBox('a');
  const drawn = boxes.drawn().find((each) => each.set.id === 'a');
  return { box, count: drawn?.count ?? (box ? 1 : 0) };
}

/** The readings of the whole box of a set */
function readingsOf(instance: Instance, id = 'a'): number {
  return instance.engine.customLayer.getSetBoxes()?.readings.get(id) ?? 0;
}

/** The times the box of a set was kept from rows of it read alone */
function partsOf(instance: Instance, id = 'a'): number {
  return instance.engine.customLayer.getSetBoxes()?.partReadings.get(id) ?? 0;
}

/** The times new rows of a set were taken in from the rows deleted, without comparing its rows */
function quickOf(instance: Instance, id = 'a'): number {
  return instance.engine.customLayer.getSetBoxes()?.quickTakes.get(id) ?? 0;
}

/** Reads the rows of the sets again as the drawing of the rows does, the boxes not read */
function readSetRows(instance: Instance): void {
  const table = instance.engine.customLayer.getTableRenderer();
  (table as unknown as { lit: RowHighlights }).lit.refresh();
}

/** The box and the count of the features of IDs drawn, from the features and their layers */
function wholeOf(instance: Instance, ids: readonly string[]): { box: Box | null; count: number } {
  let box: Box | null = null;
  let count = 0;
  for (const id of ids) {
    const feature = instance.draw.features.get(id);
    if (!feature || feature.visible === false || instance.draw.hidden.has(id)) continue;
    if (instance.draw.hidden.has(feature.layerId)) continue;
    if (instance.draw.layers.get(feature.layerId)?.visible === false) continue;
    const [x, y] = (feature.geometry as GeoJSON.Point).coordinates;
    box = box
      ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
      : [x, y, x, y];
    count++;
  }
  return { box, count };
}

function expectSame(
  actual: { box: Box | null; count: number },
  expected: { box: Box | null; count: number },
): void {
  expect(actual.count).toBe(expected.count);
  if (!expected.box) {
    expect(actual.box).toBeNull();
    return;
  }
  expect(actual.box).not.toBeNull();
  for (let i = 0; i < 4; i++) expect(actual.box?.[i]).toBeCloseTo(expected.box[i], 9);
}

/** The coordinates of a point feature */
function coordinatesOf(instance: Instance, id: string): GeoJSON.Position {
  const feature = instance.draw.features.get(id);
  if (!feature) throw new Error(`no feature ${id}`);
  return (feature.geometry as GeoJSON.Point).coordinates;
}

/** A feature drawn of IDs at one side of their box, chosen at random */
function sideOf(instance: Instance, ids: readonly string[], random: () => number): string {
  const box = wholeOf(instance, ids).box;
  const side = Math.floor(random() * 4);
  const at = box ? box[side] : 0;
  const on = ids.filter((id) => {
    const feature = instance.draw.features.get(id);
    if (!feature || feature.visible === false) return false;
    return (feature.geometry as GeoJSON.Point).coordinates[side % 2] === at;
  });
  return on[Math.floor(random() * on.length)] ?? ids[0];
}

const point = (x: number, y: number) => ({ geometry: { type: 'Point', coordinates: [x, y] } });

describe('the box of a large set as features change', () => {
  it('is not read again for a feature made or deleted that no set holds', () => {
    const { instance, ids, highlights } = made();
    highlights.set({ id: 'b', target: ids.slice(0, 5), color: '#00ff00' });
    settle(instance);
    drawnOf(instance);
    const a = readingsOf(instance);
    const b = readingsOf(instance, 'b');
    instance.draw.features.delete(ids[SIZE + 2]);
    instance.draw.features.create({ type: 'Point', ...point(0.5, 0.5) } as never);
    settle(instance);
    drawnOf(instance);
    expect(readingsOf(instance)).toBe(a);
    expect(readingsOf(instance, 'b')).toBe(b);
    // A layer hidden still reads every box again
    const layerId = instance.draw.features.get(ids[0])?.layerId as string;
    instance.draw.layers.update(layerId, { visible: false });
    settle(instance);
    expect(drawnOf(instance).box).toBeNull();
    expect(readingsOf(instance)).toBe(a + 1);
  });

  it('follows a feature of it moved in and out, and one hidden, read again when a side moves in', () => {
    const { instance, members } = made();
    const whole = () => wholeOf(instance, members);
    const first = drawnOf(instance);
    expectSame(first, whole());
    const readings = readingsOf(instance);
    const parts = partsOf(instance);
    // (a) A feature inside moved inside: the same box, nothing read whole
    const inside = members[500];
    instance.draw.features.update(inside, point(0.1, 0.1) as never);
    settle(instance);
    expectSame(drawnOf(instance), first);
    // (b) The same moved out to the east: the box widens, nothing read whole
    instance.draw.features.update(inside, point(3, 0.1) as never);
    settle(instance);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).box?.[2]).toBe(3);
    // (c) Another feature inside hidden: counted out, the same box
    instance.draw.features.update(members[600], { visible: false } as never);
    settle(instance);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).count).toBe(SIZE - 1);
    expect(readingsOf(instance)).toBe(readings);
    expect(partsOf(instance)).toBeGreaterThan(parts);
    // (d) The feature that sets the east now hidden: the whole set read, the box as before (b)
    instance.draw.features.update(inside, { visible: false } as never);
    settle(instance);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).box?.[2]).toBe(first.box?.[2]);
    expect(readingsOf(instance)).toBe(readings + 1);
    // (e) The feature at the north east moved in: the whole set read, the box narrower
    const east = wholeOf(instance, members).box?.[2] as number;
    const onEast = members.filter((id) => coordinatesOf(instance, id)[0] === east);
    for (const id of onEast) instance.draw.features.update(id, point(0, 0) as never);
    settle(instance);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).box?.[2]).toBeLessThan(east);
    expect(readingsOf(instance)).toBeGreaterThan(readings + 1);
  });

  it('counts out a feature of it moved to a layer hidden, and reads the whole set once it is shown', () => {
    const { instance, members } = made();
    const whole = () => wholeOf(instance, members);
    const hiddenLayer = instance.draw.layers.create({ name: 'hidden' }) as { id: string };
    instance.draw.layers.update(hiddenLayer.id, { visible: false });
    drawFrames(instance);
    drawnOf(instance);
    const readings = readingsOf(instance);
    instance.draw.features.move(members[500], { layerId: hiddenLayer.id });
    drawFrames(instance);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).count).toBe(SIZE - 1);
    expect(readingsOf(instance)).toBe(readings);
    instance.draw.layers.update(hiddenLayer.id, { visible: true });
    drawFrames(instance);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).count).toBe(SIZE);
    expect(readingsOf(instance)).toBe(readings + 1);
  });

  it('counts out a feature of it deleted, and in again once it is brought back', async () => {
    const { instance, members } = made();
    const whole = () => wholeOf(instance, members);
    const changes: DocumentChange[] = [];
    instance.draw.document.subscribe((change) => changes.push(change), { previousValues: true });
    drawnOf(instance);
    const readings = readingsOf(instance);
    instance.draw.features.delete(members[700]);
    settle(instance);
    expectSame(drawnOf(instance), whole());
    expect(readingsOf(instance)).toBe(readings);
    const removal = changes[changes.length - 1]?.previousValues;
    if (!removal) throw new Error('no values of the deletion');
    await instance.draw.features.restore([removal]);
    settle(instance);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).count).toBe(SIZE);
    // The feature at the south west deleted: the whole set read again
    instance.draw.features.delete(members[0]);
    settle(instance);
    expectSame(drawnOf(instance), whole());
    expect(readingsOf(instance)).toBe(readings + 1);
  });

  it('takes in a feature of it deleted from the rows deleted, without comparing its rows', () => {
    const { instance, members } = made();
    const whole = () => wholeOf(instance, members);
    drawnOf(instance);
    const readings = readingsOf(instance);
    const quick = quickOf(instance);
    instance.draw.features.delete(members[700]);
    expectSame(drawnOf(instance), whole());
    expect(quickOf(instance)).toBe(quick + 1);
    expect(readingsOf(instance)).toBe(readings);
    settle(instance);
    expectSame(drawnOf(instance), whole());
  });

  it('counts out no feature not drawn when it is deleted, hidden itself or its layer by this client', () => {
    const { instance, members } = made();
    const whole = () => wholeOf(instance, members);
    instance.draw.features.update(members[701], { visible: false } as never);
    // Hidden on this client by its layer. The IDs this client hides stay as they are when it is
    // deleted: a feature hidden itself leaves them, and a feature of a group changes the group,
    // and every box is read again then
    const layer = instance.draw.layers.create({ name: 'hidden here' });
    instance.draw.features.move(members[703], { layerId: layer?.id ?? '' });
    instance.draw.hidden.add(layer?.id ?? '');
    drawFrames(instance);
    expectSame(drawnOf(instance), whole());
    const count = drawnOf(instance).count;
    const quick = quickOf(instance);
    instance.draw.features.delete(members[701]);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).count).toBe(count);
    expect(quickOf(instance)).toBe(quick + 1);
    instance.draw.features.delete(members[703]);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).count).toBe(count);
    expect(quickOf(instance)).toBe(quick + 2);
  });

  it('compares its rows again when they were read twice between two boxes, or a feature came in', () => {
    const { instance, members, highlights, points } = made();
    // The set names an ID of no feature yet
    const named = [...members, 'later'];
    highlights.set({ id: 'a', target: named, color: '#ff0000' });
    settle(instance);
    const whole = () => wholeOf(instance, named);
    drawnOf(instance);
    const quick = quickOf(instance);
    // The rows read again after each deletion, the box after the second only
    instance.draw.features.delete(members[700]);
    readSetRows(instance);
    instance.draw.features.delete(members[702]);
    readSetRows(instance);
    expectSame(drawnOf(instance), whole());
    expect(quickOf(instance)).toBe(quick);
    // A deletion and the feature of the ID named made in one change, between two boxes
    const changes: DocumentChange[] = [];
    const stop = instance.draw.document.subscribe((change) => changes.push(change));
    instance.draw.transact(() => {
      instance.draw.features.delete(members[704]);
      instance.draw.features.create({ ...(points[SIZE] as object), id: 'later' } as never);
    });
    stop();
    expect(changes).toHaveLength(1);
    expectSame(drawnOf(instance), whole());
    expect(drawnOf(instance).count).toBe(SIZE - 2);
    expect(quickOf(instance)).toBe(quick);
    // The feature at the south west deleted: the whole set read again
    const readings = readingsOf(instance);
    instance.draw.features.delete(members[0]);
    expectSame(drawnOf(instance), whole());
    expect(readingsOf(instance)).toBe(readings + 1);
  });

  it('looks up, for a feature of it deleted and brought back, the IDs of the rows deleted and not every ID of it', async () => {
    const { instance, members, highlights } = made();
    // A set of IDs that counts the IDs read from it
    let read = 0;
    const kept = new Set(members);
    highlights.set({
      id: 'a',
      target: {
        count: () => kept.size,
        has: (id: string) => kept.has(id),
        *iterate() {
          for (const id of kept) {
            read++;
            yield id;
          }
        },
      } as never,
      color: '#ff0000',
    });
    settle(instance);
    const changes: DocumentChange[] = [];
    instance.draw.document.subscribe((change) => changes.push(change), { previousValues: true });
    drawnOf(instance);
    read = 0;
    instance.draw.features.delete(members[700]);
    settle(instance);
    expectSame(drawnOf(instance), wholeOf(instance, members));
    expect(read).toBeLessThan(SIZE / 4);
    const removal = changes[changes.length - 1]?.previousValues;
    if (!removal) throw new Error('no values of the deletion');
    await instance.draw.features.restore([removal]);
    settle(instance);
    expectSame(drawnOf(instance), wholeOf(instance, members));
    expect(drawnOf(instance).count).toBe(SIZE);
    expect(read).toBeLessThan(SIZE / 4);
  });

  it('gives, for several features of it deleted at once and an ID of it made later, the rows looked up again', async () => {
    const { instance, members, highlights } = made();
    // The set with an ID that has no feature yet
    const late = 'late-feature';
    highlights.set({ id: 'a', target: [...members, late], color: '#ff0000' });
    settle(instance);
    const all = [...members, late];
    expectSame(drawnOf(instance), wholeOf(instance, all));
    const changes: DocumentChange[] = [];
    instance.draw.document.subscribe((change) => changes.push(change), { previousValues: true });
    await instance.draw.features.deleteMany([members[300], members[400], members[500]]);
    await instance.draw.waitForWrites();
    settle(instance);
    expectSame(drawnOf(instance), wholeOf(instance, all));
    expect(drawnOf(instance).count).toBe(SIZE - 3);
    const removal = changes[changes.length - 1]?.previousValues;
    if (!removal) throw new Error('no values of the deletion');
    instance.draw.features.create({
      id: late,
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0.123, 0.456] },
    } as never);
    settle(instance);
    expectSame(drawnOf(instance), wholeOf(instance, all));
    expect(drawnOf(instance).count).toBe(SIZE - 2);
    await instance.draw.features.restore([removal]);
    settle(instance);
    expectSame(drawnOf(instance), wholeOf(instance, all));
    expect(drawnOf(instance).count).toBe(SIZE + 1);
  });

  it('follows a drag of a feature of it without reading the whole set again', async () => {
    const { instance, members } = made();
    const id = members[500];
    const at = coordinatesOf(instance, id) as [number, number];
    instance.draw.options.update({ snapping: { enabled: false } });
    instance.draw.selection.set('feature', [id]);
    settle(instance);
    drawnOf(instance);
    const readings = readingsOf(instance);
    instance.input.move(at);
    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    for (let k = 1; k <= 5; k++) {
      const to: [number, number] = [at[0] + k * 0.6, at[1]];
      drag.move(to);
      instance.map.render();
      // The box of the set with the feature where it is dragged to (the document is not written)
      const rest = wholeOf(
        instance,
        members.filter((other) => other !== id),
      );
      const box = rest.box as Box;
      expectSame(drawnOf(instance), {
        box: [
          Math.min(box[0], to[0]),
          Math.min(box[1], to[1]),
          Math.max(box[2], to[0]),
          Math.max(box[3], to[1]),
        ],
        count: rest.count + 1,
      });
    }
    drag.end([at[0] + 3, at[1]]);
    await instance.draw.waitForWrites();
    settle(instance);
    expectSame(drawnOf(instance), wholeOf(instance, members));
    expect(readingsOf(instance)).toBe(readings);
  });

  it('reads a small set again when its layer is hidden from elsewhere, the values before read already', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const made = instance.draw.features.createMany(gridPoints(100) as never) as Array<{
      id: string;
    }>;
    const ids = made.map((feature) => feature.id);
    settle(instance);
    const layerId = instance.draw.features.get(ids[0])?.layerId ?? '';
    const highlights = createHighlights(instance.engine.highlights, {
      store: instance.engine.context.store,
    });
    highlights.set({ id: 'a', target: ids.slice(0, 50), color: '#ff0000' });
    settle(instance);
    expect(drawnOf(instance).count).toBe(50);
    // The layer read between the write and the change: the values before are the new ones
    instance.store.transact(() => {
      instance.store.updateLayer(layerId, { visible: false });
      instance.draw.layers.get(layerId);
    }, 'remote');
    drawFrames(instance);
    expect(drawnOf(instance)).toEqual({ box: null, count: 0 });
  });

  it('reads a large set again when its layer is hidden from elsewhere, the values before read already', () => {
    const { instance, members } = made();
    const layerId = instance.draw.features.get(members[0])?.layerId ?? '';
    expect(drawnOf(instance).count).toBe(SIZE);
    const readings = readingsOf(instance);
    instance.store.transact(() => {
      instance.store.updateLayer(layerId, { visible: false });
      instance.draw.layers.get(layerId);
    }, 'remote');
    drawFrames(instance);
    expect(drawnOf(instance)).toEqual({ box: null, count: 0 });
    expect(readingsOf(instance)).toBe(readings + 1);
  });

  it('reads no set again for features made in a layer hidden after the set left it', () => {
    for (const size of [50, SIZE]) {
      const instance = createCountedInstance();
      instances.push(instance);
      const made = instance.draw.features.createMany(gridPoints(size + 10) as never) as Array<{
        id: string;
      }>;
      const ids = made.map((feature) => feature.id);
      settle(instance);
      const home = instance.draw.features.get(ids[0])?.layerId ?? '';
      const highlights = createHighlights(instance.engine.highlights, {
        store: instance.engine.context.store,
      });
      highlights.set({ id: 'a', target: ids.slice(0, size), color: '#ff0000' });
      settle(instance);
      drawnOf(instance);
      const other = instance.draw.layers.create({ name: 'other' })?.id ?? '';
      instance.draw.features.move(ids[3], { layerId: other });
      drawFrames(instance);
      drawnOf(instance);
      instance.draw.features.move(ids[3], { layerId: home });
      drawFrames(instance);
      drawnOf(instance);
      instance.draw.layers.update(other, { visible: false });
      drawFrames(instance);
      drawnOf(instance);
      const readings = readingsOf(instance);
      for (let k = 0; k < 3; k++) {
        instance.draw.features.create({
          type: 'Point',
          geometry: { type: 'Point', coordinates: [k * 0.01, 0.3] },
          layerId: other,
        } as never);
        drawFrames(instance);
        drawnOf(instance);
      }
      expect(readingsOf(instance)).toBe(readings);
    }
  });

  it('reads the sets again when a set is read between a write from elsewhere and its change', () => {
    for (const size of [50, SIZE]) {
      const instance = createCountedInstance();
      instances.push(instance);
      const made = instance.draw.features.createMany(gridPoints(size + 60) as never) as Array<{
        id: string;
      }>;
      const ids = made.map((feature) => feature.id);
      settle(instance);
      const layerId = instance.draw.features.get(ids[0])?.layerId ?? '';
      const highlights = createHighlights(instance.engine.highlights, {
        store: instance.engine.context.store,
      });
      highlights.set({ id: 'a', target: ids.slice(0, size), color: '#ff0000' });
      settle(instance);
      expect(drawnOf(instance).count).toBe(size);
      // The set `b`, not read yet, read inside the write: it sees the layer hidden already
      highlights.set({ id: 'b', target: ids.slice(size, size + 20), color: '#00ff00' });
      instance.store.transact(() => {
        instance.store.updateLayer(layerId, { visible: false });
        instance.draw.layers.get(layerId);
        instance.engine.customLayer.getHighlightBox('b');
      }, 'remote');
      drawFrames(instance);
      expect(drawnOf(instance)).toEqual({ box: null, count: 0 });
    }
  });

  it('is read again whole when too many rows of it are written at once', () => {
    const { instance, members } = made();
    drawnOf(instance);
    const readings = readingsOf(instance);
    instance.draw.features.updateMany(
      members.slice(100, 400).map((id) => ({ id, patch: { properties: { n: 1 } } })),
    );
    settle(instance);
    expectSame(drawnOf(instance), wholeOf(instance, members));
    expect(readingsOf(instance)).toBe(readings + 1);
  });

  it('gives, after each of changes made at random, the box and the count of the whole set', async () => {
    const { instance, members } = made();
    const changes: DocumentChange[] = [];
    instance.draw.document.subscribe((change) => changes.push(change), { previousValues: true });
    const firstLayer = instance.draw.features.get(members[0])?.layerId as string;
    const hiddenLayer = instance.draw.layers.create({ name: 'hidden' }) as { id: string };
    instance.draw.layers.update(hiddenLayer.id, { visible: false });
    drawFrames(instance);
    drawnOf(instance);
    let seed = 7;
    const random = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    /** The values kept by each deletion not brought back yet */
    const removals: NonNullable<DocumentChange['previousValues']>[] = [];
    const steps = 60;
    const readings = readingsOf(instance);
    const parts = partsOf(instance);
    for (let step = 0; step < steps; step++) {
      // A feature at a side of the box half the time: those read the whole set again
      const id =
        random() < 0.5
          ? sideOf(instance, members, random)
          : members[Math.floor(random() * members.length)];
      const there = instance.draw.features.get(id) !== undefined;
      const kind = Math.floor(random() * 7);
      if (kind === 0 && there) {
        instance.draw.features.update(id, point(random() * 4 - 2, random() * 4 - 2) as never);
      } else if (kind === 1 && there) {
        instance.draw.features.update(id, { visible: random() < 0.5 } as never);
      } else if (kind === 2 && there) {
        instance.draw.features.delete(id);
        const removal = changes[changes.length - 1]?.previousValues;
        if (removal) removals.push(removal);
      } else if (kind === 3 && removals.length > 0) {
        await instance.draw.features.restore([removals.pop() as (typeof removals)[number]]);
      } else if (kind === 4 && there) {
        const layerId = random() < 0.5 ? hiddenLayer.id : firstLayer;
        instance.draw.features.move(id, { layerId });
      } else if (there) {
        instance.draw.features.update(
          id,
          point(random() * 1.8 - 0.9, random() * 1.8 - 0.9) as never,
        );
      }
      // The frames drawn after some changes only: the rows go in place and through the delta
      if (random() < 0.5) drawFrames(instance);
      expectSame(drawnOf(instance), wholeOf(instance, members));
    }
    drawFrames(instance);
    expectSame(drawnOf(instance), wholeOf(instance, members));
    expect(partsOf(instance)).toBeGreaterThan(parts);
    expect(readingsOf(instance) - readings).toBeLessThan(steps);
  });
});
