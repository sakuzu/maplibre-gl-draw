// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { bytesAtLevel, type ImageToPlan, planLevels, sizeAtLevel } from './image-levels.js';

const PLENTY = 1e12;

function image(width: number, height: number, scale: number, current: number | null = null) {
  return { size: { width, height }, scale, current } satisfies ImageToPlan;
}

/** The level of one image, with room for it */
const levelOf = (one: ImageToPlan, maxTextureSize = 4096) =>
  planLevels([one], PLENTY, maxTextureSize)[0];

describe('the size of an image at a level', () => {
  it('is halved at each level, rounded up, and never less than a pixel', () => {
    expect(sizeAtLevel({ width: 4096, height: 2731 }, 0)).toEqual({ width: 4096, height: 2731 });
    expect(sizeAtLevel({ width: 4096, height: 2731 }, 2)).toEqual({ width: 1024, height: 683 });
    expect(sizeAtLevel({ width: 3, height: 4000 }, 5)).toEqual({ width: 1, height: 125 });
  });
});

describe('the level of an image', () => {
  it('is the smallest that covers what the image takes on the screen', () => {
    expect(levelOf(image(4096, 4096, 1))).toBe(0);
    expect(levelOf(image(4096, 4096, 0.51))).toBe(0);
    expect(levelOf(image(4096, 4096, 0.5))).toBe(1);
    expect(levelOf(image(4096, 4096, 0.26))).toBe(1);
    expect(levelOf(image(4096, 4096, 0.25))).toBe(2);
  });

  it('is never larger than the image, nor than a texture', () => {
    expect(levelOf(image(100, 50, 8))).toBe(0);
    expect(levelOf(image(4000, 2000, 1), 1024)).toBe(2);
  });

  it('is not coarser than 16 pixels on the longer side', () => {
    expect(levelOf(image(4096, 1024, 0.0001))).toBe(8);
    expect(levelOf(image(10, 8, 0.0001))).toBe(0);
  });

  it('stays one step finer than needed, and changes at two steps or when it is too coarse', () => {
    expect(levelOf(image(4096, 4096, 0.25, 1))).toBe(1);
    expect(levelOf(image(4096, 4096, 0.125, 1))).toBe(3);
    expect(levelOf(image(4096, 4096, 0.3, 2))).toBe(1);
  });
});

describe('the levels of the images on the screen together', () => {
  it('are all coarser by the same steps when they do not fit', () => {
    const images = [image(4096, 4096, 1, 0), image(4096, 4096, 1), image(2048, 2048, 0.5)];
    const room = bytesAtLevel(images[0].size, 2) * 2 + bytesAtLevel(images[2].size, 3);
    expect(planLevels(images, room, 4096)).toEqual([2, 2, 3]);
  });

  it('give up the finer level kept before they give up what is needed', () => {
    const one = image(1024, 1024, 0.5, 0);
    expect(planLevels([one], bytesAtLevel(one.size, 0), 4096)).toEqual([0]);
    expect(planLevels([one], bytesAtLevel(one.size, 0) - 1, 4096)).toEqual([1]);
  });

  it('leave out only the images with no room at 16 pixels', () => {
    const images = Array.from({ length: 5 }, () => image(4096, 4096, 1));
    const smallest = bytesAtLevel(images[0].size, 8);
    expect(planLevels(images, smallest * 3, 4096)).toEqual([8, 8, 8, null, null]);
  });
});
