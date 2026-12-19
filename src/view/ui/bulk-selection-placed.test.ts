// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A selection of many features read before their rows are cut into row groups
 *
 * Rows written stand in no row group of their table for a frame or two. A selection read then, with
 * a sketch that moves it, is held while the sketch is shown: it takes the layer of each row from its
 * place, so that the row groups that come are seen, and the frames of the rows are drawn (one draw
 * a row group). The lock of a layer is read at once too. A layer selected without rows does not keep
 * the row groups of the others from being seen.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { drawnRowsOf, type RowGroup } from '../../store/built-in/drawn-rows.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { BulkFramesRenderer } from './bulk-frames.js';

type Instance = ReturnType<typeof createCountedInstance>;

/** The features selected: more than a few */
const COUNT = FEATURES_KEPT + 76;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle({ map, draw }: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** `count` points created in a layer (the first one, for none given) */
function points({ draw }: Instance, count: number, layerId?: string): string[] {
  const made = draw.features.createMany(gridPoints(count).map((input) => ({ ...input, layerId })));
  return (made ?? []).map((feature) => feature.id);
}

/** Moves features with the sketch of the select mode, which holds a set of motion */
function move({ engine }: Instance, target: string[]): void {
  engine.sketches.put({
    id: `${DRAW_PROPERTY_PREFIX}move`,
    edit: {
      kind: 'transform',
      target,
      operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
    },
  });
}

/** The draws of the frames of the rows in one more frame: one a row group framed */
function framesDrawn(instance: Instance): number {
  const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  instance.map.render();
  const made = draws.mock.results.reduce((sum, { value }) => sum + (value as number), 0);
  draws.mockRestore();
  return made;
}

const selection = ({ engine }: Instance) => engine.customLayer.getManySelection();

describe('a selection of many features read before its rows are in row groups', () => {
  it('is framed once they are, created, selected and moved in one task', () => {
    const instance = instanceOf();
    const ids = points(instance, COUNT);
    instance.draw.selection.set('feature', ids);
    move(instance, ids);
    settle(instance);
    expect(framesDrawn(instance)).toBe(1);
  });

  it('is framed in both layers, the rows of one of them new', () => {
    const instance = instanceOf();
    const ids = points(instance, COUNT);
    settle(instance);
    const other = instance.draw.layers.create({ name: 'other' });
    ids.push(...points(instance, 100, other?.id));
    instance.draw.selection.set('feature', ids);
    move(instance, ids);
    settle(instance);
    expect(framesDrawn(instance)).toBe(2);
  });

  it('tells at once that a layer of it is locked', () => {
    const instance = instanceOf();
    const ids = points(instance, COUNT);
    const locked = instance.draw.layers.create({ name: 'locked' });
    const held = points(instance, 100, locked?.id);
    instance.draw.layers.update(locked?.id as string, { locked: true });
    instance.draw.selection.set('feature', [...ids, ...held]);
    move(instance, ids);
    expect(selection(instance)?.anyLocked).toBe(true);
    settle(instance);
    expect(selection(instance)?.anyLocked).toBe(true);
    expect(selection(instance)?.allLocked).toBe(false);
  });
});

/** The row group and the parts of the deltas the rows of features are read from */
function groupsOf({ engine }: Instance, ids: readonly string[]): Set<RowGroup> {
  const rows = drawnRowsOf(engine.context.store.getTables());
  const groups = new Set<RowGroup>();
  for (const id of ids) {
    const place = rows?.placeOf(rows.refOfId(id) as number);
    if (place) groups.add(place.group);
  }
  return groups;
}

/** Whether a group is in both */
function overlaps(a: ReadonlySet<RowGroup>, b: ReadonlySet<RowGroup>): boolean {
  return [...a].some((group) => b.has(group));
}

describe('a selection of layers, the first of them without rows', () => {
  it('is framed still once the row group of the other is written again', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const empty = draw.layers.create({ name: 'empty' });
    const full = draw.layers.create({ name: 'full' });
    const ids = points(instance, COUNT, full?.id);
    settle(instance);
    draw.selection.set('layer', [empty?.id as string, full?.id as string]);
    move(instance, ids);
    settle(instance);
    expect(framesDrawn(instance)).toBe(1);
    const before = groupsOf(instance, ids);
    for (let part = 0; part < 40 && overlaps(before, groupsOf(instance, ids)); part++) {
      draw.features.updateMany(
        ids.slice(part * 10, part * 10 + 10).map((id, k) => ({
          id,
          patch: { geometry: { type: 'Point', coordinates: [0.5 + k / 100, part / 100] } },
        })),
      );
      settle(instance);
    }
    const after = groupsOf(instance, ids);
    expect(overlaps(before, after)).toBe(false);
    expect(framesDrawn(instance)).toBe(after.size);
  });
});
