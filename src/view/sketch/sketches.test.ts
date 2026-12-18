// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sketches of an instance: the order they apply in, the mark of a write, the features their
 * listeners are told, and the rows they name told apart by their references
 */

import { describe, expect, it } from 'vitest';
import { SUMMARY } from '../../api/impl/document-access/summary.js';
import { connectSketchWrites } from '../../api/impl/engine.js';
import { makeIdSet } from '../../api/impl/id-set.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { ROW_WRITE_STATE, ROW_WRITE_STYLE } from '../../store/built-in/drawn-rows.js';
import { changeOf, idsOfTargets, testSketches } from '../../test-utils.js';
import type { SketchChange, Sketches } from './sketches.js';

const move = (x: number): TransformOperation => ({ kind: 'translate', from: [0, 0], to: [x, 0] });

/** The features each change told, in order */
function told(sketches: Sketches): string[][] {
  const out: string[][] = [];
  sketches.subscribe((targets) => out.push(idsOfTargets(targets)));
  return out;
}

describe('the sketches', () => {
  it('draw a feature with the sketch added last that names it', () => {
    const sketches = testSketches();
    sketches.put({ id: 's1', edit: { kind: 'transform', target: ['a', 'b'], operation: move(1) } });
    sketches.put({ id: 's2', edit: { kind: 'transform', target: ['b'], operation: move(2) } });

    expect(sketches.transformOf('a')).toEqual(move(1));
    expect(sketches.transformOf('b')).toEqual(move(2));
    expect(sketches.transformOf('c')).toBeNull();
  });

  it('keep the place of a sketch added again with its ID', () => {
    const sketches = testSketches();
    sketches.put({ id: 's1', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    sketches.put({ id: 's2', edit: { kind: 'transform', target: ['a'], operation: move(2) } });
    sketches.put({ id: 's1', edit: { kind: 'transform', target: ['a'], operation: move(3) } });

    expect(sketches.list().map((s) => s.id)).toEqual(['s1', 's2']);
    expect(sketches.transformOf('a')).toEqual(move(2));
  });

  it('take a set of IDs as their target', () => {
    const sketches = testSketches();
    const target = makeIdSet(['a', 'b']);
    sketches.put({ id: 's', edit: { kind: 'transform', target, operation: move(1) } });

    expect(sketches.transformOf('b')).toEqual(move(1));
    const edit = sketches.get('s')?.edit;
    expect(edit?.kind === 'transform' ? edit.target : null).toBe(target);
  });

  it('tell the features whose drawing changed, those of the target before included', () => {
    const sketches = testSketches();
    const changes = told(sketches);
    const target = ['a', 'b'];
    sketches.put({ id: 's', edit: { kind: 'transform', target, operation: move(1) } });
    sketches.put({ id: 's', edit: { kind: 'transform', target, operation: move(2) } });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['b', 'c'], operation: move(3) } });
    sketches.remove('s');

    expect(changes).toEqual([
      ['a', 'b'],
      ['a', 'b'],
      ['a', 'b', 'c'],
      ['b', 'c'],
    ]);
    expect(sketches.empty).toBe(true);
    expect(sketches.remove('s')).toBe(false);
  });

  it('draw a feature a change of the operation that writes them updated as the document holds it, once marked', () => {
    const sketches = testSketches();
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['a', 'b'], operation: move(1) },
      drag: { operationId: 7, rows: null },
    });
    // Before the mark, a change is not the write of the sketch
    sketches.noteChange(changeOf(7, ['a']));
    expect(sketches.transformOf('a')).toEqual(move(1));

    sketches.markBeingWritten('s');
    expect(sketches.get('s')?.isBeingWritten).toBe(true);
    const changes = told(sketches);
    // A change of another operation is not its write
    sketches.noteChange(changeOf(8, ['a', 'b']));
    expect(sketches.transformOf('a')).toEqual(move(1));
    sketches.noteChange(changeOf(7, ['a', 'c']));

    expect(sketches.transformOf('a')).toBeNull();
    expect(sketches.transformOf('b')).toEqual(move(1));
    // The write tells what it changed; the features written are drawn as they are already
    expect(changes).toEqual([]);
    sketches.remove('s');
    expect(changes).toEqual([['b']]);
  });

  it('change their revision with every change of what they draw', () => {
    const sketches = testSketches();
    const before = sketches.revision;
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['a'], operation: move(1) },
      drag: { operationId: 3, rows: null },
    });
    const put = sketches.revision;
    sketches.markBeingWritten('s');
    sketches.noteChange(changeOf(3, ['a']));
    const written = sketches.revision;

    expect(put).toBeGreaterThan(before);
    expect(written).toBeGreaterThan(put);
  });
});

/** A random number generator of a seed */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The features of the comparison, and the layers they are in (features made later go to L1) */
const FEATURES = ['a', 'b', 'c', 'd', 'e'];

/**
 * A sketch as the naive table keeps it, from the text of the declaration alone: the features it
 * names (for `{ layerIds }`, the features of the layers when it was first added with them), those
 * it leaves out, what it draws, and the features whose shape was written once it was marked. One
 * of each kind is applied to a feature (every sketch of vertices that places one of its vertices).
 * A sketch that moves features, when it is added, is stacked on the earlier sketches that move
 * features and are being written that name a feature it names and have not written it (user
 * decision 9): on a feature it moves, the moves of those of them that still move features, are
 * still being written, name the feature and have not written it are applied under its move, in
 * the order they were added
 */
interface NaiveSketch {
  id: string;
  layers: string | null;
  names: Set<string>;
  except: Set<string>;
  drawn:
    | { kind: 'transform'; x: number }
    | { kind: 'update'; x: number; geometry: boolean }
    | { kind: 'place' };
  places: Map<string, number>;
  marked: boolean;
  written: Set<string>;
  /** The IDs of the earlier sketches it is stacked on, decided when it was added */
  below: string[];
}

describe('the sketches against a naive table, for operations drawn at random', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`apply to each feature and vertex what the declaration says (seed ${seed})`, () => {
      const random = mulberry32(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
      const layers = new Map<string, string[]>([
        ['L1', ['a', 'b', 'c']],
        ['L2', ['d', 'e']],
      ]);
      // The references of the rows of the features, given as they are first asked
      const refs = new Map<string, number>();
      const ids: string[] = [];
      const refOf = (id: string): number => {
        if (!refs.has(id)) refs.set(id, ids.push(id) - 1);
        return refs.get(id) as number;
      };
      const sketches = testSketches({
        captureLayers: (layerIds) =>
          makeIdSet([...layerIds.values()].flatMap((id) => layers.get(id) ?? [])),
        rowsOf: (set) => Int32Array.from([...set.iterate()].map(refOf)),
        setOfRows: (list) => makeIdSet(Array.from(list, (ref) => ids[ref])),
        rowOf: refOf,
        idOf: (ref) => ids[ref],
      });
      // The table: the sketches in the order they were added, the one added last at the end
      const table: NaiveSketch[] = [];
      let made = 0;
      for (let step = 0; step < 200; step++) {
        const roll = random();
        const id = pick(['s1', 's2', 's3', 's4']);
        if (roll < 0.55) {
          const kind = pick(['transform', 'placeVertices', 'update'] as const);
          const x = Math.floor(random() * 5) + 1;
          const marked = random() < 0.3;
          const before = table.find((entry) => entry.id === id);
          let naive: NaiveSketch;
          if (kind === 'transform') {
            const form = pick(['array', 'set', 'layers', 'layers but some'] as const);
            const ids = FEATURES.filter(() => random() < 0.5);
            const layerIds = [pick(['L1', 'L2'])];
            const except = form === 'layers but some' ? [pick(FEATURES)] : [];
            const target =
              form === 'array'
                ? ids
                : form === 'set'
                  ? makeIdSet(ids)
                  : form === 'layers'
                    ? { layerIds }
                    : { layerIds, exceptIds: except };
            const layersKey = form.startsWith('layers') ? layerIds.join() : null;
            // The rows of layers are read when the sketch is first added with these layers
            const names =
              layersKey === null
                ? new Set(ids)
                : before?.layers === layersKey
                  ? before.names
                  : new Set(layerIds.flatMap((layerId) => layers.get(layerId) ?? []));
            naive = {
              id,
              layers: layersKey,
              names,
              except: new Set(except),
              drawn: { kind: 'transform', x },
              places: new Map(),
              marked,
              written: new Set(),
              below: [],
            };
            // Added (not put again): stacked on the earlier sketches that move features, are being
            // written, and have a feature it names not written yet
            if (!before) {
              const later = naive;
              naive.below = table
                .filter(
                  (entry) =>
                    entry.drawn.kind === 'transform' &&
                    entry.marked &&
                    [...entry.names].some(
                      (f) =>
                        !entry.except.has(f) &&
                        !entry.written.has(f) &&
                        later.names.has(f) &&
                        !later.except.has(f),
                    ),
                )
                .map((entry) => entry.id);
            }
            sketches.put({
              id,
              edit: { kind, target, operation: move(x) },
              isBeingWritten: marked,
            });
          } else if (kind === 'placeVertices') {
            const vertices = FEATURES.filter(() => random() < 0.4).flatMap((featureId) =>
              [0, 1, 2]
                .filter(() => random() < 0.5)
                .map((index) => ({ featureId, vertex: { ring: 0, index }, position: [x, index] })),
            );
            const places = new Map(
              vertices.map((v) => [`${v.featureId}/${v.vertex.index}`, x] as const),
            );
            naive = {
              id,
              layers: null,
              names: new Set(vertices.map((v) => v.featureId)),
              except: new Set(),
              drawn: { kind: 'place' },
              places,
              marked,
              written: new Set(),
              below: [],
            };
            sketches.put({ id, edit: { kind, vertices }, isBeingWritten: marked });
          } else {
            const featureId = pick(FEATURES);
            // A patch that gives a geometry, or attributes alone
            const geometry = random() < 0.3;
            naive = {
              id,
              layers: null,
              names: new Set([featureId]),
              except: new Set(),
              drawn: { kind: 'update', x, geometry },
              places: new Map(),
              marked,
              written: new Set(),
              below: [],
            };
            sketches.put({
              id,
              edit: {
                kind,
                featureId,
                patch: geometry
                  ? { properties: { x }, geometry: { type: 'Point', coordinates: [x, 0] } }
                  : { properties: { x } },
              },
              isBeingWritten: marked,
            });
          }
          // Added again, a sketch keeps its place, what was written while it stays marked, and the
          // sketches it is stacked on
          if (before) {
            if (marked && before.marked) naive.written = before.written;
            naive.below = before.below;
            table[table.indexOf(before)] = naive;
          } else {
            table.push(naive);
          }
        } else if (roll < 0.7) {
          const at = table.findIndex((entry) => entry.id === id);
          expect(sketches.remove(id)).toBe(at >= 0);
          if (at >= 0) table.splice(at, 1);
          for (const entry of table) entry.below = entry.below.filter((other) => other !== id);
        } else if (roll < 0.85) {
          // A write of the shapes of some features, after a sketch was marked
          const entry = table.find((sketch) => sketch.id === id);
          if (entry) entry.marked = true;
          sketches.markBeingWritten(id);
          const updated = FEATURES.filter(() => random() < 0.4);
          sketches.noteChange(changeOf(9, updated, refOf));
          for (const sketch of table) {
            if (!sketch.marked) continue;
            for (const featureId of updated) {
              if (sketch.names.has(featureId) && !sketch.except.has(featureId)) {
                sketch.written.add(featureId);
              }
            }
          }
        } else {
          // A feature made in a layer, after some sketches read it
          const made_ = `n${made++}`;
          layers.get('L1')?.push(made_);
        }

        expect(sketches.list().map((sketch) => sketch.id)).toEqual(table.map((entry) => entry.id));
        for (const featureId of [...FEATURES, ...Array.from({ length: made }, (_, i) => `n${i}`)]) {
          const names = (entry: NaiveSketch) =>
            entry.names.has(featureId) && !entry.except.has(featureId);
          // Its row is named while a sketch names it, written or not
          expect(sketches.namesRow(refOf(featureId)), featureId).toBe(table.some(names));
          // Of each kind, the sketch added last that names it, none when its write wrote it (one
          // added before is not applied in its place)
          const lastOf = (kind: NaiveSketch['drawn']['kind']) => {
            const last = [...table]
              .reverse()
              .find((entry) => entry.drawn.kind === kind && names(entry));
            return last && !last.written.has(featureId) ? last : null;
          };
          const update = lastOf('update');
          const transform = lastOf('transform');
          // Every vertex placed by the sketches of vertices that name the feature, that of the
          // sketch added last for one vertex: a sketch whose write wrote it places none, nor lets
          // one before it place the vertices it places
          const placed = new Map<string, number>();
          for (const entry of table) {
            if (entry.drawn.kind !== 'place') continue;
            for (const [key, x] of entry.places) {
              if (!key.startsWith(`${featureId}/`)) continue;
              placed.delete(key);
              if (!entry.written.has(featureId)) placed.set(key, x);
            }
          }
          // No vertex is placed on a feature whose patch gives a geometry
          if (update?.drawn.kind === 'update' && update.drawn.geometry) placed.clear();
          const expected: Record<string, unknown> = {};
          if (update?.drawn.kind === 'update') {
            expected.update = update.drawn.geometry
              ? {
                  properties: { x: update.drawn.x },
                  geometry: { type: 'Point', coordinates: [update.drawn.x, 0] },
                }
              : { properties: { x: update.drawn.x } };
          }
          if (transform?.drawn.kind === 'transform') {
            // The moves stacked under it, in the order they were added
            const under = table.filter(
              (entry) =>
                transform.below.includes(entry.id) &&
                entry.drawn.kind === 'transform' &&
                entry.marked &&
                names(entry) &&
                !entry.written.has(featureId),
            );
            if (under.length > 0) {
              expected.under = under.map((entry) => move((entry.drawn as { x: number }).x));
            }
            expected.transform = move(transform.drawn.x);
          }
          const edit = sketches.drawnEditOf(featureId);
          const got = (edit?.places ?? []).map(
            (place) =>
              [`${featureId}/${place.vertex.index}`, place.position[0]] as [string, number],
          );
          expect(new Map(got), featureId).toEqual(placed);
          expect(got.length, featureId).toBe(placed.size);
          if (placed.size === 0 && Object.keys(expected).length === 0) {
            expect(edit, featureId).toBeNull();
            continue;
          }
          const { places: _places, ...rest } = edit ?? {};
          expect(rest, featureId).toEqual(expected);
          expect(edit?.places === undefined, featureId).toBe(placed.size === 0);
          // The operation, the vertices placed and whether a sketch draws it say the same
          expect(sketches.transformOf(featureId), featureId).toEqual(expected.transform ?? null);
          expect(sketches.placesOf(featureId), featureId).toEqual(edit?.places ?? null);
          expect(sketches.draws(featureId), featureId).toBe(true);
        }
      }
    });
  }
});

describe('a sketch of the features of layers', () => {
  /** Sketches over layers whose rows are counted each time they are read */
  function layered() {
    const layers = new Map<string, string[]>([
      ['L1', ['a', 'b']],
      ['L2', ['c']],
    ]);
    const reads: string[][] = [];
    const sketches = testSketches({
      captureLayers: (layerIds) => {
        reads.push([...layerIds.values()]);
        return makeIdSet([...layerIds.values()].flatMap((id) => layers.get(id) ?? []));
      },
    });
    return { layers, reads, sketches };
  }

  it('leaves out the features made after it was first added, and those of exceptIds', () => {
    const { layers, reads, sketches } = layered();
    sketches.put({
      id: 's',
      edit: {
        kind: 'transform',
        target: { layerIds: ['L1'], exceptIds: ['b'] },
        operation: move(1),
      },
    });
    layers.get('L1')?.push('made');
    // Added again with the same layers, it keeps the features first read
    sketches.put({
      id: 's',
      edit: {
        kind: 'transform',
        target: { layerIds: ['L1'], exceptIds: ['b'] },
        operation: move(2),
      },
    });

    expect(sketches.transformOf('a')).toEqual(move(2));
    expect(sketches.transformOf('b')).toBeNull();
    expect(sketches.transformOf('made')).toBeNull();
    expect(reads).toEqual([['L1']]);
  });

  it('reads the layers again when added again with others', () => {
    const { layers, reads, sketches } = layered();
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: { layerIds: ['L1'] }, operation: move(1) },
    });
    layers.get('L1')?.push('made');
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: { layerIds: ['L1', 'L2'] }, operation: move(1) },
    });

    expect(sketches.transformOf('made')).toEqual(move(1));
    expect(sketches.transformOf('c')).toEqual(move(1));
    expect(reads).toEqual([['L1'], ['L1', 'L2']]);
  });

  it('draws a feature made after an array or a set of IDs that names it was added', () => {
    const sketches = testSketches();
    sketches.put({ id: 's1', edit: { kind: 'transform', target: ['later'], operation: move(1) } });
    sketches.put({
      id: 's2',
      edit: { kind: 'transform', target: makeIdSet(['later2']), operation: move(2) },
    });

    expect(sketches.transformOf('later')).toEqual(move(1));
    expect(sketches.transformOf('later2')).toEqual(move(2));
  });

  it('reads the features left out again when exceptIds changes', () => {
    const { sketches } = layered();
    const target = (exceptIds: readonly string[]) => ({ layerIds: ['L1'], exceptIds });
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: target(['a']), operation: move(1) },
    });
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: target(['b']), operation: move(1) },
    });

    expect(sketches.transformOf('a')).toEqual(move(1));
    expect(sketches.transformOf('b')).toBeNull();
  });
});

/**
 * Sketches over rows whose references are given by ID (a map the test changes), counting the
 * reads of the rows of sets and of the IDs of rows
 */
function overRows(rows: Record<string, number>) {
  const refs = new Map(Object.entries(rows));
  const reads = { sets: 0, ids: 0 };
  const idOfRef = (ref: number): string | undefined => {
    for (const [id, at] of refs) if (at === ref) return id;
    return undefined;
  };
  const sketches = testSketches({
    rowsOf: (ids) => {
      reads.sets += 1;
      const out: number[] = [];
      for (const id of ids.iterate()) {
        const ref = refs.get(id);
        if (ref !== undefined) out.push(ref);
      }
      return Int32Array.from(out);
    },
    rowOf: (id) => refs.get(id),
    idOf: (ref) => {
      reads.ids += 1;
      return idOfRef(ref);
    },
    setOfRows: (list) => makeIdSet(Array.from(list, (ref) => idOfRef(ref) ?? '')),
  });
  /** A change of the document that created, deleted and updated rows, or that replaced it */
  const change = (
    created: number[],
    deleted: number[] = [],
    reset = false,
    updated: number[] = [],
  ): SketchChange => ({
    operationId: 1,
    reset,
    layers: () => [
      {
        created: Int32Array.from(created),
        updated: Int32Array.from(updated),
        deleted: Int32Array.from(deleted),
        wroteShape: () => false,
      },
    ],
  });
  return { refs, reads, sketches, change };
}

/** The references of `0` to `count - 1` the sketches name */
function namedOf(sketches: Sketches, count: number): number[] {
  return Array.from({ length: count }, (_, ref) => ref).filter((ref) => sketches.namesRow(ref));
}

describe('the rows the sketches name', () => {
  it('are told from the others by their references, the targets read once while nothing changes', () => {
    const { reads, sketches } = overRows({ a: 3, b: 7, c: 9 });
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['a', 'b', 'gone'], operation: move(1) },
    });

    expect(namedOf(sketches, 100)).toEqual([3, 7]);
    for (let ref = 0; ref < 100; ref++) sketches.namesRow(ref);
    expect(reads).toEqual({ sets: 1, ids: 0 });
    // A sketch added again with the same target keeps the rows read
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['a', 'b', 'gone'], operation: move(2) },
    });
    expect(namedOf(sketches, 100)).toEqual([3, 7]);
    expect(reads).toEqual({ sets: 1, ids: 0 });
  });

  it('are read again when a sketch is added, replaced or removed', () => {
    const { reads, sketches } = overRows({ a: 3, c: 9, d: 11 });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3]);
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a', 'c'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3, 9]);
    sketches.put({ id: 't', edit: { kind: 'update', featureId: 'd', patch: { properties: {} } } });
    expect(namedOf(sketches, 20)).toEqual([3, 9, 11]);
    sketches.remove('s');
    expect(namedOf(sketches, 20)).toEqual([11]);
    sketches.remove('t');
    expect(namedOf(sketches, 20)).toEqual([]);
    expect(reads.ids).toBe(0);
  });

  it('are read again from the rows a change creates alone, each by its ID: a feature given back has another row', () => {
    const { refs, reads, sketches, change } = overRows({ a: 3, b: 5 });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3]);
    const before = reads.sets;

    refs.delete('a');
    sketches.noteChange(change([], [3]));
    refs.set('a', 11);
    sketches.noteChange(change([11]));
    expect(namedOf(sketches, 20)).toEqual([11]);
    expect(sketches.namesRow(3)).toBe(false);
    expect(reads).toEqual({ sets: before, ids: 1 });
  });

  it('do not name a feature they do not name created on the reference of a feature deleted', () => {
    const { refs, reads, sketches, change } = overRows({ a: 3 });
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: makeIdSet(['a', 'later']), operation: move(1) },
    });
    expect(namedOf(sketches, 20)).toEqual([3]);

    refs.delete('a');
    sketches.noteChange(change([], [3]));
    expect(sketches.namesRow(3)).toBe(false);
    refs.set('other', 3);
    sketches.noteChange(change([3]));
    expect(sketches.namesRow(3)).toBe(false);
    // A feature created with an ID they name is named
    refs.set('later', 4);
    sketches.noteChange(change([4]));
    expect(namedOf(sketches, 20)).toEqual([4]);
    expect(reads.ids).toBe(2);
    expect(sketches.drawnEditOf('later')).toEqual({ transform: move(1) });
    expect(sketches.drawnEditOf('other')).toBeNull();
  });

  it('read again a row a restore brings back with its reference, told as updated, by its ID', () => {
    const { refs, reads, sketches, change } = overRows({ a: 3, b: 5 });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3]);

    refs.delete('a');
    sketches.noteChange(change([], [3]));
    expect(namedOf(sketches, 20)).toEqual([]);
    // Written back with its reference: the Store tells it as updated, not created
    refs.set('a', 3);
    sketches.noteChange(change([], [], false, [3, 5]));
    expect(namedOf(sketches, 20)).toEqual([3]);
    // The row brought back alone is read, and the row only updated is not
    expect(reads.ids).toBe(1);
  });

  it('name the rows of a set of rows by their references alone, without an ID read', () => {
    const held = new Set([3, 5]);
    const reads = { ids: 0 };
    const set = makeIdSet(['a', 'b']);
    const sketches = testSketches({
      rowOf: (id) => ({ a: 3, b: 5, again: 8 })[id],
      idOf: (ref) => {
        reads.ids += 1;
        return ref === 8 ? 'a' : undefined;
      },
      rowMembership: (ids) => (ids === set ? (ref) => held.has(ref) : null),
    });
    // The set of rows a drag of the select mode gives
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: set, operation: move(1) },
      drag: { operationId: 1, rows: null },
    });
    expect(namedOf(sketches, 20)).toEqual([3, 5]);
    // Deleted, then a feature made with the ID of one of them on another row: none named
    held.delete(3);
    sketches.noteChange({
      operationId: 1,
      reset: false,
      layers: () => [
        {
          created: Int32Array.of(8),
          updated: new Int32Array(0),
          deleted: Int32Array.of(3),
          wroteShape: () => false,
        },
      ],
    });
    expect(namedOf(sketches, 20)).toEqual([5]);
    expect(sketches.drawnEditOf('a', 8)).toBeNull();
    // Brought back with its reference and its ID: named again
    held.add(3);
    expect(namedOf(sketches, 20)).toEqual([3, 5]);
    expect(reads.ids).toBe(0);
  });

  it('name the features of a set of rows an extension gives by their IDs, as its set answers has', () => {
    const held = new Set([3, 5]);
    const rows = new Map([
      ['a', 3],
      ['b', 5],
    ]);
    const set = makeIdSet(['a', 'b']);
    const sketches = testSketches({
      rowsOf: (ids) => Int32Array.from([...ids.iterate()].flatMap((id) => rows.get(id) ?? [])),
      rowOf: (id) => rows.get(id),
      idOf: (ref) => [...rows].find(([, at]) => at === ref)?.[0],
      rowMembership: (ids) => (ids === set ? (ref) => held.has(ref) : null),
    });
    sketches.put({ id: 's', edit: { kind: 'transform', target: set, operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3, 5]);
    // Deleted, then made again with its ID on another row: named, as the set has its ID
    held.delete(3);
    rows.delete('a');
    sketches.noteChange({
      operationId: 1,
      reset: false,
      layers: () => [
        {
          created: new Int32Array(0),
          updated: new Int32Array(0),
          deleted: Int32Array.of(3),
          wroteShape: () => false,
        },
      ],
    });
    rows.set('a', 8);
    sketches.noteChange({
      operationId: 2,
      reset: false,
      layers: () => [
        {
          created: Int32Array.of(8),
          updated: new Int32Array(0),
          deleted: new Int32Array(0),
          wroteShape: () => false,
        },
      ],
    });
    expect(namedOf(sketches, 20)).toEqual([5, 8]);
    expect(sketches.drawnEditOf('a', 8)).toEqual({ transform: move(1) });
  });

  it('tell a set of rows as named by its rows only for a drag of the select mode', () => {
    const set = makeIdSet(['a', 'b']);
    const other = makeIdSet(['a']);
    const sketches = testSketches({
      rowMembership: (ids) => (ids === set || ids === other ? () => true : null),
    });
    const told: boolean[] = [];
    sketches.subscribe((targets) => {
      for (const target of targets) told.push(target.byRows === true);
    });
    sketches.put({
      id: 'drag',
      edit: { kind: 'transform', target: set, operation: move(1) },
      drag: { operationId: 1, rows: null },
    });
    sketches.put({
      id: 'extension',
      edit: { kind: 'transform', target: other, operation: move(1) },
    });
    expect(told).toEqual([true, false]);
    expect(sketches.held().map((target) => target.byRows)).toEqual([true, false]);
  });

  it('read again a row a restore brings back after more rows were deleted than are kept', () => {
    const { refs, reads, sketches, change } = overRows({ a: 3, b: 5 });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3]);
    const others = Array.from({ length: 5_000 }, (_, i) => 100 + i);
    refs.delete('a');
    sketches.noteChange(change([], [3, ...others]));
    // Read again from its set at the next frame, without the row deleted
    expect(namedOf(sketches, 20)).toEqual([]);
    // A change that creates no feature brings no row back: no row it updates is read
    const before = reads.ids;
    sketches.noteChange({ ...change([], [], false, [5]), createsFeatures: false });
    expect(reads.ids).toBe(before);
    // Written back with its reference, told as updated
    refs.set('a', 3);
    sketches.noteChange(change([], [], false, [3, 5]));
    expect(namedOf(sketches, 20)).toEqual([3]);
  });

  it('keep no more rows deleted than are kept, and read the rows again from the sets past them', () => {
    const { reads, sketches, change } = overRows({ a: 3 });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3]);
    const before = reads.sets;
    sketches.noteChange(
      change(
        [],
        Array.from({ length: 5_000 }, (_, i) => 100 + i),
      ),
    );
    expect(namedOf(sketches, 20)).toEqual([3]);
    expect(reads).toEqual({ sets: before + 1, ids: 0 });
  });

  it('read again a row deleted and brought back in one notification of the instance, past the rows kept', () => {
    const { sketches } = overRows({ a: 3, x: 4 });
    // What the instance tells the sketches of a notification (`connectSketchWrites`)
    let tell: ((change: unknown) => void) | null = null;
    const store = {
      subscribe: (listener: (change: unknown) => void) => {
        tell = listener;
        return () => undefined;
      },
    } as unknown as Parameters<typeof connectSketchWrites>[0];
    connectSketchWrites(store, sketches, { readChange: () => undefined }, (() => ({
      keys: [],
    })) as unknown as Parameters<typeof connectSketchWrites>[3]);
    const none = new Int32Array(0);
    const rows = (deleted: number[], updated: number[] = []) => ({
      layerId: 'L',
      rows: {
        created: none,
        updated: Int32Array.from(updated),
        deleted: Int32Array.from(deleted),
        fields: new Set(),
      },
    });
    const notify = (features: object, rowsWritten: object[]) =>
      (tell as unknown as (change: unknown) => void)({
        features,
        [SUMMARY]: { operationId: 1, rowsWritten },
      });
    // A sketch given by IDs is shown while 4,000 rows are deleted: they are kept as deleted
    sketches.put({ id: 'before', edit: { kind: 'transform', target: ['x'], operation: move(1) } });
    notify({ deleted: [] }, [rows(Array.from({ length: 4_000 }, (_, i) => 100 + i))]);
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(sketches.namesRow(3)).toBe(true);
    // One notification of two transactions: the first deletes a and 200 others, past the rows
    // kept; the second brings a back with its reference. The deletion and the creation of a fold
    // into an update: no feature is told created
    notify({ updated: [{ id: 'a' }] }, [
      rows([3, ...Array.from({ length: 200 }, (_, i) => 5_000 + i)]),
      rows([], [3]),
    ]);
    expect(sketches.namesRow(3)).toBe(true);
  });

  it('read again a row a restore brings back after a frame read the rows without it', () => {
    const { refs, sketches, change } = overRows({ a: 3, b: 5 });
    // Its rows are not read before the row is deleted
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    refs.delete('a');
    sketches.noteChange(change([], [3]));
    expect(namedOf(sketches, 20)).toEqual([]);
    refs.set('a', 3);
    sketches.noteChange(change([], [], false, [3, 5]));
    expect(namedOf(sketches, 20)).toEqual([3]);
  });

  it('read again a row a restore brings back of a feature deleted before the sketch was added', () => {
    const { refs, sketches, change } = overRows({ a: 3, b: 5 });
    refs.delete('a');
    sketches.noteChange(change([], [3]));
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([]);
    refs.set('a', 3);
    sketches.noteChange(change([], [], false, [3, 5]));
    expect(namedOf(sketches, 20)).toEqual([3]);
  });

  it('read the rows again from the sets once a change made more rows than are kept', () => {
    const { refs, reads, sketches, change } = overRows({ a: 3 });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3]);
    const created = Array.from({ length: 5_000 }, (_, i) => 100 + i);
    for (const ref of created) refs.set(`n${ref}`, ref);
    sketches.noteChange(change(created));
    expect(sketches.namesRow(3)).toBe(true);
    expect(sketches.namesRow(100)).toBe(false);
    // The rows of the set read again, and none of the rows created by its ID
    expect(reads).toEqual({ sets: 2, ids: 0 });
  });

  it('are read again from the sets after a change that replaces the document', () => {
    const { refs, reads, sketches, change } = overRows({ a: 3 });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    expect(namedOf(sketches, 20)).toEqual([3]);
    refs.set('a', 8);
    sketches.noteChange(change([8], [3], true));

    expect(namedOf(sketches, 20)).toEqual([8]);
    expect(reads).toEqual({ sets: 2, ids: 0 });
  });

  it('leave out the rows of exceptIds, read again alone when other exceptIds are given', () => {
    const ids = ['a', 'b', 'c'];
    const read: string[][] = [];
    const sketches = testSketches({
      captureLayers: () => makeIdSet(ids),
      rowsOf: (set) => {
        read.push([...set.iterate()]);
        return Int32Array.from([...set.iterate()].map((id) => ids.indexOf(id)));
      },
    });
    const put = (exceptIds: readonly string[]) =>
      sketches.put({
        id: 's',
        edit: { kind: 'transform', target: { layerIds: ['L1'], exceptIds }, operation: move(1) },
      });
    put(['b']);
    expect(namedOf(sketches, 3)).toEqual([0, 2]);
    put(['b']);
    expect(namedOf(sketches, 3)).toEqual([0, 2]);
    put(['a']);
    expect(namedOf(sketches, 3)).toEqual([1, 2]);
    // The rows of the layers once, those left out once for each other exceptIds
    expect(read).toEqual([['a', 'b', 'c'], ['b'], ['a']]);
  });

  it('name any number of features without an ID read', () => {
    const rows = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`f${i}`, i]));
    const { reads, sketches } = overRows(rows);
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: Object.keys(rows), operation: move(1) },
    });

    expect(namedOf(sketches, 5_001)).toHaveLength(5_000);
    expect(sketches.namesRow(5_000)).toBe(false);
    expect(reads.ids).toBe(0);
  });
});

/** The features and the bits of each change told, in order */
function toldWith(sketches: Sketches): { ids: string[]; what: number }[] {
  const out: { ids: string[]; what: number }[] = [];
  sketches.subscribe((targets, what) => out.push({ ids: idsOfTargets(targets), what }));
  return out;
}

const RED = { strokeColor: '#ff0000' };

describe('the looks and the states of the rows that change the sketch they are drawn with', () => {
  it('are told when a sketch added later draws a feature an earlier sketch with a look drew', () => {
    const sketches = testSketches();
    sketches.put({
      id: 'a',
      edit: { kind: 'transform', target: ['f'], operation: move(1) },
      style: RED,
    });
    const changes = toldWith(sketches);
    sketches.put({ id: 'b', edit: { kind: 'transform', target: ['f'], operation: move(2) } });
    expect(changes[0].ids).toEqual(['f']);
    expect(changes[0].what & ROW_WRITE_STYLE).not.toBe(0);
    // And when it goes, the earlier one draws it again
    sketches.remove('b');
    expect(changes[1].what & ROW_WRITE_STYLE).not.toBe(0);
  });

  it('are told when a sketch added later draws a feature an earlier patch hid', () => {
    const sketches = testSketches();
    sketches.put({
      id: 'a',
      edit: { kind: 'update', featureId: 'f', patch: { visible: false } },
    });
    const changes = toldWith(sketches);
    sketches.put({ id: 'b', edit: { kind: 'transform', target: ['f'], operation: move(2) } });
    expect(changes[0].what & ROW_WRITE_STATE).not.toBe(0);
  });

  for (const [name, first, second] of [
    [
      'other exceptIds',
      { layerIds: ['L1'], exceptIds: ['a'] },
      { layerIds: ['L1'], exceptIds: ['b'] },
    ],
    ['another array', ['a'], ['a', 'b']],
  ] as const) {
    it(`are told for a sketch with a look added again with the same look and ${name}`, () => {
      const sketches = testSketches({ captureLayers: () => makeIdSet(['a', 'b', 'c']) });
      const put = (target: typeof first | typeof second) =>
        sketches.put({
          id: 's',
          edit: { kind: 'transform', target: target as never, operation: move(1) },
          style: { ...RED },
        });
      put(first);
      const changes = toldWith(sketches);
      put(second);
      expect(changes[0].what & ROW_WRITE_STYLE).not.toBe(0);
      // The same rows and the same look again: nothing of the looks
      put(second);
      expect(changes[1].what & ROW_WRITE_STYLE).toBe(0);
    });
  }

  it('are told for the rows a marked sketch with a look had written, and not for the others', () => {
    const sketches = testSketches();
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['f', 'g'], operation: move(1) },
      style: RED,
      isBeingWritten: true,
    });
    const changes = toldWith(sketches);
    sketches.noteChange(changeOf(1, ['f']));
    expect(changes).toHaveLength(1);
    expect(changes[0].ids).toEqual(['f']);
    expect(changes[0].what & ROW_WRITE_STYLE).not.toBe(0);
    expect(sketches.draws('f')).toBe(false);
    expect(sketches.draws('g')).toBe(true);
  });

  it('are not told for the rows a marked sketch without a look or a state had written', () => {
    const sketches = testSketches();
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['f'], operation: move(1) },
      isBeingWritten: true,
    });
    const changes = toldWith(sketches);
    sketches.noteChange(changeOf(1, ['f']));
    expect(changes).toEqual([]);
  });
});
