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

import type { Map as MapLibreMap } from 'maplibre-gl';
import type { PointerOriginalEvent } from './types.js';

/** The duration of the zoom of MapLibre on a double tap (milliseconds) */
const ZOOM_DURATION = 300;

type Point = { x: number; y: number };

/**
 * @internal
 */
export interface DoubleTapZoom {
  /**
   * Delivers an event of a touch, and keeps MapLibre from zooming on it
   *
   * The handlers of MapLibre read an event after the listeners of the map, and one that is off is
   * passed over. It is on again in a microtask, which runs once they have read the event. The
   * microtask is queued before the delivery, so a receiver that turns the zoom off on the event, at
   * once or in a microtask of its own, keeps it off. A listener the application added to the map
   * after this one cannot: the zoom is off already then, and nothing tells that call from no call.
   *
   * @param deliver - Tells the receivers, and returns the point of the double tap it formed. The
   *   map zooms in about it, unless a receiver prevented the default action of the event
   */
  handle(originalEvent: PointerOriginalEvent, deliver: () => Point | null): void;
}

/**
 * @internal
 */
export function createDoubleTapZoom(
  map: Pick<MapLibreMap, 'doubleClickZoom' | 'easeTo' | 'getZoom' | 'unproject'>,
): DoubleTapZoom {
  return {
    handle(originalEvent, deliver): void {
      const handler = map.doubleClickZoom;
      let isOff = false;
      let doubleTap: Point | null = null;
      queueMicrotask(() => {
        if (!isOff) return;
        handler.enable();
        // Read here, so that another draw instance on the map can have consumed it too
        if (!doubleTap || originalEvent.defaultPrevented) return;
        // The double tap is used up: the browser emits no mouse events for it, as with MapLibre
        originalEvent.preventDefault();
        const around = map.unproject([doubleTap.x, doubleTap.y]);
        map.easeTo({ duration: ZOOM_DURATION, zoom: map.getZoom() + 1, around }, { originalEvent });
      });

      doubleTap = deliver();
      if (!handler.isEnabled()) return;
      handler.disable();
      isOff = true;
    },
  };
}
