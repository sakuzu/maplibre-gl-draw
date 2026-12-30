// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The pictures of a chunk whose rows are written in place (`withPictures`) */

import { describe, expect, it } from 'vitest';
import { type RowsChunkPictures, withPictures } from './rows-pictures.js';

describe('the pictures of a chunk written in place', () => {
  const listOf = (...entries: Array<[number, number]>): RowsChunkPictures => ({
    numbers: Int32Array.from(entries, ([number]) => number),
    radii: Float32Array.from(entries, ([, radius]) => radius),
  });
  const read = (pictures: RowsChunkPictures | null) =>
    pictures && [...pictures.numbers].map((number, i) => [number, pictures.radii[i]]);

  it('are those it had with those of the rows written, at the largest radius of each', () => {
    expect(withPictures(null, null)).toBeNull();
    const first = listOf([1, 5], [2, 8]);
    expect(withPictures(first, null)).toBe(first);
    expect(withPictures(null, first)).toBe(first);
    const written = withPictures(first, listOf([2, 6], [3, 4]));
    expect(read(written)).toEqual([
      [1, 5],
      [2, 8],
      [3, 4],
    ]);
    expect(read(withPictures(written, listOf([1, 9])))).toEqual([
      [1, 9],
      [2, 8],
      [3, 4],
    ]);
    // The lists given are not written into
    expect(read(first)).toEqual([
      [1, 5],
      [2, 8],
    ]);
  });

  it('are listed again only when they are read after a write that changes them', () => {
    const pictures = withPictures(listOf([1, 5]), listOf([2, 5])) as RowsChunkPictures;
    const { numbers } = pictures;
    // A row written with a picture the chunk has, no larger: the same lists, the same object
    expect(withPictures(pictures, listOf([1, 4]))).toBe(pictures);
    expect(pictures.numbers).toBe(numbers);
    withPictures(pictures, listOf([3, 5]));
    expect([...pictures.numbers]).toEqual([1, 2, 3]);
  });
});
