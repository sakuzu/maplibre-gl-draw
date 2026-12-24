// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The levels the images are drawn from
 *
 * A level is the number of times the size of an image is halved: level 0 is the image itself. An
 * image is drawn from the smallest level that is no smaller than what it covers on the screen,
 * and when the images on the screen do not fit in the memory left to them together, all of them
 * take a coarser level by the same number of steps.
 */

import { mipmappedTextureBytes } from '../gpu-ledger.js';

/** The longer side an image is not made smaller than for want of room */
const SMALLEST_SIDE = 16;

/** Keeps a scale that is a power of two, but for its rounding, at its own level */
const LEVEL_TOLERANCE = 1e-6;

/** A size in pixels */
export interface ImageSize {
  width: number;
  height: number;
}

/** An image on the screen, as its level is chosen */
export interface ImageToPlan {
  size: ImageSize;
  /** The pixels of the screen per pixel of the image, on the side that needs the most */
  scale: number;
  /** The level it is drawn from or being made at, or null */
  current: number | null;
}

/** The size of an image at a level, as the browser scales it: rounded up */
export function sizeAtLevel(size: ImageSize, level: number): ImageSize {
  const long = Math.max(size.width, size.height);
  const longAtLevel = Math.max(1, Math.ceil(long / 2 ** level));
  const side = (length: number) => Math.max(1, Math.ceil((length * longAtLevel) / long));
  return { width: side(size.width), height: side(size.height) };
}

/** The bytes of the texture of an image at a level, with its mipmaps */
export function bytesAtLevel(size: ImageSize, level: number): number {
  const { width, height } = sizeAtLevel(size, level);
  return mipmappedTextureBytes(width, height, 4);
}

/** The levels of an image: the one that covers what it takes on the screen, and its limits */
interface LevelRange {
  wanted: number;
  finest: number;
  coarsest: number;
}

function rangeOf(image: ImageToPlan, maxTextureSize: number): LevelRange {
  const long = Math.max(image.size.width, image.size.height);
  const finest = Math.max(0, Math.ceil(Math.log2(long / maxTextureSize)));
  const coarsest = Math.max(finest, Math.floor(Math.log2(long / SMALLEST_SIDE)));
  const exact = image.scale > 0 ? Math.floor(LEVEL_TOLERANCE - Math.log2(image.scale)) : coarsest;
  return { wanted: Math.min(coarsest, Math.max(finest, exact)), finest, coarsest };
}

/**
 * The level each image on the screen is drawn from
 *
 * While all of them fit, an image keeps a level one step finer than it needs, so that a small
 * change of the zoom does not make it again.
 *
 * @param images - The images on the screen, in an order that stays the same between the frames
 * @param availableBytes - The most bytes their textures may hold together
 * @param maxTextureSize - The longest side of a texture
 * @returns The level of each image, or null for one with no room even at its coarsest level
 */
export function planLevels(
  images: readonly ImageToPlan[],
  availableBytes: number,
  maxTextureSize: number,
): (number | null)[] {
  const ranges = images.map((image) => rangeOf(image, maxTextureSize));
  const fits = (levels: readonly number[]) =>
    images.reduce((sum, image, i) => sum + bytesAtLevel(image.size, levels[i]), 0) <=
    availableBytes;

  const kept = images.map(({ current }, i) =>
    current !== null && current === ranges[i].wanted - 1 && current >= ranges[i].finest
      ? current
      : ranges[i].wanted,
  );
  if (fits(kept)) return kept;

  const steps = Math.max(0, ...ranges.map((range) => range.coarsest - range.wanted));
  let levels: number[] = [];
  for (let step = 0; step <= steps; step++) {
    levels = ranges.map((range) => Math.min(range.coarsest, range.wanted + step));
    if (fits(levels)) return levels;
  }

  let left = availableBytes;
  return levels.map((level, i) => {
    const bytes = bytesAtLevel(images[i].size, level);
    if (bytes > left) return null;
    left -= bytes;
    return level;
  });
}
