// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the images the document does not hold, as the TextureCache draws them from the
 * external files: what is asked for while the map does not move, and when the GPU side is made again
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDecoder, type FakeDecoder } from '../../test-support/image-decoder.js';
import { pngHeader } from '../../test-support/images.js';
import { createCountingGL } from '../../test-utils.js';
import { ExternalFiles } from '../external-files.js';
import { GPU_FLOOR_BYTES, GpuLedger } from '../gpu-ledger.js';
import { TextureCache } from './texture.js';

const SIZE = { width: 1024, height: 512 };

let decoder: FakeDecoder;

beforeEach(() => {
  decoder = createFakeDecoder();
  vi.stubGlobal('createImageBitmap', decoder.createImageBitmap);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The files of a source that has every image, and the IDs it was asked for */
function filesWithAll(limits?: { files: number; bytes: number }) {
  const asked: string[] = [];
  const files = new ExternalFiles(() => {}, limits);
  const missing = new Set<string>();
  files.addSource({
    async getFile(id) {
      asked.push(id);
      return missing.has(id) ? undefined : new Blob([pngHeader(SIZE.width, SIZE.height)]);
    },
  });
  return { files, asked, lose: (id: string) => missing.add(id) };
}

function makeCache(files: ExternalFiles, ledger = new GpuLedger()): TextureCache {
  return new TextureCache(createCountingGL().gl, ledger, () => {}, files);
}

/** Draws frames of images until nothing is left to do, and gives the most files held in them */
async function drawSettled(cache: TextureCache, files: ExternalFiles, ids: string[], scale = 1) {
  let most = 0;
  for (let frame = 0; frame < 2000; frame++) {
    cache.beginFrame();
    const drawn = ids.map((id) => files.use(id));
    const infos = drawn.map((file) => cache.acquireImageTexture(file, () => scale, SIZE));
    cache.endFrame(Date.now());
    if (!cache.hasPendingWork) return { infos, most, drawn };
    await decoder.finishAll();
    most = Math.max(most, drawn.filter((file) => file.blob).length);
  }
  throw new Error('the images still have work after 2000 frames');
}

const idsOf = (count: number) => Array.from({ length: count }, (_, i) => `f${i}`);

describe('the images the document does not hold', () => {
  it('are all drawn past the most files held, each asked for once', async () => {
    const { files, asked } = filesWithAll();
    const cache = makeCache(files);
    const ids = idsOf(257);
    const { infos, most } = await drawSettled(cache, files, ids, 1 / 16);
    expect(infos).not.toContain(null);
    expect(most).toBe(256);
    expect(asked.sort()).toEqual([...ids].sort());

    // Nothing is asked for while the map stays as it is
    await drawSettled(cache, files, ids, 1 / 16);
    expect(asked).toHaveLength(257);
    cache.dispose();
    expect(decoder.open).toBe(0);
  });

  it('are asked for once too when they fit in the GPU memory at a coarser level only', async () => {
    const { files, asked } = filesWithAll({ files: 4, bytes: 1e9 });
    const ledger = new GpuLedger(GPU_FLOOR_BYTES + 6_000_000);
    const ids = idsOf(20);
    const { infos } = await drawSettled(makeCache(files, ledger), files, ids);
    expect(infos).not.toContain(null);
    expect(asked).toHaveLength(20);
  });

  it('are asked for again to be drawn larger, once their content was let go of', async () => {
    const { files, asked } = filesWithAll({ files: 1, bytes: 1e9 });
    const cache = makeCache(files);
    await drawSettled(cache, files, ['a', 'b'], 1 / 4);
    expect(asked).toEqual(['a', 'b']);
    await drawSettled(cache, files, ['a', 'b'], 1);
    // The content of one of them was held still
    expect(asked).toHaveLength(3);
  });

  it('are not asked for again when the GPU side is made again', async () => {
    const { files, asked } = filesWithAll();
    const first = makeCache(files);
    await drawSettled(first, files, ['a', 'b']);
    first.dispose();
    const { infos } = await drawSettled(makeCache(files), files, ['a', 'b']);
    expect(infos).not.toContain(null);
    expect(asked).toEqual(['a', 'b']);
  });

  it('are not waited for when no source has them', async () => {
    const { files, lose } = filesWithAll();
    lose('a');
    const { infos, drawn } = await drawSettled(makeCache(files), files, ['a']);
    expect(infos).toEqual([null]);
    expect(drawn[0].error?.code).toBe('notFound');
    // Nor when there is no source
    const none = new ExternalFiles(() => {});
    expect((await drawSettled(makeCache(none), none, ['a'])).infos).toEqual([null]);
  });

  it('stay drawn from the texture they have when their file is not to be had any more', async () => {
    const { files, lose } = filesWithAll({ files: 1, bytes: 1e9 });
    const cache = makeCache(files);
    await drawSettled(cache, files, ['a', 'b'], 1 / 4);
    lose('a');
    lose('b');
    const { infos } = await drawSettled(cache, files, ['a', 'b'], 1);
    expect(infos).not.toContain(null);
  });

  it('give up that texture when the others have no room beside it', async () => {
    const { files, lose } = filesWithAll({ files: 1, bytes: 1e9 });
    const ledger = new GpuLedger(GPU_FLOOR_BYTES + 6_000_000);
    const cache = makeCache(files, ledger);
    // Both whole, which takes 5.6 MB
    await drawSettled(cache, files, ['a', 'b']);
    expect(files.use('a').blob).toBeNull();
    lose('a');
    // One more leaves room beside the whole one, and five do not
    const few = await drawSettled(cache, files, ['a', 'b', ...idsOf(1)]);
    expect(few.infos).not.toContain(null);
    const { infos } = await drawSettled(cache, files, ['a', 'b', ...idsOf(5)]);
    expect(infos.map((info) => info !== null)).toEqual([false, ...Array(6).fill(true)]);
  });

  it.each([
    ['last', (old: string[], fresh: string[]) => [...fresh, ...old]],
    ['first', (old: string[], fresh: string[]) => [...old, ...fresh]],
  ])(
    'make room for the others when they are drawn %s, their content let go of',
    async (_, order) => {
      const { files } = filesWithAll({ files: 8, bytes: 1e9 });
      const cache = makeCache(files, new GpuLedger(GPU_FLOOR_BYTES + 56_200_000));
      // Whole, they take nearly all of the GPU memory
      const old = idsOf(20);
      await drawSettled(cache, files, old);
      // Others take the place of their contents, and leave the screen; their textures stay
      const others = Array.from({ length: 8 }, (_unused, i) => `o${i}`);
      await drawSettled(cache, files, others, 1 / 32);
      expect(old.filter((id) => files.use(id).blob)).toEqual([]);
      // They fit with these only when all of them are drawn smaller, more than are decoded at once
      const fresh = Array.from({ length: 60 }, (_unused, i) => `n${i}`);
      const { infos } = await drawSettled(cache, files, order(old, fresh));
      expect(infos).not.toContain(null);
    },
  );
});
