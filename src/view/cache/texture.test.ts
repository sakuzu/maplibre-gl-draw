// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the image textures of TextureCache
 *
 * The GL context is shared with maplibre, so an image is uploaded only while rendering (in the
 * call that asks for it), with the unpack state set explicitly and given back afterwards.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFakeDecoder,
  type FakeDecoder,
  pngDataUrl,
  settle,
} from '../../test-support/image-decoder.js';
import { GPU_FLOOR_BYTES, GpuLedger, mipmappedTextureBytes } from '../gpu-ledger.js';
import { TextureCache, type TextureInfo } from './texture.js';

const PNG = pngDataUrl(64, 32);

/** An image drawn at its own size */
const whole = () => 1;

/** A GL that records the calls that matter here */
function createGl(maxTextureSize = 4096) {
  const calls: string[] = [];
  const pixelStore = new Map<string, boolean>([
    ['UNPACK_FLIP_Y_WEBGL', true],
    ['UNPACK_PREMULTIPLY_ALPHA_WEBGL', true],
  ]);
  const uploads: Array<{ width: number; height: number }> = [];
  let bound: unknown = 'maplibre-texture';
  let textures = 0;

  const gl = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined;
        if (/^[A-Z0-9_]+$/.test(prop)) return prop;
        switch (prop) {
          case 'createTexture':
            return () => {
              calls.push('createTexture');
              textures++;
              return { id: textures };
            };
          case 'getParameter':
            return (name: string) => {
              if (name === 'MAX_TEXTURE_SIZE') return maxTextureSize;
              if (name === 'TEXTURE_BINDING_2D') return bound;
              return pixelStore.get(name);
            };
          case 'pixelStorei':
            return (name: string, value: boolean) => {
              calls.push(`pixelStorei ${name}=${value}`);
              pixelStore.set(name, value);
            };
          case 'bindTexture':
            return (_target: unknown, texture: unknown) => {
              bound = texture;
            };
          case 'texImage2D':
            return (...args: unknown[]) => {
              calls.push(
                `texImage2D flipY=${pixelStore.get('UNPACK_FLIP_Y_WEBGL')} premultiply=${pixelStore.get('UNPACK_PREMULTIPLY_ALPHA_WEBGL')}`,
              );
              // An image, or the texel of the frame (its size and its bytes)
              const source = args[5] as { width: number; height: number };
              if (args.length === 6) uploads.push({ width: source.width, height: source.height });
            };
          case 'deleteTexture':
            return () => calls.push('deleteTexture');
          case 'generateMipmap':
            return () => calls.push('generateMipmap');
          default:
            return () => undefined;
        }
      },
    },
  ) as unknown as WebGL2RenderingContext;

  return {
    gl,
    calls,
    uploads,
    pixelStore,
    bound: () => bound,
    textures: () => textures,
  };
}

describe('TextureCache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is created without touching the DOM', () => {
    vi.stubGlobal('document', undefined);
    expect(() => new TextureCache(createGl().gl)).not.toThrow();
  });
});

describe('TextureCache images', () => {
  let decoder: FakeDecoder;

  /** Puts another decoder in the place of `createImageBitmap` */
  function useDecoder(next: FakeDecoder): void {
    decoder = next;
    vi.stubGlobal('createImageBitmap', next.createImageBitmap);
  }

  beforeEach(() => useDecoder(createFakeDecoder()));

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Draws a frame of images, each at a scale */
  function drawFrame(cache: TextureCache, drawn: Record<string, number>): (TextureInfo | null)[] {
    cache.beginFrame();
    const infos = Object.entries(drawn).map(([src, scale]) =>
      cache.acquireImageTexture(src, () => scale),
    );
    cache.endFrame(Date.now());
    return infos;
  }

  /** Draws frames of images until nothing is left to do */
  async function drawSettled(cache: TextureCache, drawn: Record<string, number>) {
    for (let frame = 0; frame < 500; frame++) {
      const infos = drawFrame(cache, drawn);
      if (!cache.hasPendingWork) return infos;
      await decoder.finishAll();
    }
    throw new Error('the images still have work after 500 frames');
  }

  it('decodes once per src and touches no GL until a render asks again', async () => {
    const g = createGl();
    const requestFrame = vi.fn();
    const cache = new TextureCache(g.gl, new GpuLedger(), requestFrame);

    cache.beginFrame();
    expect(cache.acquireImageTexture(PNG, whole)).toBeNull();
    expect(cache.acquireImageTexture(PNG, whole)).toBeNull();
    cache.endFrame(Date.now());
    await settle();
    // The size is read: a frame is asked for, which starts the decode
    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(drawFrame(cache, { [PNG]: 1 })).toEqual([null]);
    expect(decoder.started).toBe(1);

    const calls = g.calls.length;
    await decoder.finishAll();
    expect(requestFrame).toHaveBeenCalledTimes(2);
    expect(g.calls).toHaveLength(calls);

    const [info] = drawFrame(cache, { [PNG]: 1 });
    expect(info).toMatchObject({ width: 64, height: 32 });
    expect(g.textures()).toBe(1);
    // Cached from then on, and the decoded image is let go of
    expect(drawFrame(cache, { [PNG]: 1 })[0]?.texture).toBe(info?.texture);
    expect(g.textures()).toBe(1);
    expect(decoder.started).toBe(1);
    expect(decoder.open).toBe(0);
  });

  it('asks for a decode with straight alpha, turned as the image says', async () => {
    const cache = new TextureCache(createGl().gl);
    drawFrame(cache, { [PNG]: 0.5 });
    await settle();
    drawFrame(cache, { [PNG]: 0.5 });
    expect(decoder.pending[0].options).toMatchObject({
      premultiplyAlpha: 'none',
      imageOrientation: 'from-image',
      resizeWidth: 32,
      resizeHeight: 16,
    });
  });

  it('uploads straight and not premultiplied, and gives the pixel store and binding back', async () => {
    const g = createGl();
    const cache = new TextureCache(g.gl);
    await drawSettled(cache, { [PNG]: 1 });

    expect(g.calls).toContain('texImage2D flipY=false premultiply=false');
    expect(g.pixelStore.get('UNPACK_FLIP_Y_WEBGL')).toBe(true);
    expect(g.pixelStore.get('UNPACK_PREMULTIPLY_ALPHA_WEBGL')).toBe(true);
    expect(g.bound()).toBe('maplibre-texture');
    expect(g.calls).toContain('generateMipmap');
  });

  it('drops a decode that finishes after dispose', async () => {
    const g = createGl();
    const cache = new TextureCache(g.gl);
    drawFrame(cache, { [PNG]: 1 });
    await settle();
    drawFrame(cache, { [PNG]: 1 });
    expect(decoder.pending).toHaveLength(1);
    cache.dispose();
    await decoder.finishAll();

    expect(g.textures()).toBe(0);
    expect(decoder.open).toBe(0);
  });

  it('scales an image larger than MAX_TEXTURE_SIZE down to fit', async () => {
    const g = createGl(1024);
    const cache = new TextureCache(g.gl);
    const [info] = await drawSettled(cache, { [pngDataUrl(4000, 2000)]: 1 });

    expect(g.uploads).toEqual([{ width: 1000, height: 500 }]);
    // The info keeps the size of the image itself (its display size is derived from it)
    expect(info).toMatchObject({ width: 4000, height: 2000 });
  });

  it('makes a texture of the size drawn, and another only when the size changes enough', async () => {
    const g = createGl();
    const cache = new TextureCache(g.gl);
    const src = pngDataUrl(1024, 1024);
    await drawSettled(cache, { [src]: 0.25 });
    // A little smaller, and back: nothing is made
    await drawSettled(cache, { [src]: 0.2 });
    await drawSettled(cache, { [src]: 0.125 });
    await drawSettled(cache, { [src]: 0.25 });
    expect(g.uploads).toEqual([{ width: 256, height: 256 }]);

    // Larger: drawn from the texture it has until the larger one is decoded
    const [before] = drawFrame(cache, { [src]: 0.3 });
    expect(before).not.toBeNull();
    expect(cache.hasPendingWork).toBe(true);
    await drawSettled(cache, { [src]: 0.3 });
    // Two levels smaller
    await drawSettled(cache, { [src]: 0.12 });
    expect(g.uploads.map((upload) => upload.width)).toEqual([256, 512, 128]);
  });

  it('takes the largest of the draws of an image in a frame', async () => {
    const g = createGl();
    const cache = new TextureCache(g.gl);
    const src = pngDataUrl(1024, 1024);
    for (let frame = 0; frame < 4; frame++) {
      cache.beginFrame();
      for (const scale of [0.1, 0.5, 0.2]) cache.acquireImageTexture(src, () => scale);
      cache.endFrame(Date.now());
      await decoder.finishAll();
    }
    expect(g.uploads).toEqual([{ width: 512, height: 512 }]);
  });

  it('gives the size of an image as its EXIF orientation turns it', async () => {
    useDecoder(createFakeDecoder(true));
    const g = createGl();
    const cache = new TextureCache(g.gl);
    const [info] = await drawSettled(cache, { [pngDataUrl(400, 200, 0, true)]: 0.5 });
    expect(info).toMatchObject({ width: 200, height: 400 });
    expect(g.uploads).toEqual([{ width: 100, height: 200 }]);
    expect(decoder.open).toBe(0);
  });

  it('draws 200 large images together within the limit, each from a texture', async () => {
    const g = createGl();
    const ledger = new GpuLedger();
    const cache = new TextureCache(g.gl, ledger);
    const drawn: Record<string, number> = {};
    for (let i = 0; i < 200; i++) drawn[pngDataUrl(4096, 4096, i)] = 1;

    let peak = 0;
    const record = ledger.record.bind(ledger);
    vi.spyOn(ledger, 'record').mockImplementation((...args) => {
      record(...args);
      peak = Math.max(peak, ledger.outsideRowBytes);
    });
    const infos = await drawSettled(cache, drawn);

    expect(infos.every((info) => info !== null)).toBe(true);
    expect(peak).toBeLessThanOrEqual(ledger.shareBytes);
    // All at the same level
    expect(new Set(g.uploads.map((upload) => upload.width))).toEqual(new Set([128]));
    expect(decoder.open).toBe(0);
  });

  it('makes the images already drawn smaller for the ones that come, and larger again', async () => {
    const g = createGl();
    const ledger = new GpuLedger(GPU_FLOOR_BYTES + mipmappedTextureBytes(1024, 1024, 4));
    const cache = new TextureCache(g.gl, ledger);
    const [a, b] = [pngDataUrl(1024, 1024, 1), pngDataUrl(1024, 1024, 2)];
    await drawSettled(cache, { [a]: 1 });
    expect(await drawSettled(cache, { [a]: 1, [b]: 1 })).not.toContain(null);
    expect(g.uploads.map((upload) => upload.width)).toEqual([1024, 512, 512]);
    await drawSettled(cache, { [a]: 1 });
    expect(g.uploads.at(-1)?.width).toBe(1024);
  });

  it('uploads a bounded number of pixels in a frame, and asks for another frame', async () => {
    const g = createGl();
    const requestFrame = vi.fn();
    const cache = new TextureCache(g.gl, new GpuLedger(), requestFrame);
    const drawn: Record<string, number> = {};
    for (let i = 0; i < 3; i++) drawn[pngDataUrl(1500, 1500, i)] = 1;
    drawFrame(cache, drawn);
    await settle();
    drawFrame(cache, drawn);
    // The three are decoded before a frame
    await Promise.all(decoder.pending.splice(0).map((decode) => decode.finish()));
    await settle();
    requestFrame.mockClear();

    drawFrame(cache, drawn);
    expect(g.uploads).toHaveLength(1);
    expect(requestFrame).toHaveBeenCalled();
    drawFrame(cache, drawn);
    expect(g.uploads).toHaveLength(2);
  });

  it('has work while an image is made, and none for one that failed or has no room', async () => {
    const ledger = new GpuLedger(GPU_FLOOR_BYTES + 100);
    const cache = new TextureCache(createGl().gl, ledger);
    expect(cache.hasPendingWork).toBe(false);
    drawFrame(cache, { [PNG]: 1 });
    expect(cache.hasPendingWork).toBe(true);
    await settle();
    expect(cache.hasPendingWork).toBe(true);
    // No room
    expect(drawFrame(cache, { [PNG]: 1 })).toEqual([null]);
    expect(cache.hasPendingWork).toBe(false);
    expect(cache.getImageError(PNG)).toBeNull();

    ledger.limitBytes = GPU_FLOOR_BYTES + 1_000_000;
    drawFrame(cache, { [PNG]: 1 });
    expect(cache.hasPendingWork).toBe(true);
    decoder.pending[0].fail(new Error('broken'));
    await settle();
    expect(cache.hasPendingWork).toBe(false);
    // An image no longer drawn is not waited for
    drawFrame(cache, { [pngDataUrl(10, 10)]: 1 });
    drawFrame(cache, {});
    expect(cache.hasPendingWork).toBe(false);
  });

  it('forgets an image not drawn for a while, and makes it again', async () => {
    const g = createGl();
    const cache = new TextureCache(g.gl);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await drawSettled(cache, { [PNG]: 1 });
    now.mockReturnValue(1_031_000);
    drawFrame(cache, {});
    expect(g.calls.filter((call) => call === 'deleteTexture')).toHaveLength(1);
    expect(await drawSettled(cache, { [PNG]: 1 })).not.toContain(null);
  });

  it('keeps the images on the screen of a map that drew no frame for a while', async () => {
    const g = createGl();
    const cache = new TextureCache(g.gl);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await drawSettled(cache, { [PNG]: 1 });
    now.mockReturnValue(9_000_000);
    expect(drawFrame(cache, { [PNG]: 1 })).not.toContain(null);
    expect(g.textures()).toBe(1);
  });

  it('does not decode a failed src again every frame', async () => {
    const requestFrame = vi.fn();
    const cache = new TextureCache(createGl().gl, new GpuLedger(), requestFrame);
    drawFrame(cache, { [PNG]: 1 });
    await settle();
    drawFrame(cache, { [PNG]: 1 });
    requestFrame.mockClear();
    decoder.pending[0].fail(new Error('broken'));
    await settle();

    // A frame is asked for, so that the failure is told and the frame of the image drawn
    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(drawFrame(cache, { [PNG]: 1 })).toEqual([null]);
    await settle();
    expect(decoder.started).toBe(1);
    expect(cache.getImageError(PNG)?.message).toBe('broken');
  });

  it('keeps the texture of an image when a decode at another level fails, and tries again', async () => {
    const cache = new TextureCache(createGl().gl);
    const src = pngDataUrl(1024, 1024);
    await drawSettled(cache, { [src]: 0.25 });
    drawFrame(cache, { [src]: 1 });
    decoder.pending.splice(0)[0].fail(new Error('no memory'));
    await settle();
    // Drawn from the texture it has, with nothing to wait for
    expect(await drawSettled(cache, { [src]: 1 })).not.toContain(null);
    expect(cache.getImageError(src)).toBeNull();
    expect(decoder.started).toBe(2);
    // The size changes: it is decoded
    await drawSettled(cache, { [src]: 0.9 });
    expect(decoder.started).toBe(3);
  });

  it('draws every frame it needs by asking for it', async () => {
    const drawn: Record<string, number> = {};
    for (let i = 0; i < 12; i++) drawn[pngDataUrl(1500, 1000 + i, i, i % 3 === 0)] = 1;
    let asked = true;
    const cache = new TextureCache(createGl().gl, new GpuLedger(), () => {
      asked = true;
    });
    let frames = 0;
    for (; asked && frames < 200; frames++) {
      asked = false;
      drawFrame(cache, drawn);
      await decoder.finishAll();
    }
    expect(frames).toBeLessThan(200);
    expect(cache.hasPendingWork).toBe(false);
    expect(drawFrame(cache, drawn)).not.toContain(null);
  });

  it('refuses a src that is not an embedded image', async () => {
    const cache = new TextureCache(createGl().gl);
    const src = 'https://example.com/a.png';
    drawFrame(cache, { [src]: 1 });
    await settle();
    expect(decoder.started).toBe(0);
    expect(cache.getImageError(src)).toBeInstanceOf(Error);
  });

  it('fails an image whose size cannot be read', async () => {
    const cache = new TextureCache(createGl().gl);
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    drawFrame(cache, { [src]: 1 });
    await settle();
    expect(decoder.started).toBe(0);
    expect(cache.getImageError(src)).toBeInstanceOf(Error);
  });

  it('makes the texture of the frame once, records it, and gives it back', () => {
    const g = createGl();
    const ledger = new GpuLedger();
    const cache = new TextureCache(g.gl, ledger);
    const texture = cache.acquireFrameTexture();
    expect(cache.acquireFrameTexture()).toBe(texture);
    expect(g.textures()).toBe(1);
    expect(ledger.partOf(texture)).toBe('imageQuads');
    expect(ledger.snapshot().textureBytes).toBe(4);
    cache.dispose();
    expect(ledger.snapshot().objects).toBe(0);
  });
});
