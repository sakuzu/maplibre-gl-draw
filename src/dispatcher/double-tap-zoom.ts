// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * DoubleTapZoom
 *
 * The zoom of the map on a double tap. MapLibre pairs the taps itself, from the same touch events
 * but over a longer time and a wider distance than the InputNormalizer forms a dblclick from, and
 * no flag of an event stops it. Two taps 400 ms apart on a feature would be two clicks for a mode
 * and a zoom for MapLibre. Its zoom is therefore passed over for every touch the normalizer
 * delivers, and the map is zoomed here, as MapLibre zooms it, for a dblclick nothing consumed: the
 * normalizer alone says what a double tap is.
 *
 * Both follow `map.doubleClickZoom`, which the application turns on and off.
 */

import type { Map as MapLibreMap, PointLike } from 'maplibre-gl';
import type { PointerOriginalEvent } from './types.js';

/** The duration of the zoom of MapLibre on a double tap (milliseconds) */
const ZOOM_DURATION = 300;

/**
 * @internal
 */
export interface DoubleTapZoom {
  /**
   * Keeps MapLibre from zooming on the event being handled
   *
   * The handlers of MapLibre read an event after the listeners of the map, and one that is off is
   * passed over. It is on again in a microtask, which runs once they have read the event.
   *
   * @returns Whether the zoom was on
   */
  skip(): boolean;
  /**
   * Zooms the map in about a point, once MapLibre has read the touchend being handled, in place
   * of MapLibre
   */
  zoomIn(point: { x: number; y: number }, originalEvent: PointerOriginalEvent): void;
}

/**
 * @internal
 */
export function createDoubleTapZoom(
  map: Pick<MapLibreMap, 'doubleClickZoom' | 'easeTo' | 'getZoom' | 'unproject'>,
): DoubleTapZoom {
  function skip(): boolean {
    const handler = map.doubleClickZoom;
    if (!handler.isEnabled()) return false;
    handler.disable();
    queueMicrotask(() => handler.enable());
    return true;
  }

  function zoomIn(point: { x: number; y: number }, originalEvent: PointerOriginalEvent): void {
    if (!skip()) return;
    // The double tap is used up: the browser emits no mouse events for it, as with MapLibre
    originalEvent.preventDefault();
    const at: PointLike = [point.x, point.y];
    queueMicrotask(() => {
      map.easeTo(
        { duration: ZOOM_DURATION, zoom: map.getZoom() + 1, around: map.unproject(at) },
        { originalEvent },
      );
    });
  }

  return { skip, zoomIn };
}
