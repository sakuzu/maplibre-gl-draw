// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Images for the tests, which run without a browser: the bytes of headers, and the reading of a
 * Blob as a data URL
 */

/** The bytes of a PNG header of the size given: enough to be taken for a PNG */
export function pngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

/** What `blobToDataUrl` gives in a browser */
export async function dataUrlOf(blob: Blob): Promise<string> {
  const base64 = Buffer.from(await blob.arrayBuffer()).toString('base64');
  return `data:${blob.type || 'application/octet-stream'};base64,${base64}`;
}

/** A `FileReader` that reads a Blob as a data URL, for `vi.stubGlobal` */
export class StubFileReader {
  result: string | null = null;
  error: Error | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(blob: Blob): void {
    dataUrlOf(blob).then((url) => {
      this.result = url;
      this.onload?.();
    });
  }
}
