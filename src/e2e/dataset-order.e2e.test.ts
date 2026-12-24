// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * End-to-end tests of the order the rows of a dataset are drawn in
 *
 * A dataset is drawn in the order of its rows, whatever their kinds: the last of the rows that
 * overlap is the one seen. The reference is the same rows as one dataset each, stacked in their
 * order, which leaves nothing for a chunk to reorder. The pictures are read in the render event of
 * the real maplibre and WebGL of the browser.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatasetOptions, DatasetRow, DrawOptions } from '../index.js';
import type { Table } from '../table/index.js';
import { browserTimeout } from '../test-utils.js';
import {
  type Bundle,
  bundlePage,
  type Camera,
  click,
  type E2EWindow,
  launchBrowser,
  MAP_SIZE,
  openMapPage,
  pageOf,
  settle,
} from './harness.js';
import { TERRAIN_EXAGGERATION } from './picture-scenes.js';

/** The camera of the flat map */
const FLAT: Camera = { center: [139.7, 35.68], zoom: 14 };

/** The kinds of the rows, in turn */
type Kind = 'point' | 'line' | 'area';

/** A place `dx`, `dy` CSS pixels east and north of the center of a camera */
type PlaceOf = (dx: number, dy: number) => [number, number];

function placeOf({ center, zoom }: Camera): PlaceOf {
  const lng = 360 / (512 * 2 ** zoom);
  const lat = lng * Math.cos((center[1] * Math.PI) / 180);
  return (dx, dy) => [center[0] + dx * lng, center[1] + dy * lat];
}

/** The color of a row, told apart from that of every other row */
function colorOf(row: number): string {
  const hex = (value: number) => (40 + value * 10).toString(16).padStart(2, '0');
  return `#${hex((row * 7) % 20)}${hex(Math.floor(row / 20) % 20)}${hex(row % 20)}`;
}

/** A row of a kind centered on a place, `size` CSS pixels wide */
function rowOf(
  index: number,
  kind: Kind,
  at: PlaceOf,
  [x, y]: readonly [number, number],
  size: number,
): DatasetRow {
  const h = size / 2;
  const geometry: DatasetRow['geometry'] =
    kind === 'point'
      ? { type: 'Point', coordinates: at(x, y) }
      : kind === 'line'
        ? { type: 'LineString', coordinates: [at(x - h, y - h), at(x, y), at(x + h, y + h / 2)] }
        : {
            type: 'Polygon',
            coordinates: [
              [
                at(x - h, y - h),
                at(x + h, y - h),
                at(x + h, y + h),
                at(x - h, y + h),
                at(x - h, y - h),
              ],
            ],
          };
  return { type: 'Feature', id: `r${index}`, geometry, properties: { row: `${index}` } };
}

/** Rows of the three kinds, scattered so that they overlap those of other chunks */
function mixedRows(at: PlaceOf): DatasetRow[] {
  const kinds: readonly Kind[] = ['area', 'line', 'point'];
  let seed = 7;
  /** A number from 0 to `below`, the same on every run */
  const next = (below: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  return Array.from({ length: 400 }, (_, i) =>
    rowOf(i, kinds[next(3)] as Kind, at, [next(480) - 240, next(340) - 170], 46),
  );
}

/** The table of rows of single geometries of the three kinds */
function tableOf(rows: readonly DatasetRow[]): Table {
  const points: number[] = [];
  const lines: number[] = [];
  const lineEnds = [0];
  const areas: number[] = [];
  const ringEnds = [0];
  const areaEnds = [0];
  const types = new Int8Array(rows.length);
  const offsets = new Int32Array(rows.length);
  rows.forEach(({ geometry }, row) => {
    if (geometry?.type === 'Point') {
      offsets[row] = points.length / 2;
      points.push(...(geometry.coordinates as [number, number]));
    } else if (geometry?.type === 'LineString') {
      types[row] = 1;
      offsets[row] = lineEnds.length - 1;
      lines.push(...geometry.coordinates.flat());
      lineEnds.push(lines.length / 2);
    } else if (geometry?.type === 'Polygon') {
      types[row] = 2;
      offsets[row] = areaEnds.length - 1;
      for (const ring of geometry.coordinates) {
        areas.push(...ring.flat());
        ringEnds.push(areas.length / 2);
      }
      areaEnds.push(ringEnds.length - 1);
    } else throw new Error('no such geometry in a table of the tests');
  });
  return {
    length: rows.length,
    geometry: {
      type: 'Mixed',
      types,
      offsets,
      children: [
        { type: 'Point', coords: Float64Array.from(points), offsets: [] },
        {
          type: 'LineString',
          coords: Float64Array.from(lines),
          offsets: [Int32Array.from(lineEnds)],
        },
        {
          type: 'Polygon',
          coords: Float64Array.from(areas),
          offsets: [Int32Array.from(areaEnds), Int32Array.from(ringEnds)],
        },
      ],
    },
    ids: rows.map((row) => String(row.id)),
    columns: {
      row: {
        codes: Int32Array.from(rows, (_, i) => i),
        dictionary: rows.map((row) => String(row.properties?.row)),
      },
    },
  } as Table;
}

/** The look of the rows: the color of each, opaque or not */
function lookOf(rows: readonly DatasetRow[], opacity = 1): Partial<DatasetOptions> {
  return {
    styleRule: {
      kind: 'categorical',
      property: 'row',
      map: Object.fromEntries(
        rows.map((row) => [String(row.properties?.row), colorOf(Number(row.properties?.row))]),
      ),
      other: '#000000',
    },
    baseStyle: {
      point: { pointRadius: 14, pointOpacity: opacity, pointStrokeWidth: 0 },
      stroke: { strokeWidth: 12, strokeOpacity: opacity },
      fill: { fillOpacity: opacity, strokeWidth: 0 },
    },
  };
}

/** What the page keeps of the pictures */
interface OrderWindow extends E2EWindow {
  pictures: Record<string, Uint8Array>;
  readPicture(): Promise<Uint8Array>;
  e2e: {
    createDraw: typeof import('../index.js').createDraw;
    terrain: {
      addTestTerrain(map: import('maplibre-gl').Map, exaggeration: number): Promise<void>;
    };
  };
}

let browser: Browser;
let bundle: Bundle;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
}, browserTimeout(60_000));

afterAll(async () => {
  await browser?.close();
});

/** Opens a page, with a draw instance made with the options when they are given */
async function openPage(camera: Camera, options?: DrawOptions): Promise<Page> {
  const page = await openMapPage(browser, bundle, camera);
  await page.evaluate((options) => {
    const w = window as unknown as OrderWindow;
    if (options) {
      w.draw.destroy();
      w.draw = w.e2e.createDraw(w.map, options);
    }
    w.pictures = {};
    w.readPicture = () =>
      new Promise((resolve) => {
        w.map.once('render', () => {
          const gl = w.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
          const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
          gl.readPixels(
            0,
            0,
            gl.drawingBufferWidth,
            gl.drawingBufferHeight,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            pixels,
          );
          resolve(pixels);
        });
        w.map.triggerRepaint();
      });
  }, options);
  await settle(page);
  return page;
}

/** Replaces the datasets of the page and keeps the picture of them once everything is built */
async function take(page: Page, name: string, datasets: readonly DatasetOptions[]): Promise<void> {
  await page.evaluate(
    async ({ name, datasets }) => {
      const w = window as unknown as OrderWindow;
      const { draw, map } = w;
      draw.datasets.removeMany(draw.datasets.list().map((dataset) => dataset.id));
      draw.datasets.addMany(datasets as DatasetOptions[]);
      // Enough frames for the drape to decide, then until everything is in and built
      for (let i = 0; i < 12; i++) await w.readPicture();
      for (let i = 0; draw.hasPendingWork() || !map.areTilesLoaded(); i++) {
        if (i >= 600) throw new Error('the drawing did not finish');
        await w.readPicture();
      }
      w.pictures[name] = await w.readPicture();
    },
    { name, datasets },
  );
}

/** The pixels drawn in a picture, and those that differ from another by more than 8 levels */
async function compare(page: Page, a: string, b: string): Promise<{ drawn: number; off: number }> {
  return page.evaluate(
    ({ a, b }) => {
      const { pictures } = window as unknown as OrderWindow;
      const pa = pictures[a] as Uint8Array;
      const pb = pictures[b] as Uint8Array;
      let drawn = 0;
      let off = 0;
      for (let i = 0; i < pa.length; i += 4) {
        if (pa[i + 3] || pb[i + 3]) drawn++;
        for (let c = i; c < i + 4; c++) {
          if (Math.abs((pa[c] as number) - (pb[c] as number)) > 8) {
            off++;
            break;
          }
        }
      }
      return { drawn, off };
    },
    { a, b },
  );
}

/** The color of a picture at a place `dx`, `dy` CSS pixels east and north of the center */
async function colorAt(page: Page, name: string, dx: number, dy: number): Promise<string> {
  return page.evaluate(
    ({ name, x, y, width }) => {
      const pixels = (window as unknown as OrderWindow).pictures[name] as Uint8Array;
      const at = (y * width + x) * 4;
      return `#${[...pixels.subarray(at, at + 3)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    },
    // The rows of the pixels are read from the bottom
    { name, x: MAP_SIZE.width / 2 + dx, y: MAP_SIZE.height / 2 + dy, width: MAP_SIZE.width },
  );
}

/** A dataset for each row, stacked in the order of the rows */
function oneByOne(rows: readonly DatasetRow[], look: Partial<DatasetOptions>): DatasetOptions[] {
  return rows.map((row, i) => ({ ...look, id: `one-${i}`, rows: [row] }) as DatasetOptions);
}

describe('the order of the rows of a dataset', () => {
  it('draws the last of a point, a line and an area on top, in every order of the three', {
    timeout: browserTimeout(120_000),
  }, async () => {
    const page = await openPage(FLAT);
    const at = placeOf(FLAT);
    const orders: ReadonlyArray<readonly Kind[]> = [
      ['point', 'line', 'area'],
      ['point', 'area', 'line'],
      ['line', 'point', 'area'],
      ['line', 'area', 'point'],
      ['area', 'point', 'line'],
      ['area', 'line', 'point'],
    ];
    const seen: Record<string, string> = {};
    const expected: Record<string, string> = {};
    for (const kinds of orders) {
      const rows = kinds.map((kind, i) => rowOf(i, kind, at, [0, 0], 60));
      for (const form of ['rows', 'table'] as const) {
        const name = `${form}: ${kinds.join(', ')}`;
        const content = form === 'rows' ? { rows } : { table: tableOf(rows) };
        await take(page, name, [{ ...lookOf(rows), id: 'data', ...content } as DatasetOptions]);
        // The center, where the three overlap
        seen[name] = await colorAt(page, name, 0, 0);
        expected[name] = colorOf(2);
      }
    }
    expect(seen).toEqual(expected);
    await page.close();
  });

  const surfaces: ReadonlyArray<{
    name: string;
    camera: Camera;
    globe?: boolean;
    terrain?: boolean;
    /** Whether the rows east of the antimeridian are given on the turn of the west */
    wrapped?: boolean;
  }> = [
    { name: 'a flat map', camera: FLAT },
    { name: 'the globe', camera: { center: [0, 20], zoom: 1.5 }, globe: true },
    {
      name: 'the terrain without the drape',
      camera: { center: [138.738, 35.355], zoom: 10, pitch: 50, bearing: 20 },
      terrain: true,
    },
    { name: 'the antimeridian', camera: { center: [180, 35.68], zoom: 14 }, wrapped: true },
  ];

  for (const { name, camera, globe, terrain, wrapped } of surfaces) {
    it(`draws 400 mixed rows as the same rows drawn one at a time: ${name}`, {
      timeout: browserTimeout(300_000),
    }, async () => {
      const page = await openPage(camera);
      await page.evaluate(
        async ({ globe, terrain, exaggeration, center }) => {
          const w = window as unknown as OrderWindow;
          if (globe) w.map.setProjection({ type: 'globe' });
          if (!terrain) return;
          await w.e2e.terrain.addTestTerrain(w.map, exaggeration);
          // A ring of more edges than the drape takes, out of the view, keeps the drape off
          const ring = Array.from({ length: 24_001 }, (_, i) => {
            const angle = (2 * Math.PI * (i % 24_000)) / 24_000;
            return [
              (center[0] as number) + 3 + 0.5 * Math.cos(angle),
              (center[1] as number) + 3 + 0.5 * Math.sin(angle),
            ];
          });
          w.draw.features.create({
            type: 'Polygon',
            geometry: { type: 'Polygon', coordinates: [ring] },
          } as Parameters<typeof w.draw.features.create>[0]);
        },
        { globe, terrain, exaggeration: TERRAIN_EXAGGERATION, center: camera.center },
      );
      const place = placeOf(camera);
      const rows = mixedRows(place);
      if (wrapped) {
        rows.forEach((row, i) => {
          // The rows east of it wholly are given from -180 on, every other one
          const positions = JSON.stringify(row.geometry).match(/\[\d[^\]]*\]/g) ?? [];
          const east = positions.every((p) => (JSON.parse(p) as number[])[0]! > 180);
          if (!east || i % 2 === 0) return;
          const shift = (value: unknown): unknown =>
            Array.isArray(value)
              ? typeof value[0] === 'number'
                ? [value[0] - 360, value[1]]
                : value.map(shift)
              : value;
          const geometry = row.geometry as { coordinates: unknown };
          geometry.coordinates = shift(geometry.coordinates);
        });
      }
      const look = lookOf(rows, 0.7);
      await take(page, 'reference', oneByOne(rows, look));
      await take(page, 'rows', [{ ...look, id: 'data', rows } as DatasetOptions]);
      await take(page, 'table', [{ ...look, id: 'data', table: tableOf(rows) } as DatasetOptions]);
      // What the picture is of the rows drawn a kind at a time, as a dataset once was
      const kinds = ['Polygon', 'LineString', 'Point'];
      const byKind = [...rows].sort(
        (a, b) => kinds.indexOf(a.geometry?.type ?? '') - kinds.indexOf(b.geometry?.type ?? ''),
      );
      await take(page, 'by-kind', [{ ...look, id: 'data', rows: byKind } as DatasetOptions]);
      if (terrain) {
        const used = await page.evaluate(
          () => (window as unknown as OrderWindow).draw.debug.terrain().drape.used,
        );
        expect(used).toBe(false);
      }

      const byRow = await compare(page, 'reference', 'rows');
      const byTable = await compare(page, 'reference', 'table');
      const otherOrder = await compare(page, 'reference', 'by-kind');
      console.log(name, byRow, byTable, otherOrder);
      expect(byRow.drawn).toBeGreaterThan((MAP_SIZE.width * MAP_SIZE.height) / 10);
      expect(otherOrder.off / otherOrder.drawn).toBeGreaterThan(0.1);
      expect(byRow.off / byRow.drawn).toBeLessThan(0.001);
      expect(byTable.off / byTable.drawn).toBeLessThan(0.001);
      await page.close();
    });
  }

  it('keeps the order around dashed lines and points that are drawn at once', {
    timeout: browserTimeout(300_000),
  }, async () => {
    // A point that names no shape takes `icon`, which is not batched
    const page = await openPage(FLAT, {
      style: { point: { point: { shape: 'icon' } } },
    } as DrawOptions);
    const rows = mixedRows(placeOf(FLAT)).map((row, i): DatasetRow => {
      const type = row.geometry?.type;
      if (type === 'Point') return i % 4 === 0 ? row : { ...row, style: { pointShape: 'square' } };
      return i % 5 === 0 ? { ...row, style: { lineStyle: 'dashed', strokeWidth: 8 } } : row;
    });
    const look = lookOf(rows, 0.7);
    await take(page, 'reference', oneByOne(rows, look));
    await take(page, 'rows', [{ ...look, id: 'data', rows } as DatasetOptions]);
    const { drawn, off } = await compare(page, 'reference', 'rows');
    console.log('dashed', drawn, off);
    expect(drawn).toBeGreaterThan((MAP_SIZE.width * MAP_SIZE.height) / 10);
    expect(off / drawn).toBeLessThan(0.001);
    await page.close();
  });

  it('draws in the order with `cacheGeometry: false`', {
    timeout: browserTimeout(300_000),
  }, async () => {
    const page = await openPage(FLAT, { rendering: { cacheGeometry: false } });
    const rows = mixedRows(placeOf(FLAT));
    const look = lookOf(rows, 0.7);
    await take(page, 'reference', oneByOne(rows, look));
    await take(page, 'rows', [{ ...look, id: 'data', rows } as DatasetOptions]);
    const { drawn, off } = await compare(page, 'reference', 'rows');
    expect(drawn).toBeGreaterThan((MAP_SIZE.width * MAP_SIZE.height) / 10);
    expect(off / drawn).toBeLessThan(0.001);
    await page.close();
  });

  it('gives a click to the row that is seen', { timeout: browserTimeout(180_000) }, async () => {
    const page = await openPage(FLAT);
    const at = placeOf(FLAT);
    const rows = mixedRows(at);
    await take(page, 'rows', [
      { ...lookOf(rows), id: 'data', rows, interactive: true } as DatasetOptions,
    ]);
    // The places with nothing but the color of one row around them, one for each color: a click
    // takes a row a few pixels away too
    const places = await page.evaluate(
      ({ width, height, around }) => {
        const pixels = (window as unknown as OrderWindow).pictures.rows as Uint8Array;
        const words = new Uint32Array(pixels.buffer);
        const found = new Map<number, { x: number; y: number; color: string }>();
        for (let y = around; y < height - around; y += 2) {
          for (let x = around; x < width - around; x += 2) {
            const word = words[y * width + x] as number;
            if (word === 0 || found.has(word)) continue;
            let same = true;
            for (let dy = -around; same && dy <= around; dy++) {
              for (let dx = -around; same && dx <= around; dx++) {
                same = words[(y + dy) * width + x + dx] === word;
              }
            }
            if (!same) continue;
            const o = (y * width + x) * 4;
            const color = [...pixels.subarray(o, o + 3)].map((v) =>
              v.toString(16).padStart(2, '0'),
            );
            found.set(word, { x, y, color: `#${color.join('')}` });
          }
        }
        return [...found.values()];
      },
      { ...MAP_SIZE, around: 7 },
    );
    expect(places.length).toBeGreaterThan(20);
    const byColor = new Map(rows.map((_, i) => [colorOf(i), i]));
    await page.evaluate(() => {
      const w = window as unknown as OrderWindow & { clicked: number[] };
      w.clicked = [];
      w.draw.datasets.get('data')?.on('clicked', ({ rowIndex }) => w.clicked.push(rowIndex));
    });
    const seen: Array<number | undefined> = [];
    for (const { x, y, color } of places) {
      seen.push(byColor.get(color));
      const place = at(x - MAP_SIZE.width / 2, y - MAP_SIZE.height / 2);
      await click(page, await pageOf(page, place));
    }
    const clicked = await page.evaluate(() => (window as unknown as { clicked: number[] }).clicked);
    expect(clicked).toEqual(seen);
    const kinds = new Set(seen.map((row) => rows[row as number]?.geometry?.type));
    expect(kinds.size).toBeGreaterThan(1);
    await page.close();
  });

  it('draws the points of the new zoom band on the very frame that enters it', {
    timeout: browserTimeout(180_000),
  }, async () => {
    const page = await openPage(FLAT);
    const at = placeOf(FLAT);
    const rows = Array.from({ length: 400 }, (_, i) =>
      rowOf(i, 'point', at, [((i % 20) - 10) * 16 + 8, (Math.floor(i / 20) - 10) * 16 + 8], 0),
    );
    await take(page, 'before', [
      { ...lookOf(rows), id: 'data', rows, collisionThinning: { enabled: true } } as DatasetOptions,
    ]);
    const frames = await page.evaluate(
      async ({ zooms, width, height }) => {
        const w = window as unknown as OrderWindow;
        const dataset = w.draw.datasets.get('data');
        const frames: Array<{
          zoom: number;
          band: number | null;
          shown: string[];
          seen: string[];
        }> = [];
        for (const zoom of zooms) {
          w.map.jumpTo({ zoom });
          const pixels = await w.readPicture();
          const shown = [...(dataset?.listVisibleRowIds() ?? [])];
          const seen: string[] = [];
          const rule = dataset?.getStyleRule() as { map: Record<string, string> };
          for (const row of dataset?.listRows() ?? []) {
            const [lng, lat] = (row.geometry as unknown as { coordinates: [number, number] })
              .coordinates;
            const p = w.map.project([lng, lat]);
            const x = Math.floor(p.x);
            const y = height - 1 - Math.floor(p.y);
            if (x < 0 || y < 0 || x >= width || y >= height) continue;
            const o = (y * width + x) * 4;
            const color = [...pixels.subarray(o, o + 3)]
              .map((v) => v.toString(16).padStart(2, '0'))
              .join('');
            if (`#${color}` === rule.map[String(row.properties?.row)]) seen.push(String(row.id));
          }
          frames.push({ zoom, band: dataset?.getThinningStats().band ?? null, shown, seen });
        }
        return frames;
      },
      { zooms: [13, 12, 14, 13.4], ...MAP_SIZE },
    );
    expect(new Set(frames.map((frame) => frame.band)).size).toBeGreaterThan(2);
    for (const { shown, seen } of frames) {
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.length).toBeLessThan(400);
      expect(seen.sort()).toEqual(shown.sort());
    }
    await page.close();
  });
});
