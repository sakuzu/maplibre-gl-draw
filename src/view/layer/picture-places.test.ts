// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * When the shape of a picture changes (`PicturePlaces.arrived`): the frames made before are of
 * another
 */

import { describe, expect, it } from 'vitest';
import { createCountingGL } from '../../test-utils.js';
import { GpuLedger } from '../gpu-ledger.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import { PicturePlaces, type PointPictureResult } from './picture-places.js';

const chunkOf = (...numbers: number[]) =>
  ({
    data: { pictures: { numbers: Int32Array.from(numbers), radii: new Float32Array(9).fill(5) } },
  }) as unknown as RowsChunk;

describe('the shapes of the pictures', () => {
  it('are told of when they change alone, whether a picture is late, new or dropped for a while', () => {
    const { gl } = createCountingGL();
    const places = new PicturePlaces((error) => {
      throw error;
    });
    const asked = {
      gl,
      ledger: new GpuLedger(),
      settled: true,
      pixelRatio: 1,
      scale: 1,
      nameOf: String,
    };
    const texture = {} as WebGLTexture;
    /** The advances of a draw, by the width by the height given for each picture */
    const draw = (aspects: Record<number, number> | null) => {
      const before = places.arrived;
      const numbers = aspects ? Object.keys(aspects).map(Number) : [1];
      const result: PointPictureResult | null = aspects && {
        texture,
        places: Float32Array.from(numbers.flatMap((number) => [0, 0, 1, 1, aspects[number]])),
      };
      places.resolve({ resolve: () => result }, [chunkOf(...numbers)], asked);
      return places.arrived - before;
    };
    expect(draw(null)).toBe(0);
    expect(draw({ 1: 0 })).toBe(0);
    expect(draw({ 1: 2 })).toBe(1);
    expect(draw({ 1: 2 })).toBe(0);
    expect(draw({ 1: 2, 2: 1, 3: 1 })).toBe(1);
    // Out of view for a while
    expect(draw({ 2: 1 })).toBe(0);
    expect(draw({ 1: 2, 2: 1 })).toBe(0);
    // Dropped for a while: the frames made meanwhile are of the shape of the point
    expect(draw({ 1: 0, 2: 1 })).toBe(1);
    expect(draw({ 1: 0, 2: 1 })).toBe(0);
    expect(draw({ 1: 2, 2: 1 })).toBe(1);
    expect(draw(null)).toBe(1);
    expect(draw({ 1: 2 })).toBe(1);
    // Another picture under the same name
    expect(draw({ 1: 3 })).toBe(1);
    // Two copies of the world that ask for two sizes of it, each rounded to whole pixels
    for (let frame = 0; frame < 4; frame++) {
      expect(draw({ 1: 3 + 1 / 32 })).toBe(0);
      expect(draw({ 1: 3 })).toBe(0);
    }
    expect(draw({ 1: Number.NaN })).toBe(1);
    expect(draw({ 1: Number.NaN })).toBe(0);
    places.release();
    expect(draw({ 1: 2 })).toBe(1);
    places.release();
  });
});
