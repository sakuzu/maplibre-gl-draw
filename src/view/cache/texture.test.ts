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
import { DecoderEndedError } from './bitmap-decoder.js';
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

  /** Fails the decodes asked for until none is asked for any more */
  async function failAll(): Promise<void> {
    await settle();
    while (decoder.pending.length > 0) {
      for (const decode of decoder.pending.splice(0)) decode.fail(new Error('no memory'));
      await settle();
    }
  }

  it('tries a level again when an image decoded before fails, then keeps the texture it has', async () => {
    const cache = new TextureCache(createGl().gl);
    const src = pngDataUrl(1024, 1024);
    await drawSettled(cache, { [src]: 0.25 });
    drawFrame(cache, { [src]: 1 });
    await failAll();
    expect(decoder.started).toBe(1 + 3);
    expect(drawFrame(cache, { [src]: 1 })).not.toContain(null);
    expect(cache.hasPendingWork).toBe(false);
    expect(cache.getImageError(src)).toBeNull();
    // Away from the level and back to it, with no other to be made: it is tried again
    await drawSettled(cache, { [src]: 0.25 });
    drawFrame(cache, { [src]: 1 });
    expect(decoder.started).toBe(5);
    await failAll();
    expect(decoder.started).toBe(7);
    // Another level is tried
    await drawSettled(cache, { [src]: 0.5 });
    expect(decoder.started).toBe(8);
    await drawSettled(cache, { [src]: 1 });
    expect(decoder.started).toBe(9);
  });

  it('decodes an image again whose Worker ended, though it was never decoded before', async () => {
    const cache = new TextureCache(createGl().gl);
    drawFrame(cache, { [PNG]: 1 });
    await settle();
    drawFrame(cache, { [PNG]: 1 });
    for (const decode of decoder.pending.splice(0)) decode.fail(new DecoderEndedError('ended'));
    await settle();
    expect(cache.getImageError(PNG)).toBeNull();
    expect(await drawSettled(cache, { [PNG]: 1 })).not.toContain(null);
    expect(decoder.started).toBe(2);
  });

  it('gives up an image that ends its Worker every time', async () => {
    const cache = new TextureCache(createGl().gl);
    drawFrame(cache, { [PNG]: 1 });
    for (let frame = 0; frame < 10; frame++) {
      await settle();
      for (const decode of decoder.pending.splice(0)) decode.fail(new DecoderEndedError('ended'));
      await settle();
      drawFrame(cache, { [PNG]: 1 });
    }
    expect(decoder.started).toBe(3);
    expect(cache.hasPendingWork).toBe(false);
    expect(cache.getImageError(PNG)?.message).toBe('ended');
  });

  it('gives up an image whose upload keeps throwing', async () => {
    const g = createGl();
    const cache = new TextureCache(
      new Proxy(g.gl, {
        get: (gl, name) =>
          name === 'texImage2D'
            ? () => {
                throw new Error('refused');
              }
            : Reflect.get(gl, name),
      }),
    );
    expect(await drawSettled(cache, { [PNG]: 1 })).toEqual([null]);
    expect(decoder.started).toBe(3);
    expect(cache.getImageError(PNG)?.message).toBe('refused');
    expect(decoder.open).toBe(0);
  });

  it('tells an image with no texture whose level is given up, and tries when it comes back', async () => {
    const ledger = new GpuLedger(GPU_FLOOR_BYTES + mipmappedTextureBytes(1024, 1024, 4));
    const cache = new TextureCache(createGl().gl, ledger);
    const [src, other] = [pngDataUrl(1024, 1024, 1), pngDataUrl(1024, 1024, 2)];
    await drawSettled(cache, { [src]: 1 });
    // Its texture goes for the other image
    await drawSettled(cache, { [other]: 1 });
    drawFrame(cache, { [src]: 1 });
    // One failure is not the end
    decoder.pending.splice(0)[0].fail(new Error('no memory'));
    await settle();
    expect(await drawSettled(cache, { [src]: 1 })).not.toContain(null);

    await drawSettled(cache, { [other]: 1 });
    drawFrame(cache, { [src]: 1 });
    await failAll();
    expect(drawFrame(cache, { [src]: 1 })).toEqual([null]);
    expect(cache.hasPendingWork).toBe(false);
    expect(cache.getImageError(src)?.message).toBe('no memory');
    // Away from the screen, and back
    drawFrame(cache, {});
    expect(await drawSettled(cache, { [src]: 1 })).not.toContain(null);
    expect(cache.getImageError(src)).toBeNull();
  });

  it('does not let an image that cannot be made smaller take the room of the others', async () => {
    const ledger = new GpuLedger(GPU_FLOOR_BYTES + mipmappedTextureBytes(1024, 1024, 4));
    let asked = false;
    const g = createGl();
    const cache = new TextureCache(g.gl, ledger, () => {
      asked = true;
    });
    const [a, b] = [pngDataUrl(1024, 1024, 1), pngDataUrl(1024, 1024, 2)];
    await drawSettled(cache, { [a]: 1 });
    drawFrame(cache, { [a]: 1, [b]: 1 });
    await settle();
    // Only the decodes of b end well
    for (asked = true; asked; ) {
      asked = false;
      drawFrame(cache, { [a]: 1, [b]: 1 });
      for (let turn = 0; turn < 8; turn++) {
        for (const decode of decoder.pending.splice(0)) {
          if (await decode.isOf(a)) decode.fail(new Error('no memory'));
          else await decode.finish();
        }
        await settle();
      }
    }
    expect(cache.hasPendingWork).toBe(false);
    const infos = drawFrame(cache, { [a]: 1, [b]: 1 });
    expect(infos[0]).toBeNull();
    expect(infos[1]).not.toBeNull();
    expect(g.uploads.at(-1)?.width).toBe(512);
    expect(decoder.open).toBe(0);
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

  it('settles within the limit, with frames only when it asks for them, whatever decode fails', async () => {
    let seed = 1;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 25; run++) {
      useDecoder(createFakeDecoder(run % 3 === 0));
      const ledger = new GpuLedger(GPU_FLOOR_BYTES + 2_000 + Math.floor(random() * 6_000_000));
      let asked = false;
      const cache = new TextureCache(createGl().gl, ledger, () => {
        asked = true;
      });
      const images = Array.from({ length: 8 }, (_, i) =>
        pngDataUrl(
          20 + Math.floor(random() * 3000),
          20 + Math.floor(random() * 3000),
          i,
          i % 2 === 0,
        ),
      );
      const turn = async (failures: number) => {
        for (const decode of decoder.pending.splice(0)) {
          if (random() < failures) decode.fail(new Error('no memory'));
          else await decode.finish();
        }
        await settle();
      };
      let drawn: Record<string, number> = {};
      for (let view = 0; view < 6; view++) {
        drawn = {};
        for (const src of images) if (random() < 0.6) drawn[src] = random() ** 3 * 2;
        // The view changes before all is done, but for the last time
        asked = true;
        for (let frame = 0; asked && frame < (view === 5 ? 400 : 3); frame++) {
          asked = false;
          drawFrame(cache, drawn);
          expect(ledger.outsideRowBytes).toBeLessThanOrEqual(ledger.shareBytes);
          await turn(0.4);
          while (!asked && decoder.pending.length > 0) await turn(0.4);
        }
      }
      expect({ run, asked, pending: cache.hasPendingWork, open: decoder.open }).toEqual({
        run,
        asked: false,
        pending: false,
        open: 0,
      });
    }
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
