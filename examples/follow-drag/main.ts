// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// follow-drag: labels of HTML that follow the features while they are dragged, before anything
// is written. The plugin (labels.ts) puts the name of each feature over the map and reads where
// to put it from the shapes as they are drawn (`draw.rendered`). A switch in the card of actions
// at the bottom left, with the key M, adds a sketch that shows the plaza moved, in another color,
// as an extension shows a feature another program is dragging: the label follows it there, and a
// click selects the plaza where it is drawn.

import { createDraw } from '@sakuzu/maplibre-gl-draw';
import { createDrawUI } from '@sakuzu/maplibre-gl-draw-ui';
import '@sakuzu/maplibre-gl-draw-ui/style.css';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../maplibre-setup.ts';
import { BASEMAPS, basemapStyle, initialBasemapId } from '../basemap.ts';
import '../example.css';
import { MEETING_POINT, PLAZA, PLAZA_MOVE, WALKING_ROUTE } from './data.ts';
import { followingLabelsPlugin } from './labels.ts';
import './style.css';

const map = new maplibregl.Map({
  container: 'map',
  style: basemapStyle(),
  center: [139.7729, 35.681],
  zoom: 16,
});
const draw = createDraw(map);

// 1. The features, each with a name (createMany returns null only while read-only)
const created = draw.features.createMany([PLAZA, WALKING_ROUTE, MEETING_POINT]);
if (created === null) throw new Error('The drawing is read-only');
const [plaza] = created;

// 2. The standard UI. `?locale=ja` in the address shows it in Japanese
const locale = new URLSearchParams(location.search).get('locale') === 'ja' ? 'ja' : 'en';
const ui = createDrawUI(draw, { locale, basemaps: BASEMAPS, basemap: initialBasemapId() });

// 3. The labels: an element over the canvas of the map, under the panels of the UI, and the
// plugin that places a label for each feature in it
const container = document.createElement('div');
container.className = 'feature-labels';
map.getCanvasContainer().append(container);
draw.extensions.plugins.add(
  followingLabelsPlugin({ container, featureIds: created.map((feature) => feature.id) }),
);

// 4. A sketch of the page, as an extension adds one to show a drag of another program: the
// plaza drawn moved to the east, with a dashed red outline. Nothing is written, so the document
// keeps the plaza where it was; `draw.rendered`, the hit test and the snapping read it where it
// is drawn. The page removes it as it added it
const SKETCH_ID = 'another-program';
ui.actions.add({
  id: 'sketch',
  label: locale === 'ja' ? 'ほかのプログラムのドラッグ' : 'Drag of another program',
  kind: 'toggle',
  shortcut: 'M',
  run: () => {
    if (draw.sketches.get(SKETCH_ID)) {
      draw.sketches.remove(SKETCH_ID);
    } else {
      draw.sketches.add({
        id: SKETCH_ID,
        edit: {
          kind: 'transform',
          target: [plaza.id],
          operation: { kind: 'translate', ...PLAZA_MOVE },
        },
        style: { strokeColor: '#e11d48', lineStyle: 'dashed', fillColor: '#e11d48' },
      });
    }
    console.info(
      `Sketch of another program: ${draw.sketches.get(SKETCH_ID) ? 'shown' : 'removed'}`,
    );
  },
  checked: () => draw.sketches.get(SKETCH_ID) !== undefined,
});

// For the browser console and the end-to-end tests
Object.assign(window, { map, draw, ui, PLAZA_MOVE });
