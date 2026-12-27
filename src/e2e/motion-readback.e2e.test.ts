// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Change 202: the extents of the aggregates of the rows a sketch moves as the CPU reads them back
 * (`GlExtentReadback`, `extent-readback.ts`), on a real WebGL2
 *
 * The values that come are those the target of the aggregates holds (`readMotionExtents`, which
 * reads it at once), they come within 5 frames of the gathering pass, with nothing but the drawing
 * itself asking for frames, and the boxes made of them hold the shapes as drawn, worked out in
 * float64. The drawing asks for no frame once they came. The frames are counted with the GPU done
 * with each before the next (`gpuDone`): how far it lags behind is that of the machine. Nothing of
 * the readback is held before the sketch, nor after it, and a context lost drops what was read: it
 * is read again once the context is back.
 *
 * With `RECORD_EXTENTS` set, the frames each reading took and the counts of the passes are printed.
 */

import type { Browser, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DrawDocument, Feature, SketchInput, TransformOperation } from '../index.js';
import { testTimeout } from '../test-utils.js';
import { type Bundle, bundlePage, launchBrowser, openMapPage } from './harness.js';
import {
  AREA,
  type Box,
  boxOf,
  cornersOf,
  diamond,
  documentOf,
  drawnPositions,
  featureOf,
  movedBy,
  type Position,
} from './motion-scenes.js';

const CENTER: Position = [139.7, 35.6];
const ZOOM = 9;

/** The most frames the page draws waiting for something */
const MOST_FRAMES = 300;

/** The frames the values are to come within, after the frame of the gathering pass */
const READ_WITHIN = 5;

/** The bytes the readback holds: the packed target and the buffer, each 4 x 257 texels of 4 bytes */
const READBACK_BYTES = 2 * 4 * 257 * 4;

interface PassCounts {
  edge: number;
  gather: number;
  compact: number;
}

/** A box the CPU makes (`ReadBox`) */
interface Made {
  box: Box;
  corners: number[] | null;
}

/** What `readBack` of the page gives */
interface ReadBack {
  anchor: Position;
  selection: { all: Box | null; areas: Box | null; tilts: [number, number] } | null;
  sets: Array<{ id: string; tilt: number; box: Box | null; whole: Made | null }>;
  whole: Made | null;
  wholeAreas: Made | null;
}

/** What the page gives of the instance */
interface PageWindow {
  map: import('maplibre-gl').Map;
  draw: import('../index.js').Draw;
  readBack: () => ReadBack | null;
  readMotionExtents: (layerId: string) => {
    aggregates: {
      anchor: Position;
      selection: { all: Box | null; areas: Box | null; tilts: [number, number] } | null;
      sets: Array<{ id: string; tilt: number; box: Box | null }>;
    } | null;
    passRuns: PassCounts;
    passDraws: PassCounts;
  } | null;
  rowExtents: () => { passRuns: PassCounts; passDraws: PassCounts } | null;
  gpuLedger: () => { snapshot(): { bytes: number; byPart: Record<string, number> } };
  /** Draws frames until nothing is left to do */
  settled: () => Promise<void>;
  /** Waits for the GPU to be done with what was drawn, then for the next frame */
  gpuDone: () => Promise<void>;
  /** Puts the sketch that moves features, in place of the one before */
  move: (ids: readonly string[], operation: TransformOperation) => void;
}

let browser: Browser;
let bundle: Bundle;
let page: Page;

beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundlePage()]);
  page = await openMapPage(browser, bundle, { center: CENTER, zoom: ZOOM });
  await page.evaluate((most) => {
    const w = window as unknown as PageWindow & {
      e2e: { internals: { createDrawWithEngine: (map: unknown) => PageWindow } };
    };
    w.draw.destroy();
    const made = w.e2e.internals.createDrawWithEngine(w.map);
    w.draw = made.draw;
    w.readBack = made.readBack;
    w.readMotionExtents = made.readMotionExtents;
    w.rowExtents = made.rowExtents;
    w.gpuLedger = made.gpuLedger;
    w.move = (ids, operation) => {
      const edit = { kind: 'transform', target: ids, operation };
      w.draw.sketches.add({ id: 'move', edit } as SketchInput);
    };
    const frame = (): Promise<void> =>
      new Promise((resolve) => requestAnimationFrame(() => resolve()));
    w.gpuDone = () => {
      // Reading a pixel waits for what was drawn before it; Chromium makes a flush of `finish`
      const gl = w.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
      const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
      return frame();
    };
    w.settled = async () => {
      for (let i = 0; i < 4 || w.draw.hasPendingWork() || !w.map.loaded(); i++) {
        if (i >= most) throw new Error('the drawing did not finish');
        w.map.triggerRepaint();
        await frame();
      }
    };
  }, MOST_FRAMES);
}, testTimeout(90_000));

afterAll(async () => {
  await page?.close();
  await browser?.close();
});

// One page for every scene: the programs of the passes are built once, in the first
afterEach(async () => {
  await page.evaluate(async () => {
    const { draw, settled } = window as unknown as PageWindow;
    for (const { id } of draw.sketches.list()) draw.sketches.remove(id);
    for (const { id } of draw.highlights.list()) draw.highlights.remove(id);
    await settled();
  });
});

/** The diamonds of the scenes, the first the largest, then a line and a point */
const SHAPES: readonly Feature[] = [
  featureOf('a', 'shapes', diamond([139.5, 35.5], 0.06), AREA, ZOOM),
  featureOf('b', 'shapes', diamond([139.8, 35.7], 0.04), AREA, ZOOM),
  featureOf('c', 'shapes', diamond([139.9, 35.45], 0.03), AREA, ZOOM),
  featureOf(
    'line',
    'shapes',
    {
      type: 'LineString',
      coordinates: [
        [139.55, 35.65],
        [139.7, 35.72],
      ],
    },
    AREA,
    ZOOM,
  ),
  featureOf('point', 'shapes', { type: 'Point', coordinates: [140.05, 35.6] }, AREA, ZOOM),
];
const IDS = SHAPES.map(({ id }) => id);

/**
 * Points inside the box of the shapes: with them a sketch of an extension names more than the 64
 * features a set of motion is given to one for, so that the box leans when it turns
 */
const INSIDE: readonly Feature[] = Array.from({ length: 70 }, (_, i) =>
  featureOf(
    `p${i}`,
    'shapes',
    { type: 'Point', coordinates: [139.6 + (i % 10) * 0.03, 35.52 + Math.floor(i / 10) * 0.02] },
    AREA,
    ZOOM,
  ),
);

/** Loads the document, selects features of it, and draws until nothing is left to do */
async function load(
  features: readonly Feature[],
  ids: readonly string[],
  framed: readonly string[] = [],
): Promise<void> {
  await page.evaluate(
    async ({ document, ids, framed }) => {
      const { draw, settled } = window as unknown as PageWindow;
      if (!(await draw.document.load(document as DrawDocument))) {
        throw new Error('the document of the scene was not loaded');
      }
      draw.setMode('select');
      draw.selection.set('feature', ids);
      if (framed.length > 0)
        draw.highlights.set({ id: 'remote', target: framed, color: '#ff0000' });
      await settled();
    },
    { document: documentOf(features), ids, framed },
  );
}

/** What a sketch put on the page brought, frame by frame */
interface Watched {
  /** The frames drawn from that of the gathering pass to the one the values came in */
  frames: number;
  /** The frames the map drew after the values came, with nothing asking for one */
  after: number;
  back: ReadBack;
  /** What the target holds, read at once */
  now: NonNullable<ReturnType<PageWindow['readMotionExtents']>>;
  passRuns: PassCounts;
  bytes: Record<string, number>;
}

/**
 * Puts the sketch that moves features (or takes its place), asks for nothing, and watches the frames
 * the map draws by itself until the values of the last run of the gathering pass come
 */
async function watch(ids: readonly string[], operation: TransformOperation): Promise<Watched> {
  const started = Date.now();
  const watched = await page.evaluate(
    async ({ ids, operation, most }) => {
      const w = window as unknown as PageWindow;
      const { map, gpuDone } = w;
      let drawn = 0;
      const count = (): void => {
        drawn++;
      };
      map.on('render', count);
      const runs = (): PassCounts => {
        const { passRuns } = w.rowExtents() ?? {};
        return { ...(passRuns ?? { edge: 0, gather: 0, compact: 0 }) };
      };
      const before = runs();
      const was = w.readBack();
      w.move(ids, operation);
      let gatheredAt = -1;
      let cameAt = -1;
      for (let i = 0; i < most && cameAt < 0; i++) {
        await gpuDone();
        if (gatheredAt < 0 && runs().gather > before.gather) gatheredAt = drawn;
        const back = w.readBack();
        if (gatheredAt >= 0 && back && JSON.stringify(back) !== JSON.stringify(was)) cameAt = drawn;
      }
      if (cameAt < 0) throw new Error('the values did not come');
      const passRuns = runs();
      // With nothing asking for a frame the map draws no more, within a frame or two
      for (let i = 0; i < 5; i++) await gpuDone();
      const still = drawn;
      for (let i = 0; i < 20; i++) await gpuDone();
      map.off('render', count);
      return {
        frames: cameAt - gatheredAt,
        after: drawn - still,
        back: w.readBack(),
        now: w.readMotionExtents('shapes'),
        passRuns: {
          edge: passRuns.edge - before.edge,
          gather: passRuns.gather - before.gather,
          compact: passRuns.compact - before.compact,
        },
        bytes: { ...w.gpuLedger().snapshot().byPart },
      };
    },
    { ids, operation, most: MOST_FRAMES },
  );
  if (process.env.RECORD_EXTENTS) {
    console.info(
      'motion-readback',
      watched.frames,
      watched.after,
      watched.passRuns,
      Date.now() - started,
    );
  }
  return watched as Watched;
}

/** A pixel at the zoom of the scenes, in degrees */
const PIXEL = 360 / (512 * 2 ** ZOOM);

/** How far the sides of two boxes are apart at most, in pixels along the longitude */
function apart(a: Box | null | undefined, b: Box): number {
  if (!a) return Number.POSITIVE_INFINITY;
  return Math.max(...a.map((side, k) => Math.abs(side - (b[k] as number)))) / PIXEL;
}

const shift: TransformOperation = { kind: 'translate', from: CENTER, to: [139.8, 35.65] };
const turn = (counterclockwiseDegrees: number): TransformOperation => ({
  kind: 'rotate',
  center: CENTER,
  counterclockwiseDegrees,
});

/** The box of the shapes of some features as drawn moved */
function shapesBox(ids: readonly string[], operations: readonly TransformOperation[]): Box {
  const features = SHAPES.filter(({ id }) => ids.includes(id));
  return boxOf(features.flatMap((feature) => drawnPositions(feature, operations)));
}

describe('change 202: the extents of the aggregates read back', () => {
  it('come within 5 frames, hold what the target holds, and ask for no more frames', async () => {
    await load(SHAPES, IDS, ['a', 'point']);
    const { frames, after, back, now, passRuns } = await watch(IDS, shift);
    expect(frames).toBeGreaterThan(0);
    expect(frames).toBeLessThanOrEqual(READ_WITHIN);
    expect(after).toBe(0);
    // One run of each pass: the values that came are those of the run
    expect(passRuns).toEqual({ edge: 1, gather: 1, compact: 1 });
    const held = now.aggregates;
    expect(back.anchor).toEqual(held?.anchor);
    expect(back.selection).toEqual({
      all: held?.selection?.all,
      areas: held?.selection?.areas,
      tilts: held?.selection?.tilts,
    });
    expect(back.sets.map(({ id, tilt, box }) => ({ id, tilt, box }))).toEqual(
      held?.sets.map(({ id, tilt, box }) => ({ id, tilt, box })),
    );
    // And those of the shapes as drawn
    expect(apart(back.selection?.all, shapesBox(IDS, [shift]))).toBeLessThan(0.1);
    expect(apart(back.whole?.box, shapesBox(IDS, [shift]))).toBeLessThan(0.1);
    expect(apart(back.sets[0]?.whole?.box, shapesBox(['a', 'point'], [shift]))).toBeLessThan(0.1);
    const areas = IDS.filter((id) => id !== 'point');
    expect(apart(back.wholeAreas?.box, shapesBox(areas, [shift]))).toBeLessThan(0.1);
    // Again with every program built: the moves of a drag
    for (const x of [139.72, 139.74, 139.76]) {
      const next = await watch(IDS, { kind: 'translate', from: CENTER, to: [x, 35.6] });
      expect(next.frames).toBeGreaterThan(0);
      expect(next.frames).toBeLessThanOrEqual(READ_WITHIN);
      expect(next.after).toBe(0);
      expect(next.passRuns).toEqual({ edge: 1, gather: 1, compact: 1 });
    }
  });

  it('are those of the last move once the motion stopped', async () => {
    await load(SHAPES, IDS);
    await watch(IDS, shift);
    const last: TransformOperation = { kind: 'translate', from: CENTER, to: [139.6, 35.5] };
    // Moves put faster than they are read: one a frame, then nothing more
    const runs = await page.evaluate(
      async ({ ids, last }) => {
        const w = window as unknown as PageWindow;
        const before = { ...(w.rowExtents()?.passRuns as PassCounts) };
        for (let i = 0; i < 10; i++) {
          const to: [number, number] = [139.7 + i * 0.01, 35.6];
          w.move(ids, { kind: 'translate', from: [139.7, 35.6], to });
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
        w.move(ids, last);
        for (let i = 0; i < 20; i++) await w.gpuDone();
        const after = { ...(w.rowExtents()?.passRuns as PassCounts) };
        return { before, after };
      },
      { ids: IDS, last },
    );
    const { back, now } = await page.evaluate(() => {
      const w = window as unknown as PageWindow;
      return { back: w.readBack(), now: w.readMotionExtents('shapes') };
    });
    expect(back?.selection?.all).toEqual(now?.aggregates?.selection?.all);
    expect(apart(back?.whole?.box, shapesBox(IDS, [last]))).toBeLessThan(0.1);
    // A run is read at most once
    const gathered = runs.after.gather - runs.before.gather;
    const packed = runs.after.compact - runs.before.compact;
    expect(gathered).toBeGreaterThan(5);
    expect(packed).toBeGreaterThan(0);
    expect(packed).toBeLessThanOrEqual(gathered);
  });

  it('give the box turned by the rotation of now, which the GPU is not read for', async () => {
    const ids = [...IDS, ...INSIDE.map(({ id }) => id)];
    await load([...SHAPES, ...INSIDE], ids);
    const { back } = await watch(ids, turn(20));
    const cornersAt = (degrees: number): number[] =>
      movedBy(cornersOf(shapesBox(IDS, [])), [turn(degrees)]).flat();
    const far = (a: readonly number[] | null | undefined, b: readonly number[]): number =>
      Math.max(...b.map((value, i) => Math.abs(value - (a?.[i] ?? Number.NaN)))) / PIXEL;
    expect(back.selection?.tilts[0]).toBeGreaterThan(0);
    expect(far(back.whole?.corners, cornersAt(20))).toBeLessThan(0.1);
    // Read in the same task the sketch turns in, before a frame is drawn
    const turned = await page.evaluate(
      ({ ids, operation }) => {
        const w = window as unknown as PageWindow;
        w.move(ids, operation);
        return w.readBack();
      },
      { ids, operation: turn(35) },
    );
    expect(far(turned?.whole?.corners, cornersAt(35))).toBeLessThan(0.1);
  });

  it('are joined with the rows no sketch moves', async () => {
    await load(SHAPES, IDS, IDS);
    const { back } = await watch(['b', 'point'], shift);
    const moved = shapesBox(['b', 'point'], [shift]);
    const still = shapesBox(['a', 'c', 'line'], []);
    const whole = boxOf([moved, still].flatMap((box) => cornersOf(box)));
    expect(apart(back.selection?.all, moved)).toBeLessThan(0.1);
    expect(apart(back.whole?.box, whole)).toBeLessThan(0.1);
    expect(back.whole?.corners).toBeNull();
    expect(apart(back.sets[0]?.whole?.box, whole)).toBeLessThan(0.1);
  });

  it('hold their target and their buffer while the sketch stands, and nothing after it', async () => {
    await load(SHAPES, IDS);
    const ledger = () =>
      page.evaluate(() => ({
        ...(window as unknown as PageWindow).gpuLedger().snapshot().byPart,
      }));
    const before = await ledger();
    expect(before.motionAggregates).toBeUndefined();
    const { bytes } = await watch(IDS, shift);
    expect(bytes.motionAggregates).toBe(READBACK_BYTES + 4 * 257 * 4);
    const after = await page.evaluate(async () => {
      const w = window as unknown as PageWindow;
      w.draw.sketches.remove('move');
      const gone = w.readBack();
      await w.settled();
      return { gone: gone?.whole, back: w.readBack() };
    });
    // Not read once the sketch is gone, before the frame that lets go of it too
    expect(after).toEqual({ gone: null, back: null });
    expect(await ledger()).toEqual(before);
  });

  it('are dropped with a context lost, and read again once it is back', async () => {
    await load(SHAPES, IDS);
    const { back } = await watch(IDS, shift);
    const lost = await page.evaluate(async (most) => {
      const w = window as unknown as PageWindow;
      const { map } = w;
      const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext;
      const extension = gl.getExtension('WEBGL_lose_context') as WEBGL_lose_context;
      const during = new Promise<{ back: unknown; bytes: number }>((resolve) => {
        map.once('webglcontextlost', () =>
          resolve({ back: w.readBack(), bytes: w.gpuLedger().snapshot().bytes }),
        );
      });
      extension.loseContext();
      const dropped = await during;
      // The context can be restored once the event of its loss was told to every listener
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const restored = new Promise<void>((resolve) => {
        map.once('webglcontextrestored', () => resolve());
      });
      extension.restoreContext();
      await restored;
      let frames = 0;
      while (!w.readBack()?.whole && frames < most) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        frames++;
      }
      return { dropped, back: w.readBack(), now: w.readMotionExtents('shapes') };
    }, MOST_FRAMES);
    expect(lost.dropped).toEqual({ back: null, bytes: 0 });
    expect(lost.back?.selection?.all).toEqual(lost.now?.aggregates?.selection?.all);
    expect(apart(lost.back?.whole?.box, back.whole?.box as Box)).toBeLessThan(0.1);
  });
});
