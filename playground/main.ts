// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The playground: the page a visitor meets the library on. A map with a small drawing on it and
// the standard UI over it, to press, move, restyle and draw on. It holds only what a visitor
// understands without reading anything; one feature at a time is the work of the examples, and
// what only a test needs is in the tests.
//
// `?plain` opens it with no drawing, and `?showcase=<scene>` opens another scene of those the
// README images are taken from (showcase/).

import { createDraw } from '@sakuzu/maplibre-gl-draw';
import { createDrawUI } from '@sakuzu/maplibre-gl-draw-ui';
import '@sakuzu/maplibre-gl-draw-ui/style.css';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './maplibre-setup.ts';
import { BASEMAPS, basemapStyle, initialBasemapId } from '../examples/basemap.ts';
import { addHint } from './hint.ts';
import { fitScene, getShowcaseScene, isForVisitor, runShowcase } from './showcase/showcase.ts';
import './showcase/showcase.css';
import './style.css';

const scene = getShowcaseScene();
const ja = new URLSearchParams(location.search).get('locale') === 'ja';

const map = new maplibregl.Map({
  container: 'map',
  style: basemapStyle(scene?.basemap),
  center: scene?.camera.center ?? [139.767, 35.681],
  zoom: scene?.camera.zoom ?? 14,
  pitch: scene?.camera.pitch ?? 0,
  bearing: scene?.camera.bearing ?? 0,
  ...(scene?.maxPitch !== undefined && { maxPitch: scene.maxPitch }),
});

// 1. The draw instance, with snapping on; a scene brings its own layers
const draw = createDraw(map, {
  initDefaultLayer: scene === null,
  snapping: { enabled: true, disableKey: 'alt' },
});

// 2. The standard UI: the tools, the layers and the features selected. None over a scene that
// shows the map alone. The layer panel starts open where the inspector leaves the
// map half the width beside it, which the frame of the page of the playground does not
const layersOpen = map.getContainer().clientWidth >= 1280;
const ui = scene?.mapOnly
  ? null
  : createDrawUI(draw, {
      locale: ja ? 'ja' : 'en',
      legend: false,
      layersOpen,
      basemaps: BASEMAPS,
      basemap: initialBasemapId(),
    });

// 3. The image tool asks the page for a file; the page places it where the user clicked
draw.on('image.requested', ({ lngLat, zoom, layerId }) => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void draw.document.load(file, { coordinate: lngLat, zoom, layerId });
  });
  input.click();
});

// 4. A file dropped on the map is loaded there: an image centered where it fell, a GeoJSON or
// a document of the library at its own positions
const container = map.getContainer();
container.addEventListener('dragover', (e) => e.preventDefault());
container.addEventListener('drop', async (e) => {
  e.preventDefault();
  const rect = container.getBoundingClientRect();
  const { lng, lat } = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
  for (const file of e.dataTransfer?.files ?? []) {
    await draw.document.load(file, {
      coordinate: [lng, lat],
      zoom: map.getZoom(),
      layerId: draw.layers.getActive()?.id,
    });
  }
});

// 5. The drawing. For a visitor it is loaded at once, with the line that says what to try first:
// the tools work before the basemap comes, and the shapes show as soon as its style is in, before
// its tiles. The other scenes change the map too, once it has loaded
if (scene) {
  fitScene(scene, map, layersOpen);
  const show = () => void runShowcase(scene, draw, map);
  if (isForVisitor()) {
    addHint(draw, container, ja);
    show();
  } else {
    map.on('load', show);
  }
}

// For the browser console and the end-to-end tests
Object.assign(window, { map, draw, ui });
