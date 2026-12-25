// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for draw.highlights: sets of features, each feature in a frame of the color of its set
 *
 * A set is set, replaced (moved to the end of the list) and removed; as many sets as the capacity
 * are drawn at once, and a wrong set is refused with nothing changed. Nothing of the document nor
 * of the selection changes, no change of the document is sent, and nothing is saved.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { DrawError } from '../errors.js';
import type { Highlight } from '../highlights.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
});

/** An instance with ten points */
function instanceOf(): { instance: Instance; ids: string[] } {
  const instance = createCountedInstance();
  instances.push(instance);
  const made = instance.draw.features.createMany(gridPoints(10) as never) as unknown as {
    id: string;
  }[];
  return { instance, ids: made.map((feature) => feature.id) };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof DrawError) return error.code;
    throw error;
  }
  return undefined;
}

const idsOfList = (list: readonly Highlight[]) => list.map((set) => set.id);

describe('draw.highlights', () => {
  it('sets, replaces and removes sets, the set set last at the end of the list', () => {
    const { instance, ids } = instanceOf();
    const { highlights } = instance.draw;
    const a = highlights.set({ id: 'a', target: ids.slice(0, 3), color: '#FF0000' });
    expect(a).toEqual({ id: 'a', target: ids.slice(0, 3), color: '#FF0000' });
    expect(Object.isFrozen(a)).toBe(true);
    highlights.set({ id: 'b', target: [ids[3]], color: '#00ff00' });
    expect(idsOfList(highlights.list())).toEqual(['a', 'b']);
    // Replaced: it moves to the end
    const again = highlights.set({ id: 'a', target: [ids[4]], color: '#0000ff' });
    expect(again.target).toEqual([ids[4]]);
    expect(idsOfList(highlights.list())).toEqual(['b', 'a']);
    expect(highlights.list()[1]).toEqual({ id: 'a', target: [ids[4]], color: '#0000ff' });
    expect(highlights.remove('b')).toBe(true);
    expect(highlights.remove('b')).toBe(false);
    expect(highlights.remove('none')).toBe(false);
    expect(idsOfList(highlights.list())).toEqual(['a']);
  });

  it(`draws as many sets as its capacity, 255`, () => {
    const { instance, ids } = instanceOf();
    const { highlights } = instance.draw;
    expect(highlights.capacity).toBe(255);
    const target = (i: number) => [ids[i % ids.length]];
    for (let i = 0; i < 255; i++)
      highlights.set({ id: `s${i}`, target: target(i), color: '#123456' });
    expect(highlights.list()).toHaveLength(255);
    const before = highlights.list();
    expect(codeOf(() => highlights.set({ id: 's255', target: target(0), color: '#123456' }))).toBe(
      'tooManyItems',
    );
    expect(highlights.list()).toEqual(before);
    // The ID of a set drawn is set again
    expect(codeOf(() => highlights.set({ id: 's0', target: target(8), color: '#654321' }))).toBe(
      undefined,
    );
    expect(idsOfList(highlights.list())[254]).toBe('s0');
    // One removed, a new one is set
    highlights.remove('s3');
    expect(codeOf(() => highlights.set({ id: 's255', target: target(7), color: '#123456' }))).toBe(
      undefined,
    );
    expect(highlights.list()).toHaveLength(255);
  });

  it('gives back frames as it was given, and refuses frames that is not true or false', () => {
    const { instance, ids } = instanceOf();
    const { highlights } = instance.draw;
    const off = highlights.set({ id: 'a', target: ids, color: '#ff0000', frames: false });
    expect(off).toEqual({ id: 'a', target: ids, color: '#ff0000', frames: false });
    const on = highlights.set({ id: 'b', target: ids, color: '#ff0000', frames: true });
    expect(on.frames).toBe(true);
    const left = highlights.set({ id: 'c', target: ids, color: '#ff0000' });
    expect('frames' in left).toBe(false);
    expect(highlights.list().map((set) => set.frames)).toEqual([false, true, undefined]);
    const before = highlights.list();
    for (const frames of ['no', 0, null, {}]) {
      expect(
        codeOf(() =>
          highlights.set({
            id: 'd',
            target: ids,
            color: '#ff0000',
            frames,
          } as unknown as Highlight),
        ),
      ).toBe('invalidInput');
    }
    expect(highlights.list()).toEqual(before);
  });

  it('gives the box of a set as it is drawn, or null for no set or no feature drawn', () => {
    const { instance, ids } = instanceOf();
    const { highlights } = instance.draw;
    highlights.set({ id: 'a', target: [ids[0], ids[9]], color: '#ff0000' });
    const box = highlights.getBBox('a');
    const first = instance.draw.features.get(ids[0])?.geometry as GeoJSON.Point;
    const last = instance.draw.features.get(ids[9])?.geometry as GeoJSON.Point;
    expect(box).toEqual([
      Math.min(first.coordinates[0], last.coordinates[0]),
      Math.min(first.coordinates[1], last.coordinates[1]),
      Math.max(first.coordinates[0], last.coordinates[0]),
      Math.max(first.coordinates[1], last.coordinates[1]),
    ]);
    // The box of one feature, though no box is drawn for it
    highlights.set({ id: 'one', target: [ids[3]], color: '#ff0000' });
    const point = instance.draw.features.get(ids[3])?.geometry as GeoJSON.Point;
    const [x, y] = point.coordinates;
    expect(highlights.getBBox('one')).toEqual([x, y, x, y]);
    // None drawn yet
    highlights.set({ id: 'later', target: ['not-yet'], color: '#ff0000' });
    expect(highlights.getBBox('later')).toBeNull();
    expect(highlights.getBBox('none')).toBeNull();
    expect(highlights.getBBox(3 as unknown as string)).toBeNull();
    highlights.remove('a');
    expect(highlights.getBBox('a')).toBeNull();
  });

  it('refuses the selection as a target', () => {
    const { instance, ids } = instanceOf();
    instance.draw.selection.set('feature', ids);
    const { highlights } = instance.draw;
    expect(
      codeOf(() => highlights.set({ id: 'a', target: { selection: true }, color: '#ff0000' })),
    ).toBe('invalidInput');
    expect(highlights.list()).toEqual([]);
  });

  it('refuses a wrong target, color or ID, and changes nothing', () => {
    const { instance, ids } = instanceOf();
    const { highlights } = instance.draw;
    highlights.set({ id: 'kept', target: [ids[0]], color: '#ff0000' });
    const before = highlights.list();
    const wrong: unknown[] = [
      { id: 'a', target: 1, color: '#ff0000' },
      { id: 'a', target: { foo: [] }, color: '#ff0000' },
      { id: 'a', target: { layerIds: 'a' }, color: '#ff0000' },
      { id: 'a', target: [1], color: '#ff0000' },
      { id: 'a', target: [ids[1]], color: 'red' },
      { id: 'a', target: [ids[1]], color: '#fff' },
      { id: 'a', target: [ids[1]], color: '#12345g' },
      { id: 'a', target: [ids[1]], color: 1 },
      { id: 'maplibre-gl-draw:a', target: [ids[1]], color: '#ff0000' },
      { id: '', target: [ids[1]], color: '#ff0000' },
      { id: 1, target: [ids[1]], color: '#ff0000' },
      null,
    ];
    for (const input of wrong) {
      expect(
        codeOf(() => highlights.set(input as Highlight)),
        JSON.stringify(input),
      ).toBe('invalidInput');
    }
    // The capacity is told after the other errors
    for (let i = 1; i < 255; i++) {
      highlights.set({ id: `s${i}`, target: [ids[i % ids.length]], color: '#123456' });
    }
    expect(codeOf(() => highlights.set({ id: 'x', target: [ids[0]], color: 'red' }))).toBe(
      'invalidInput',
    );
    expect(highlights.list().slice(0, 1)).toEqual(before);
  });

  it('takes IDs not in the document, a set of IDs and the features of layers', () => {
    const { instance, ids } = instanceOf();
    const { highlights } = instance.draw;
    const layerId = instance.draw.features.get(ids[0])?.layerId as string;
    expect(highlights.set({ id: 'a', target: ['none', ids[0]], color: '#ff0000' }).target).toEqual([
      'none',
      ids[0],
    ]);
    instance.draw.selection.set('feature', ids.slice(0, 2));
    const set = instance.draw.selection.get().ids;
    expect(highlights.set({ id: 'b', target: set, color: '#ff0000' }).target).toBe(set);
    const layers = { layerIds: [layerId, 'no-layer'] };
    expect(highlights.set({ id: 'c', target: layers, color: '#ff0000' }).target).toBe(layers);
  });

  it('changes neither the document nor the selection, sends no change, and is not saved', () => {
    const { instance, ids } = instanceOf();
    const { draw } = instance;
    draw.selection.set('feature', [ids[0]]);
    // The document without the time it is written at
    const written = () =>
      JSON.stringify({ ...draw.document.toJSON(), created: undefined, modified: undefined });
    const document = written();
    const selection = draw.selection.get().ids;
    const events: string[] = [];
    const changes: unknown[] = [];
    draw.on('document.changed', () => events.push('document.changed'));
    draw.on('selection.changed', () => events.push('selection.changed'));
    draw.document.subscribe((change) => changes.push(change));
    draw.highlights.set({ id: 'a', target: ids, color: '#ff0000' });
    draw.highlights.set({ id: 'a', target: ids.slice(2), color: '#00ff00' });
    draw.highlights.remove('a');
    draw.highlights.set({ id: 'b', target: ids, color: '#00ff00' });
    expect(events).toEqual([]);
    expect(changes).toEqual([]);
    expect(draw.selection.get().ids).toBe(selection);
    expect(written()).toBe(document);
    expect(written()).not.toContain('#00ff00');
  });

  it('is refused on an instance destroyed', () => {
    const { instance, ids } = instanceOf();
    const { highlights } = instance.draw;
    instance.draw.destroy();
    expect(codeOf(() => highlights.set({ id: 'a', target: ids, color: '#ff0000' }))).toBe(
      'invalidState',
    );
    expect(codeOf(() => highlights.list())).toBe('invalidState');
    expect(codeOf(() => highlights.remove('a'))).toBe('invalidState');
    expect(codeOf(() => highlights.getBBox('a'))).toBe('invalidState');
    // The capacity is a value, read as it was
    expect(highlights.capacity).toBe(255);
  });
});
