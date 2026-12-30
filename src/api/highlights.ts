// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.highlights`: sets of features, each feature in a frame of the color of its set
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import type { FeatureTarget } from './features.js';

/**
 * A set of features, each drawn with a frame in the color of the set,
 * outside the frame of the selection, and the set in a dashed box of that
 * color when two of its features or more are drawn (or one, without
 * frames). The frames and the box are drawn where the features are drawn,
 * a drag included. It changes neither the document nor the selection, and
 * is not saved. A feature of the target that is not drawn (deleted, hidden,
 * or not yet in the document) is left out until it is drawn. Features drawn
 * one at a time (images, custom types) get frames only up to a number the
 * core holds, over every set.
 */
export interface Highlight {
  readonly id: string;
  /** The features: IDs, a set of IDs, or every feature of some layers */
  readonly target: FeatureTarget;
  /** A hex color (#rrggbb) */
  readonly color: string;
  /**
   * Whether each feature gets a frame (true when left out); false draws
   * the box only
   */
  readonly frames?: boolean;
}

/** The sets of features drawn with a frame in a color: {@link Highlight} */
export interface HighlightsCollection {
  /** How many sets can be drawn at once */
  readonly capacity: number;
  /** The sets drawn, the set most recently set last */
  list(): Highlight[];
  /**
   * Draws a set, or replaces the set of the same ID. A feature in several
   * sets takes the color of the set most recently set.
   *
   * @throws `DrawError` `invalidInput` for a wrong target or color, a
   *   target `{ selection: true }`, or an ID that starts with
   *   `maplibre-gl-draw:`; `tooManyItems` when `capacity` sets are drawn
   *   and none of them has this ID
   */
  set(input: Highlight): Highlight;
  /** Stops drawing a set; false when there is no set of this ID */
  remove(id: string): boolean;
  /**
   * The box of a set as it is drawn now, as `[west, south, east, north]` in
   * degrees: the box around the shapes of its features where they are drawn
   * (around the quad that leans, while one move turns every one of them),
   * also when no box is drawn for it (`frames: false`). While a `transform`
   * sketch moves its features, it is the newest box read back from the GPU,
   * which can be some frames behind the one drawn; from the time the sketch
   * is added until its first box comes back, it is the box from before the
   * sketch (see {@link SketchesCollection}). Null when no feature of the set
   * is drawn, or there is no set of this ID
   */
  getBBox(id: string): BBox | null;
}
