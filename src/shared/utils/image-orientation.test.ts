// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { pngDataUrl, TURNED_EXIF } from '../../test-support/image-decoder.js';
import { embeddedImageToBlob } from './embedded-image.js';
import { readOrientation } from './image-orientation.js';

const text = (value: string) => [...value].map((char) => char.charCodeAt(0));
const blobOf = (...bytes: number[]) => new Blob([new Uint8Array(bytes)]);

const JFIF = [0xff, 0xe0, 0, 4, 1, 2];
const EXIF = [0xff, 0xe1, 0, 8 + TURNED_EXIF.length, ...text('Exif\0\0'), ...TURNED_EXIF];
const SCAN = [0xff, 0xda, 0, 4, 0, 0];

describe('the EXIF orientation of an image', () => {
  it('is read from a JPEG, before its pixels only', async () => {
    expect(await readOrientation(blobOf(0xff, 0xd8, ...JFIF, ...EXIF, ...SCAN))).toBe(6);
    expect(await readOrientation(blobOf(0xff, 0xd8, ...JFIF, ...SCAN, ...EXIF))).toBe(1);
  });

  it('is read from a JPEG after markers without a length, and after long metadata', async () => {
    expect(
      await readOrientation(blobOf(0xff, 0xd8, 0xff, 0x01, 0xff, 0xd0, ...EXIF, ...SCAN)),
    ).toBe(6);
    const long = new Uint8Array(65_537);
    long.set([0xff, 0xe2, 0xff, 0xff]);
    const image = new Blob([
      new Uint8Array([0xff, 0xd8]),
      ...Array.from({ length: 5 }, () => long),
      new Uint8Array([...EXIF, ...SCAN]),
    ]);
    expect(await readOrientation(image)).toBe(6);
  });

  it('is read from a PNG', async () => {
    expect(await readOrientation(embeddedImageToBlob(pngDataUrl(4, 2, 0, true)))).toBe(6);
    expect(await readOrientation(embeddedImageToBlob(pngDataUrl(4, 2)))).toBe(1);
  });

  it('is read from a WebP, after a chunk of an odd length, in either byte order', async () => {
    const little = [
      ...text('II'),
      0x2a,
      0,
      8,
      0,
      0,
      0,
      1,
      0,
      0x12,
      1,
      3,
      0,
      1,
      0,
      0,
      0,
      8,
      0,
      0,
      0,
    ];
    for (const [exif, orientation] of [
      [TURNED_EXIF, 6],
      [[...text('Exif\0\0'), ...little], 8],
    ] as const) {
      const webp = blobOf(
        ...[...text('RIFF'), 0, 0, 0, 0, ...text('WEBP')],
        ...[...text('VP8 '), 3, 0, 0, 0, 1, 2, 3, 0],
        ...[...text('EXIF'), exif.length, 0, 0, 0, ...exif],
      );
      expect(await readOrientation(webp)).toBe(orientation);
    }
  });

  it('is 1 for an image cut short', async () => {
    const whole = [0xff, 0xd8, ...EXIF];
    for (let length = 0; length < whole.length - 6; length++) {
      expect(await readOrientation(blobOf(...whole.slice(0, length)))).toBe(1);
    }
  });
});
