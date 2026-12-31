// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * TapZoomGuard
 *
 * Decides whether MapLibre zooms on a double tap. MapLibre counts the taps itself, from the same
 * touch events, over a longer time and a wider distance than the InputNormalizer forms a dblclick
 * from: two taps of 400 ms apart on a feature are two clicks for a mode and a zoom for MapLibre.
 * With the guard only a double tap that was delivered as a dblclick, and that nothing consumed,
 * zooms the map.
 *
 * No flag of a touchend stops the tap handler of MapLibre. It reads the event after the listeners
 * of the map and is passed over only while it is off, so the guard turns it off for that one
 * event. Doing so also clears its count, which is why the guard counts as it does and acts only
 * on the tap that would zoom.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';

/** What MapLibre takes as a tap, and as the second of two (ui/handler/tap_recognizer.ts) */
const TAP_HOLD_TIME = 500;
const TAP_INTERVAL = 500;
const TAP_DISTANCE = 30;

type Point = { x: number; y: number };

/**
 * A press of one finger that was released
 *
 * @internal
 */
export interface ReleasedTouch {
  startPoint: Point;
  startTime: number;
  endPoint: Point;
  endTime: number;
}

/**
 * @internal
 */
export interface TapZoomGuard {
  /**
   * Called for every release of one finger, inside its touchend and once it was delivered
   *
   * @param mayZoom - Whether it ended a double tap that nothing consumed
   */
  released(touch: ReleasedTouch, mayZoom: boolean): void;
  /** Forgets the last tap, as MapLibre does when a touch is cancelled */
  reset(): void;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * @internal
 */
export function createTapZoomGuard(map: Pick<MapLibreMap, 'doubleClickZoom'>): TapZoomGuard {
  /** The tap MapLibre holds as the first of two */
  let first: { point: Point; time: number } | null = null;

  /**
   * Turns the zoom off for the event being handled. It is on again in a microtask, which runs
   * once MapLibre has handled the event. A zoom the application turned off before stays off.
   */
  function skipZoom(): void {
    const zoom = map.doubleClickZoom;
    if (!zoom.isEnabled()) return;
    zoom.disable();
    queueMicrotask(() => zoom.enable());
  }

  return {
    released({ startPoint, startTime, endPoint, endTime }, mayZoom): void {
      // Not a tap for MapLibre, which goes on holding the one before it
      if (endTime - startTime > TAP_HOLD_TIME) return;
      if (distance(startPoint, endPoint) > TAP_DISTANCE) return;

      const isSecond =
        first !== null &&
        endTime - first.time < TAP_INTERVAL &&
        distance(startPoint, first.point) < TAP_DISTANCE;
      if (!isSecond) {
        first = { point: startPoint, time: endTime };
        return;
      }
      // MapLibre starts to count again, after its zoom and after being turned off alike
      first = null;
      if (!mayZoom) skipZoom();
    },
    reset(): void {
      first = null;
    },
  };
}
