// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of the conversion of images through a canvas
 *
 * A browser that cannot encode WebP from a canvas returns another type from `convertToBlob`. The
 * image is then encoded as JPEG when none of its pixels is transparent, and otherwise keeps the
 * type that came back. The type of the image given back is the one of the Blob that came back, and
 * a type the library does not accept is an error. The canvas and the decoding are stubbed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeImage } from '../../api/normalize-image.js';
import { pngHeader, StubFileReader } from '../../test-support/images.js';
import { readImageBlob } from './embedded-image.js';
import { normalizeImageBlob, UnsupportedImageTypeError } from './image.js';

/** The type the stubbed canvas returns when WebP is requested, and when JPEG is */
let webpComesBackAs = '';
let jpegComesBackAs = '';
const convertToBlob = vi.fn(async ({ type }: { type: string; quality: number }) => {
  const returned = type === 'image/jpeg' ? jpegComesBackAs : webpComesBackAs;
  return new Blob(['encoded'], { type: returned });
});
const drawImage = vi.fn();

/** The size the stubbed browser decodes the image with */
let decodedSize = { width: 200, height: 100 };
const closeBitmap = vi.fn();
const createImageBitmap = vi.fn(async (_image: Blob, _options?: ImageBitmapOptions) => ({
  ...decodedSize,
  close: closeBitmap,
}));

/** The row and the alpha of the one pixel that is not opaque; null when all are */
let transparentRow: number | null = null;
const getImageData = vi.fn((_x: number, y: number, width: number, height: number) => {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  if (transparentRow !== null && transparentRow >= y && transparentRow < y + height) {
    data[(transparentRow - y + 1) * width * 4 - 1] = 254;
  }
  return { data };
});

class StubCanvas {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}
  getContext() {
    return { drawImage, getImageData };
  }
  convertToBlob = convertToBlob;
}

const image = new Blob(['image'], { type: 'image/png' });

beforeEach(() => {
  vi.clearAllMocks();
  webpComesBackAs = 'image/webp';
  jpegComesBackAs = 'image/jpeg';
  decodedSize = { width: 200, height: 100 };
  transparentRow = null;
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  vi.stubGlobal('OffscreenCanvas', StubCanvas);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeImageBlob', () => {
  it('encodes WebP once when the browser returns it, without a document', async () => {
    expect(typeof document).toBe('undefined');
    const made = await normalizeImageBlob(image);
    expect(made).toMatchObject({ width: 200, height: 100 });
    expect(made.blob.type).toBe('image/webp');
    expect(convertToBlob.mock.calls).toEqual([[{ type: 'image/webp', quality: 0.95 }]]);
    expect(getImageData).not.toHaveBeenCalled();
  });

  it('decodes the image as its orientation says, and lets go of the pixels', async () => {
    await normalizeImageBlob(image);
    expect(createImageBitmap).toHaveBeenCalledWith(image, { imageOrientation: 'from-image' });
    expect(closeBitmap).toHaveBeenCalledTimes(1);
  });

  it.each([
    [6000, 4000, 4096, 2731],
    [4000, 6000, 2731, 4096],
    [8192, 8192, 4096, 4096],
    [4096, 4096, 4096, 4096],
    [10000, 1, 4096, 1],
    [1, 10000, 1, 4096],
  ])('makes %i x %i pixels %i x %i', async (width, height, newWidth, newHeight) => {
    decodedSize = { width, height };
    expect(await normalizeImageBlob(image)).toMatchObject({ width: newWidth, height: newHeight });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, newWidth, newHeight);
  });

  it('encodes an opaque image as JPEG when the browser returns PNG for WebP', async () => {
    webpComesBackAs = 'image/png';
    const { blob } = await normalizeImageBlob(image);
    expect(convertToBlob).toHaveBeenNthCalledWith(1, { type: 'image/webp', quality: 0.95 });
    expect(convertToBlob).toHaveBeenNthCalledWith(2, { type: 'image/jpeg', quality: 0.92 });
    expect(blob.type).toBe('image/jpeg');
  });

  it.each([0, 255, 256, 999])(
    'keeps PNG for an image with a transparent pixel in the row %i',
    async (row) => {
      webpComesBackAs = 'image/png';
      decodedSize = { width: 2, height: 1000 };
      transparentRow = row;
      const { blob } = await normalizeImageBlob(image);
      expect(convertToBlob).toHaveBeenCalledTimes(1);
      expect(blob.type).toBe('image/png');
    },
  );

  it('reads every row of the pixels once, some at a time', async () => {
    webpComesBackAs = 'image/png';
    decodedSize = { width: 2, height: 1000 };
    await normalizeImageBlob(image);
    expect(getImageData.mock.calls.map(([, y, , height]) => [y, height])).toEqual([
      [0, 256],
      [256, 256],
      [512, 256],
      [768, 232],
    ]);
  });

  it('gives the type the browser returns when JPEG is requested', async () => {
    webpComesBackAs = 'image/png';
    jpegComesBackAs = 'image/png';
    const { blob } = await normalizeImageBlob(image);
    expect(convertToBlob).toHaveBeenCalledTimes(2);
    expect(blob.type).toBe('image/png');
  });

  it.each(['image/bmp', ''])('fails when the browser returns the type "%s"', async (type) => {
    webpComesBackAs = type;
    await expect(normalizeImageBlob(image)).rejects.toBeInstanceOf(UnsupportedImageTypeError);
    expect(closeBitmap).toHaveBeenCalledTimes(1);
  });

  it('decodes with an Image what createImageBitmap refuses, where there is a document', async () => {
    const svg = new Blob(['<svg/>'], { type: 'image/svg+xml' });
    createImageBitmap.mockRejectedValueOnce(new Error('The source image could not be decoded'));
    const sources: string[] = [];
    vi.stubGlobal('document', {});
    vi.stubGlobal('FileReader', StubFileReader);
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 30;
        naturalHeight = 20;
        onload: (() => void) | null = null;
        set src(value: string) {
          sources.push(value);
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    expect(await normalizeImageBlob(svg)).toMatchObject({ width: 30, height: 20 });
    expect(sources).toEqual([`data:image/svg+xml;base64,${btoa('<svg/>')}`]);
  });
});

describe('normalizeImage', () => {
  it('gives the image and its size', async () => {
    const made = await normalizeImage(image);
    expect(made).toEqual({ blob: expect.any(Blob), width: 200, height: 100 });
  });

  it('throws unsupportedFormat for what cannot be decoded or encoded', async () => {
    const cause = new Error('The source image could not be decoded');
    createImageBitmap.mockRejectedValueOnce(cause);
    await expect(normalizeImage(image)).rejects.toMatchObject({
      name: 'DrawError',
      code: 'unsupportedFormat',
      details: { cause },
    });
    webpComesBackAs = 'image/bmp';
    await expect(normalizeImage(image)).rejects.toMatchObject({ code: 'unsupportedFormat' });
  });

  it('throws unsupportedFormat for what an Image cannot decode either', async () => {
    createImageBitmap.mockRejectedValueOnce(new Error('The source image could not be decoded'));
    vi.stubGlobal('document', {});
    vi.stubGlobal('FileReader', StubFileReader);
    vi.stubGlobal(
      'Image',
      class {
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onerror?.());
        }
      },
    );
    await expect(normalizeImage(new Blob(['text']))).rejects.toMatchObject({
      name: 'DrawError',
      code: 'unsupportedFormat',
    });
  });

  it('throws invalidInput for what is not a Blob', async () => {
    await expect(normalizeImage('data:image/png;base64,AAAA' as never)).rejects.toMatchObject({
      name: 'DrawError',
      code: 'invalidInput',
    });
  });
});

describe('readImageBlob', () => {
  /** A JPEG of 7 by 5 pixels, after segments of metadata of the length given */
  const jpeg = (metadata: number): Uint8Array<ArrayBuffer> => {
    const segments: number[] = [];
    for (let left = metadata; left > 0; left -= 65_000) {
      segments.push(0xff, 0xe1, 65_000 >> 8, 65_000 & 0xff, ...new Array(64_998).fill(0));
    }
    return new Uint8Array([0xff, 0xd8, ...segments, 0xff, 0xc0, 0, 17, 8, 0, 5, 0, 7, 3, 0]);
  };

  it.each([
    ['a PNG', pngHeader(30, 20), { mimeType: 'image/png', width: 30, height: 20 }],
    ['a JPEG', jpeg(0), { mimeType: 'image/jpeg', width: 7, height: 5 }],
    ['a JPEG after long metadata', jpeg(300_000), { mimeType: 'image/jpeg', width: 7, height: 5 }],
    ['a GIF', new Uint8Array([...Buffer.from('GIF89a'), 4, 0, 3, 0]), { width: 4, height: 3 }],
  ])('reads %s from the bytes, whatever the type of the Blob', async (_name, bytes, info) => {
    expect(await readImageBlob(new Blob([bytes], { type: 'image/svg+xml' }))).toMatchObject(info);
  });

  it.each([
    ['an SVG', new Uint8Array(Buffer.from('<svg/>'))],
    ['nothing', new Uint8Array()],
    ['a JPEG cut before its size', new Uint8Array([0xff, 0xd8])],
    ['a PNG cut before its size', pngHeader(30, 20).slice(0, 8)],
    ['a PNG of no pixels', pngHeader(0, 20)],
  ])('gives null for %s', async (_name, bytes) => {
    expect(await readImageBlob(new Blob([bytes], { type: 'image/png' }))).toBeNull();
  });
});
