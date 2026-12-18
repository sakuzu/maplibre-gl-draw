// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sets of motion the sketches take, and the sets the drawing of the rows writes into the
 * states of their rows: a sketch of the select mode takes set 1 or 2 (or a free set of 3 to 7 when
 * both are held), an extension a set of 3 to 7 when it names more features than `EXTENSION_ROWS`;
 * the set is decided when the sketch is added
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { SketchEdit } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { ROW_STATE_MOTION_MASK, ROW_STATE_MOTION_SHIFT } from '../renderers/row-state.js';
import { EXTENSION_ROWS } from './motion-sets.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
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

/** A layer of `count` points drawn from the rows, and their IDs */
function scene(count: number) {
  const instance = createCountedInstance();
  instances.push(instance);
  const ids = (instance.draw.features.createMany(gridPoints(count)) ?? []).map((f) => f.id);
  settle(instance);
  return { instance, ids, sketches: instance.engine.sketches };
}

/** A move of features (a target of IDs, or of the layers given) */
function moveOf(target: string[] | { layerIds: string[] }, x = 0.1): SketchEdit {
  return { kind: 'transform', target, operation: { kind: 'translate', from: [0, 0], to: [x, 0] } };
}

/** The ID of a sketch of the select mode */
const selectId = (name: string): string => `${DRAW_PROPERTY_PREFIX}${name}`;

/** The set of each sketch, by its ID (0 for none) */
function setsOf(instance: Instance, ids: readonly string[]): number[] {
  const { motionSets } = instance.engine.sketches;
  return ids.map((id) => {
    for (let set = 1; set <= 7; set++) if (motionSets.holderOf(set) === id) return set;
    return 0;
  });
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

describe('the sets of motion of the sketches', () => {
  it('give the select mode sets 1 and 2, and a third sketch of it a free set of the extensions', () => {
    const { instance, ids, sketches } = scene(10);
    const names = ['a', 'b', 'c'].map(selectId);
    names.forEach((id, i) => {
      sketches.put({ id, edit: moveOf([ids[i]]) });
    });
    expect(setsOf(instance, names)).toEqual([1, 2, 3]);
    settle(instance);
    expect([0, 1, 2].map((i) => writtenSet(instance, ids[i]))).toEqual([1, 2, 3]);
  });

  it('give an extension a set only when it names more features than EXTENSION_ROWS', () => {
    const { instance, ids, sketches } = scene(EXTENSION_ROWS + 1);
    const layerIds = [instance.draw.layers.list()[0].id];
    sketches.put({ id: 'few', edit: moveOf(ids.slice(0, EXTENSION_ROWS)) });
    sketches.put({ id: 'many', edit: moveOf({ layerIds }) });
    expect(setsOf(instance, ['few', 'many'])).toEqual([0, 3]);
  });

  it('give a sketch added without a set none when a set is freed, and decide again when it is added again', () => {
    const { instance, ids, sketches } = scene(EXTENSION_ROWS + 1);
    // The extensions hold sets 3 to 7, so that a third sketch of the select mode takes none
    const layerIds = [instance.draw.layers.list()[0].id];
    for (let k = 0; k < 5; k++) sketches.put({ id: `many${k}`, edit: moveOf({ layerIds }) });
    const names = ['a', 'b', 'c'].map(selectId);
    names.forEach((id, i) => {
      sketches.put({ id, edit: moveOf([ids[i]]) });
    });
    sketches.remove(names[0]);
    // c keeps no set while it is the same sketch, even with its operation changed
    sketches.put({ id: names[2], edit: moveOf([ids[2]], 0.2) });
    expect(setsOf(instance, names)).toEqual([0, 2, 0]);
    // Removed and added again: decided again
    sketches.remove(names[2]);
    sketches.put({ id: names[2], edit: moveOf([ids[2]]) });
    expect(setsOf(instance, names)).toEqual([0, 2, 1]);
  });

  it('tell the targets again for a change of the kind of the operation, and its sets alone otherwise', () => {
    const { ids, sketches } = scene(10);
    const id = selectId('a');
    sketches.put({ id, edit: moveOf([ids[0]]) });
    let targets = 0;
    let moves = 0;
    sketches.subscribe(() => targets++);
    sketches.subscribeMoves(() => moves++);
    sketches.put({ id, edit: moveOf([ids[0]], 0.2) });
    expect([targets, moves]).toEqual([0, 1]);
    sketches.put({
      id,
      edit: {
        kind: 'transform',
        target: [ids[0]],
        operation: { kind: 'rotate', center: [0, 0], counterclockwiseDegrees: 10 },
      },
    });
    expect([targets, moves]).toEqual([1, 1]);
  });

  it('write the set of a row again when its lock changes', () => {
    const { instance, ids, sketches } = scene(10);
    sketches.put({ id: selectId('a'), edit: moveOf([ids[0], ids[1]]) });
    settle(instance);
    expect([writtenSet(instance, ids[0]), writtenSet(instance, ids[1])]).toEqual([1, 1]);
    instance.draw.features.update(ids[0], { locked: true });
    settle(instance);
    expect([writtenSet(instance, ids[0]), writtenSet(instance, ids[1])]).toEqual([0, 1]);
    instance.draw.features.update(ids[0], { locked: false });
    settle(instance);
    expect([writtenSet(instance, ids[0]), writtenSet(instance, ids[1])]).toEqual([1, 1]);
  });

  it('do not move the rows of a sketch removed when its set is taken again', () => {
    const { instance, ids, sketches } = scene(10);
    sketches.put({ id: selectId('a'), edit: moveOf([ids[0]]) });
    settle(instance);
    sketches.remove(selectId('a'));
    sketches.put({ id: selectId('b'), edit: moveOf([ids[1]]) });
    settle(instance);
    expect(setsOf(instance, [selectId('b')])).toEqual([1]);
    expect([writtenSet(instance, ids[0]), writtenSet(instance, ids[1])]).toEqual([0, 1]);
  });

  it('give the rows two sketches name the set of the one before once the later is removed', () => {
    const { instance, ids, sketches } = scene(10);
    sketches.put({ id: selectId('a'), edit: moveOf([ids[0], ids[1]]) });
    sketches.put({ id: selectId('b'), edit: moveOf([ids[1]], 0.2) });
    settle(instance);
    expect([writtenSet(instance, ids[0]), writtenSet(instance, ids[1])]).toEqual([1, 2]);
    sketches.remove(selectId('b'));
    settle(instance);
    expect([writtenSet(instance, ids[0]), writtenSet(instance, ids[1])]).toEqual([1, 1]);
  });
});
