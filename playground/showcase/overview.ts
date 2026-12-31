// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The overview scene: what the playground opens on, and the first picture of the README
 *
 * Loads the drawing of `overview-data.ts` and makes its layer of places active. The picture
 * (`?showcase=overview`) selects one area, to show the handles and the inspector; a visitor finds
 * nothing selected, so that the map is in full view.
 */

import {
  ACTIVE_LAYER,
  createOverviewDocument,
  OVERVIEW_BOUNDS,
  SELECTED_FEATURE,
} from './overview-data';
import type { ShowcaseContext, ShowcaseScene } from './scene';
import station from './station.png?inline';

/** A quiet basemap, so the colors of the drawing stand out */
export const QUIET_BASEMAP = 'https://tiles.openfreemap.org/styles/positron';

export { SELECTED_FEATURE } from './overview-data';

export const overviewScene: ShowcaseScene = {
  basemap: QUIET_BASEMAP,
  camera: { center: [139.7735, 35.68], zoom: 14 },
  bounds: OVERVIEW_BOUNDS,
  load: loadDocument,
  async finish({ draw, map }) {
    // The whole drawing between the two panels: the room of the inspector is not in the padding
    // of the map, and with the area in view there the UI does not move the map to it
    const padding = { top: 32, right: 344, bottom: 72, left: 16 };
    map.fitBounds(OVERVIEW_BOUNDS, { padding, animate: false });
    draw.selection.set('feature', [SELECTED_FEATURE]);
  },
};

/**
 * Loads the drawing and makes its layer of places active
 *
 * The tilted scene loads the same drawing.
 */
export async function loadDocument({ draw }: ShowcaseContext): Promise<void> {
  const ja = new URLSearchParams(window.location.search).get('locale') === 'ja';
  await draw.document.load(createOverviewDocument(station, ja));
  draw.layers.setActive(ACTIVE_LAYER);
}
