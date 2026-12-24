// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A `createImageBitmap` for the tests of the drawing, whose decodes the test finishes
 */

import { readImageBlob } from '../shared/utils/embedded-image.js';
import { pngHeader } from './images.js';

/** The EXIF data of an image to be turned a quarter clockwise: a directory of one entry */
export const TURNED_EXIF = [
  ...[0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8],
  ...[0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0],
];

const EXIF_CHUNK = [
  0,
  0,
  0,
  TURNED_EXIF.length,
  0x65,
  0x58,
  0x49,
  0x66,
  ...TURNED_EXIF,
  0,
  0,
  0,
  0,
];

/**
 * A PNG of a size, as a data URL: its header only
 *
 * @param salt - Tells images of the same size apart
 * @param turned - Whether its EXIF orientation says to turn it a quarter
 */
export function pngDataUrl(width: number, height: number, salt = 0, turned = false): string {
  const header = [...pngHeader(width, height)];
  // The bit depth to the interlace and the checksum, then a chunk of EXIF data (its orientation 6)
  const rest = turned ? [8, 6, 0, 0, 0, 0, 0, 0, 0, ...EXIF_CHUNK] : [];
  const bytes = [...header, ...rest, salt >> 8, salt & 0xff];
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}

/** Lets what waits on promises and on the reads of blobs go on */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A decode asked for, and not finished */
interface Decode {
  readonly options: ImageBitmapOptions;
  /** Whether it is the decode of an image given as a data URL */
  isOf(dataUrl: string): Promise<boolean>;
  finish(): Promise<void>;
  fail(error: Error): void;
}

/** What the images decoded by {@link createFakeDecoder} tell */
export interface FakeDecoder {
  /** To be put in the place of `createImageBitmap` */
  readonly createImageBitmap: typeof createImageBitmap;
  /** The decodes not finished */
  readonly pending: Decode[];
  /** The decodes asked for so far */
  readonly started: number;
  /** The bitmaps made and not closed */
  readonly open: number;
  /** Finishes the decodes until none is asked for any more */
  finishAll(): Promise<void>;
}

/**
 * A `createImageBitmap` whose decodes the test finishes. It gives a bitmap of the size the options
 * ask for, as a browser does: from one side, the other follows the image as it is turned
 *
 * @param turned - Whether the images are turned by their EXIF orientation
 */
export function createFakeDecoder(turned = false): FakeDecoder {
  const pending: Decode[] = [];
  let started = 0;
  let open = 0;

  const make = async (blob: Blob, options: ImageBitmapOptions): Promise<ImageBitmap> => {
    const info = await readImageBlob(blob);
    if (!info) throw new Error('not an image');
    const [width, height] = turned ? [info.height, info.width] : [info.width, info.height];
    const { resizeWidth, resizeHeight } = options;
    const w = resizeWidth ?? (resizeHeight ? Math.ceil((width * resizeHeight) / height) : width);
    const h = resizeHeight ?? (resizeWidth ? Math.ceil((height * resizeWidth) / width) : height);
    open++;
    let closed = false;
    return {
      width: w,
      height: h,
      close: () => {
        if (!closed) open--;
        closed = true;
      },
    };
  };

  return {
    createImageBitmap: ((blob: Blob, options: ImageBitmapOptions = {}) => {
      started++;
      return new Promise<ImageBitmap>((resolve, reject) => {
        pending.push({
          options,
          isOf: async (dataUrl) =>
            btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer()))) ===
            dataUrl.slice(dataUrl.indexOf(',') + 1),
          finish: () => make(blob, options).then(resolve, reject),
          fail: reject,
        });
      });
    }) as typeof createImageBitmap,
    pending,
    get started() {
      return started;
    },
    get open() {
      return open;
    },
    async finishAll() {
      await settle();
      while (pending.length > 0) {
        await Promise.all(pending.splice(0).map((decode) => decode.finish()));
        await settle();
      }
    },
  };
}
