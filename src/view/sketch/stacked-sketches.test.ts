// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Sketches of several kinds that name one feature, on a real instance: one table of the kinds put
 * together, the order they are added in, who adds them and the state of the feature
 *
 * The expectations come from the text of the declaration (change 200): one sketch of each kind is
 * applied, in the order the patch, the vertices placed, the move, whatever the order they were
 * added in, all in the coordinates of the document. The shape expected is the one the document
 * holds once the same edits are written in that order on another instance (`features.update` with
 * the patch, the vertices written where the placements put them, then `features.scale`): the
 * features as the sketches draw them are the features those writes would write. A locked feature
 * takes no sketch. Once a sketch is marked `isBeingWritten`, a feature whose geometry is written
 * after that is drawn without it (the sketches of the other kinds still apply, and one of its kind
 * added before it does not apply in its place). No vertex is placed on a feature a patch gives a
 * geometry to. The rows as drawn and `draw.rendered.get` give the same shape.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Feature, FeaturePatch, IdSet, SketchEdit } from '../../index.js';
import { placeVertices, type VertexPlace } from '../../shared/utils/vertex-placements.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance } from '../../test-utils.js';
import type { SketchInput } from './sketches.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** The kinds of sketches */
type Kind = 'update' | 'placeVertices' | 'transform';

/** The kinds put together on one feature */
const COMBINATIONS: readonly (readonly Kind[])[] = [
  ['update', 'transform'],
  ['transform', 'placeVertices'],
  ['update', 'placeVertices'],
  ['update', 'placeVertices', 'transform'],
];

/**
 * Who adds the sketches: a drag of the select mode (with an operation of its own), an extension,
 * or both on one feature (`mixed`: the sketch of the last kind put together by a drag of the select
 * mode, the others by extensions)
 */
const ADDERS = ['drag', 'extension', 'mixed'] as const;
type Adder = (typeof ADDERS)[number];

/** Who adds the sketch of a kind, of the kinds put together */
function adderOf(adder: Adder, kind: Kind, kinds: readonly Kind[]): 'drag' | 'extension' {
  if (adder !== 'mixed') return adder;
  return kind === kinds[kinds.length - 1] ? 'drag' : 'extension';
}

/** The ID of the sketch of a kind a drag or an extension adds (`early`: one added before) */
function idOf(by: 'drag' | 'extension', kind: Kind, early = false): string {
  return `${by === 'drag' ? 'maplibre-gl-draw:' : ''}${kind}${early ? '-early' : ''}`;
}

/**
 * The states of the feature: as it is, locked, its geometry written once the sketch of a kind is
 * marked (`written: <kind>`), or the patch, when there is one, giving a geometry of fewer vertices
 */
const STATES = ['as it is', 'locked', 'written', 'a patch gives fewer vertices'] as const;
type State = (typeof STATES)[number];

/** The features the sketches are put on: a square, and a circle */
const FEATURES = ['polygon', 'circle'] as const;
type FeatureName = (typeof FEATURES)[number];

/** A square ring from a corner */
function ring(x: number, y: number, size = 1): [number, number][] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
    [x, y],
  ];
}

/** The geometry of the feature in the document */
function geometryOf(name: FeatureName, written: boolean): Feature['geometry'] {
  if (name === 'circle') return { type: 'Point', coordinates: written ? [1.5, 1] : [1, 1] };
  return { type: 'Polygon', coordinates: [ring(written ? 1.5 : 1, 1)] };
}

/** The feature of the scene, as `features.create` takes it */
function inputOf(name: FeatureName) {
  return name === 'circle'
    ? {
        id: 'f',
        type: 'Circle' as const,
        geometry: geometryOf(name, false),
        properties: { [RADIUS]: 1000 },
      }
    : { id: 'f', type: 'Polygon' as const, geometry: geometryOf(name, false), properties: {} };
}

/** The patch of a sketch of a patch (`fewer`: one that gives a geometry of fewer vertices) */
function patchOf(name: FeatureName, fewer: boolean, early = false): FeaturePatch {
  const properties =
    name === 'circle' ? { [RADIUS]: early ? 3000 : 2000 } : { note: early ? 2 : 1 };
  if (!fewer) return { properties };
  const geometry: Feature['geometry'] =
    name === 'circle'
      ? { type: 'Point', coordinates: [0.5, 0.5] }
      : {
          type: 'Polygon',
          coordinates: [
            [
              [0.5, 0.5],
              [2, 0.5],
              [0.5, 2],
              [0.5, 0.5],
            ],
          ],
        };
  return { properties, geometry };
}

/** The vertices a sketch of vertices places (`early`: the one added before, of the same vertex) */
function placesOf(name: FeatureName, early = false): VertexPlace[] {
  if (name === 'circle')
    return [{ vertex: { ring: 0, index: 0 }, position: early ? [9, 9] : [2, 3] }];
  return early
    ? [{ vertex: { ring: 0, index: 1 }, position: [9, 9] }]
    : [
        { vertex: { ring: 0, index: 1 }, position: [3, 0.5] },
        { vertex: { ring: 0, index: 3 }, position: [0.5, 2.5], added: true },
      ];
}

/** The move of a sketch that moves (`early`: the one added before) */
function scalingOf(early = false) {
  return {
    center: [0, 0] as [number, number],
    eastFactor: early ? 3 : 2,
    northFactor: early ? 3 : 1.5,
    sizeFactor: early ? 3 : 1.7,
  };
}

/** The edit of a sketch of a kind on the feature */
function editOf(
  kind: Kind,
  name: FeatureName,
  options: { fewer: boolean; early?: boolean; target: readonly string[] | IdSet },
): SketchEdit {
  const early = options.early === true;
  switch (kind) {
    case 'update':
      return { kind, featureId: 'f', patch: patchOf(name, options.fewer, early) };
    case 'placeVertices':
      return {
        kind,
        vertices: placesOf(name, early).map((place) => ({
          featureId: 'f',
          ...place,
          position: [...place.position],
        })),
      };
    case 'transform':
      return {
        kind,
        target: options.target,
        operation: { kind: 'scale', ...scalingOf(early) },
      };
  }
}

/** All the orders of a list */
function orders<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

/** A number to 9 places, so that the same computation reads the same */
const round = (value: number): number => Math.round(value * 1e9) / 1e9 + 0;

/** A value with its numbers to 9 places */
function rounded<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'number' ? round(v) : v)),
  ) as T;
}

/**
 * The feature the document holds once the kinds given are written in the order of the
 * declaration, on another instance: the patch, the vertices placed, the move
 */
async function writtenInOrder(
  name: FeatureName,
  applied: readonly Kind[],
  options: { fewer: boolean; written: boolean },
): Promise<Pick<Feature, 'geometry' | 'properties'>> {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw } = instance;
  draw.features.create(inputOf(name));
  if (options.written) draw.features.update('f', { geometry: geometryOf(name, true) });
  if (applied.includes('update')) draw.features.update('f', patchOf(name, options.fewer));
  if (applied.includes('placeVertices')) {
    const feature = draw.features.get('f') as Feature;
    draw.features.update('f', { geometry: placeVertices(feature.geometry, placesOf(name)) });
  }
  if (applied.includes('transform')) await draw.features.scale(['f'], scalingOf());
  const feature = draw.features.get('f') as Feature;
  return rounded({ geometry: feature.geometry, properties: feature.properties });
}

/** What is drawn of the feature: by `draw.rendered`, and through the reader of its rows */
function drawnOf(instance: Instance) {
  const { draw, engine } = instance;
  const rendered = draw.rendered.get('f') as Feature;
  const document = drawnRowsOf(engine.context.store.getTables());
  if (!document) throw new Error('no rows');
  const reader = engine.drawn.rows(document);
  const place = reader.placeOf(reader.refOfId('f') as number);
  if (!place) throw new Error('no row');
  const geometry = reader.geometryOf(place.group, place.row);
  const coords: number[] = [];
  if (geometry) {
    const g = geometry.reader;
    const first = g.vertexStart(geometry.at);
    const end = g.depth === 0 ? first + 1 : g.vertexStart(geometry.at + 1);
    for (let v = first; v < end; v++) {
      coords.push(round(g.coords[v * g.stride]), round(g.coords[v * g.stride + 1]));
    }
  }
  return {
    rendered: rounded({ geometry: rendered.geometry, properties: rendered.properties }),
    row: { coords, radius: round(reader.numberOf(place.group, place.row, RADIUS) ?? 0) },
  };
}

/** The positions of a geometry, flat, and the radius of a feature (0 for none) */
function rowOf(feature: Pick<Feature, 'geometry' | 'properties'>) {
  const coords: number[] = [];
  const visit = (value: unknown): void => {
    if (typeof (value as number[])[0] === 'number') {
      coords.push((value as number[])[0], (value as number[])[1]);
    } else for (const child of value as unknown[]) visit(child);
  };
  visit((feature.geometry as { coordinates: unknown }).coordinates);
  const radius = (feature.properties as Record<string, unknown>)[RADIUS];
  return rounded({ coords, radius: typeof radius === 'number' ? radius : 0 });
}

/** The cases of the table: each kind put together, the state and the kind marked when written */
type Case = { kinds: readonly Kind[]; state: State; marked: Kind | null };
const CASES: readonly Case[] = COMBINATIONS.flatMap((kinds) =>
  STATES.flatMap((state): Case[] =>
    state === 'written'
      ? kinds.map((marked) => ({ kinds, state, marked }))
      : [{ kinds, state, marked: null }],
  ),
);

/** Builds the instance of a case, with the sketches added in an order */
function sketched(
  name: FeatureName,
  adder: Adder,
  kinds: readonly Kind[],
  state: State,
  marked: Kind | null,
) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine, store } = instance;
  draw.features.create(inputOf(name));
  const document = engine.context.store;
  const fewer = state === 'a patch gives fewer vertices';
  const operations = new Map<Kind, number>();
  const inputOf_ = (kind: Kind, early: boolean): SketchInput => {
    const operationId = store.createOperationId();
    if (!early) operations.set(kind, operationId);
    const by = adderOf(adder, kind, kinds);
    // The select mode gives the set of the rows of its features
    const target = by === 'drag' ? document.featureSetOf(['f']) : ['f'];
    return {
      id: idOf(by, kind, early),
      edit: editOf(kind, name, { fewer, early, target }),
      ...(by === 'drag' && {
        drag: { operationId, rows: null },
      }),
    };
  };
  return {
    instance,
    draw,
    /** Adds the sketches in an order (the sketch of the kind marked after one of its kind) */
    add(order: readonly Kind[]): void {
      if (marked) engine.sketches.put(inputOf_(marked, true));
      for (const kind of order) engine.sketches.put(inputOf_(kind, false));
    },
    /** Puts the feature in its state */
    settle(): void {
      if (state === 'locked') draw.features.update('f', { locked: true });
      if (marked) {
        engine.sketches.markBeingWritten(idOf(adderOf(adder, marked, kinds), marked));
        // The write of its own operation, as a part of the write of the drag (any for another)
        store.transact(
          () => document.updateFeature('f', { geometry: geometryOf(name, true) }),
          'remote',
          { operationId: operations.get(marked) as number },
        );
      }
    },
  };
}

describe('sketches of several kinds on one feature', () => {
  for (const name of FEATURES) {
    for (const adder of ADDERS) {
      for (const { kinds, state, marked } of CASES) {
        const title = `${name}, ${adder}: ${kinds.join(' and ')}, ${state}${marked ? ` (${marked} marked)` : ''}`;
        it(`are applied in the order of the declaration, whatever the order they were added in: ${title}`, async () => {
          const fewer = state === 'a patch gives fewer vertices';
          // The kinds applied: none on a locked feature; not the one marked once written; no
          // vertex placed when the patch gives a geometry
          let applied: Kind[] = state === 'locked' ? [] : kinds.filter((kind) => kind !== marked);
          if (fewer && applied.includes('update')) {
            applied = applied.filter((kind) => kind !== 'placeVertices');
          }
          const expected = await writtenInOrder(name, applied, {
            fewer,
            written: marked !== null,
          });
          for (const order of orders(kinds)) {
            const scene = sketched(name, adder, kinds, state, marked);
            scene.add(order);
            scene.settle();
            const drawn = drawnOf(scene.instance);
            const what = `${title}, added ${order.join(', ')}`;
            expect(drawn.rendered, what).toEqual(expected);
            expect(drawn.row, what).toEqual(rowOf(expected));
          }
        });
      }
    }
  }
});

/** The look each kind of sketch gives (a key of each of its own, and one key all give) */
const LOOKS: Record<Kind, Record<string, unknown>> = {
  update: { strokeColor: '#110000', fillOpacity: 0.1 },
  placeVertices: { strokeColor: '#002200', strokeWidth: 4 },
  transform: { strokeColor: '#000033', lineStyle: 'dashed' },
};

/** The look the patch gives */
const PATCH_LOOK = { strokeColor: '#440000', fillColor: '#00ff00', strokeWidth: 9 };

describe('the looks of sketches of several kinds on one feature', () => {
  for (const adder of ADDERS) {
    for (const kinds of COMBINATIONS) {
      it(`are put over it in the order of their kinds, whatever the order they were added in: ${adder}, ${kinds.join(' and ')}`, () => {
        // The look of the document, then that of the patch, then those of the sketches in the
        // order the patch, the vertices placed, the move
        let expected: Record<string, unknown> = { strokeColor: '#999999', pointColor: '#888888' };
        if (kinds.includes('update')) expected = { ...expected, ...PATCH_LOOK };
        for (const kind of ['update', 'placeVertices', 'transform'] as const) {
          if (kinds.includes(kind)) expected = { ...expected, ...LOOKS[kind] };
        }
        for (const order of orders(kinds)) {
          const instance = createCountedInstance();
          instances.push(instance);
          const { draw, engine, store } = instance;
          draw.features.create({
            ...inputOf('polygon'),
            style: { strokeColor: '#999999', pointColor: '#888888' },
          });
          const document = engine.context.store;
          for (const kind of order) {
            const by = adderOf(adder, kind, kinds);
            const edit = editOf(kind, 'polygon', {
              fewer: false,
              target: by === 'drag' ? document.featureSetOf(['f']) : ['f'],
            });
            engine.sketches.put({
              id: idOf(by, kind),
              edit:
                edit.kind === 'update'
                  ? { ...edit, patch: { ...edit.patch, style: PATCH_LOOK } }
                  : edit,
              style: LOOKS[kind],
              ...(by === 'drag' && {
                drag: { operationId: store.createOperationId(), rows: null },
              }),
            });
          }
          const rows = drawnRowsOf(document.getTables());
          if (!rows) throw new Error('no rows');
          const reader = engine.drawn.rows(rows);
          const place = reader.placeOf(reader.refOfId('f') as number);
          if (!place) throw new Error('no row');
          const what = `added ${order.join(', ')}`;
          const number = reader.styleNumberOf(place.group, place.row);
          const epoch = reader.styleEpochOf(number);
          expect(reader.styleOf(number), what).toEqual(expected);
          expect(draw.rendered.get('f')?.style, what).toEqual(expected);
          // The same number while the looks are kept, a sketch added again with the same looks
          // in new objects included
          const first = order[0];
          const firstBy = adderOf(adder, first, kinds);
          const again = editOf(first, 'polygon', {
            fewer: false,
            target: firstBy === 'drag' ? document.featureSetOf(['f']) : ['f'],
          });
          engine.sketches.put({
            id: idOf(firstBy, first),
            edit:
              again.kind === 'update'
                ? { ...again, patch: { ...again.patch, style: { ...PATCH_LOOK } } }
                : again,
            style: { ...LOOKS[first] },
            ...(firstBy === 'drag' && {
              drag: { operationId: store.createOperationId(), rows: null },
            }),
          });
          const after = reader.styleNumberOf(place.group, place.row);
          expect(after, what).toBe(number);
          expect(reader.styleEpochOf(after), what).toBe(epoch);
          expect(reader.styleOf(after), what).toEqual(expected);
        }
      });
    }
  }
});

/**
 * How the vertex the first sketch of vertices places fares beside a second one added after it,
 * which may be marked and its write written, and whether a vertex is placed then (by the
 * declaration: for one vertex, the placement added last; none of a sketch whose write wrote the
 * feature)
 */
const OVERRIDES = [
  { name: 'another vertex placed after it, written', same: false, written: true, placed: true },
  { name: 'the same vertex placed after it', same: true, written: false, placed: true },
  { name: 'the same vertex placed after it, written', same: true, written: true, placed: false },
] as const;

describe('a feature the sketches of vertices name', () => {
  for (const { name, same, written, placed } of OVERRIDES) {
    it(`is told on a change of its lock or its place only while a vertex of it is placed: ${name}`, () => {
      const instance = createCountedInstance();
      instances.push(instance);
      const { draw, engine } = instance;
      draw.features.create(inputOf('polygon'));
      draw.sketches.add({
        id: 'first',
        edit: {
          kind: 'placeVertices',
          vertices: [{ featureId: 'f', vertex: { ring: 0, index: 1 }, position: [3, 0.5] }],
        },
      });
      draw.sketches.add({
        id: 'second',
        edit: {
          kind: 'placeVertices',
          vertices: [
            { featureId: 'f', vertex: { ring: 0, index: same ? 1 : 2 }, position: [4, 4] },
          ],
        },
        isBeingWritten: written,
      });
      if (written) draw.features.update('f', { geometry: geometryOf('polygon', true) });
      const told: boolean[] = [];
      const stop = engine.drawn.subscribe((targets) =>
        told.push(targets.some(({ set, except }) => set.has('f') && !except?.has('f'))),
      );
      draw.features.update('f', { properties: { note: 5 } });
      stop();
      expect(told).toEqual(placed ? [true] : []);
    });
  }
});

/** The looks of the sketches of the cases below (a key of each of its own, and one all give) */
const OWN_LOOKS: Record<string, Record<string, unknown>> = {
  first: { strokeColor: '#010000', fillOpacity: 0.2 },
  second: { strokeColor: '#000200', strokeWidth: 3 },
  patch: { strokeColor: '#000003', fillColor: '#00ff00' },
  move: { strokeColor: '#040404', lineStyle: 'dashed' },
};

/**
 * The first sketch of vertices beside a second one added after it (another vertex or the same,
 * its write written or not) or a patch that gives a geometry, a sketch that moves the feature
 * added last: the sketches whose looks are put over the feature, in order, by the declaration (the
 * look of a sketch applied; a sketch of vertices is applied when it places a vertex)
 */
const LOOK_CASES = [
  {
    name: 'another vertex placed after it',
    second: { index: 2, written: false },
    looks: ['first', 'second', 'move'],
  },
  {
    name: 'another vertex placed after it, written',
    second: { index: 2, written: true },
    looks: ['first', 'move'],
  },
  {
    name: 'the same vertex placed after it',
    second: { index: 1, written: false },
    looks: ['second', 'move'],
  },
  {
    name: 'the same vertex placed after it, written',
    second: { index: 1, written: true },
    looks: ['move'],
  },
  { name: 'a patch that gives a geometry', second: null, looks: ['patch', 'move'] },
] as const;

describe('the looks of a sketch of vertices none of whose vertices is placed', () => {
  for (const { name, second, looks } of LOOK_CASES) {
    it(`are not put over the feature, on the rows and on the feature as rendered: ${name}`, () => {
      const instance = createCountedInstance();
      instances.push(instance);
      const { draw, engine } = instance;
      const base = { strokeColor: '#999999', pointColor: '#888888' };
      draw.features.create({ ...inputOf('polygon'), style: base });
      const vertex = (index: number, position: [number, number]) => ({
        featureId: 'f',
        vertex: { ring: 0, index },
        position,
      });
      draw.sketches.add({
        id: 'first',
        edit: { kind: 'placeVertices', vertices: [vertex(1, [3, 0.5])] },
        style: OWN_LOOKS.first,
      });
      if (second) {
        draw.sketches.add({
          id: 'second',
          edit: { kind: 'placeVertices', vertices: [vertex(second.index, [4, 4])] },
          style: OWN_LOOKS.second,
          isBeingWritten: second.written,
        });
        if (second.written) draw.features.update('f', { geometry: geometryOf('polygon', true) });
      } else {
        draw.sketches.add({
          id: 'patch',
          edit: { kind: 'update', featureId: 'f', patch: patchOf('polygon', true) },
          style: OWN_LOOKS.patch,
        });
      }
      draw.sketches.add({
        id: 'move',
        edit: { kind: 'transform', target: ['f'], operation: { kind: 'scale', ...scalingOf() } },
        style: OWN_LOOKS.move,
      });
      let expected: Record<string, unknown> = { ...base };
      for (const look of looks) expected = { ...expected, ...OWN_LOOKS[look] };
      const rows = drawnRowsOf(engine.context.store.getTables());
      if (!rows) throw new Error('no rows');
      const reader = engine.drawn.rows(rows);
      const place = reader.placeOf(reader.refOfId('f') as number);
      if (!place) throw new Error('no row');
      expect(reader.styleOf(reader.styleNumberOf(place.group, place.row))).toEqual(expected);
      expect(draw.rendered.get('f')?.style).toEqual(expected);
    });
  }
});
