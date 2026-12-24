// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `normalizeImage`: an image made ready to be kept, without a drawing
 */

import { type NormalizedImage, normalizeImageBlob } from '../shared/utils/image.js';
import { DrawError } from './errors.js';

export type { NormalizedImage };

/**
 * Makes an image ready to be kept, as `document.load` does with an image file: one larger than
 * 4,096 pixels on its longer side is scaled down to it, and the image is encoded as WebP. A
 * browser that cannot encode WebP gives JPEG for an image without a transparent pixel, and PNG
 * for the others. Safari holds the thread that calls it for some tenths of a second for a large
 * image: call it in a Worker to avoid that. An SVG cannot be decoded in a Worker.
 *
 * @param image - The image, in any format the browser decodes
 * @returns The image and its size in pixels
 * @throws `DrawError` with the code `invalidInput` when it is not a `Blob`, or
 *   `unsupportedFormat` when it cannot be decoded, or encoded
 */
export async function normalizeImage(image: Blob): Promise<NormalizedImage> {
  if (!(image instanceof Blob)) throw new DrawError('invalidInput', 'The image must be a Blob');
  try {
    return await normalizeImageBlob(image);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DrawError('unsupportedFormat', `The image cannot be read: ${message}`, {
      cause: error,
    });
  }
}
