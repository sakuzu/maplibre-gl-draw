// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Whether a sketch names a row, as the drawing asks it of every row it draws
 * (`Sketches.namesRow`), on an instance
 *
 * - The question reads no ID, whether a sketch names the row or not, and holds no limit to the
 *   features named: over a drag of a layer of 100,000 points, with a sketch of an extension that
 *   names 3 features by an array of IDs over it too
 * - The rows a change creates are read by their IDs alone, once each: a sketch of a set of
 *   100,000 IDs reads, at the next frame, as many IDs as rows were created
 * - A feature created with an ID a sketch names is drawn moved; a feature created on the
 *   reference of a feature named and deleted, with an ID no sketch names, is drawn where it is
 * - A feature named, deleted and restored (written back with its reference, which the Store tells
 *   as updated) is named and drawn moved again, whether an array, a set of IDs or the rows of a
 *   drag name it
 *
 * The IDs read are counted by the counting Store under the instance.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { makeIdSet } from '../../api/impl/id-set.js';
import type { Feature, FeatureValues, TransformOperation } from '../../index.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  testTimeout,
} from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

/** The number of points of the large layers */
const SIZE = 100_000;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

function counted(options: Parameters<typeof createCountedInstance>[0] = {}): Instance {
  const instance = createCountedInstance(options);
  instances.push(instance);
  return instance;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 200; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 200 frames');
}

/** The IDs of rows the counting Store read while `fn` ran */
function idsReadDuring(instance: Instance, fn: () => void): number {
  const read = () => instance.storeWork.calls.get('getRowId') ?? 0;
  const before = read();
  fn();
  return read() - before;
}

/** The references of the rows of the features of the document, read once */
function refsOf(instance: Instance): Int32Array {
  const tables = instance.engine.context.store.getTables();
  const out: number[] = [];
  for (const feature of instance.draw.features.iterate()) {
    out.push(tables.getRowRef(feature.id) as number);
  }
  return Int32Array.from(out);
}

/** Asks of every row whether a sketch names it, as a frame does: how many are named */
function askEveryRow(instance: Instance, refs: Int32Array): number {
  const { sketches } = instance.engine;
  let named = 0;
  for (let i = 0; i < refs.length; i++) if (sketches.namesRow(refs[i])) named += 1;
  return named;
}

/** The positions of the row of a feature as the drawing reads them, and as the document holds them */
function rowPositionsOf(instance: Instance, id: string): { drawn: unknown; held: unknown } {
  const reader = drawnRowsOf(instance.engine.context.store.getTables());
  if (!reader) throw new Error('the document has no rows');
  const drawn = instance.engine.drawn.rows(reader);
  const place = reader.placeOf(reader.refOfId(id) as number);
  if (!place) throw new Error(`no row of ${id}`);
  const positions = (rows: typeof reader) => {
    const geometry = rows.geometryOf(place.group, place.row);
    return geometry?.reader.fullCoordinatesOf(geometry.at);
  };
  return { drawn: positions(drawn), held: positions(reader) };
}

const POINT = { type: 'Point' as const, geometry: { type: 'Point' as const, coordinates: [0, 0] } };

describe('the question whether a sketch names a row', () => {
  it('reads no ID over a drag of a layer of 100,000 points, nor with a sketch of 3 IDs over it', {
    timeout: testTimeout(120_000),
  }, () => {
    const instance = counted();
    const { draw } = instance;
    draw.features.createMany(gridPoints(SIZE));
    instance.map.render();
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    const refs = refsOf(instance);
    const pressed = draw.features.iterate().next().value as Feature;
    const at = (pressed.geometry as GeoJSON.Point).coordinates as [number, number];
    instance.input.move(at);
    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    drag.move([at[0] + 0.001, at[1]]);
    instance.map.render();
    expect(instance.engine.sketches.list()).toHaveLength(1);

    for (let frame = 2; frame <= 4; frame++) {
      drag.move([at[0] + frame / 1000, at[1]]);
      instance.map.render();
      let named = -1;
      expect(idsReadDuring(instance, () => (named = askEveryRow(instance, refs)))).toBe(0);
      expect(named).toBe(SIZE);
    }

    const three = [...draw.features.iterate()].slice(0, 3).map((feature) => feature.id);
    draw.sketches.add({
      id: 'ext',
      edit: {
        kind: 'transform',
        target: three,
        operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
      },
    });
    for (let frame = 5; frame <= 7; frame++) {
      drag.move([at[0] + frame / 1000, at[1]]);
      instance.map.render();
      let named = -1;
      expect(idsReadDuring(instance, () => (named = askEveryRow(instance, refs)))).toBe(0);
      expect(named).toBe(SIZE);
    }
    drag.end([at[0] + 0.01, at[1]]);
  });

  it('reads, for a sketch of a set of 100,000 IDs, as many IDs as rows a change created', {
    timeout: testTimeout(120_000),
  }, () => {
    const instance = counted();
    const { draw } = instance;
    draw.features.createMany(gridPoints(SIZE));
    const ids = [...draw.features.iterate()].map((feature) => feature.id);
    draw.sketches.add({
      id: 's',
      edit: {
        kind: 'transform',
        target: makeIdSet(ids),
        operation: { kind: 'translate', from: [0, 0], to: [0.1, 0] },
      },
    });
    settle(instance);
    const other = draw.layers.create({ id: 'other' })?.id as string;
    settle(instance);
    const refs = refsOf(instance);
    expect(askEveryRow(instance, refs)).toBe(SIZE);

    const made = draw.features.create({ ...POINT, layerId: other }) as Feature;
    const madeRef = instance.engine.context.store.getTables().getRowRef(made.id) as number;
    const every = Int32Array.from([...refs, madeRef]);
    let named = -1;
    expect(idsReadDuring(instance, () => (named = askEveryRow(instance, every)))).toBe(1);
    expect(named).toBe(SIZE);
    // Asked again, nothing changed: no ID
    expect(idsReadDuring(instance, () => askEveryRow(instance, every))).toBe(0);
  });

  for (const form of ['an array', 'a set'] as const) {
    it(`draws moved a feature created with an ID that ${form} of IDs names`, () => {
      const instance = counted();
      const { draw } = instance;
      draw.features.create({ ...POINT, id: 'a' });
      const named = ['a', 'later'];
      draw.sketches.add({
        id: 's',
        edit: {
          kind: 'transform',
          target: form === 'an array' ? named : makeIdSet(named),
          operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
        },
      });
      settle(instance);

      draw.features.create({ ...POINT, id: 'later' });
      settle(instance);
      const { drawn, held } = rowPositionsOf(instance, 'later');
      expect(held).toEqual([0, 0]);
      expect(drawn).toEqual([0.5, 0]);
    });

    it(`draws where it is a feature ${form} of IDs does not name, created on the row of one it names deleted`, () => {
      const instance = counted();
      const { draw } = instance;
      draw.features.create({ ...POINT, id: 'a' });
      const tables = instance.engine.context.store.getTables();
      const ref = tables.getRowRef('a') as number;
      draw.sketches.add({
        id: 's',
        edit: {
          kind: 'transform',
          target: form === 'an array' ? ['a'] : makeIdSet(['a']),
          operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
        },
      });
      settle(instance);
      expect(rowPositionsOf(instance, 'a').drawn).toEqual([0.5, 0]);

      draw.features.delete('a');
      // The row deleted is let go of once the change has been told and drawn
      settle(instance);
      draw.features.create({ ...POINT, id: 'b' });
      // The reference of the row deleted is taken again by the feature created
      expect(tables.getRowRef('b')).toBe(ref);
      settle(instance);
      expect(instance.engine.sketches.namesRow(ref)).toBe(false);
      const { drawn, held } = rowPositionsOf(instance, 'b');
      expect(drawn).toEqual(held);
      expect(drawn).toEqual([0, 0]);
    });
  }

  /** Deletes a feature and restores it with the values the deletion kept */
  async function deleteAndRestore(draw: Instance['draw'], id: string): Promise<void> {
    const values: FeatureValues[] = [];
    const stop = draw.document.subscribe(
      (change) => {
        if (change.previousValues) values.push(change.previousValues);
      },
      { previousValues: true },
    );
    draw.features.delete(id);
    stop();
    await draw.features.restore(values);
  }

  for (const form of ['an array', 'a set of IDs'] as const) {
    it(`names and draws moved again a feature ${form} names, deleted and restored`, async () => {
      const instance = counted();
      const { draw } = instance;
      draw.features.create({ ...POINT, id: 'a' });
      const tables = instance.engine.context.store.getTables();
      const ref = tables.getRowRef('a') as number;
      draw.sketches.add({
        id: 's',
        edit: {
          kind: 'transform',
          target: form === 'an array' ? ['a'] : makeIdSet(['a']),
          operation: { kind: 'translate', from: [0, 0], to: [0.5, 0] },
        },
      });
      settle(instance);
      expect(instance.engine.sketches.namesRow(ref)).toBe(true);

      await deleteAndRestore(draw, 'a');
      settle(instance);
      expect(tables.getRowRef('a')).toBe(ref);
      expect(instance.engine.sketches.namesRow(ref)).toBe(true);
      expect(rowPositionsOf(instance, 'a')).toEqual({ drawn: [0.5, 0], held: [0, 0] });
    });
  }

  it('names and draws moved again a feature of a drag of a layer, deleted and restored', async () => {
    const instance = counted();
    const { draw } = instance;
    draw.options.update({ snapping: { enabled: false } });
    draw.features.create({ ...POINT, id: 'a' });
    draw.features.create({ ...POINT, id: 'b', geometry: { type: 'Point', coordinates: [1, 1] } });
    draw.selection.set('layer', [draw.layers.list()[0].id]);
    settle(instance);
    const tables = instance.engine.context.store.getTables();
    const ref = tables.getRowRef('a') as number;
    instance.input.move([1, 1]);
    const drag = createSyntheticDrag(instance.engine);
    drag.start([1, 1]);
    drag.move([1.5, 1]);
    settle(instance);
    expect(instance.engine.sketches.namesRow(ref)).toBe(true);

    await deleteAndRestore(draw, 'a');
    drag.move([1.25, 1]);
    settle(instance);
    expect(tables.getRowRef('a')).toBe(ref);
    expect(instance.engine.sketches.namesRow(ref)).toBe(true);
    const { drawn, held } = rowPositionsOf(instance, 'a');
    expect(held).toEqual([0, 0]);
    expect(drawn).not.toEqual(held);
    drag.end([1.25, 1]);
  });
});

describe('the rows of the target of a sketch that moves features', () => {
  /** The targets: an array of IDs, and the features of a layer */
  const TARGETS = ['IDs', 'layer'] as const;
  const MOVE: TransformOperation = { kind: 'translate', from: [0, 0], to: [1, 1] };

  for (const target of TARGETS) {
    it(`are read again after a change that creates or updates rows, and only then: ${target}`, () => {
      const instance = counted();
      const { draw } = instance;
      const { sketches } = instance.engine;
      const [a] = draw.features.createMany([
        { ...POINT, id: 'a' },
        { ...POINT, id: 'b' },
        { ...POINT, id: 'c' },
      ]) as Feature[];
      const tables = instance.engine.context.store.getTables();
      const layerIds = [a.layerId];
      const add = (exceptIds?: readonly string[]) =>
        draw.sketches.add({
          id: 'move',
          edit: {
            kind: 'transform',
            target: target === 'layer' ? { layerIds, exceptIds } : ['a', 'b', 'c', 'd'],
            operation: MOVE,
          },
        });
      add();
      // The rows named are read before the feature named `d` is created
      expect(sketches.namesRow(tables.getRowRef('a') as number)).toBe(true);
      const first = sketches.targetRows('move');
      expect(sketches.targetRows('move'), 'the same object').toBe(first);
      draw.features.create({ ...POINT, id: 'd' });
      const second = sketches.targetRows('move');
      expect(second, 'another object after a creation').not.toBe(first);
      const d = tables.getRowRef('d') as number;
      // `d` is named by its ID by the array, not by the layer read before it was created
      expect([...(second?.refs ?? [])].includes(d)).toBe(target === 'IDs');
      draw.features.update('b', { properties: { note: 1 } });
      const third = sketches.targetRows('move');
      expect(third, 'another object after an update').not.toBe(second);
      expect(sketches.targetRows('move', true), 'asked to leave out, nothing deleted').toBe(third);
      const c = tables.getRowRef('c') as number;
      draw.features.delete('c');
      expect(sketches.targetRows('move'), 'the same object after a deletion').toBe(third);
      // Asked to leave out the rows deleted: another object, without the row deleted, kept then
      const fourth = sketches.targetRows('move', true);
      expect(fourth, 'another object, asked to leave out the rows deleted').not.toBe(third);
      expect([...(fourth?.refs ?? [])]).not.toContain(c);
      expect([...(fourth?.refs ?? [])]).toContain(tables.getRowRef('b'));
      expect(sketches.targetRows('move'), 'the same object after').toBe(fourth);
      expect(sketches.targetRows('move', true), 'asked again').toBe(fourth);
      if (target === 'layer') {
        // The features left out are among the rows: leaving others out changes nothing
        add(['a']);
        add(['b']);
        expect(sketches.targetRows('move')).toBe(fourth);
        expect([...(fourth?.refs ?? [])]).toContain(tables.getRowRef('a'));
      }
    });
  }

  it('hold a row left out when they are read while it is left out', () => {
    const instance = counted();
    const { draw } = instance;
    const { sketches } = instance.engine;
    const [a] = draw.features.createMany([
      { ...POINT, id: 'a' },
      { ...POINT, id: 'b' },
    ]) as Feature[];
    const tables = instance.engine.context.store.getTables();
    const layerIds = [a.layerId];
    const add = (exceptIds?: readonly string[]) =>
      draw.sketches.add({
        id: 'move',
        edit: { kind: 'transform', target: { layerIds, exceptIds }, operation: MOVE },
      });
    add(['a']);
    const first = sketches.targetRows('move');
    // Left out, then a write: read again while `a` is left out
    draw.features.update('b', { properties: { note: 1 } });
    const second = sketches.targetRows('move');
    expect(second).not.toBe(first);
    expect([...(second?.refs ?? [])]).toContain(tables.getRowRef('a'));
    // Named again with no write: the same rows
    add();
    expect(sketches.targetRows('move')).toBe(second);
  });

  it('leave out a row of an array of IDs deleted, and hold it again once brought back', async () => {
    const instance = counted();
    const { draw } = instance;
    const { sketches } = instance.engine;
    draw.features.createMany([
      { ...POINT, id: 'a' },
      { ...POINT, id: 'b' },
      { ...POINT, id: 'c' },
    ]);
    const tables = instance.engine.context.store.getTables();
    const c = tables.getRowRef('c') as number;
    draw.sketches.add({
      id: 'move',
      edit: { kind: 'transform', target: ['a', 'b', 'c', 'later'], operation: MOVE },
    });
    expect([...(sketches.targetRows('move')?.refs ?? [])]).toContain(c);
    const values: FeatureValues[] = [];
    const stop = draw.document.subscribe(
      (change) => {
        if (change.previousValues) values.push(change.previousValues);
      },
      { previousValues: true },
    );
    draw.features.delete('c');
    stop();
    // Deleted, then a write: read again without the row deleted
    draw.features.update('b', { properties: { note: 1 } });
    const refs = [...(sketches.targetRows('move')?.refs ?? [])];
    expect(refs).not.toContain(c);
    expect(refs).toContain(tables.getRowRef('a'));
    // Brought back with its reference: among the rows again
    await draw.features.restore(values);
    expect(tables.getRowRef('c')).toBe(c);
    expect([...(sketches.targetRows('move')?.refs ?? [])]).toContain(c);
    // Another row deleted, with a row of the target updated and a creation: the row updated is
    // read by its ID (`later` names no row, so any row updated may be one brought back) and is
    // among the rows still, as is the row brought back; the row deleted is not
    const a = tables.getRowRef('a') as number;
    draw.transact(() => {
      draw.features.delete('a');
      draw.features.create({ ...POINT, id: 'other' });
      draw.features.update('b', { properties: { note: 2 } });
    });
    const after = [...(sketches.targetRows('move')?.refs ?? [])];
    expect(after).toContain(tables.getRowRef('b'));
    expect(after).toContain(c);
    expect(after).not.toContain(a);
    expect(after).not.toContain(tables.getRowRef('other'));
  });
});
