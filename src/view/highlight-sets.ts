// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sets of features framed in a color of an instance (`draw.highlights`)
 *
 * A set is the IDs of its features, read once when it is set, with a color and a number from 1 to
 * {@link HIGHLIGHT_CAPACITY}: the number is the least one free when the set is first set, and it
 * is kept until the set is removed (the bytes of the state of the rows hold it,
 * `renderers/row-state.ts`). The sets are listed in the order they were set, the one set last at
 * the end, and a feature in several sets takes the color of the one listed last. Nothing of the
 * document nor of the selection is changed, and nothing is saved.
 *
 * The frames are drawn by the drawing of the frame: those of the rows drawn by the drawing of the
 * rows on the GPU (`ui/bulk-frames.ts`), the others one at a time from their features, up to
 * {@link HighlightSets.framesOneAtATime} in a frame over every set. A set without frames
 * (`frames` false) frames none of its features: a feature takes the color of the set with frames
 * listed last that holds it. A set is also drawn in a dashed box of its color, around the features
 * of it drawn, when two of them or more are drawn, or one of a set without frames
 * (`ui/set-boxes.ts`).
 *
 * @internal
 */

import type { IdSet } from '../api/model.js';
import type { SelectionUIConfig } from '../shared/config/selection.js';

/** How many sets can be drawn at once (the values of the byte of the number of a row but 0) */
export const HIGHLIGHT_CAPACITY = 255;

/**
 * The most frames of features drawn one at a time (the images, the custom types, the features
 * with companions) in a frame, over every set
 *
 * A first value, as many as the selection frames one at a time; it is to be measured.
 */
export const HIGHLIGHT_FRAMES_ONE_AT_A_TIME = 1_024;

/** The CSS px between the outer edge of the frame of the selection and the inner edge of a set's */
const HIGHLIGHT_GAP = 2;

/** The dashes of the box of a set, `[dash, gap]` in CSS px (as those of a box selection) */
export const HIGHLIGHT_BOX_DASH: readonly [number, number] = [6, 4];

/**
 * A set of features framed in a color
 *
 * @internal
 */
export interface HighlightSet {
  readonly id: string;
  /** The target as it was given */
  readonly target: unknown;
  /** The color as it was given (`#rrggbb`) */
  readonly color: string;
  /** The color, each part from 0 to 1 */
  readonly rgb: readonly [number, number, number];
  /** Its number, from 1 to the capacity, kept until it is removed */
  readonly number: number;
  /** The IDs of its features, read once when it was set */
  readonly ids: IdSet;
  /** Whether each feature gets a frame (false: the set is drawn in its box only) */
  readonly frames: boolean;
  /** `frames` as it was given (undefined when left out), which the set is given back with */
  readonly framesGiven?: boolean;
}

/**
 * What a set is set with
 *
 * @internal
 */
export type HighlightInput = Omit<HighlightSet, 'number' | 'rgb' | 'frames'> & {
  readonly frames?: boolean;
};

/**
 * The sets of features framed in a color of an instance
 *
 * @internal
 */
export class HighlightSets {
  /** How many sets can be drawn at once */
  readonly capacity = HIGHLIGHT_CAPACITY;
  /**
   * The most frames of features drawn one at a time in a frame, over every set (the tests make it
   * smaller)
   */
  framesOneAtATime: number;
  /** Advances whenever a set is set or removed */
  version = 0;
  /** The sets, the one set last at the end */
  #sets: HighlightSet[] = [];
  /** The colors as last made, and the version of the sets they were made at */
  #colors: { readonly version: number; readonly bytes: Uint8Array } | null = null;
  readonly #changed: () => void;

  /**
   * @param changed - Called whenever a set is set or removed (asks for a frame)
   * @param framesOneAtATime - {@link HIGHLIGHT_FRAMES_ONE_AT_A_TIME} when left out
   */
  constructor(changed: () => void, framesOneAtATime = HIGHLIGHT_FRAMES_ONE_AT_A_TIME) {
    this.#changed = changed;
    this.framesOneAtATime = framesOneAtATime;
  }

  /** How many sets there are */
  get size(): number {
    return this.#sets.length;
  }

  /** The sets, the one set last at the end */
  list(): readonly HighlightSet[] {
    return this.#sets;
  }

  /** Whether there is a set of an ID */
  has(id: string): boolean {
    return this.#sets.some((set) => set.id === id);
  }

  /**
   * Sets a set, or replaces the set of its ID (which keeps its number), at the end of the list
   *
   * @returns The set, or null when as many sets as the capacity are drawn and none has its ID
   */
  set(input: HighlightInput): HighlightSet | null {
    const at = this.#sets.findIndex((set) => set.id === input.id);
    let number = at >= 0 ? this.#sets[at].number : 0;
    if (at < 0) {
      if (this.#sets.length >= this.capacity) return null;
      const taken = new Set(this.#sets.map((set) => set.number));
      number = 1;
      while (taken.has(number)) number++;
    }
    const set: HighlightSet = {
      ...input,
      rgb: rgbOf(input.color),
      number,
      frames: input.frames !== false,
    };
    const sets = this.#sets.filter((_, i) => i !== at);
    sets.push(set);
    this.#sets = sets;
    this.#bump();
    return set;
  }

  /** Removes the set of an ID; false when there is none */
  remove(id: string): boolean {
    const sets = this.#sets.filter((set) => set.id !== id);
    if (sets.length === this.#sets.length) return false;
    this.#sets = sets;
    this.#bump();
    return true;
  }

  /** Removes every set (the instance goes) */
  clear(): void {
    if (this.#sets.length === 0) return;
    this.#sets = [];
    this.#bump();
  }

  /**
   * The set a feature is framed by: the one listed last among the sets with frames that hold its
   * ID (none for a feature in no such set)
   */
  setOf(id: string): HighlightSet | undefined {
    for (let i = this.#sets.length - 1; i >= 0; i--) {
      if (this.#sets[i].frames && this.#sets[i].ids.has(id)) return this.#sets[i];
    }
    return undefined;
  }

  /** The set of a number (none for a number no set has) */
  byNumber(number: number): HighlightSet | undefined {
    return this.#sets.find((set) => set.number === number);
  }

  /**
   * The colors of the numbers as a texture holds them: four bytes a number from 1, the alpha 255
   * (black for a number no set has), made again only when the sets changed
   */
  colors(): Uint8Array {
    if (this.#colors?.version === this.version) return this.#colors.bytes;
    const out = new Uint8Array(4 * this.capacity);
    for (const set of this.#sets) {
      const at = 4 * (set.number - 1);
      for (let i = 0; i < 3; i++) out[at + i] = Math.round(set.rgb[i] * 255);
      out[at + 3] = 255;
    }
    this.#colors = { version: this.version, bytes: out };
    return out;
  }

  #bump(): void {
    this.version++;
    this.#changed();
  }
}

/**
 * How the frames of the sets are drawn: with the width of the frame of the selection, solid, with
 * a margin from the features that puts them {@link HIGHLIGHT_GAP} CSS px outside it (from its
 * outer edge to their inner edge), both in CSS px
 *
 * @internal
 */
export function highlightFrameStyle(config: SelectionUIConfig): { width: number; margin: number } {
  const { margin, stroke } = config.boundingBox;
  return { width: stroke.width, margin: margin + stroke.width + HIGHLIGHT_GAP };
}

/**
 * How the box of a set is drawn: dashed ({@link HIGHLIGHT_BOX_DASH}), whatever the line of the
 * frame of the selection is, with its width, outside the frames of the sets as those are outside
 * the frame of the selection ({@link HIGHLIGHT_GAP} CSS px from their outer edge to its inner
 * edge), the width and the margin in CSS px
 *
 * @internal
 */
export function highlightBoxStyle(config: SelectionUIConfig): {
  width: number;
  margin: number;
  dash: readonly [number, number];
} {
  const frames = highlightFrameStyle(config);
  return {
    width: frames.width,
    margin: frames.margin + frames.width + HIGHLIGHT_GAP,
    dash: HIGHLIGHT_BOX_DASH,
  };
}

/** The parts of a color `#rrggbb`, each from 0 to 1 */
function rgbOf(color: string): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}
