// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Image processing utilities
 *
 * Converts an image into the WebP format, resizing it when necessary. A browser that cannot
 * encode WebP from a canvas returns another format (such as PNG). The image is then encoded as JPEG
 * when none of its pixels is transparent, and otherwise keeps the format the browser returned.
 *
 * The image is decoded by `createImageBitmap` and encoded by `OffscreenCanvas.convertToBlob`, so
 * that it works in a Worker, and does not hold the thread while the browser encodes.
 */

import {
  EMBEDDED_IMAGE_MIME_TYPES,
  type EmbeddedImageMimeType,
  imageTypeOfBytes,
} from './embedded-image.js';

/** An image made ready to be kept: at most 4,096 pixels on its longer side. */
export interface NormalizedImage {
  /** The image; its `type` is PNG, JPEG, WebP or GIF */
  blob: Blob;
  /** The size in pixels */
  width: number;
  height: number;
}

const WEBP_QUALITY = 0.95;

/** The quality of the JPEG an opaque image is encoded as when the browser cannot encode WebP */
const JPEG_QUALITY = 0.92;

/**
 * The error thrown when the canvas returns an image of a type the library does not accept
 *
 * A browser that cannot encode the requested type returns another one (usually PNG); one that
 * is not PNG / JPEG / WebP / GIF cannot be stored as an embedded image.
 */
export class UnsupportedImageTypeError extends Error {
  constructor(mimeType: string) {
    super(`The browser returned an image of an unsupported type: ${mimeType || '(none)'}`);
    this.name = 'UnsupportedImageTypeError';
  }
}

/** Whether a type is one the library accepts for an embedded image */
function isAcceptedType(type: string): type is EmbeddedImageMimeType {
  return (EMBEDDED_IMAGE_MIME_TYPES as readonly string[]).includes(type);
}

/**
 * Maximum size of an image
 * A value that accounts for the WebGL texture limit (modern GPUs support 4096 or more)
 */
export const MAX_IMAGE_SIZE = 4096;

/**
 * Tests whether the image needs to be resized and, when it does, computes the new size
 */
function calculateResizedDimensions(
  width: number,
  height: number,
  maxSize: number,
): { width: number; height: number; needsResize: boolean } {
  if (width <= maxSize && height <= maxSize) {
    return { width, height, needsResize: false };
  }

  const aspectRatio = width / height;
  let newWidth: number;
  let newHeight: number;

  if (width > height) {
    newWidth = maxSize;
    newHeight = Math.round(maxSize / aspectRatio);
  } else {
    newHeight = maxSize;
    newWidth = Math.round(maxSize * aspectRatio);
  }

  return { width: newWidth, height: newHeight, needsResize: true };
}

/**
 * Whether an image of this size has to be scaled down before it is used as a texture
 */
export function exceedsMaxImageSize(width: number, height: number): boolean {
  return width > MAX_IMAGE_SIZE || height > MAX_IMAGE_SIZE;
}

/**
 * Converts an image into the WebP format. When the browser cannot encode WebP, an image with no
 * transparent pixel is encoded as JPEG, and one with a transparent pixel keeps the format the
 * browser returns (such as PNG)
 * A large image is resized automatically
 *
 * @throws UnsupportedImageTypeError when the browser returns a type other than PNG / JPEG /
 *   WebP / GIF; an error of the browser when the image cannot be decoded
 */
export async function normalizeImageBlob(image: Blob): Promise<NormalizedImage> {
  // 1. Decode it (to get the dimensions)
  const decoded = await decodeImage(image);
  try {
    // 2. Decide whether it needs to be resized
    const { width, height } = calculateResizedDimensions(
      decoded.width,
      decoded.height,
      MAX_IMAGE_SIZE,
    );

    // 3. Draw it onto a canvas
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to get canvas 2d context');
    }
    // Settings for a high-quality resize
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, width, height);

    // 4. Convert into WebP. A browser that cannot encode WebP returns another type, so the type
    //    is read from what it returned rather than taken from the request
    let blob = await encode(canvas, 'image/webp', WEBP_QUALITY);

    // 5. When the browser cannot encode WebP, an opaque image is encoded as JPEG, which is far
    //    smaller than PNG for a photo. An image with a transparent pixel keeps the returned type,
    //    because JPEG would lose the transparency
    if (blob.type !== 'image/webp' && !(await hasTransparentPixel(ctx, width, height))) {
      blob = await encode(canvas, 'image/jpeg', JPEG_QUALITY);
    }
    return { blob, width, height };
  } finally {
    decoded.release();
  }
}

/** Encodes what a canvas holds, and checks the type the browser returned */
async function encode(canvas: OffscreenCanvas, type: string, quality: number): Promise<Blob> {
  const blob = await canvas.convertToBlob({ type, quality });
  if (!isAcceptedType(blob.type)) throw new UnsupportedImageTypeError(blob.type);
  return blob;
}

/** A decoded image, to be drawn onto a canvas */
interface DecodedImage {
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  /** Lets go of the pixels */
  release(): void;
}

/**
 * Decodes an image, turned as its EXIF orientation says
 *
 * `createImageBitmap` does not decode every image a page can show (an SVG, for one), so where
 * there is a document the image it refuses is decoded by an `Image`.
 */
async function decodeImage(image: Blob): Promise<DecodedImage> {
  try {
    const bitmap = await createImageBitmap(image, { imageOrientation: 'from-image' });
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    };
  } catch (error) {
    if (typeof document === 'undefined') throw error;
  }
  const element = await loadImage(await blobToDataUrl(image));
  return {
    source: element,
    width: element.naturalWidth,
    height: element.naturalHeight,
    release: () => {},
  };
}

/** The rows of pixels read at once by {@link hasTransparentPixel} */
const PIXEL_ROWS_PER_READ = 256;

/**
 * Whether any pixel drawn on the canvas is not fully opaque (alpha below 255)
 *
 * Stops at the first such pixel. The pixels are read some rows at a time, with a task given back
 * in between, so that a large image does not hold the thread.
 */
async function hasTransparentPixel(
  ctx: OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
): Promise<boolean> {
  for (let y = 0; y < height; y += PIXEL_ROWS_PER_READ) {
    if (y > 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const { data } = ctx.getImageData(0, y, width, Math.min(PIXEL_ROWS_PER_READ, height - y));
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true;
    }
  }
  return false;
}

/**
 * The type of an image read from its first bytes, whatever its `type` says; undefined when it is
 * not a PNG, JPEG, WebP or GIF
 */
export async function readImageBlobType(image: Blob): Promise<EmbeddedImageMimeType | undefined> {
  return imageTypeOfBytes(new Uint8Array(await image.slice(0, 12).arrayBuffer()));
}

/**
 * Converts a Blob into a data URL of its type
 */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read file as data URL'));
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Loads an image from a DataURL
 */
function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = dataUrl;
  });
}
