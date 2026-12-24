// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for `draw.extensions.fileProviders` through an instance that draws: which images are asked
 * for, the events, and what stays out of the document
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFakeDecoder,
  type FakeDecoder,
  pngDataUrl,
} from '../../test-support/image-decoder.js';
import { pngHeader } from '../../test-support/images.js';
import { createParityMap } from '../../test-utils.js';
import { createDraw, type Draw } from '../draw.js';
import type { DrawEvents } from '../events.js';
import type { PluginContext } from '../extension/context.js';

let decoder: FakeDecoder;
let map: ReturnType<typeof createParityMap>;
let draw: Draw;
let layerId: string;
let failed: DrawEvents['image.failed'][];
let asked: string[];
let images: Map<string, Blob>;
/** The listeners of the canvas, by event */
let canvasListeners: Map<string, () => void>;

const png = () => new Blob([pngHeader(64, 32)]);

const provider = {
  name: 'storage',
  async getFile(id: string) {
    asked.push(id);
    return images.get(id);
  },
};

beforeEach(() => {
  decoder = createFakeDecoder();
  vi.stubGlobal('createImageBitmap', decoder.createImageBitmap);
  map = createParityMap({ drawing: true });
  canvasListeners = new Map();
  const canvas = map.map.getCanvas();
  const listen = canvas.addEventListener.bind(canvas);
  canvas.addEventListener = ((type: string, listener: () => void) => {
    canvasListeners.set(type, listener);
    listen(type as 'click', listener);
  }) as typeof canvas.addEventListener;
  draw = createDraw(map.map);
  layerId = draw.layers.create({ name: 'images' })?.id ?? '';
  failed = [];
  asked = [];
  images = new Map();
  draw.on('image.failed', (payload) => failed.push(payload));
});

afterEach(() => {
  draw.destroy();
  vi.unstubAllGlobals();
});

function placeImage(id: string, fileId: string, at: [number, number] = [0, 0]): void {
  draw.features.create({
    id,
    type: 'Image',
    geometry: { type: 'Point', coordinates: at },
    layerId,
    properties: {
      'maplibre-gl-draw:imageFileId': fileId,
      'maplibre-gl-draw:imageWidth': 64,
      'maplibre-gl-draw:imageHeight': 32,
      'maplibre-gl-draw:createdZoom': map.map.getZoom(),
    },
  });
}

/** Draws until there is nothing left to do */
async function drawSettled(): Promise<void> {
  for (let frame = 0; frame < 30; frame++) {
    map.render();
    await decoder.finishAll();
  }
  expect(draw.hasPendingWork()).toBe(false);
}

/** Adds a plugin, and gives its context */
function pluginContext(): PluginContext {
  let context: PluginContext | null = null;
  draw.extensions.plugins.add({
    name: 'probe',
    onAdd: (given) => {
      context = given;
    },
  });
  if (!context) throw new Error('the plugin has no context');
  return context;
}

describe('draw.extensions.fileProviders', () => {
  it('is asked for the images on the screen only, once per file', async () => {
    images.set('one', png());
    draw.extensions.fileProviders.add(provider);
    placeImage('a', 'one');
    placeImage('b', 'one', [1, 1]);
    placeImage('far', 'two', [120, 60]);
    await drawSettled();
    expect(asked).toEqual(['one']);
    expect(decoder.started).toBe(1);
    expect(failed).toEqual([]);
  });

  it('leaves the document as it is', async () => {
    images.set('one', png());
    draw.extensions.fileProviders.add(provider);
    placeImage('a', 'one');
    const read = () => {
      const { created, modified, ...rest } = draw.document.toJSON() as object as Record<
        string,
        unknown
      >;
      return rest;
    };
    const before = read();
    const changed = vi.fn();
    draw.on('document.changed', changed);
    await drawSettled();
    expect(decoder.started).toBe(1);
    expect(changed).not.toHaveBeenCalled();
    expect(read()).toEqual(before);
  });

  it('draws the file the document takes in meanwhile', async () => {
    let arrive: (blob: Blob) => void = () => {};
    draw.extensions.fileProviders.add({
      name: 'slow',
      getFile: () =>
        new Promise((resolve) => {
          arrive = resolve;
        }),
    });
    placeImage('a', 'one');
    map.render();
    await decoder.finishAll();
    expect(draw.hasPendingWork()).toBe(true);

    const embedded = pngDataUrl(64, 32, 7);
    const started = vi.spyOn(globalThis, 'createImageBitmap');
    draw.getStore().createFile({ id: 'one', mimeType: 'image/png', dataURL: embedded });
    await drawSettled();
    arrive(png());
    await drawSettled();
    expect(started).toHaveBeenCalledTimes(1);
    const blob = started.mock.calls[0][0] as Blob;
    expect(blob.size).toBe(26);
  });

  it('tells of each feature of a file nobody has once, and asks again when invalidated', async () => {
    draw.extensions.fileProviders.add(provider);
    placeImage('a', 'one');
    placeImage('b', 'one', [1, 1]);
    placeImage('c', 'two', [-1, 1]);
    await drawSettled();
    expect(failed.map(({ featureId }) => featureId).sort()).toEqual(['a', 'b', 'c']);
    for (const { source, error } of failed) {
      expect([source, error.code]).toEqual(['image', 'notFound']);
    }
    expect(asked.sort()).toEqual(['one', 'two']);

    const context = pluginContext();
    asked = [];
    context.invalidate({ type: 'Point' });
    await drawSettled();
    expect(asked).toEqual([]);
    context.invalidate({ ids: ['c', 'none'] });
    await drawSettled();
    expect(asked).toEqual(['two']);
    context.invalidate({ type: 'Image' });
    await drawSettled();
    expect(asked.sort()).toEqual(['one', 'two', 'two']);
    expect(failed).toHaveLength(3);

    images.set('one', png());
    context.invalidate();
    await drawSettled();
    expect(decoder.started).toBe(1);
    expect(failed).toHaveLength(3);
  });

  it('asks a provider added later, and one a plugin adds until it is removed', async () => {
    placeImage('a', 'one');
    await drawSettled();
    expect(failed).toEqual([]);
    draw.extensions.fileProviders.add({ name: 'empty', getFile: async () => undefined });
    await drawSettled();
    expect(failed).toHaveLength(1);

    images.set('one', png());
    const context = pluginContext();
    context.extensions.fileProviders.add(provider);
    await drawSettled();
    expect(asked).toEqual(['one']);
    expect(decoder.started).toBe(1);
    draw.extensions.plugins.remove('probe');
    expect(draw.extensions.fileProviders.list()).toEqual(['empty']);
  });

  it('is not asked again when the GPU resources are made again', async () => {
    images.set('one', png());
    draw.extensions.fileProviders.add(provider);
    placeImage('a', 'one');
    placeImage('b', 'missing', [1, 1]);
    await drawSettled();
    expect(asked).toEqual(['one', 'missing']);
    canvasListeners.get('webglcontextlost')?.();
    canvasListeners.get('webglcontextrestored')?.();
    await drawSettled();
    // The texture is made again from the content held
    expect(decoder.started).toBe(2);
    expect(asked).toEqual(['one', 'missing']);
    expect(failed).toHaveLength(1);
  });
});
