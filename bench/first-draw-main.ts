// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The benchmark of the first drawing of many features: the longest the page stands still from the
 * features being there until all of them are drawn
 *
 * The map has a background layer only and a fixed size of 1280 x 800. One scene is run at a time,
 * from a button or from `window.runFirstDraw(name)`, and stops after 20 seconds. The features are
 * points, lines and polygons in turn, one per cell of a square grid, all of them in view. Every
 * scene draws with a provider of companions (no feature has one) and a type `Point` with
 * `appliesTo`, as both may be asked about every row.
 *
 *   - `filled`: `createDraw` on a Store that holds the features
 *   - `late`: the features are created (`createMany`) in an instance drawn empty. The time of the
 *     call is given apart (`writeMs`)
 *
 * Address parameters:
 *   - `n`: the number of features (default 10000)
 *   - `vertices`: the vertices of a polygon (default 4)
 */

import { createDraw, type Draw } from '@sakuzu/maplibre-gl-draw';
import { createStore } from '@sakuzu/maplibre-gl-draw/store';
import * as maplibregl from 'maplibre-gl';
import { nextFrame, startRecording } from './edit-measure';

// Worker URL setup for v6 (side effect). Required before the Map is created.
import './maplibre-setup';

/** The longest a scene may take (ms) */
const SCENE_LIMIT_MS = 20_000;
/** The frames drawn after the work is done, so that the last of it is in the intervals */
const FRAMES_AFTER = 5;

type SceneName = 'filled' | 'late';

/** The result of one run of a scene */
interface FirstDrawResult {
  readonly scene: SceneName;
  readonly features: number;
  /** The time of the call that starts the scene (`createDraw`, `createMany`) */
  readonly writeMs: number;
  /** The time from the end of that call until every feature was drawn */
  readonly drawnMs: number;
  readonly frames: number;
  /** The longest intervals of the frames, the call that starts the scene included */
  readonly longestMs: readonly number[];
  /** The longest intervals of the frames after that call */
  readonly longestAfterMs: readonly number[];
  readonly expired: boolean;
}

declare global {
  interface Window {
    firstDrawReady: Promise<void>;
    runFirstDraw: (name: SceneName) => Promise<FirstDrawResult>;
  }
}

const params = new URLSearchParams(location.search);
const count = Number(params.get('n') ?? 10_000);
const vertices = Math.max(4, Number(params.get('vertices') ?? 4));

const statusEl = document.getElementById('status') as HTMLElement;
const resultsEl = document.getElementById('results') as HTMLElement;

const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    sources: {},
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef0f4' } }],
  },
  center: [0, 0],
  zoom: 7,
  attributionControl: false,
  fadeDuration: 0,
});

type Inputs = Parameters<Draw['features']['createMany']>[0];

/** The features, over 2 degrees about the middle of the map */
function makeFeatures(layerId: string): Inputs {
  const side = Math.ceil(Math.sqrt(count));
  const step = 2 / side;
  return Array.from({ length: count }, (_, i) => {
    const x = -1 + (i % side) * step;
    const y = -1 + Math.floor(i / side) * step;
    const r = step / 4;
    const common = { layerId, properties: { name: `n${i}` } };
    if (i % 3 === 0) {
      return { ...common, type: 'Point', geometry: { type: 'Point', coordinates: [x, y] } };
    }
    if (i % 3 === 1) {
      const coordinates = [
        [x, y],
        [x + r, y + r],
      ];
      return { ...common, type: 'LineString', geometry: { type: 'LineString', coordinates } };
    }
    const ring = Array.from({ length: vertices }, (_, k) => {
      const angle = (2 * Math.PI * (k % (vertices - 1))) / (vertices - 1);
      return [x + r * Math.cos(angle), y + r * Math.sin(angle)];
    });
    return { ...common, type: 'Polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
  }) as Inputs;
}

/** What may be asked about every row: a provider of companions, a type that may refuse a feature */
function addExtensions(draw: Draw): void {
  draw.extensions.companionProviders.add({
    name: 'bench-companion',
    has: (feature) => feature.getProperty('companion') === true,
    draw: () => {},
    hitTest: () => null,
  });
  draw.extensions.featureTypes.override({
    type: 'Point',
    geometry: 'Point',
    appliesTo: (feature) => feature.getProperty('companion') === true,
    renderer: { onAdd: () => {}, onRemove: () => {}, draw: () => {} },
  });
}

/** Draws until no work is left (false when the time of the scene is over first) */
async function settle(draw: Draw, deadline: number): Promise<boolean> {
  await nextFrame();
  while (draw.hasPendingWork()) {
    if (performance.now() > deadline) return false;
    await nextFrame();
  }
  return true;
}

let busy = false;

async function run(scene: SceneName): Promise<FirstDrawResult> {
  if (busy) throw new Error('a scene is running');
  busy = true;
  const deadline = performance.now() + SCENE_LIMIT_MS;
  const store = createStore();
  let draw = createDraw(map, { store });
  try {
    const layerId = draw.layers.list()[0]?.id ?? draw.layers.create({ name: 'bench' })?.id;
    if (!layerId) throw new Error('no layer');
    let inputs: Inputs | null = makeFeatures(layerId);
    if (scene === 'filled') {
      draw.features.createMany(inputs);
      inputs = null;
      await settle(draw, deadline);
      draw.destroy();
    } else {
      addExtensions(draw);
      await settle(draw, deadline);
    }
    for (let i = 0; i < FRAMES_AFTER; i++) await nextFrame();

    const recording = startRecording(map);
    await nextFrame();
    await nextFrame();
    const started = performance.now();
    if (inputs) draw.features.createMany(inputs);
    else {
      draw = createDraw(map, { store });
      addExtensions(draw);
    }
    const written = performance.now();
    // The interval the call is in ends with the next frame: those after it start there
    await nextFrame();
    const after = startRecordingIntervals();
    const done = await settle(draw, deadline);
    const drawn = performance.now();
    for (let i = 0; i < FRAMES_AFTER; i++) await nextFrame();
    const intervals = after.stop();
    const all = recording.stop().intervals;
    return {
      scene,
      features: count,
      writeMs: round(written - started),
      drawnMs: round(drawn - written),
      frames: intervals.length,
      longestMs: longest(all),
      longestAfterMs: longest(intervals),
      expired: !done,
    };
  } finally {
    draw.destroy();
    busy = false;
  }
}

/** The intervals of the animation frames from now, until it is stopped */
function startRecordingIntervals(): { stop(): number[] } {
  const intervals: number[] = [];
  let last = performance.now();
  let alive = true;
  const tick = (now: number): void => {
    if (!alive) return;
    intervals.push(now - last);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return {
    stop() {
      alive = false;
      return intervals;
    },
  };
}

const round = (ms: number): number => Math.round(ms * 10) / 10;
const longest = (all: readonly number[]): number[] =>
  [...all]
    .sort((a, b) => b - a)
    .slice(0, 3)
    .map(round);

window.runFirstDraw = run;
window.firstDrawReady = new Promise((resolve) => {
  map.once('load', () => {
    statusEl.textContent = `Ready: ${count.toLocaleString('en')} features`;
    for (const name of ['filled', 'late'] as const) {
      const button = document.getElementById(name) as HTMLButtonElement;
      button.disabled = false;
      button.addEventListener('click', async () => {
        const result = await run(name);
        resultsEl.textContent += `${JSON.stringify(result)}\n`;
      });
    }
    resolve();
  });
});
