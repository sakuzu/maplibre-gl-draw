// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The EXIF orientation of an image: how a decode turns it
 */

/** The bytes of a JPEG read first: the metadata of nearly every one is in them */
const JPEG_HEAD_BYTES = 256 * 1024;

/** The tag of the orientation in the first directory of the EXIF data */
const ORIENTATION_TAG = 0x0112;

/**
 * Reads the EXIF orientation of a JPEG, a PNG or a WebP
 *
 * @returns 1 (as it is) to 8. From 5 on the width and the height are exchanged. 1 when the image
 *   has none, or it cannot be read
 */
export async function readOrientation(image: Blob): Promise<number> {
  const head = new DataView(await image.slice(0, 12).arrayBuffer());
  if (head.byteLength < 12) return 1;
  if (head.getUint16(0) !== 0xffd8) return (await orientationIn(image, findInChunks)) ?? 1;
  return (
    (await orientationIn(image.slice(0, JPEG_HEAD_BYTES), findInJpeg)) ??
    (image.size > JPEG_HEAD_BYTES ? await orientationIn(image, findInJpeg) : null) ??
    1
  );
}

/**
 * The orientation in some bytes of an image, 1 when it has none; null when the bytes end, or a
 * length leads out of them, before that is known
 *
 * @param find - Finds where the EXIF data begins (its TIFF header), or gives null for none. It
 *   throws when the bytes end first
 */
async function orientationIn(
  bytes: Blob,
  find: (view: DataView) => number | null,
): Promise<number | null> {
  const view = new DataView(await bytes.arrayBuffer());
  try {
    const exif = find(view);
    const orientation = exif === null ? 1 : readTiffOrientation(view, exif);
    return orientation >= 1 && orientation <= 8 ? orientation : 1;
  } catch {
    return null;
  }
}

/** Whether the bytes at a place are the ASCII text given */
function hasText(view: DataView, at: number, text: string): boolean {
  if (at + text.length > view.byteLength) return false;
  for (let i = 0; i < text.length; i++) {
    if (view.getUint8(at + i) !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** Where the EXIF data of a JPEG begins, or null when its pixels come first */
function findInJpeg(view: DataView): number | null {
  let at = 2;
  while (view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // The pixels, or the end
    if (marker === 0xda || marker === 0xd9) return null;
    // Markers without a length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    if (marker === 0xe1 && hasText(view, at + 4, 'Exif\0\0')) return at + 10;
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

/** Where the EXIF data of a PNG or of a WebP begins, or null */
function findInChunks(view: DataView): number | null {
  if (hasText(view, 0, '\x89PNG')) {
    // The length, the name, the data and the checksum
    for (let at = 8; at + 8 <= view.byteLength; at += 12 + view.getUint32(at)) {
      if (hasText(view, at + 4, 'eXIf')) return at + 8;
    }
  } else if (hasText(view, 8, 'WEBP')) {
    // The name, the length and the data, padded to an even length
    for (let at = 12; at + 8 <= view.byteLength; ) {
      if (hasText(view, at, 'EXIF')) {
        return hasText(view, at + 8, 'Exif\0\0') ? at + 14 : at + 8;
      }
      const length = view.getUint32(at + 4, true);
      at += 8 + length + (length % 2);
    }
  }
  return null;
}

/** The orientation in the first directory of a TIFF header (1 when it has none) */
function readTiffOrientation(view: DataView, tiff: number): number {
  const littleEndian = hasText(view, tiff, 'II');
  const directory = tiff + view.getUint32(tiff + 4, littleEndian);
  const entries = view.getUint16(directory, littleEndian);
  for (let i = 0; i < entries; i++) {
    const entry = directory + 2 + i * 12;
    if (view.getUint16(entry, littleEndian) === ORIENTATION_TAG) {
      return view.getUint16(entry + 8, littleEndian);
    }
  }
  return 1;
}
