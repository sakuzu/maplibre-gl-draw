// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests of the validation of imported image data
 */

import { describe, expect, it, vi } from 'vitest';
import { normalizeImageBlob, UnsupportedImageTypeError } from '../../../shared/utils/image.js';
import { normalizeEmbeddedFile } from './embedded-file.js';

vi.mock('../../../shared/utils/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/utils/image.js')>()),
  normalizeImageBlob: vi.fn(async () => ({
    blob: new Blob([], { type: 'image/webp' }),
    width: 4096,
    height: 1024,
  })),
  blobToDataUrl: vi.fn(async () => 'data:image/webp;base64,UklGRg=='),
}));

function pngDataUrl(width: number, height: number): string {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

describe('normalizeEmbeddedFile', () => {
  it('keeps an image within the size limit as it is', async () => {
    const dataURL = pngDataUrl(100, 50);
    expect(await normalizeEmbeddedFile(dataURL, 'image/png')).toEqual({
      mimeType: 'image/png',
      dataURL,
    });
  });

  it('scales down an image larger than the texture limit', async () => {
    expect(await normalizeEmbeddedFile(pngDataUrl(16384, 4096), 'image/png')).toEqual({
      mimeType: 'image/webp',
      dataURL: 'data:image/webp;base64,UklGRg==',
    });
  });

  it('reports unsupportedFormat when the scaled-down result comes back in a type that is not accepted', async () => {
    vi.mocked(normalizeImageBlob).mockRejectedValueOnce(new UnsupportedImageTypeError('image/bmp'));
    expect(await normalizeEmbeddedFile(pngDataUrl(16384, 4096), 'image/png')).toMatchObject({
      code: 'unsupportedFormat',
      detail: 'cannot be stored: The browser returned an image of an unsupported type: image/bmp',
    });
  });

  it('reports invalidInput instead of throwing when the pixels cannot be decoded', async () => {
    const failure = new Error('Failed to load image');
    vi.mocked(normalizeImageBlob).mockRejectedValueOnce(failure);
    expect(await normalizeEmbeddedFile(pngDataUrl(16384, 4096), 'image/png')).toEqual({
      code: 'invalidInput',
      detail: 'cannot be decoded: Failed to load image',
      cause: failure,
    });
  });

  it('reports invalidInput for an external URL', async () => {
    expect(await normalizeEmbeddedFile('https://example.com/a.png', 'image/png')).toMatchObject({
      code: 'invalidInput',
    });
  });

  it('reports invalidInput for a declared MIME type that disagrees with the data', async () => {
    expect(await normalizeEmbeddedFile(pngDataUrl(10, 10), 'image/jpeg')).toMatchObject({
      code: 'invalidInput',
    });
    expect(await normalizeEmbeddedFile(pngDataUrl(10, 10), undefined)).toMatchObject({
      code: 'invalidInput',
    });
  });
});
