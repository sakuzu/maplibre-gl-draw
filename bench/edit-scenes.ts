// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The scenes of the editing benchmark (`edit.html`)
 *
 * A scene is a name and the functions it runs: `prepare` puts the page in the state the scene
 * starts from and makes what the edit takes (not measured), and `run` does the edit with it
 * while the page records. A scene times the calls it makes with `ctx.input`, and an edit done
 * in parts tells the time of each part with `ctx.part`. A new scene is a new entry of
 * {@link SCENES}.
 *
 * The edits that the select mode makes (the box and the drag) are made with the events of the
 * mouse sent to the canvas of the map, as a hand would make them.
 */

import type { Draw, DrawDocument, FeatureValues, LayerPatch } from '@sakuzu/maplibre-gl-draw';
import {
  createStore,
  type FeatureRowField,
  type GeometryColumn,
  type NewRows,
  type RowPage,
  type RowPageWorker,
  type Store,
} from '@sakuzu/maplibre-gl-draw/store';
import type * as maplibregl from 'maplibre-gl';
import { GRID_CENTER, gridOf, LAYER_ID, withHeights } from './edit-document';
import type { StorePageAnswer, StorePageAsk, StorePageRequest } from './store-page-worker';

/** What a scene is given */
export interface SceneContext {
  readonly map: maplibregl.Map;
  /** The ids of the custom layers added to the map since the page made it (`recordCustomLayers`) */
  readonly customLayerIds: ReadonlySet<string>;
  readonly draw: Draw;
  /** The number of features of the page */
  readonly n: number;
  /** Whether the map has the terrain of the page (`terrain=1`) */
  readonly terrain: boolean;
  /** The IDs of the features of the document, in its order */
  readonly featureIds: readonly string[];
  /** Opens the document of `n` features, unless it is open and unchanged */
  openDocument(): Promise<void>;
  /** Opens a document with the one layer and no features */
  openEmpty(): Promise<void>;
  /** Tells that the document is open as made (after a scene opened it) */
  markOpened(): void;
  /** Tells that the document is no longer as made (a later scene opens it again) */
  markChanged(): void;
  /** Makes a document of `n` features, anew */
  makeDocument(): DrawDocument;
  /** Makes the document of `n` features with its polygons, lines and points one after another */
  makeInterleavedDocument(): DrawDocument;
  /** Makes the interleaved document with the middle of its grid on the antimeridian */
  makeAntimeridianDocument(): DrawDocument;
  /** Makes the `n` features as the text of a GeoJSON file */
  makeGeoJsonText(): string;
  /** Puts the camera back where every scene starts: the whole grid in view */
  home(): void;
  /** Runs a call and times it */
  input<T>(run: () => T): T;
  /** Runs a call that settles later and times it until it settles */
  inputAsync<T>(run: () => Promise<T>): Promise<T>;
  /** Tells the time of one part of an edit done in parts (ms) */
  part(ms: number): void;
  /** Notes a value of the scene */
  note(key: string, value: number | string): void;
  /** Waits for the next frame */
  frame(): Promise<void>;
  /** Draws frames until the drawing has nothing left to do (false when the time ran out) */
  settle(): Promise<boolean>;
  /** Whether the time of the scene has run out (a scene that loops stops then) */
  expired(): boolean;
}

/** A scene of the page */
export interface Scene<T = unknown> {
  /** The name used by the buttons, `runEditBench` and the results */
  readonly name: string;
  /** What it does, for the page */
  readonly label: string;
  /** Puts the page in the state the scene starts from and makes what `run` takes (not measured) */
  prepare(ctx: SceneContext): Promise<T>;
  /** The edit, measured */
  run(ctx: SceneContext, prepared: T): Promise<void>;
}

/** A scene, with the type of what its `prepare` makes taken from it */
function scene<T>(definition: Scene<T>): Scene {
  return definition;
}

/** The kinds of the events of the mouse a scene sends */
type MouseKind = 'mousedown' | 'mousemove' | 'mouseup' | 'click';

/** Sends an event of the mouse to the canvas of the map, at a point of the map (CSS px) */
function mouse(
  map: maplibregl.Map,
  type: MouseKind,
  x: number,
  y: number,
  options: { readonly pressed: boolean; readonly shift?: boolean },
): void {
  const canvas = map.getCanvas();
  const rect = canvas.getBoundingClientRect();
  canvas.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + x,
      clientY: rect.top + y,
      button: 0,
      buttons: options.pressed ? 1 : 0,
      shiftKey: options.shift ?? false,
      view: window,
    }),
  );
}

/** The frames a pan takes each way */
const PAN_FRAMES = 90;
/** How far a pan moves the map in a frame (CSS px) */
const PAN_STEP_PX = 6;

/**
 * The camera of the pan over the terrain: pitched over the middle of the grid, at a zoom the drape
 * paints the polygons and the lines at
 */
const TERRAIN_CAMERA = { zoom: 13, pitch: 60, bearing: 0 } as const;

/** The zoom of the pan across the antimeridian: two copies of the world in view all along it */
const ANTIMERIDIAN_ZOOM = 14;

/** Notes whether the drape paints the frame, and why not when it does not */
function noteDrape(ctx: SceneContext, key: string): void {
  const drape = ctx.draw.debug.terrain().drape;
  ctx.note(key, drape.used ? 'used' : `not used (${drape.reason})`);
}

/** The moves of the pointer of a box or a drag, one per frame */
const DRAG_MOVES = 10;
/** How far the pointer of a drag moves in a move (CSS px) */
const DRAG_STEP_PX = 6;
/** The margin of the box around the grid in view (CSS px) */
const BOX_MARGIN_PX = 8;

/** Presses, moves the pointer to `to` in steps (one per frame) and lets go, each timed */
async function pressAndMove(
  ctx: SceneContext,
  from: readonly [number, number],
  to: (step: number) => readonly [number, number],
  shift: boolean,
): Promise<number> {
  const { map } = ctx;
  ctx.input(() => mouse(map, 'mousedown', from[0], from[1], { pressed: true, shift }));
  await ctx.frame();
  let last = from;
  let moves = 0;
  for (let step = 1; step <= DRAG_MOVES; step++) {
    // A press is always let go, even when the time ran out
    if (ctx.expired()) break;
    last = to(step);
    const [x, y] = last;
    ctx.input(() => mouse(map, 'mousemove', x, y, { pressed: true, shift }));
    moves++;
    await ctx.frame();
  }
  ctx.input(() => mouse(map, 'mouseup', last[0], last[1], { pressed: false, shift }));
  return moves;
}

/** The rows a part of a write of the Store without a map writes */
const STORE_PART_ROWS = 5_000;

/**
 * The rows of points on the grid of `n` features, from the `from`-th, `count` of them, as new
 * rows of the layer of the page
 */
function gridRows(n: number, from: number, count: number): NewRows {
  const grid = gridOf(n);
  const ids: string[] = [];
  const keys: string[] = [];
  const coordinates = new Float64Array(count * 2);
  const starts = new Int32Array(count + 1);
  const cellWidth = (grid.east - grid.west) / grid.columns;
  const cellHeight = (grid.north - grid.south) / grid.rows;
  for (let i = 0; i < count; i++) {
    const cell = from + i;
    ids.push(`row-${cell}`);
    keys.push(`k${String(cell).padStart(7, '0')}`);
    coordinates[i * 2] = grid.west + ((cell % grid.columns) + 0.5) * cellWidth;
    coordinates[i * 2 + 1] = grid.south + (Math.floor(cell / grid.columns) + 0.5) * cellHeight;
    starts[i + 1] = i + 1;
  }
  return {
    ids,
    fields: new Map<FeatureRowField, unknown[]>([
      ['type', ids.map(() => 'Point')],
      ['parent', ids.map(() => LAYER_ID)],
      ['orderKey', keys],
    ]),
    geometry: {
      types: new Uint8Array(count),
      coordinates,
      valuesPerPosition: 2,
      partStarts: starts,
      ringStarts: starts,
      positionStarts: starts,
    },
  };
}

/**
 * A Store without a map that holds the `n` rows of the grid in the layer of the page, and the
 * references of its rows in their order
 */
function storeOfGrid(n: number): { store: Store; rows: Int32Array } {
  const store = createStore();
  store.createLayer({
    id: LAYER_ID,
    name: 'Rows',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  store.createRows(gridRows(n, 0, n));
  const view = store.tables.get(LAYER_ID);
  return { store, rows: view ? view.listRowRefs(0, view.rowCount) : new Int32Array(0) };
}

/** The points of rows moved by a small offset: the geometries of `count` of them from `from` */
function movedPoints(n: number, from: number, count: number): GeometryColumn {
  const { geometry } = gridRows(n, from, count);
  const coordinates = Float64Array.from(geometry.coordinates, (value) => value + 0.001);
  return { ...geometry, coordinates };
}

/** The pages a part of an opening of a Store from pages takes in */
const STORE_PAGES_PER_PART = 4;

/** The Worker that builds pages (`store-page-worker.ts`), as the scenes ask it */
interface PageWorker {
  /** Asks for pages, and the time the Worker took to make them (ms) */
  ask(request: StorePageAsk): Promise<{ pages: RowPage[]; buildMs: number }>;
  /** The Worker as a Store hands it its work */
  readonly worker: RowPageWorker;
  terminate(): void;
}

/** Starts the Worker that builds pages */
function startPageWorker(): PageWorker {
  const worker = new Worker(new URL('./store-page-worker.ts', import.meta.url), {
    type: 'module',
  });
  const waiting = new Map<number, (answer: StorePageAnswer) => void>();
  let next = 0;
  worker.onmessage = (event: MessageEvent<StorePageAnswer>) => {
    const settle = waiting.get(event.data.id);
    waiting.delete(event.data.id);
    settle?.(event.data);
  };
  const ask = (request: StorePageAsk) =>
    new Promise<{ pages: RowPage[]; buildMs: number }>((resolve, reject) => {
      const id = next++;
      waiting.set(id, (answer) => {
        if ('error' in answer) reject(new Error(answer.error));
        else resolve({ pages: answer.pages, buildMs: answer.buildMs });
      });
      const message: StorePageRequest = { ...request, id };
      worker.postMessage(message);
    });
  return {
    ask,
    worker: {
      merge: async (task) => (await ask({ kind: 'merge', task })).pages,
      build: async (rows, options) => (await ask({ kind: 'build', rows, options })).pages,
    },
    terminate: () => worker.terminate(),
  };
}

/** Puts the camera home and draws until the drawing has nothing left to do */
async function rest(ctx: SceneContext): Promise<void> {
  ctx.home();
  await ctx.settle();
}

/**
 * The scenes that write the document out as text a part at a time (draw.document.stringify).
 * A part is made in a task of its own, after a wait for that task, so the time from asking for a
 * part until it comes is not the time of the part: the longest task of the scene is the measure
 * of a part. The scene notes the number of parts, the bytes, the time of the whole text, and for
 * GeoJSON the time until its first part comes (its first reading, of the geometries alone, then
 * the first part, the waits for their tasks included). When the time of the scene runs out, the
 * text is stopped with `return()`
 */
function stringifyScenes(): Scene[] {
  const formats = [
    ['stringifyNative', 'native', 'the format of the library'],
    ['stringifyGeoJSON', 'geojson', 'GeoJSON'],
  ] as const;
  return formats.map(([name, format, what]) =>
    scene({
      name,
      label: `Write the document out as text in ${what}, a part at a time (draw.document.stringify)`,
      async prepare(ctx) {
        await ctx.openDocument();
        ctx.draw.selection.clear();
        await rest(ctx);
      },
      async run(ctx) {
        const text = ctx.draw.document.stringify(format);
        let bytes = 0;
        let parts = 0;
        let firstPartMs: number | null = null;
        const t0 = performance.now();
        await ctx.inputAsync(async () => {
          for (;;) {
            if (ctx.expired()) {
              await text.return?.();
              return;
            }
            const next = await text.next();
            if (next.done) return;
            firstPartMs ??= performance.now() - t0;
            parts += 1;
            bytes += next.value.length;
          }
        });
        ctx.note('totalMs', Math.round(performance.now() - t0));
        ctx.note('parts', parts);
        ctx.note('bytes', bytes);
        if (format === 'geojson' && firstPartMs !== null) {
          ctx.note('firstPartMs', Math.round(firstPartMs));
        }
        await ctx.settle();
      },
    }),
  );
}

/** What the ledger of the GPU memory of the drawing tells (the numbers the scene notes) */
interface GpuMemoryRead {
  readonly bytes: number;
  readonly rowBytes: number;
  readonly outsideRowBytes: number;
  readonly objects: number;
  readonly byPart: Readonly<Record<string, number>>;
}

/**
 * Keeps the ids of the custom layers added to a map from now on, as they are added
 *
 * maplibre does not list the custom layers in `getStyle()`, so the page keeps their ids itself:
 * it watches `addLayer` before the drawing is made on the map.
 */
export function recordCustomLayers(map: Pick<maplibregl.Map, 'addLayer'>): ReadonlySet<string> {
  const ids = new Set<string>();
  const addLayer = map.addLayer.bind(map);
  map.addLayer = ((layer, beforeId) => {
    if (layer.type === 'custom') ids.add(layer.id);
    return addLayer(layer, beforeId);
  }) as typeof map.addLayer;
  return ids;
}

/**
 * What the drawing of the page holds on the GPU, read from the ledger of its instance: a custom
 * layer of the drawing on the map holds it. Not part of the interface of the library (the page
 * reads it from the layer, as a measuring tool does), so null when it is not there
 *
 * @param customLayerIds - The ids of the custom layers added to the map (`recordCustomLayers`):
 *   `getStyle()` does not list them
 */
export function gpuMemoryOf(
  map: Pick<maplibregl.Map, 'getLayer'>,
  customLayerIds: Iterable<string>,
): GpuMemoryRead | null {
  for (const id of customLayerIds) {
    const layer = map.getLayer(id) as
      | { implementation?: { getGpuLedger?: () => { snapshot(): GpuMemoryRead } } }
      | undefined;
    const ledger = layer?.implementation?.getGpuLedger?.();
    if (ledger) return ledger.snapshot();
  }
  return null;
}

/**
 * What the drawing tells of the extents of the rows moved by the sketches (the edge pass of 6.6 of
 * its design): the runs and the draws of its passes, and the call that runs the edge pass once a
 * frame when it is to run. Not part of the interface of the library: the page reads it from the
 * layer, as a measuring tool does
 */
interface EdgePassRead {
  readonly passRuns: { readonly edge: number };
  readonly passDraws: { readonly edge: number };
  run: (...args: never[]) => boolean;
}

/** The extents of the rows of the drawing of the page (null when the layer does not tell them) */
function rowExtentsOf(
  map: Pick<maplibregl.Map, 'getLayer'>,
  customLayerIds: Iterable<string>,
): EdgePassRead | null {
  for (const id of customLayerIds) {
    const layer = map.getLayer(id) as
      | { implementation?: { getRowExtents?: () => EdgePassRead | null } }
      | undefined;
    const extents = layer?.implementation?.getRowExtents?.();
    if (extents) return extents;
  }
  return null;
}

/** The most timer queries the watch of the edge pass waits for at once */
const EDGE_QUERIES = 32;

/** The timer queries of WebGL2 (`EXT_disjoint_timer_query_webgl2`) */
interface TimerQueries {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

/**
 * Watches the edge pass of the extents while a scene runs, until `stop`, which notes what it saw:
 * the runs and the draws of the pass (`edgeRuns`, `edgeDraws`); the time the GPU took for each run,
 * with the timer queries when the browser has them (`edgeGpuMedianMs`, `edgeGpuWorstMs`; at most
 * {@link EDGE_QUERIES} waiting at once, the runs past them not timed); and, with them or not, the
 * intervals of the animation frames whose drawing ran the pass and of those whose drawing did not
 * (`edgeFrames`, `edgeFrameMedianMs`, `plainFrames`, `plainFrameMedianMs`), the difference of
 * which tells its time where the timer queries are not given (as in Chrome, usually). Nothing is
 * left running or held after `stop`: the call is given back and the queries are deleted
 */
function watchEdgePass(ctx: SceneContext): { stop(): void } {
  const extents = rowExtentsOf(ctx.map, ctx.customLayerIds);
  const gl = ctx.map.getCanvas().getContext('webgl2');
  const timer = gl?.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueries | null;
  const runs0 = extents?.passRuns.edge ?? 0;
  const draws0 = extents?.passDraws.edge ?? 0;
  const gpu: number[] = [];
  const waiting: WebGLQuery[] = [];
  const original = extents?.run;
  const wrapped = extents !== null && original !== undefined && gl !== null && timer !== null;
  if (wrapped) {
    extents.run = function (this: EdgePassRead, ...args: never[]): boolean {
      const query = waiting.length < EDGE_QUERIES ? gl.createQuery() : null;
      if (!query) return original.apply(this, args);
      gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      let ran = false;
      try {
        ran = original.apply(this, args);
      } finally {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
      }
      if (ran) waiting.push(query);
      else gl.deleteQuery(query);
      return ran;
    };
  }
  /** Takes the times of the queries answered (all of them dropped after a disjoint) */
  const collect = (): void => {
    if (!gl || !timer) return;
    const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) === true;
    while (waiting.length > 0) {
      const query = waiting[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
      if (!disjoint) gpu.push(ns / 1e6);
      gl.deleteQuery(query);
      waiting.shift();
    }
  };
  const withPass: number[] = [];
  const without: number[] = [];
  let alive = true;
  let last = 0;
  let runs = runs0;
  const tick = (now: number): void => {
    if (!alive) return;
    const ran = (extents?.passRuns.edge ?? 0) !== runs;
    runs = extents?.passRuns.edge ?? 0;
    if (last > 0) (ran ? withPass : without).push(now - last);
    last = now;
    collect();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const median = (values: readonly number[]): number => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)];
  };
  const round = (ms: number): number => Math.round(ms * 100) / 100;
  return {
    stop(): void {
      alive = false;
      // The call of the class again (the wrapper was a property of the object only)
      if (wrapped) Reflect.deleteProperty(extents, 'run');
      collect();
      for (const query of waiting.splice(0)) gl?.deleteQuery(query);
      ctx.note('edgeRuns', (extents?.passRuns.edge ?? 0) - runs0);
      ctx.note('edgeDraws', (extents?.passDraws.edge ?? 0) - draws0);
      ctx.note('edgeTimer', timer ? 'yes' : 'no');
      if (gpu.length > 0) {
        ctx.note('edgeGpuMedianMs', round(median(gpu)));
        ctx.note('edgeGpuWorstMs', round(Math.max(...gpu)));
      }
      ctx.note('edgeFrames', withPass.length);
      ctx.note('edgeFrameMedianMs', round(median(withPass)));
      ctx.note('plainFrames', without.length);
      ctx.note('plainFrameMedianMs', round(median(without)));
    },
  };
}

/**
 * The scenes of the bulk edits that move, turn and scale every feature selected
 * (`draw.features.translate`, `rotate` and `scale` on `{ selection: true }`), about the middle of
 * the grid, and the scene that moves every feature of the layer with nothing selected (`{
 * layerIds }`), which leaves out the drawing of the selection: each is timed until its promise
 * settles, written in parts with a frame between two
 */
function transformScenes(): Scene[] {
  const middle = (n: number): [number, number] => {
    const grid = gridOf(n);
    return [(grid.west + grid.east) / 2, (grid.south + grid.north) / 2];
  };
  const prepare = async (ctx: SceneContext): Promise<void> => {
    await ctx.openDocument();
    ctx.draw.selection.set('feature', ctx.featureIds);
    await rest(ctx);
  };
  const noteCounts = (
    ctx: SceneContext,
    counts: { changedCount: number; stopped: boolean } | null,
  ) => {
    ctx.note('changed', counts?.changedCount ?? 0);
    // An edit stopped when the time of the scene ran out (the page made the instance read-only)
    if (counts?.stopped) ctx.note('stopped', 'yes');
  };
  /** The positions a move of 100 m east goes from and to */
  const eastward = (n: number): { from: [number, number]; to: [number, number] } => {
    const [x, y] = middle(n);
    return { from: [x, y], to: [x + 100 / (111_320 * Math.cos((y * Math.PI) / 180)), y] };
  };
  return [
    scene({
      name: 'translateAll',
      label: 'Move every feature selected 100 m east (draw.features.translate, in parts)',
      prepare,
      async run(ctx) {
        ctx.markChanged();
        const counts = await ctx.inputAsync(() =>
          ctx.draw.features.translate({ selection: true }, eastward(ctx.n)),
        );
        noteCounts(ctx, counts);
        await ctx.settle();
      },
    }),
    scene({
      name: 'rotateAll',
      label: 'Turn every feature selected 90 degrees (draw.features.rotate, in parts)',
      prepare,
      async run(ctx) {
        ctx.markChanged();
        const counts = await ctx.inputAsync(() =>
          ctx.draw.features.rotate(
            { selection: true },
            { center: middle(ctx.n), counterclockwiseDegrees: 90 },
          ),
        );
        noteCounts(ctx, counts);
        await ctx.settle();
      },
    }),
    scene({
      name: 'scaleAll',
      label: 'Scale every feature selected by 2 (draw.features.scale, in parts)',
      prepare,
      async run(ctx) {
        ctx.markChanged();
        const counts = await ctx.inputAsync(() =>
          ctx.draw.features.scale(
            { selection: true },
            { center: middle(ctx.n), eastFactor: 2, northFactor: 2, sizeFactor: 2 },
          ),
        );
        noteCounts(ctx, counts);
        await ctx.settle();
      },
    }),
    scene({
      name: 'restoreLayerMove',
      label:
        'Write back a move of every feature of the layer 100 m east, with the values before ' +
        '(draw.features.restore, in parts)',
      async prepare(ctx): Promise<FeatureValues[]> {
        await ctx.openDocument();
        ctx.draw.selection.clear();
        // The move, with the values before of each of its parts (not measured)
        const values: FeatureValues[] = [];
        const stop = ctx.draw.document.subscribe(
          (change) => {
            if (change.previousValues) values.push(change.previousValues);
          },
          { previousValues: ['local'] },
        );
        ctx.markChanged();
        try {
          await ctx.draw.features.translate({ layerIds: [LAYER_ID] }, eastward(ctx.n));
        } finally {
          stop();
        }
        await rest(ctx);
        return values;
      },
      async run(ctx, values) {
        ctx.note('valueParts', values.length);
        ctx.note(
          'valueBytes',
          values.reduce((sum, value) => sum + value.byteLength, 0),
        );
        const counts = await ctx.inputAsync(() =>
          ctx.draw.features.restore(values, { source: 'bench' }),
        );
        noteCounts(ctx, counts);
        // Written back, the values keep nothing that is needed
        ctx.draw.features.releaseValues(values);
        await ctx.settle();
      },
    }),
    scene({
      name: 'translateLayer',
      label:
        'Move every feature of the layer 100 m east, with nothing selected ' +
        '(draw.features.translate on { layerIds }, in parts)',
      async prepare(ctx) {
        await ctx.openDocument();
        ctx.draw.selection.clear();
        await rest(ctx);
      },
      async run(ctx) {
        ctx.markChanged();
        const counts = await ctx.inputAsync(() =>
          ctx.draw.features.translate({ layerIds: [LAYER_ID] }, eastward(ctx.n)),
        );
        noteCounts(ctx, counts);
        await ctx.settle();
      },
    }),
  ];
}

/** The frames a zoom takes each way, and the zoom it changes by in a frame */
const ZOOM_FRAMES = 60;
const ZOOM_STEP = 0.02;

/** The margin of the box of a selection, and the distance of its rotate handle (CSS px, defaults) */
const BOX_MARGIN = 10;
const ROTATE_HANDLE_DISTANCE = 10;
/** The angle the pointer turns by about the middle of the box in a move of a turn (degrees) */
const TURN_STEP_DEG = 3;

/** The ID of the sketch the pan with a sketch adds */
const PAN_SKETCH_ID = 'bench-pan';

/** The ID of the sketch that moves features as another program would (an extension of the page) */
const OTHER_SKETCH_ID = 'bench-other';
/** The moves of the sketch of another program, one per frame */
const OTHER_MOVES = 60;
/** The features a scene selects of a group of many rows: one more than the box frames of a few */
const FEW_OF_MANY = 1_025;
/** The name of the provider of the companion of the large area, and the ID of that area */
const COMPANION_NAME = 'bench-companion';
const COMPANIONED_ID = 'bench-companioned';
/** The vertices of the area with a companion */
const COMPANIONED_VERTICES = 10_000;
/** The features the pan over features with companions gives one, and the attribute that marks them */
const COMPANIONED_COUNT = 1_000;
const COMPANION_KEY = 'companion';
/** The zoom the scene of the sketch seen up close adds to the view of the whole grid */
const ZOOM_IN = 4;

/**
 * Moves `target` as another program moving the features would: a sketch of this ID added again
 * every frame (`draw.sketches.add`), its move from the middle of the map to a point
 * {@link DRAG_STEP_PX} further east each frame, then taken away (never written). Watches the edge
 * pass of the extents meanwhile, and notes the moves
 */
async function moveBySketch(
  ctx: SceneContext,
  target: readonly string[] | { readonly layerIds: readonly string[] },
): Promise<void> {
  const { map, draw } = ctx;
  const canvas = map.getCanvas();
  const [cx, cy] = [canvas.clientWidth / 2, canvas.clientHeight / 2];
  const from = map.unproject([cx, cy]);
  const edge = watchEdgePass(ctx);
  let moves = 0;
  try {
    for (let step = 1; step <= OTHER_MOVES && !ctx.expired(); step++) {
      const to = map.unproject([cx + DRAG_STEP_PX * step, cy]);
      ctx.input(() =>
        draw.sketches.add({
          id: OTHER_SKETCH_ID,
          edit: {
            kind: 'transform',
            target,
            operation: {
              kind: 'translate',
              from: [from.lng, from.lat],
              to: [to.lng, to.lat],
            },
          },
        }),
      );
      moves++;
      await ctx.frame();
    }
  } finally {
    edge.stop();
    draw.sketches.remove(OTHER_SKETCH_ID);
  }
  ctx.note('moves', moves);
}

/**
 * {@link FEW_OF_MANY} of the IDs, spread evenly from the first to the last (all of them when there
 * are no more)
 */
function fewOfMany(ids: readonly string[]): string[] {
  if (ids.length <= FEW_OF_MANY) return [...ids];
  const step = (ids.length - 1) / (FEW_OF_MANY - 1);
  return Array.from({ length: FEW_OF_MANY }, (_, i) => ids[Math.round(i * step)]);
}

/**
 * The document of the page with an area of {@link COMPANIONED_VERTICES} vertices in front of its
 * features, a circle over the middle of the grid
 */
function withCompanioned(document: DrawDocument, n: number): DrawDocument {
  const grid = gridOf(n);
  const [x, y] = [(grid.west + grid.east) / 2, (grid.south + grid.north) / 2];
  const radius = (grid.north - grid.south) / 4;
  const ring = Array.from({ length: COMPANIONED_VERTICES + 1 }, (_, i): [number, number] => {
    const angle = (2 * Math.PI * (i % COMPANIONED_VERTICES)) / COMPANIONED_VERTICES;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  });
  const [layer, ...layers] = document.layers ?? [];
  if (!layer) throw new Error('the document has no layer');
  return {
    ...document,
    layers: [{ ...layer, items: [...(layer.items ?? []), COMPANIONED_ID] }, ...layers],
    features: [
      ...document.features,
      {
        ...document.features[0],
        id: COMPANIONED_ID,
        type: 'Polygon',
        layerId: LAYER_ID,
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: { [COMPANION_KEY]: true },
        style: {},
      },
    ],
  };
}

/** The document of the page with {@link COMPANIONED_COUNT} of its features marked, spread evenly */
function withCompanions(document: DrawDocument): DrawDocument {
  const step = Math.max(1, Math.floor(document.features.length / COMPANIONED_COUNT));
  return {
    ...document,
    features: document.features.map((feature, i) =>
      i % step === 0 && i / step < COMPANIONED_COUNT
        ? { ...feature, properties: { ...feature.properties, [COMPANION_KEY]: true } }
        : feature,
    ),
  };
}

/** Pans the map right and back, a step per frame */
async function panRightAndBack(ctx: SceneContext): Promise<void> {
  const { map } = ctx;
  for (let i = 0; i < PAN_FRAMES * 2; i++) {
    if (ctx.expired()) break;
    const dx = i < PAN_FRAMES ? PAN_STEP_PX : -PAN_STEP_PX;
    map.panBy([dx, 0], { animate: false });
    await ctx.frame();
  }
}

/**
 * The scenes of the layer selected whole (`selection.set('layer', ...)`), moved by the select mode,
 * and of the camera with and without a sketch
 */
function layerScenes(): { drags: Scene[]; camera: Scene[] } {
  const prepare = async (ctx: SceneContext): Promise<void> => {
    await ctx.openDocument();
    ctx.draw.selection.set('layer', [LAYER_ID]);
    await rest(ctx);
  };
  const middleOf = (ctx: SceneContext): [number, number] => {
    const canvas = ctx.map.getCanvas();
    return [canvas.clientWidth / 2, canvas.clientHeight / 2];
  };
  /**
   * Presses a handle of the box of the layer selected, moves the pointer to `to` in steps (one per
   * frame) and lets go, timed until the writes are done; notes the kind of the operation of the
   * drag before the release (it tells the handle was hit)
   */
  const dragHandle = async (
    ctx: SceneContext,
    from: readonly [number, number],
    to: (step: number) => readonly [number, number],
  ): Promise<void> => {
    const { map, draw } = ctx;
    ctx.markChanged();
    ctx.note('selected', draw.selection.get().ids.count());
    const edge = watchEdgePass(ctx);
    let last = from;
    try {
      ctx.input(() => mouse(map, 'mousedown', from[0], from[1], { pressed: true }));
      await ctx.frame();
      for (let step = 1; step <= DRAG_MOVES && !ctx.expired(); step++) {
        const [x, y] = to(step);
        last = [x, y];
        ctx.input(() => mouse(map, 'mousemove', x, y, { pressed: true }));
        await ctx.frame();
      }
    } finally {
      edge.stop();
    }
    const edit = draw.sketches.list().find((sketch) => sketch.edit.kind === 'transform')?.edit;
    ctx.note('operation', edit?.kind === 'transform' ? edit.operation.kind : 'none');
    const started = performance.now();
    await ctx.inputAsync(async () => {
      mouse(map, 'mouseup', last[0], last[1], { pressed: false });
      await draw.waitForWrites();
    });
    ctx.note('writtenMs', Math.round(performance.now() - started));
    await ctx.settle();
  };
  /** The box of the layer selected on the screen: west, north, east and south (CSS px) */
  const screenBox = (ctx: SceneContext): [number, number, number, number] => {
    const box = ctx.draw.selection.getBBox();
    if (!box) throw new Error('nothing is selected');
    const northWest = ctx.map.project([box[0], box[3]]);
    const southEast = ctx.map.project([box[2], box[1]]);
    return [northWest.x, northWest.y, southEast.x, southEast.y];
  };
  const drags = [
    scene({
      name: 'dragLayer',
      label: 'Drag the layer selected from the middle of the map, a move per frame',
      prepare,
      async run(ctx) {
        const [cx, cy] = middleOf(ctx);
        const to = (step: number): [number, number] => [cx + DRAG_STEP_PX * step, cy];
        ctx.markChanged();
        ctx.note('selected', ctx.draw.selection.get().ids.count());
        const edge = watchEdgePass(ctx);
        try {
          ctx.note('moves', await pressAndMove(ctx, [cx, cy], to, false));
        } finally {
          edge.stop();
        }
        await ctx.settle();
      },
    }),
    scene({
      name: 'pressLayer',
      label:
        'Press on the layer selected and start a drag (the longest input is the work of the ' +
        'press and the start), then go back and let go',
      prepare,
      async run(ctx) {
        const { map } = ctx;
        const [cx, cy] = middleOf(ctx);
        ctx.markChanged();
        ctx.input(() => mouse(map, 'mousedown', cx, cy, { pressed: true }));
        await ctx.frame();
        ctx.input(() => mouse(map, 'mousemove', cx + DRAG_STEP_PX, cy, { pressed: true }));
        await ctx.frame();
        ctx.input(() => mouse(map, 'mousemove', cx, cy, { pressed: true }));
        await ctx.frame();
        ctx.input(() => mouse(map, 'mouseup', cx, cy, { pressed: false }));
        await ctx.draw.waitForWrites();
        await ctx.settle();
      },
    }),
    scene({
      name: 'releaseKept',
      label:
        'Drag the layer selected and let go with it selected, timed until the writes are done ' +
        '(compare with translateLayer)',
      prepare,
      async run(ctx) {
        const { map } = ctx;
        const [cx, cy] = middleOf(ctx);
        ctx.markChanged();
        ctx.input(() => mouse(map, 'mousedown', cx, cy, { pressed: true }));
        await ctx.frame();
        let x = cx;
        for (let step = 1; step <= DRAG_MOVES && !ctx.expired(); step++) {
          x = cx + DRAG_STEP_PX * step;
          const at = x;
          ctx.input(() => mouse(map, 'mousemove', at, cy, { pressed: true }));
          await ctx.frame();
        }
        const started = performance.now();
        await ctx.inputAsync(async () => {
          mouse(map, 'mouseup', x, cy, { pressed: false });
          await ctx.draw.waitForWrites();
        });
        ctx.note('writtenMs', Math.round(performance.now() - started));
        ctx.note('selected', ctx.draw.selection.get().ids.count());
        await ctx.settle();
      },
    }),
    scene({
      name: 'rotateLayer',
      label:
        'Turn the layer selected by its rotate handle, a move per frame, and let go with it ' +
        'selected, timed until the writes are done',
      prepare,
      async run(ctx) {
        const [west, north, east, south] = screenBox(ctx);
        const middle = [(west + east) / 2, (north + south) / 2];
        // The handle: above the middle of the top of the box with its margin, by its distance
        const radius = middle[1] - (north - BOX_MARGIN - ROTATE_HANDLE_DISTANCE);
        const at = (step: number): [number, number] => {
          const angle = (step * TURN_STEP_DEG * Math.PI) / 180;
          return [middle[0] + radius * Math.sin(angle), middle[1] - radius * Math.cos(angle)];
        };
        await dragHandle(ctx, at(0), at);
      },
    }),
    scene({
      name: 'scaleLayer',
      label:
        'Scale the layer selected by its south-east handle, a move per frame, and let go with it ' +
        'selected, timed until the writes are done',
      prepare,
      async run(ctx) {
        const [, , east, south] = screenBox(ctx);
        // The handle: the south-east corner of the box with its margin
        const at = (step: number): [number, number] => [
          east + BOX_MARGIN + DRAG_STEP_PX * step,
          south + BOX_MARGIN + DRAG_STEP_PX * step,
        ];
        await dragHandle(ctx, at(0), at);
      },
    }),
    scene({
      name: 'dragUnoutlined',
      label:
        'Drag the layer selected from the middle of the map, a move per frame, over polygons ' +
        'without an outline, lines and points one after another',
      async prepare(ctx) {
        // The interleaved document, its polygons without an outline, is not the one the other
        // scenes open
        ctx.markChanged();
        const document = ctx.makeInterleavedDocument();
        await ctx.draw.document.load({
          ...document,
          features: document.features.map((feature) =>
            feature.type === 'Polygon'
              ? { ...feature, style: { ...feature.style, strokeWidth: 0 } }
              : feature,
          ),
        });
        ctx.draw.selection.set('layer', [LAYER_ID]);
        await rest(ctx);
      },
      async run(ctx) {
        const [cx, cy] = middleOf(ctx);
        const to = (step: number): [number, number] => [cx + DRAG_STEP_PX * step, cy];
        ctx.note('selected', ctx.draw.selection.get().ids.count());
        const edge = watchEdgePass(ctx);
        try {
          ctx.note('moves', await pressAndMove(ctx, [cx, cy], to, false));
        } finally {
          edge.stop();
        }
        await ctx.settle();
      },
    }),
    scene({
      name: 'sketchZoomedIn',
      label:
        `Select every feature, draw the whole grid, zoom in by ${ZOOM_IN} and move them by the ` +
        'sketch of another program, a move per frame (not written)',
      async prepare(ctx) {
        await ctx.openDocument();
        ctx.draw.selection.set('feature', { layerIds: [LAYER_ID] });
        // The whole grid drawn first, so that its chunks are made, then only a part of it seen
        await rest(ctx);
        ctx.map.setZoom(ctx.map.getZoom() + ZOOM_IN);
        await ctx.settle();
      },
      async run(ctx) {
        ctx.note('selected', ctx.draw.selection.get().ids.count());
        await moveBySketch(ctx, { layerIds: [LAYER_ID] });
        await ctx.settle();
      },
    }),
    scene({
      name: 'sketchFewOfMany',
      label:
        `Select ${FEW_OF_MANY.toLocaleString('en')} features spread over the layer and move ` +
        'them by the sketch of another program, a move per frame (not written)',
      async prepare(ctx) {
        await ctx.openDocument();
        const ids = fewOfMany(ctx.featureIds);
        ctx.draw.selection.set('feature', ids);
        await rest(ctx);
        return ids;
      },
      async run(ctx, ids) {
        ctx.note('selected', ctx.draw.selection.get().ids.count());
        await moveBySketch(ctx, ids);
        await ctx.settle();
      },
    }),
    scene({
      name: 'dragCompanioned',
      label:
        `Drag one area of ${COMPANIONED_VERTICES.toLocaleString('en')} vertices with a ` +
        'companion, a move per frame',
      async prepare(ctx) {
        const { companionProviders } = ctx.draw.extensions;
        // Not the document the other scenes open
        ctx.markChanged();
        // Left by a run whose preparation did not finish
        if (companionProviders.has(COMPANION_NAME)) companionProviders.remove(COMPANION_NAME);
        companionProviders.add({
          name: COMPANION_NAME,
          has: (feature) => feature.getProperty(COMPANION_KEY) === true,
          // Nothing of the companion itself is drawn: the time is that of the feature
          draw: () => {},
          hitTest: () => null,
        });
        await ctx.draw.document.load(withCompanioned(ctx.makeDocument(), ctx.n));
        ctx.draw.selection.set('feature', [COMPANIONED_ID]);
        await rest(ctx);
      },
      async run(ctx) {
        const [cx, cy] = middleOf(ctx);
        const to = (step: number): [number, number] => [cx + DRAG_STEP_PX * step, cy];
        ctx.note('selected', ctx.draw.selection.get().ids.count());
        try {
          ctx.note('moves', await pressAndMove(ctx, [cx, cy], to, false));
          await ctx.settle();
        } finally {
          ctx.draw.extensions.companionProviders.remove(COMPANION_NAME);
        }
      },
    }),
  ];
  const camera = [
    scene({
      name: 'zoom',
      label: 'Zoom the map in and back out, a step per frame, with no sketch',
      async prepare(ctx) {
        await ctx.openDocument();
        ctx.draw.selection.clear();
        await rest(ctx);
      },
      async run(ctx) {
        const { map } = ctx;
        for (let i = 0; i < ZOOM_FRAMES * 2; i++) {
          if (ctx.expired()) break;
          map.setZoom(map.getZoom() + (i < ZOOM_FRAMES ? ZOOM_STEP : -ZOOM_STEP));
          await ctx.frame();
        }
        await ctx.settle();
      },
    }),
    scene({
      name: 'panWithSketch',
      label:
        'Pan the map right and back, a step per frame, while a sketch moves every feature 100 m ' +
        'east (draw.sketches.add, not written)',
      async prepare(ctx) {
        await ctx.openDocument();
        ctx.draw.selection.clear();
        const grid = gridOf(ctx.n);
        const from: [number, number] = [(grid.west + grid.east) / 2, (grid.south + grid.north) / 2];
        const to: [number, number] = [
          from[0] + 100 / (111_320 * Math.cos((from[1] * Math.PI) / 180)),
          from[1],
        ];
        ctx.draw.sketches.add({
          id: PAN_SKETCH_ID,
          edit: {
            kind: 'transform',
            target: { layerIds: [LAYER_ID] },
            operation: { kind: 'translate', from, to },
          },
        });
        await rest(ctx);
      },
      async run(ctx) {
        try {
          await panRightAndBack(ctx);
        } finally {
          ctx.draw.sketches.remove(PAN_SKETCH_ID);
        }
        await ctx.settle();
      },
    }),
  ];
  return { drags, camera };
}

/** Notes what a bulk edit did: the features it changed, and whether it stopped */
function noteEditCounts(
  ctx: SceneContext,
  counts: { changedCount: number; stopped: boolean } | null,
): void {
  ctx.note('changed', counts?.changedCount ?? 0);
  // An edit stopped when the time of the scene ran out (the page made the instance read-only)
  if (counts?.stopped) ctx.note('stopped', 'yes');
}

/**
 * The deletions, the copies and the writes of the same patch of every feature of the layer, each
 * a bulk edit in parts, with nothing selected: each is timed until its promise settles
 */
function deletionScenes(): Scene[] {
  const prepare = async (ctx: SceneContext): Promise<void> => {
    await ctx.openDocument();
    ctx.draw.selection.clear();
    await rest(ctx);
  };
  const timed = (
    name: string,
    label: string,
    start: (ctx: SceneContext) => Promise<{ changedCount: number; stopped: boolean } | null>,
  ): Scene =>
    scene({
      name,
      label,
      prepare,
      async run(ctx) {
        ctx.markChanged();
        const counts = await ctx.inputAsync(() => start(ctx));
        noteEditCounts(ctx, counts);
        ctx.note('features', ctx.draw.features.count());
        await ctx.settle();
      },
    });
  return [
    timed(
      'deleteLayerFeatures',
      'Delete every feature of the layer (draw.features.deleteMany on { layerIds }, in parts)',
      (ctx) => ctx.draw.features.deleteMany({ layerIds: [LAYER_ID] }),
    ),
    timed(
      'deleteLayer',
      'Delete the layer with its features (draw.layers.delete, in parts)',
      (ctx) => ctx.draw.layers.delete(LAYER_ID),
    ),
    timed(
      'writeLayerFeatures',
      'Write an attribute of every feature of the layer (draw.features.updateAll on { layerIds }, in parts)',
      (ctx) =>
        ctx.draw.features.updateAll({ layerIds: [LAYER_ID] }, { properties: { edited: true } }),
    ),
    timed(
      'duplicateLayerFeatures',
      'Copy every feature of the layer (draw.features.duplicate on { layerIds }, in parts)',
      (ctx) => ctx.draw.features.duplicate({ layerIds: [LAYER_ID] }),
    ),
  ];
}

/** How many times a scene of the style of the layer changes it */
const RESTYLES = 12;

/**
 * A scene that changes the style of the layer {@link RESTYLES} times, each drawn to its end before
 * the next: the time from the write until the GPU has drawn the last frame it asks for, without
 * the waits for the frames of the display
 */
function restyleScene(
  name: string,
  label: string,
  patchOf: (color: string, step: number) => LayerPatch,
  before: LayerPatch,
): Scene {
  return scene({
    name,
    label,
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      ctx.draw.layers.update(LAYER_ID, before);
      await rest(ctx);
    },
    async run(ctx) {
      ctx.markChanged();
      const times: number[] = [];
      for (let step = 0; step < RESTYLES && !ctx.expired(); step++) {
        const patch = patchOf(step % 2 === 0 ? '#c2185b' : '#00796b', step);
        const started = performance.now();
        ctx.input(() => {
          ctx.draw.layers.update(LAYER_ID, patch);
          // Drawn at once, frame after frame (the page reads a pixel back after each of them)
          do ctx.map.redraw();
          while (ctx.draw.hasPendingWork() && !ctx.expired());
        });
        times.push(performance.now() - started);
        await ctx.frame();
      }
      times.sort((a, b) => a - b);
      ctx.note('changes', times.length);
      ctx.note('fastestMs', Number((times[0] ?? 0).toFixed(1)));
      ctx.note('medianMs', Number((times[Math.floor(times.length / 2)] ?? 0).toFixed(1)));
      ctx.note('slowestMs', Number((times[times.length - 1] ?? 0).toFixed(1)));
      await ctx.settle();
    },
  });
}

/** The scenes, in the order of the page */
const LAYER_SCENES = layerScenes();

export const SCENES: readonly Scene[] = [
  scene({
    name: 'open',
    label: 'Open the document (draw.document.load of a document of the library)',
    async prepare(ctx) {
      await ctx.openEmpty();
      await rest(ctx);
      return ctx.makeDocument();
    },
    async run(ctx, document) {
      const result = await ctx.inputAsync(() => ctx.draw.document.load(document));
      // A load stopped at the end of the time leaves a part of the document: not open as made
      if (result && !result.stopped) ctx.markOpened();
      ctx.note('features', result?.featureIds.count() ?? 0);
      await ctx.settle();
    },
  }),
  scene({
    name: 'pan',
    label: 'Pan the map right and back, a step per frame',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      await panRightAndBack(ctx);
      await ctx.settle();
    },
  }),
  ...LAYER_SCENES.camera,
  scene({
    name: 'panCompanioned',
    label: `The same, with a companion on ${COMPANIONED_COUNT.toLocaleString('en')} of the features`,
    async prepare(ctx) {
      const { companionProviders } = ctx.draw.extensions;
      // Not the document the other scenes open
      ctx.markChanged();
      // Left by a run whose preparation did not finish
      if (companionProviders.has(COMPANION_NAME)) companionProviders.remove(COMPANION_NAME);
      companionProviders.add({
        name: COMPANION_NAME,
        has: (feature) => feature.getProperty(COMPANION_KEY) === true,
        // Nothing of the companions themselves is drawn: the time is that of the features
        draw: () => {},
        hitTest: () => null,
      });
      await ctx.draw.document.load(withCompanions(ctx.makeDocument()));
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      try {
        await panRightAndBack(ctx);
        await ctx.settle();
      } finally {
        ctx.draw.extensions.companionProviders.remove(COMPANION_NAME);
      }
    },
  }),
  scene({
    name: 'panInterleaved',
    label:
      'Pan the map right and back, a step per frame, over a layer of polygons, lines and ' +
      'points one after another',
    async prepare(ctx) {
      // The interleaved document is not the one the other scenes open
      ctx.markChanged();
      await ctx.draw.document.load(ctx.makeInterleavedDocument());
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      const { map } = ctx;
      for (let i = 0; i < PAN_FRAMES * 2; i++) {
        if (ctx.expired()) break;
        const dx = i < PAN_FRAMES ? PAN_STEP_PX : -PAN_STEP_PX;
        map.panBy([dx, 0], { animate: false });
        await ctx.frame();
      }
      await ctx.settle();
    },
  }),
  scene({
    name: 'panTerrain',
    label:
      'Pan the map right and back, a step per frame, over the terrain (terrain=1) with the camera ' +
      'pitched, the drape painting the polygons and the lines',
    async prepare(ctx) {
      if (!ctx.terrain) throw new Error('the page has no terrain: open it with terrain=1');
      await ctx.openDocument();
      ctx.draw.selection.clear();
      const grid = gridOf(ctx.n);
      ctx.map.jumpTo({
        center: [(grid.west + grid.east) / 2, (grid.south + grid.north) / 2],
        ...TERRAIN_CAMERA,
      });
      await ctx.settle();
      noteDrape(ctx, 'drapeBefore');
    },
    async run(ctx) {
      const { map } = ctx;
      for (let i = 0; i < PAN_FRAMES * 2; i++) {
        if (ctx.expired()) break;
        const dx = i < PAN_FRAMES ? PAN_STEP_PX : -PAN_STEP_PX;
        map.panBy([dx, 0], { animate: false });
        await ctx.frame();
      }
      noteDrape(ctx, 'drapeAfter');
      await ctx.settle();
    },
  }),
  scene({
    name: 'panAntimeridian',
    label:
      'Pan the map left, right and back about the antimeridian, a step per frame, over a layer ' +
      'of polygons, lines and points one after another on both sides of it',
    async prepare(ctx) {
      // The document across the antimeridian is not the one the other scenes open
      ctx.markChanged();
      await ctx.draw.document.load(ctx.makeAntimeridianDocument());
      ctx.draw.selection.clear();
      const grid = gridOf(ctx.n);
      ctx.map.jumpTo({
        center: [180, (grid.south + grid.north) / 2],
        zoom: ANTIMERIDIAN_ZOOM,
        pitch: 0,
        bearing: 0,
      });
      await ctx.settle();
    },
    async run(ctx) {
      const { map } = ctx;
      for (let i = 0; i < PAN_FRAMES * 2; i++) {
        if (ctx.expired()) break;
        const right = i >= PAN_FRAMES / 2 && i < (PAN_FRAMES * 3) / 2;
        map.panBy([right ? PAN_STEP_PX : -PAN_STEP_PX, 0], { animate: false });
        await ctx.frame();
      }
      await ctx.settle();
    },
  }),
  scene({
    name: 'selectAll',
    label: 'Select every feature of the layers (draw.selection.set with { layerIds })',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      const { draw } = ctx;
      const layerIds = draw.layers.getOrder();
      ctx.input(() => draw.selection.set('feature', { layerIds }));
      ctx.note('selected', draw.selection.get().ids.count());
      await ctx.settle();
    },
  }),
  scene({
    name: 'selectOne',
    label: 'Select one feature (draw.selection.set with one ID)',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
      return ctx.featureIds[Math.floor(ctx.featureIds.length / 2)];
    },
    async run(ctx, id) {
      const { draw } = ctx;
      ctx.input(() => draw.selection.set('feature', [id]));
      ctx.note('selected', draw.selection.get().ids.count());
      await ctx.settle();
    },
  }),
  scene({
    name: 'hideOne',
    label: 'Hide one feature in this client only (draw.hidden.add)',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.hidden.clear();
      await rest(ctx);
      return ctx.featureIds[Math.floor(ctx.featureIds.length / 2)];
    },
    async run(ctx, id) {
      const { draw } = ctx;
      ctx.input(() => draw.hidden.add(id));
      ctx.note('hidden', draw.hidden.count());
      await ctx.settle();
    },
  }),
  scene({
    name: 'clickOne',
    label: 'Select one feature with a click inside it (the hit of a point of the screen)',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
      // A polygon in the middle of the grid, clicked inside its ring
      const id = ctx.featureIds[Math.floor(ctx.featureIds.length / 4)];
      const geometry = ctx.draw.features.get(id)?.geometry;
      if (geometry?.type !== 'Polygon') throw new Error(`the feature ${id} is not a polygon`);
      const ring = geometry.coordinates[0].slice(0, -1);
      const center: [number, number] = [
        ring.reduce((sum, [x]) => sum + x, 0) / ring.length,
        ring.reduce((sum, [, y]) => sum + y, 0) / ring.length,
      ];
      const at = ctx.map.project(center);
      return [at.x, at.y] as const;
    },
    async run(ctx, [x, y]) {
      const { map } = ctx;
      ctx.input(() => {
        mouse(map, 'mousemove', x, y, { pressed: false });
        mouse(map, 'mousedown', x, y, { pressed: true });
        mouse(map, 'mouseup', x, y, { pressed: false });
        mouse(map, 'click', x, y, { pressed: false });
      });
      ctx.note('selected', ctx.draw.selection.get().ids.count());
      await ctx.settle();
    },
  }),
  scene({
    name: 'boxSelect',
    label: 'Draw a box over the whole view with Shift, a move per frame',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      const canvas = ctx.map.getCanvas();
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const from: [number, number] = [BOX_MARGIN_PX, BOX_MARGIN_PX];
      const to = (step: number): [number, number] => [
        BOX_MARGIN_PX + ((width - 2 * BOX_MARGIN_PX) * step) / DRAG_MOVES,
        BOX_MARGIN_PX + ((height - 2 * BOX_MARGIN_PX) * step) / DRAG_MOVES,
      ];
      ctx.note('moves', await pressAndMove(ctx, from, to, true));
      ctx.note('selected', ctx.draw.selection.get().ids.count());
      await ctx.settle();
    },
  }),
  scene({
    name: 'updateOne',
    label: 'Write an attribute of one feature, and its change (document.changed)',
    async prepare(ctx) {
      await ctx.openDocument();
      await rest(ctx);
      return ctx.featureIds[Math.floor(ctx.featureIds.length / 2)];
    },
    async run(ctx, id) {
      const { draw } = ctx;
      let updated = 0;
      const stop = draw.on('document.changed', (change) => {
        updated = change.features.updated.count();
      });
      ctx.markChanged();
      ctx.input(() => draw.features.update(id, { properties: { edited: true } }));
      stop();
      ctx.note('updated', updated);
      await ctx.settle();
    },
  }),
  restyleScene(
    'setStyleRule',
    'Change the color of the style rule of the layer (draw.layers.update)',
    (color) => ({ styleRule: { kind: 'single', color } }),
    { styleRule: { kind: 'single', color: '#0f62fe' } },
  ),
  restyleScene(
    'setBaseStyle',
    'Change the base style of the layer (draw.layers.update)',
    (color) => ({
      baseStyle: {
        point: { pointColor: color },
        stroke: { strokeColor: color },
        fill: { fillColor: color, strokeColor: '#ffffff' },
      },
    }),
    { styleRule: undefined, baseStyle: { fill: { strokeColor: '#ffffff' } } },
  ),
  scene({
    name: 'addHigh',
    label: 'Add one line with heights to the document',
    async prepare(ctx) {
      await ctx.openDocument();
      await rest(ctx);
      const [x, y] = GRID_CENTER;
      const coordinates = [
        [x, y],
        [x + 0.001, y + 0.001],
      ];
      return withHeights({ type: 'LineString', coordinates }, 10);
    },
    async run(ctx, line) {
      ctx.markChanged();
      const made = ctx.input(() =>
        ctx.draw.features.create({ ...line, type: 'LineString', layerId: LAYER_ID }),
      );
      ctx.note('created', made === null ? 0 : 1);
      await ctx.settle();
    },
  }),
  scene({
    name: 'updateAll',
    label: 'Write an attribute of every feature in one change (draw.features.updateMany)',
    async prepare(ctx) {
      await ctx.openDocument();
      await rest(ctx);
      return ctx.featureIds.map((id) => ({ id, patch: { properties: { edited: true } } }));
    },
    async run(ctx, patches) {
      const { draw } = ctx;
      let updated = 0;
      const stop = draw.on('document.changed', (change) => {
        updated = change.features.updated.count();
      });
      ctx.markChanged();
      ctx.input(() => draw.features.updateMany(patches));
      stop();
      ctx.note('updated', updated);
      await ctx.settle();
    },
  }),
  scene({
    name: 'drag',
    label: 'Drag every feature selected from the middle of the map, a move per frame',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.set('feature', ctx.featureIds);
      await rest(ctx);
    },
    async run(ctx) {
      const canvas = ctx.map.getCanvas();
      const cx = canvas.clientWidth / 2;
      const cy = canvas.clientHeight / 2;
      const to = (step: number): [number, number] => [cx + DRAG_STEP_PX * step, cy];
      ctx.markChanged();
      ctx.note('selected', ctx.draw.selection.get().ids.count());
      ctx.note('moves', await pressAndMove(ctx, [cx, cy], to, false));
      await ctx.settle();
    },
  }),
  ...LAYER_SCENES.drags,
  ...transformScenes(),
  scene({
    name: 'delete',
    label: 'Delete every feature selected (draw.selection.delete)',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.set('feature', ctx.featureIds);
      await rest(ctx);
    },
    async run(ctx) {
      const { draw } = ctx;
      ctx.markChanged();
      const counts = await ctx.inputAsync(() => draw.selection.delete());
      noteEditCounts(ctx, counts);
      ctx.note('features', draw.features.count());
      await ctx.settle();
    },
  }),
  ...deletionScenes(),
  scene({
    name: 'import',
    label: 'Import a GeoJSON file into the layer (draw.document.load of a File)',
    async prepare(ctx) {
      await ctx.openEmpty();
      await rest(ctx);
      return new File([ctx.makeGeoJsonText()], 'features.geojson', {
        type: 'application/geo+json',
      });
    },
    async run(ctx, file) {
      ctx.markChanged();
      ctx.note('bytes', file.size);
      const result = await ctx.inputAsync(() =>
        ctx.draw.document.load(file, { layerId: LAYER_ID }),
      );
      ctx.note('features', result?.featureIds.count() ?? 0);
      await ctx.settle();
    },
  }),
  scene({
    name: 'export',
    label: 'Write the document out as the text of a file (draw.document.toJSON)',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      const { draw } = ctx;
      const document = ctx.input(() => draw.document.toJSON());
      const text = ctx.input(() => JSON.stringify(document));
      ctx.note('features', document.features.length);
      ctx.note('bytes', text.length);
      await ctx.settle();
    },
  }),
  ...stringifyScenes(),
  scene({
    name: 'iterate',
    label: 'Read every feature one at a time (draw.features.iterate)',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      const { draw } = ctx;
      const read = ctx.input(() => {
        let count = 0;
        for (const feature of draw.features.iterate()) if (feature.id !== '') count += 1;
        return count;
      });
      ctx.note('features', read);
      await ctx.settle();
    },
  }),
  scene({
    name: 'getProperty',
    label:
      'Read one attribute of every feature without the features made (draw.features.getProperty)',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      const { draw, featureIds } = ctx;
      const named = ctx.input(() => {
        let count = 0;
        for (const id of featureIds)
          if (draw.features.getProperty(id, 'name') !== undefined) count += 1;
        return count;
      });
      ctx.note('features', featureIds.length);
      ctx.note('named', named);
      await ctx.settle();
    },
  }),
  scene({
    name: 'storeParts',
    label: `Write the rows into a Store without a map, ${STORE_PART_ROWS.toLocaleString('en')} at a time as the parts of one operation, a frame between them`,
    async prepare(ctx): Promise<{ store: Store; parts: NewRows[]; changes: number[] }> {
      await rest(ctx);
      const store = createStore();
      store.createLayer({
        id: LAYER_ID,
        name: 'Rows',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
      });
      const parts: NewRows[] = [];
      for (let from = 0; from < ctx.n; from += STORE_PART_ROWS) {
        parts.push(gridRows(ctx.n, from, Math.min(STORE_PART_ROWS, ctx.n - from)));
      }
      // The rows each change tells as created
      const changes: number[] = [];
      store.subscribe((change) => {
        changes.push(change.rows?.layers.get(LAYER_ID)?.created.length ?? 0);
      });
      return { store, parts, changes };
    },
    async run(ctx, { store, parts, changes }) {
      const operationId = store.createOperationId();
      let ended = false;
      try {
        for (let i = 0; i < parts.length; i++) {
          if (ctx.expired()) break;
          const hasMoreParts = i < parts.length - 1;
          ended = !hasMoreParts;
          const t0 = performance.now();
          ctx.input(() =>
            store.transact(() => store.createRows(parts[i]), 'remote', {
              operationId,
              hasMoreParts,
            }),
          );
          ctx.part(performance.now() - t0);
          if (hasMoreParts) await ctx.frame();
        }
      } finally {
        // A write stopped before its last part ends the operation with nothing written
        if (!ended) store.transact(() => {}, 'remote', { operationId, stopped: true });
      }
      ctx.note('rows', store.tables.get(LAYER_ID)?.rowCount ?? 0);
      ctx.note('parts', parts.length);
      ctx.note('changes', changes.length);
      ctx.note('mostRowsInAChange', Math.max(0, ...changes));
      await ctx.settle();
    },
  }),
  scene({
    name: 'storeRead',
    label: 'Read every field and the geometries of the rows of a Store without a map, in one read',
    async prepare(ctx): Promise<{ store: Store }> {
      await rest(ctx);
      return { store: storeOfGrid(ctx.n).store };
    },
    async run(ctx, { store }) {
      const view = store.tables.get(LAYER_ID);
      const rows = ctx.input(() => view?.listRowRefs(0, view.rowCount) ?? new Int32Array(0));
      const values = ctx.input(() =>
        store.tables.readValues(rows, [
          'type',
          'parent',
          'orderKey',
          'visible',
          'locked',
          'style',
          'geometry',
        ]),
      );
      ctx.note('rows', values.rows.length);
      ctx.note('positions', (values.geometry?.coordinates.length ?? 0) / 2);
      await ctx.settle();
    },
  }),
  scene({
    name: 'storeMoveBefore',
    label: `Move the rows of a Store without a map for a listener that asks for the values before, ${STORE_PART_ROWS.toLocaleString('en')} at a time as the parts of one operation, a frame between them`,
    async prepare(
      ctx,
    ): Promise<{ store: Store; rows: Int32Array; parts: GeometryColumn[]; before: number[] }> {
      await rest(ctx);
      const { store, rows } = storeOfGrid(ctx.n);
      const parts: GeometryColumn[] = [];
      for (let from = 0; from < rows.length; from += STORE_PART_ROWS) {
        parts.push(movedPoints(ctx.n, from, Math.min(STORE_PART_ROWS, rows.length - from)));
      }
      // The rows whose values before each change carries
      const before: number[] = [];
      store.subscribe(
        (change) => {
          before.push(change.previousValues?.get(LAYER_ID)?.rows.length ?? 0);
        },
        { previousValues: true },
      );
      return { store, rows, parts, before };
    },
    async run(ctx, { store, rows, parts, before }) {
      const operationId = store.createOperationId();
      let ended = false;
      try {
        for (let i = 0; i < parts.length; i++) {
          if (ctx.expired()) break;
          const hasMoreParts = i < parts.length - 1;
          ended = !hasMoreParts;
          const from = i * STORE_PART_ROWS;
          const t0 = performance.now();
          ctx.input(() =>
            store.transact(
              () =>
                store.writeRows({
                  rows: rows.subarray(from, from + parts[i].types.length),
                  fields: new Map(),
                  geometry: parts[i],
                }),
              'remote',
              { operationId, hasMoreParts },
            ),
          );
          ctx.part(performance.now() - t0);
          if (hasMoreParts) await ctx.frame();
        }
      } finally {
        // A move stopped before its last part ends the operation with nothing written
        if (!ended) store.transact(() => {}, 'remote', { operationId, stopped: true });
      }
      ctx.note('rows', rows.length);
      ctx.note('parts', parts.length);
      ctx.note(
        'rowsWithValuesBefore',
        before.reduce((sum, count) => sum + count, 0),
      );
      await ctx.settle();
    },
  }),
  scene({
    name: 'storePages',
    label: `Open the rows of a Store without a map from pages built in a Worker, ${STORE_PAGES_PER_PART} pages at a time as the parts of one operation, a frame between them`,
    async prepare(ctx): Promise<{
      store: Store;
      pages: RowPage[];
      buildMs: number;
      changes: number[];
      pageWorker: PageWorker;
    }> {
      await rest(ctx);
      const pageWorker = startPageWorker();
      const store = createStore({ worker: pageWorker.worker });
      store.createLayer({
        id: LAYER_ID,
        name: 'Rows',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
      });
      // The pages are built in the Worker and posted without a copy (not measured)
      const { pages, buildMs } = await pageWorker.ask({ kind: 'grid', n: ctx.n });
      // The rows each change tells as created
      const changes: number[] = [];
      store.subscribe((change) => {
        changes.push(change.rows?.layers.get(LAYER_ID)?.created.length ?? 0);
      });
      return { store, pages, buildMs, changes, pageWorker };
    },
    async run(ctx, { store, pages, buildMs, changes, pageWorker }) {
      const operationId = store.createOperationId();
      let ended = false;
      try {
        for (let from = 0; from < pages.length; from += STORE_PAGES_PER_PART) {
          if (ctx.expired()) break;
          const hasMoreParts = from + STORE_PAGES_PER_PART < pages.length;
          ended = !hasMoreParts;
          const part = pages.slice(from, from + STORE_PAGES_PER_PART);
          const t0 = performance.now();
          ctx.input(() =>
            store.transact(() => store.createRowsFromPages(LAYER_ID, part), 'remote', {
              operationId,
              hasMoreParts,
            }),
          );
          ctx.part(performance.now() - t0);
          if (hasMoreParts) await ctx.frame();
        }
      } finally {
        // An opening stopped before its last part ends the operation with nothing written
        if (!ended) store.transact(() => {}, 'remote', { operationId, stopped: true });
        pageWorker.terminate();
      }
      ctx.note('rows', store.tables.get(LAYER_ID)?.rowCount ?? 0);
      ctx.note('pages', pages.length);
      ctx.note('changes', changes.length);
      ctx.note('mostRowsInAChange', Math.max(0, ...changes));
      ctx.note('buildMsInTheWorker', Math.round(buildMs));
      await ctx.settle();
    },
  }),
  scene({
    name: 'storeStyleKey',
    label: `Write one key of the style of the rows of a Store without a map (style:fillColor), ${STORE_PART_ROWS.toLocaleString('en')} at a time as the parts of one operation, a frame between them`,
    async prepare(ctx): Promise<{ store: Store; rows: Int32Array }> {
      await rest(ctx);
      return storeOfGrid(ctx.n);
    },
    async run(ctx, { store, rows }) {
      const operationId = store.createOperationId();
      let ended = false;
      let parts = 0;
      try {
        for (let from = 0; from < rows.length; from += STORE_PART_ROWS) {
          if (ctx.expired()) break;
          const hasMoreParts = from + STORE_PART_ROWS < rows.length;
          ended = !hasMoreParts;
          const part = rows.subarray(from, from + STORE_PART_ROWS);
          const colors = new Array<unknown>(part.length).fill('#e0457b');
          const t0 = performance.now();
          ctx.input(() =>
            store.transact(
              () => store.writeRows({ rows: part, fields: new Map([['style:fillColor', colors]]) }),
              'remote',
              { operationId, hasMoreParts },
            ),
          );
          ctx.part(performance.now() - t0);
          parts += 1;
          if (hasMoreParts) await ctx.frame();
        }
      } finally {
        // A write stopped before its last part ends the operation with nothing written
        if (!ended) store.transact(() => {}, 'remote', { operationId, stopped: true });
      }
      ctx.note('rows', rows.length);
      ctx.note('parts', parts);
      await ctx.settle();
    },
  }),
  scene({
    name: 'storePropertyKeys',
    label: 'List the keys of the attributes of every row of a Store without a map, in one read',
    async prepare(ctx): Promise<{ store: Store }> {
      await rest(ctx);
      const { store, rows } = storeOfGrid(ctx.n);
      const names = Array.from({ length: rows.length }, (_, i) => `n${i}`);
      store.writeRows({ rows, fields: new Map([['properties:name', names]]) });
      return { store };
    },
    async run(ctx, { store }) {
      const keys = ctx.input(() => store.listPropertyKeys());
      ctx.note('keys', keys.length);
      await ctx.settle();
    },
  }),
  scene({
    name: 'gpuMemory',
    label:
      'Read what the drawing holds on the GPU with the document open, per part: the rows, and ' +
      'what is held outside them under the limit',
    async prepare(ctx) {
      await ctx.openDocument();
      ctx.draw.selection.clear();
      await rest(ctx);
    },
    async run(ctx) {
      const held = ctx.input(() => gpuMemoryOf(ctx.map, ctx.customLayerIds));
      if (!held) throw new Error('the drawing of the page has no ledger of its GPU memory');
      ctx.note('bytes', held.bytes);
      ctx.note('rowBytes', held.rowBytes);
      ctx.note('outsideRowBytes', held.outsideRowBytes);
      ctx.note('objects', held.objects);
      for (const [part, bytes] of Object.entries(held.byPart)) ctx.note(`part:${part}`, bytes);
      await ctx.settle();
    },
  }),
];
