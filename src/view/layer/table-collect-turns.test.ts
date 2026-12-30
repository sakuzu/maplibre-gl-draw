// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns the parts of the rows are packed on (`table-collect.ts`, `table-collect-turns.ts`): each
 * part on the turn nearest the origin of the chunk, its positions as fine as the origin leaves them,
 * and the box of the parts on their turns
 */

import { generateCirclePolygon } from '@sakuzu/geo-shapes/coordinates';
import { afterEach, describe, expect, it } from 'vitest';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import {
  fromCenter,
  lookAt,
  onTerrain,
  packedPositions,
  storedPosition,
} from '../../test-support/turns.js';
import { createCountedInstance } from '../../test-utils.js';
import {
  ROWS_KIND,
  ROWS_TURNS_MIXED,
  type RowsChunkData,
  readRowsInstance,
} from '../renderers/rows/rows-format.js';
import { RowsDraft } from './rows-draft.js';
import { collectRow, type RowsPackContext } from './table-collect.js';
import { startPart } from './table-collect-turns.js';

type LngLat = [number, number];
type Instance = ReturnType<typeof createCountedInstance>;

/** The px a degree of longitude is long at zoom 18 */
const PX_PER_DEGREE = (512 * 2 ** 18) / 360;

const f = Math.fround;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** A feature as `createMany` takes it */
function feature(type: string, coordinates: unknown, properties = {}) {
  const geometry = type === 'Circle' ? 'Point' : type;
  return { type, geometry: { type: geometry, coordinates }, properties };
}

/**
 * Packs features into a chunk about an origin (rounded to Float32, as a build rounds it)
 *
 * @param prepare Prepares the instance before its features are made: a map put on a terrain has
 *   them cut for it
 */
function packedAbout(
  origin: LngLat,
  features: unknown[],
  prepare?: (instance: Instance) => void,
): RowsChunkData {
  const instance = createCountedInstance();
  instances.push(instance);
  prepare?.(instance);
  const made = instance.draw.features.createMany(features as never) ?? [];
  expect(made).toHaveLength(features.length);
  for (let frame = 0; frame < 30; frame++) instance.map.render();
  const table = instance.engine.customLayer.getTableRenderer() as unknown as {
    layers: Map<string, { rowsStyles: { palette: ConstructorParameters<typeof RowsDraft>[3] } }>;
    packContext(cache: unknown, surface: unknown): RowsPackContext;
    surfaceOf(step: unknown): unknown;
    baseFillStep(): unknown;
  };
  const cache = table.layers.get(made[0].layerId);
  if (!cache?.rowsStyles.palette) throw new Error('the layer is not drawn from its rows');
  const surface = prepare ? table.surfaceOf(table.baseFillStep()) : null;
  const context = table.packContext(cache, surface);
  const reader = drawnRowsOf(instance.engine.context.store.getTables());
  const about: LngLat = [f(origin[0]), f(origin[1])];
  const draft = new RowsDraft(made.length, 0, undefined, cache.rowsStyles.palette);
  made.forEach(({ id }, i) => {
    const place = reader?.placeOf(reader.refOfId(id) as number);
    if (!place) throw new Error(`${id} has no row`);
    expect(place.row).toBe(i);
    collectRow(place.group, place.row, i, draft, about, context);
  });
  return draft.finish(about, cache.rowsStyles.palette);
}

/** The turns of the instances of a row, each once, in the order packed */
function turnsOfRow(data: RowsChunkData, row: number): number[] {
  return [...new Set(packedPositions(data).flatMap((at) => (at.row === row ? [at.k] : [])))];
}

/** The most px at zoom 18 a position is from the nearest of those of the document */
function mostApart(data: RowsChunkData, positions: readonly LngLat[], row?: number): number {
  let most = 0;
  for (const at of packedPositions(data)) {
    if (row !== undefined && at.row !== row) continue;
    const [x, y] = storedPosition(data.origin, at);
    const apart = positions.map(([lng, lat]) => Math.hypot(x - lng, y - lat));
    most = Math.max(most, Math.min(...apart) * PX_PER_DEGREE);
  }
  return most;
}

/** A square ring about a place */
function square([lng, lat]: LngLat, half: number): LngLat[] {
  return [
    [lng - half, lat - half],
    [lng + half, lat - half],
    [lng + half, lat + half],
    [lng - half, lat + half],
    [lng - half, lat - half],
  ];
}

describe('the turn each part of a row is packed on', () => {
  it('is another one for the two sides of a polygon cut at the antimeridian, each in its place', () => {
    const west: LngLat[] = [
      [179.9991, 0],
      [180, 0],
      [180, 0.0012],
      [179.9991, 0.0012],
      [179.9991, 0],
    ];
    const east: LngLat[] = [
      [-180, 0],
      [-179.9989, 0],
      [-179.9989, 0.0012],
      [-180, 0.0012],
      [-180, 0],
    ];
    const data = packedAbout([180, 0], [feature('MultiPolygon', [[west], [east]])]);
    expect(turnsOfRow(data, 0)).toEqual([0, 1]);
    expect(data.turns[0]).toBe(ROWS_TURNS_MIXED);
    for (const at of packedPositions(data)) {
      const [lng] = storedPosition(data.origin, at);
      expect(at.k).toBe(lng > 0 ? 0 : 1);
      // A camera on the line at zoom 18 puts it where the document holds it
      const center: LngLat = [f(180.0003), f(0.0004)];
      const [x] = fromCenter(at, data.origin, center, 'copies');
      const place = [...west, ...east]
        .map(([held]) => (held > 0 ? held : held + 360) - center[0])
        .sort((a, b) => Math.abs(a - x) - Math.abs(b - x))[0];
      expect(Math.abs(x - place) * PX_PER_DEGREE).toBeLessThan(0.1);
    }
    expect(mostApart(data, [...west, ...east])).toBeLessThan(0.1);
  });

  it('is of each point of a MultiPoint', () => {
    const points: LngLat[] = [
      [179.5, 1],
      [-179.5, 2],
      [10, 3],
    ];
    const data = packedAbout([179, 0], [feature('MultiPoint', points)]);
    expect(packedPositions(data).map(({ k }) => k)).toEqual([0, 1, 0]);
    expect(data.turns[0]).toBe(ROWS_TURNS_MIXED);
    // (the last one lies 169 degrees from the origin, where a step of Float32 is 1.5e-5 degrees)
    expect(mostApart(data, points)).toBeLessThan(3);
  });

  it('keeps the rows near the origin fine, with rows far over the sea in the chunk', () => {
    const tokyo: LngLat[] = [
      [139.7004321, 35.6804321],
      [139.7016543, 35.6816543],
    ];
    const hawaii: LngLat[] = [
      [-157.8583333, 21.3069444],
      [-157.8571111, 21.3081111],
    ];
    const data = packedAbout(
      [139.701, 35.681],
      [feature('LineString', tokyo), feature('LineString', hawaii)],
    );
    expect([...data.turns.subarray(0, 2)]).toEqual([0, 1]);
    expect(mostApart(data, tokyo, 0)).toBeLessThan(0.1);
    // A turn on, the other row lies 62 degrees from the origin
    expect(data.packedBounds[2]).toBeCloseTo(-157.8571111 + 360, 9);
  });

  it('is of the fill and the ring of a polygon cut for the terrain too', () => {
    const ring = square([-179.9, 0.3], 0.2);
    const data = packedAbout([179.9, 0], [feature('Polygon', [ring])], (instance) => {
      lookAt(instance, [-181, -179], 8);
      onTerrain(instance);
    });
    expect(turnsOfRow(data, 0)).toEqual([1]);
    const seen = new Map<number, Set<string>>();
    for (let i = 0; i < data.instanceCount; i++) {
      const { kind, k, row, indices } = readRowsInstance(data.instances, i);
      for (const at of indices) {
        const x = data.coords[at * 2];
        const y = data.coords[at * 2 + 1];
        const [lng, lat] = storedPosition(data.origin, { row, k, x, y });
        expect(Math.abs(lng + 179.9)).toBeLessThan(0.2 + 1e-4);
        expect(Math.abs(lat - 0.3)).toBeLessThan(0.2 + 1e-4);
        const places = seen.get(kind) ?? new Set();
        seen.set(kind, places.add(`${x},${y}`));
      }
    }
    // Both are cut: they have more positions than the corners
    expect(seen.get(ROWS_KIND.fill)?.size).toBeGreaterThan(4);
    expect(seen.get(ROWS_KIND.outline)?.size).toBeGreaterThan(4);
  });

  it('is held within the turns a tag has', () => {
    const origin = [0, 0] as const;
    const started = (lng: number) => {
      const given: Array<[number, unknown]> = [];
      const from = startPart({ part: (k, box) => given.push([k, box]) }, [lng, 0, lng, 0], origin);
      return { given, from };
    };
    expect(started(3_000)).toEqual({ given: [[-4, [1_560, 0, 1_560, 0]]], from: [1_440, 0] });
    expect(started(-3_000)).toEqual({ given: [[3, [-1_920, 0, -1_920, 0]]], from: [-1_080, 0] });
    // A box that is not finite widens nothing
    expect(started(Number.NaN)).toEqual({ given: [[0, null]], from: origin });
  });
});

describe('the box of the parts packed, and half of the width of the widest', () => {
  const RADIUS = 5_000;
  const CENTER: LngLat = [-179.98, 10];
  const ring = generateCirclePolygon(CENTER, RADIUS) as LngLat[];
  const boxOf = (positions: readonly LngLat[]): [number, number, number, number] => [
    Math.min(...positions.map(([x]) => x)),
    Math.min(...positions.map(([, y]) => y)),
    Math.max(...positions.map(([x]) => x)),
    Math.max(...positions.map(([, y]) => y)),
  ];
  /** Each kind of row, with the parts it is packed in and the turn of each about 179.5 */
  const kinds: Array<[string, unknown, Array<{ k: number; of: LngLat[] }>, object?]> = [
    ['Point', [-179, 3], [{ k: 1, of: [[-179, 3]] }]],
    [
      'MultiPoint',
      [
        [178, 1],
        [-179, 3],
      ],
      [
        { k: 0, of: [[178, 1]] },
        { k: 1, of: [[-179, 3]] },
      ],
    ],
    [
      'LineString',
      [
        [-179, 3],
        [-177, 4],
      ],
      [
        {
          k: 1,
          of: [
            [-179, 3],
            [-177, 4],
          ],
        },
      ],
    ],
    [
      'MultiLineString',
      [
        [
          [176, 1],
          [179, 2],
        ],
        [
          [-179, 3],
          [-177, 4],
        ],
      ],
      [
        {
          k: 0,
          of: [
            [176, 1],
            [179, 2],
          ],
        },
        {
          k: 1,
          of: [
            [-179, 3],
            [-177, 4],
          ],
        },
      ],
    ],
    ['Polygon', [square([-178, 5], 1)], [{ k: 1, of: square([-178, 5], 1) }]],
    [
      'MultiPolygon',
      [[square([178, 5], 0.5)], [square([-178, 6], 1)]],
      [
        { k: 0, of: square([178, 5], 0.5) },
        { k: 1, of: square([-178, 6], 1) },
      ],
    ],
    ['Circle', CENTER, [{ k: 1, of: ring }], { [`${DRAW_PROPERTY_PREFIX}radiusMeters`]: RADIUS }],
  ];

  for (const [type, coordinates, parts, properties] of kinds) {
    it(`join those of the parts of a ${type}, each moved by its turn`, () => {
      const data = packedAbout([179.5, 0], [feature(type, coordinates, properties)]);
      const boxes = parts.map(({ k, of }) => {
        const [west, south, east, north] = boxOf(of);
        return [west + 360 * k, south, east + 360 * k, north] as const;
      });
      const joined = [
        Math.min(...boxes.map((box) => box[0])),
        Math.min(...boxes.map((box) => box[1])),
        Math.max(...boxes.map((box) => box[2])),
        Math.max(...boxes.map((box) => box[3])),
      ];
      joined.forEach((side, i) => {
        expect(data.packedBounds[i], `the side ${i}`).toBeCloseTo(side, 9);
      });
      const half = Math.max(...boxes.map(([west, , east]) => (east - west) / 2));
      expect(data.partHalfWidth).toBeCloseTo(half, 9);
      expect(turnsOfRow(data, 0)).toEqual(parts.map(({ k }) => k));
      // Every position packed lies in the box, and where the document holds it
      for (const { x } of packedPositions(data)) {
        expect(data.origin[0] + x).toBeGreaterThanOrEqual(joined[0] - 1e-5);
        expect(data.origin[0] + x).toBeLessThanOrEqual(joined[2] + 1e-5);
      }
      expect(
        mostApart(
          data,
          parts.flatMap(({ of }) => of),
        ),
      ).toBeLessThan(1);
      if (type !== 'Circle') return;
      // The center of the Circle is packed on the turn of its ring
      const at = data.rowStyles[3] - 1;
      expect(at).toBeGreaterThanOrEqual(0);
      expect(data.origin[0] + data.coords[at * 2] - 360).toBeCloseTo(CENTER[0], 4);
    });
  }
});
