// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the drawing of the Image features: the frame in the place of an image with no texture,
 * and how large an image is told to be on the screen
 */

import type { Map as MapLibreMap, ProjectionData } from 'maplibre-gl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPixelRatioSource, type PixelRatioInput } from '../../shared/utils/pixel-ratio.js';
import type { Feature, FileData } from '../../store/types.js';
import type { ImageScaleFn, TextureCache, TextureInfo } from '../cache/texture.js';
import type { QuadShader, QuadVertices } from '../shaders/quad.js';
import { ImageRenderer } from './image.js';

const FRAME = { name: 'frame' } as unknown as WebGLTexture;
const PICTURE = { name: 'picture' } as unknown as WebGLTexture;
const SIZE = { width: 400, height: 200 };

let info: TextureInfo | null;
let error: Error | null;
let scaleOf: ImageScaleFn | null;
let file: FileData | undefined;
let quads: { vertices: QuadVertices; texture: WebGLTexture; opacity: number }[];
let pitch: number;
let globe: boolean;
let centerLatitude: number;
/** The size of the view */
let view: { clientWidth: number; clientHeight: number };
/** Pixels of the screen per degree, on a pitched map */
let pixelsPerDegree: number;
const onError = vi.fn();

beforeEach(() => {
  info = null;
  error = null;
  scaleOf = null;
  file = { id: 'file', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' };
  quads = [];
  pitch = 0;
  globe = false;
  centerLatitude = 0;
  view = { clientWidth: 1e9, clientHeight: 1e9 };
  pixelsPerDegree = 1;
  onError.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

function makeRenderer(pixelRatio: PixelRatioInput = 1): ImageRenderer {
  const cache = {
    acquireImageTexture: (_src: string, fn: ImageScaleFn) => {
      scaleOf = fn;
      return info;
    },
    getImageError: () => error,
    acquireFrameTexture: () => FRAME,
  } as unknown as TextureCache;
  const shader = {
    draw: (vertices: QuadVertices, texture: WebGLTexture, opacity: number) =>
      quads.push({ vertices, texture, opacity }),
  } as unknown as QuadShader;
  const map = {
    getPitch: () => pitch,
    getCenter: () => ({ lng: 0, lat: centerLatitude }),
    getProjection: () => ({ type: globe ? 'globe' : 'mercator' }),
    getCanvas: () => view,
    transform: { tileSize: 512 },
    project: ([lng, lat]: [number, number]) => ({
      x: lng * pixelsPerDegree,
      y: lat * pixelsPerDegree,
      dist(other: { x: number; y: number }) {
        return Math.hypot(other.x - this.x, other.y - this.y);
      },
    }),
  } as unknown as MapLibreMap;
  return new ImageRenderer(map, {} as never, cache, shader, () => file, onError, pixelRatio);
}

function imageFeature(properties: Record<string, unknown> = {}): Feature {
  return {
    id: 'image',
    type: 'Image',
    geometry: { type: 'Point', coordinates: [139.7, 35.7] },
    layerId: 'l1',
    groupId: undefined,
    properties: {
      'maplibre-gl-draw:imageFileId': 'file',
      'maplibre-gl-draw:imageWidth': 400,
      'maplibre-gl-draw:imageHeight': 200,
      'maplibre-gl-draw:createdZoom': 12,
      'maplibre-gl-draw:rotation': 30,
      'maplibre-gl-draw:scale': 1.5,
      ...properties,
    },
    locked: false,
    visible: true,
    style: { imageOpacity: 0.5 },
  };
}

const draw = (renderer: ImageRenderer, feature: Feature, zoom = 12) =>
  renderer.draw(feature, {} as ProjectionData, zoom, 0.5);

describe('the frame in the place of an image', () => {
  it('lies where the image does, with its opacity', () => {
    const renderer = makeRenderer();
    draw(renderer, imageFeature());
    info = { texture: PICTURE, ...SIZE };
    draw(renderer, imageFeature());

    expect(quads.map((quad) => quad.texture)).toEqual([FRAME, PICTURE]);
    expect(quads[0].vertices).toEqual(quads[1].vertices);
    expect(quads.map((quad) => quad.opacity)).toEqual([0.25, 0.25]);
  });

  it('is drawn for an image that is not in the document, and for one that failed', () => {
    const renderer = makeRenderer();
    file = undefined;
    draw(renderer, imageFeature());
    file = { id: 'file', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' };
    error = new Error('broken');
    draw(renderer, imageFeature());
    expect(quads.map((quad) => quad.texture)).toEqual([FRAME, FRAME]);
  });

  it('is not drawn while the size is not known, and the image is', () => {
    const renderer = makeRenderer();
    const feature = imageFeature({ 'maplibre-gl-draw:imageHeight': undefined });
    draw(renderer, feature);
    expect(quads).toEqual([]);
    info = { texture: PICTURE, ...SIZE };
    draw(renderer, feature);
    expect(quads.map((quad) => quad.texture)).toEqual([PICTURE]);
  });
});

describe('the failure of an image', () => {
  it('is told once, after the frame, and not for an image not in the document', async () => {
    const renderer = makeRenderer();
    file = undefined;
    draw(renderer, imageFeature());
    await Promise.resolve();
    expect(onError).not.toHaveBeenCalled();

    file = { id: 'file', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' };
    error = new Error('broken');
    draw(renderer, imageFeature());
    expect(onError).not.toHaveBeenCalled();
    draw(renderer, imageFeature());
    await Promise.resolve();
    expect(onError.mock.calls).toEqual([['image', error]]);
  });
});

describe('how large an image is on the screen', () => {
  it('follows the zoom, the scale and the pixel ratio', () => {
    draw(makeRenderer(), imageFeature(), 12);
    expect(scaleOf?.(SIZE)).toBeCloseTo(1.5);
    draw(makeRenderer(2), imageFeature(), 10);
    expect(scaleOf?.(SIZE)).toBeCloseTo((1.5 * 2) / 4);
    // The picture has twice the pixels the feature is drawn with
    expect(scaleOf?.({ width: 800, height: 400 })).toBeCloseTo((1.5 * 2) / 8);
  });

  it('is read from its corners on a pitched map, within a bound', () => {
    draw(makeRenderer(), imageFeature({ 'maplibre-gl-draw:rotation': 0 }));
    const flat = scaleOf?.(SIZE) ?? 0;
    const { topLeft, topRight } = quads[0].vertices;
    pitch = 60;
    // Drawn at a tenth of its size, far from the camera
    pixelsPerDegree = (0.1 * 400 * 1.5) / (topRight[0] - topLeft[0]);
    expect(scaleOf?.(SIZE)).toBeCloseTo(flat / 10);
    pixelsPerDegree *= 1e6;
    expect(scaleOf?.(SIZE)).toBeCloseTo(flat * 4);
    // Its corners brought near the view: it is no smaller than on the flat map
    pixelsPerDegree /= 1e7;
    view = { clientWidth: 1, clientHeight: 1 };
    expect(scaleOf?.(SIZE)).toBeCloseTo(flat);
  });

  it('is larger than on the flat map away from the pole of a globe', () => {
    draw(makeRenderer(), imageFeature());
    const flat = scaleOf?.(SIZE) ?? 0;
    globe = true;
    centerLatitude = 60;
    expect(scaleOf?.(SIZE)).toBeCloseTo((flat * Math.cos((35.7 * Math.PI) / 180)) / 0.5);
    centerLatitude = 0;
    expect(scaleOf?.(SIZE)).toBeCloseTo(flat);
    // Pitched, it is read from its corners as on the flat map
    pitch = 60;
    const { topLeft, topRight, bottomLeft } = quads[0].vertices;
    pixelsPerDegree = 1;
    const side = (corner: [number, number]) =>
      Math.hypot(corner[0] - topLeft[0], corner[1] - topLeft[1]);
    const expected = Math.max(side(topRight) / 400, side(bottomLeft) / 200);
    expect(scaleOf?.(SIZE)).toBeCloseTo(expected, 6);
  });

  it('does not take the factor of a pulled back camera twice', () => {
    const source = createPixelRatioSource(2);
    source.setScaleFactor(0.25);
    draw(makeRenderer(source), imageFeature(), 10);
    expect(scaleOf?.(SIZE)).toBeCloseTo((1.5 * 2) / 4);
  });
});
