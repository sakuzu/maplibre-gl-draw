// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The box of a selection and of layers reads the columns of the rows a batch at a time
 *
 * - Over two layers of 3,000 rows, 500 of each deleted (some kept), the box of a selection of the
 *   5,000 rows there and the box of each layer read the values of the tables (`readValues`) a few
 *   times in all, never for one row alone
 *
 * The calls are counted where the tables are made, in the library of the tables, so that the
 * Store itself has nothing to count them with.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../store/built-in/create-store.js';
import { createCountingGL, createDrawingMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import { createDrawOnEngine } from './create-draw.js';
import { createEngine } from './engine.js';
import { checkDrawOptions, toEngineOptions } from './options.js';

/** The number of rows of each call of `readValues` of the tables made, while counted */
const counted = vi.hoisted(() => ({ on: false, rows: [] as number[] }));

vi.mock('@sakuzu/kasane', async (importOriginal) => {
  const library = await importOriginal<Record<string, unknown>>();
  const make = library.createTables as (...args: unknown[]) => {
    tables: { readValues: (rows: Int32Array, ...rest: unknown[]) => unknown };
  };
  return {
    ...library,
    createTables: (...args: unknown[]) => {
      const made = make(...args);
      // The field is put in place on the tables themselves: other reads know them by identity
      const read = made.tables.readValues;
      made.tables.readValues = (rows, ...rest) => {
        if (counted.on) counted.rows.push(rows.length);
        return read(rows, ...rest);
      };
      return made;
    },
  };
});

/** The rows of each layer */
const ROWS = 3000;

const draws: Draw[] = [];

afterEach(() => {
  for (const draw of draws.splice(0)) draw.destroy();
});

describe('the box of a selection and of layers', () => {
  it('reads the values of the rows a batch at a time, never one row alone', async () => {
    const gl = createCountingGL();
    const map = createDrawingMapStub(gl.gl);
    const options = { store: createStore() };
    checkDrawOptions(options);
    const engine = createEngine(
      map.map as MapLibreMap,
      toEngineOptions(options, () => false),
      {
        deferDefaultMode: true,
      },
    );
    const draw = createDrawOnEngine(engine, options);
    draws.push(draw);
    engine.enterDefaultMode();
    draw.layers.createMany([{ id: 'a' }, { id: 'b' }]);
    for (const [layerId, shift] of [
      ['a', 0],
      ['b', 2],
    ] as const) {
      const inputs = [];
      for (let i = 0; i < ROWS; i++) {
        inputs.push({
          id: `${layerId}-${i}`,
          type: 'Point' as const,
          layerId,
          geometry: {
            type: 'Point' as const,
            coordinates: [(i % 100) * 0.01 + shift, Math.floor(i / 100) * 0.01],
          },
        });
      }
      draw.features.createMany(inputs);
    }
    const ids = (layerId: string, from: number, to: number): string[] => {
      const out: string[] = [];
      for (let i = from; i < to; i++) out.push(`${layerId}-${i}`);
      return out;
    };
    // 250 of each layer deleted while nothing keeps them, 250 deleted and kept
    await draw.features.deleteMany([...ids('a', 2750, 3000), ...ids('b', 2750, 3000)]);
    draw.document.subscribe(() => {}, { previousValues: true });
    await draw.features.deleteMany([...ids('a', 2500, 2750), ...ids('b', 2500, 2750)]);
    draw.selection.set('feature', [...ids('a', 0, 2500), ...ids('b', 0, 2500)]);
    for (let frame = 0; frame < 30 && draw.hasPendingWork(); frame++) map.render();
    map.render();

    counted.rows.length = 0;
    counted.on = true;
    const boxes = [
      draw.selection.getBBox(),
      draw.features.getBBox({ layerId: 'a' }),
      draw.features.getBBox({ layerId: 'b' }),
    ];
    counted.on = false;

    expect(boxes[0]).toEqual([0, 0, 2.99, 0.24]);
    expect(boxes[1]).toEqual([0, 0, 0.99, 0.24]);
    expect(boxes[2]).toEqual([2, 0, 2.99, 0.24]);
    expect(counted.rows).not.toContain(1);
    expect(counted.rows.length).toBeGreaterThan(0);
    expect(counted.rows.length).toBeLessThanOrEqual(50);
  });
});
