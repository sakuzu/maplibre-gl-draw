// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The showcase: the scenes the playground opens on, which the README images are taken from
 *
 * The playground opens on the overview with nothing selected, for a visitor, and `?plain` opens
 * it empty. `?showcase=<scene>` opens a scene as its picture is taken: `overview` (one area of it
 * selected), `tilted` (pitch and bearing), `terrain` (3D terrain), `globe` (the globe projection)
 * and `large-data` (a city of editable features).
 * `scripts/capture-readme-image.mjs` opens each scene and takes the picture once
 * `<html data-showcase="ready">` is set.
 */

import type { Draw } from '@sakuzu/maplibre-gl-draw';
import type * as maplibregl from 'maplibre-gl';
import { globeScene } from './globe';
import { largeDataScene } from './large-data';
import { overviewScene } from './overview';
import { nextFrame, type ShowcaseScene } from './scene';
import { terrainScene } from './terrain';
import { tiltedScene } from './tilted';

export type { ShowcaseScene } from './scene';

/**
 * The room left around a drawing the map is fitted to, besides the room of the layer panel, which
 * the standard UI keeps itself: the line of the hint at the top, the buttons of the map at the
 * right, and the attribution and the tools at the bottom
 */
const FIT_PADDING = { top: 64, right: 64, bottom: 88, left: 32 };

const SCENES = new Map<string, ShowcaseScene>([
  ['overview', overviewScene],
  ['tilted', tiltedScene],
  ['terrain', terrainScene],
  ['globe', globeScene],
  ['large-data', largeDataScene],
]);

/**
 * The scene the page opens, or `null` for the empty playground (`?plain`)
 *
 * Without `?plain`, the page opens the scene named by `?showcase=<scene>`, or the overview
 * when none is named or the name is unknown.
 */
export function getShowcaseScene(): ShowcaseScene | null {
  const params = new URLSearchParams(window.location.search);
  if (params.has('plain')) return null;
  return SCENES.get(params.get('showcase') ?? '') ?? overviewScene;
}

/**
 * Fits the map to the box of the scene, if it has one, clear of the interface
 *
 * Called once the standard UI is on the map. Where its layer panel starts open, the UI tells the
 * map the room of the panel a moment later, as the padding at the left, and the map is fitted
 * again then, unless the visitor has moved it by hand.
 */
export function fitScene(
  { bounds }: ShowcaseScene,
  map: maplibregl.Map,
  panelStartsOpen: boolean,
): void {
  if (!bounds) return;
  const fit = () => map.fitBounds(bounds, { padding: FIT_PADDING, animate: false });
  fit();
  if (!panelStartsOpen) return;
  // Setting the padding is a move of the map; the first ones the UI makes set none yet
  const refit = ({ originalEvent }: { originalEvent?: unknown }) => {
    if (!originalEvent && !map.getPadding().left) return;
    map.off('moveend', refit);
    if (!originalEvent) fit();
  };
  map.on('moveend', refit);
}

/**
 * Whether the page is opened for a visitor: on the overview, and not on a scene named for its
 * picture or on the empty page
 */
export function isForVisitor(): boolean {
  const params = new URLSearchParams(window.location.search);
  return !params.has('plain') && !SCENES.has(params.get('showcase') ?? '');
}

/**
 * Loads the drawing of the scene and finishes it as its picture, then marks the page ready once the map has
 * settled
 *
 * Called on the map's load; for a visitor, as soon as the page opens.
 */
export async function runShowcase(
  scene: ShowcaseScene,
  draw: Draw,
  map: maplibregl.Map,
): Promise<void> {
  await scene.load({ draw, map });
  if (!isForVisitor()) await scene.finish?.({ draw, map });

  await nextFrame();
  if (!map.loaded()) {
    await new Promise<void>((resolve) => map.once('idle', () => resolve()));
  }
  document.documentElement.dataset.showcase = 'ready';
}
