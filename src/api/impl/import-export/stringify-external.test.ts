// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.document.stringify` with `getFile`: the content of the images the document does not hold
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../../store/built-in/create-store.js';
import type { Feature, FileData } from '../../../store/types.js';
import { dataUrlOf, pngHeader, StubFileReader } from '../../../test-support/images.js';
import { createResourceDeps } from '../../../test-utils.js';
import type { DrawDocument } from '../../model.js';
import { parseGeoJSON, parseNative } from '../../model.js';
import { createBulkEdits } from '../bulk-edits.js';
import { createDocument } from '../document.js';
import { createDocumentAccess } from '../document-access.js';

const FORMATS = ['native', 'geojson'] as const;
type Format = (typeof FORMATS)[number];

beforeEach(() => {
  vi.stubGlobal('FileReader', StubFileReader);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A PNG told apart by its width */
const png = (width: number, type = 'image/png') => new Blob([pngHeader(width, 10)], { type });

/** A document of images, one per file named, whose files are only those held */
function instance(imageFiles: readonly string[], held: readonly FileData[] = []) {
  const rows = createStore();
  const store = createDocumentAccess(rows);
  const edits = createBulkEdits(store, rows, { schedule: (fn) => setImmediate(fn) });
  store.createLayer({
    id: 'l',
    name: 'l',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  for (const file of held) store.createFile(file);
  imageFiles.forEach((fileId, i) => {
    const feature: Feature = {
      id: `image-${i}`,
      type: 'Image',
      geometry: { type: 'Point', coordinates: [i, 0] },
      layerId: 'l',
      groupId: undefined,
      properties: { 'maplibre-gl-draw:imageFileId': fileId },
      style: {},
      visible: true,
      locked: false,
    };
    store.createFeature(feature);
  });
  return { store, edits, document: createDocument(createResourceDeps(store), { edits }) };
}

async function textOf(parts: AsyncIterable<string>): Promise<string> {
  let text = '';
  for await (const part of parts) text += part;
  return text;
}

const parse = (format: Format, text: string) =>
  format === 'native'
    ? parseNative(JSON.parse(text) as DrawDocument)
    : parseGeoJSON(JSON.parse(text));

describe.each(FORMATS)('stringify(%s) with getFile', (format) => {
  it('writes the content the document does not hold, which is read back', async () => {
    const held = { id: 'held', mimeType: 'image/png', dataURL: await dataUrlOf(png(1)) };
    const { document } = instance(['a', 'held', 'b'], [held]);
    const files: Record<string, Blob> = { a: png(2), b: png(3) };
    const getFile = vi.fn(async (id: string) => files[id]);
    const text = await textOf(document.stringify(format, { getFile }));
    expect(getFile.mock.calls).toEqual([['a'], ['b']]);
    const parsed = await parse(format, text);
    expect(parsed.skipped).toEqual([]);
    expect(parsed.features).toHaveLength(3);
    const urls = parsed.files.map((file) => file.dataURL).sort();
    expect(urls).toEqual([held.dataURL, await dataUrlOf(files.a), await dataUrlOf(files.b)].sort());
  });

  it('writes the ID alone for undefined, and when getFile is left out', async () => {
    const { document } = instance(['a', 'b']);
    const getFile = async (id: string) => (id === 'b' ? png(2) : undefined);
    const parsed = await parse(format, await textOf(document.stringify(format, { getFile })));
    expect(parsed.features).toHaveLength(2);
    expect(parsed.files).toHaveLength(1);
    const none = await textOf(document.stringify(format, { getFile: async () => undefined }));
    const without = await textOf(document.stringify(format));
    const timeless = (text: string) => text.replace(/"(created|modified)":"[^"]*"/g, '');
    expect(timeless(none)).toBe(timeless(without));
    expect(without).toContain('"maplibre-gl-draw:imageFileId":"a"');
  });

  it('asks for a file only when the part of the one before is read', async () => {
    const { document } = instance(['a', 'b', 'c']);
    const asked: string[] = [];
    const getFile = async (id: string) => {
      asked.push(id);
      return png(asked.length);
    };
    const written: string[] = [];
    for await (const part of document.stringify(format, { getFile })) {
      // A part holds the content of one image at most
      const contents = part.split('data:image/png;base64,').length - 1;
      expect(contents).toBeLessThanOrEqual(1);
      if (contents === 1) written.push(asked[written.length]);
      expect(asked).toEqual(written);
    }
    expect(written).toEqual(['a', 'b', 'c']);
  });

  it('writes the type of the bytes when the Blob has another', async () => {
    const { document } = instance(['a']);
    const getFile = async () => png(2, 'application/octet-stream');
    const parsed = await parse(format, await textOf(document.stringify(format, { getFile })));
    expect(parsed.files).toMatchObject([
      { mimeType: 'image/png', dataURL: await dataUrlOf(png(2)) },
    ]);
  });

  it('fails with the error of getFile', async () => {
    const { document } = instance(['a']);
    const failure = new Error('offline');
    const rejected = document.stringify(format, { getFile: () => Promise.reject(failure) });
    await expect(textOf(rejected)).rejects.toBe(failure);
    const thrown = document.stringify(format, {
      getFile: () => {
        throw failure;
      },
    });
    await expect(textOf(thrown)).rejects.toBe(failure);
  });

  it('fails for what is not an image of an accepted format', async () => {
    const { document } = instance(['a']);
    const svg = new Blob(['<svg/>'], { type: 'image/png' });
    await expect(
      textOf(document.stringify(format, { getFile: async () => svg })),
    ).rejects.toMatchObject({ name: 'DrawError', code: 'unsupportedFormat' });
    await expect(
      textOf(document.stringify(format, { getFile: async () => 'data:,' as never })),
    ).rejects.toMatchObject({ name: 'DrawError', code: 'invalidInput' });
  });

  it('fails for an image cut short, which a load would refuse the document for', async () => {
    const { document } = instance(['a']);
    const cut = png(2).slice(0, 8, 'image/png');
    await expect(
      textOf(document.stringify(format, { getFile: async () => cut })),
    ).rejects.toMatchObject({ name: 'DrawError', code: 'unsupportedFormat' });
  });

  it('writes a file the document takes in while files are read', async () => {
    const { document, store } = instance(['a', 'b']);
    const [a, b] = await Promise.all([png(2), png(3)].map(dataUrlOf));
    const getFile = vi.fn(async () => {
      store.createFile({ id: 'a', mimeType: 'image/png', dataURL: a });
      store.createFile({ id: 'b', mimeType: 'image/png', dataURL: b });
      return undefined;
    });
    const parsed = await parse(format, await textOf(document.stringify(format, { getFile })));
    expect(getFile.mock.calls).toEqual([['a']]);
    expect(parsed.files.map((file) => file.dataURL).sort()).toEqual([a, b].sort());
  });

  it('stops when the instance is destroyed while a file is read', async () => {
    const { document, edits } = instance(['a']);
    const getFile = async () => {
      edits.destroy();
      return png(2);
    };
    await expect(textOf(document.stringify(format, { getFile }))).rejects.toMatchObject({
      name: 'DrawError',
      code: 'invalidState',
    });
  });

  it('refuses a getFile that is not a function', () => {
    const { document } = instance([]);
    expect(() => document.stringify(format, { getFile: 'x' as never })).toThrowError(
      expect.objectContaining({ code: 'invalidInput' }),
    );
  });
});

it.each([
  ['once', 'native', 1],
  ['once for each', 'geojson', 2],
] as const)('asks %s for a file several images name in %s', async (_name, format, times) => {
  const { document } = instance(['a', 'a']);
  const getFile = vi.fn(async () => png(2));
  await textOf(document.stringify(format, { getFile }));
  expect(getFile).toHaveBeenCalledTimes(times);
});
