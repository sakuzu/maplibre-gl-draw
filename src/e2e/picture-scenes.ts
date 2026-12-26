// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The scenes of the pictures of what is drawn (`pictures.e2e.test.ts`)
 *
 * A scene is one value of each of three axes, and the scenes are every combination of them:
 *
 * - the map: flat, pitched, on a terrain, on the globe
 * - the kind of feature: the four shapes of a point, the three dash patterns of a line, an area
 *   (its fill and its outline), an image, the built-in Circle and Freehand, and a feature of a
 *   custom type drawn by its own renderer
 * - the state: nothing done, selected, hidden by this client, locked, locked and selected, in a
 *   layer whose opacity is below 1, colored by the style rule of the layer, and in a layer that
 *   stacks points, lines and areas in turn
 *
 * Every scene writes one document: two features of its kind (`a` on the left, `b` on the right),
 * in one layer, at places and with a camera fixed for each map. The state changes `a` only, so
 * that `b` shows the feature as it is next to it. The scenes are made here as plain values (the
 * document and the calls of the public API to make after it is loaded), so that the page is given
 * them as they are.
 */

import { crc32 } from 'node:zlib';
import type { DrawDocument, Feature, FeatureStyle, StyleRule } from '../index.js';
import type { Camera } from './harness.js';

/** The maps */
export const MAPS = ['flat', 'pitched', 'terrain', 'globe'] as const;
/** The kinds of feature */
export const KINDS = [
  'point-circle',
  'point-square',
  'point-triangle',
  'point-star',
  'line-solid',
  'line-dashed',
  'line-dotted',
  'area',
  'image',
  'circle',
  'freehand',
  'custom-type',
] as const;
/** The states */
export const STATES = [
  'plain',
  'selected',
  'hidden-here',
  'locked',
  'locked-selected',
  'layer-opacity',
  'style-rule',
  'interleaved',
] as const;

export type MapName = (typeof MAPS)[number];
export type KindName = (typeof KINDS)[number];
export type StateName = (typeof STATES)[number];

/** A call of the public API the page makes: the path of the method and its arguments */
export type Call = readonly [string, ...unknown[]];

/** A scene: its name, its three values, the document it writes and the calls after it */
export interface PictureScene {
  /** `<map>/<kind>/<state>` */
  readonly name: string;
  readonly map: MapName;
  readonly kind: KindName;
  readonly state: StateName;
  readonly document: DrawDocument;
  readonly calls: readonly Call[];
}

/** How a map is set up: its camera, and the size of the unit the places are given in */
export interface MapSetup {
  readonly camera: Camera;
  /** Whether the map has the test terrain */
  readonly terrain: boolean;
  /** Whether the map is drawn as a globe */
  readonly globe: boolean;
}

export const MAP_SETUPS: Readonly<Record<MapName, MapSetup>> = {
  flat: { camera: { center: [139.7, 35.68], zoom: 14 }, terrain: false, globe: false },
  pitched: {
    camera: { center: [139.7, 35.68], zoom: 14, pitch: 55, bearing: 30 },
    terrain: false,
    globe: false,
  },
  // Beside the peak of the test terrain, on its slope
  terrain: {
    camera: { center: [138.738, 35.355], zoom: 13, pitch: 50, bearing: 20 },
    terrain: true,
    globe: false,
  },
  globe: { camera: { center: [0, 20], zoom: 1.5 }, terrain: false, globe: true },
};

/** The exaggeration of the test terrain */
export const TERRAIN_EXAGGERATION = 1.5;

/** The name of the custom type the scenes draw (the page registers it) */
export const CUSTOM_TYPE = 'PictureMark';

/** The ID of the layer of the scenes */
const LAYER = 'pictures';

/** The ID of the file of the image */
const IMAGE_FILE = 'picture-file';

/** The size of the unit of the places, in CSS pixels of the map at the zoom of its camera */
const UNIT_PX = 28;

/** The degrees of longitude a unit spans at the zoom of the camera */
function unitOf(camera: Camera): number {
  return (UNIT_PX * 360) / (512 * 2 ** camera.zoom);
}

/** The places of a map: a position `dx`, `dy` units from the center of the camera */
function placesOf(map: MapName): (dx: number, dy: number) => [number, number] {
  const { center } = MAP_SETUPS[map].camera;
  const unit = unitOf(MAP_SETUPS[map].camera);
  return (dx, dy) => [center[0] + dx * unit, center[1] + dy * unit];
}

/** The meters a unit spans at the center of the camera of a map */
function unitMeters(map: MapName): number {
  const { camera } = MAP_SETUPS[map];
  return unitOf(camera) * 111_320 * Math.cos((camera.center[1] * Math.PI) / 180);
}

/** The colors of the two features of a scene, by their side */
const COLORS = { a: '#d1495b', b: '#2e86ab' } as const;

/** The colors the style rule gives the two sides */
const RULE: StyleRule = {
  kind: 'categorical',
  property: 'side',
  map: { a: '#7b2cbf', b: '#f4a259' },
  other: '#888888',
};

/** The keys of a style that hold a color */
const COLOR_KEYS = ['fillColor', 'strokeColor', 'pointColor'] as const;

type Side = keyof typeof COLORS;

/** A feature of the document, with the values a scene does not change */
function feature(
  map: MapName,
  id: string,
  type: string,
  geometry: Feature['geometry'],
  style: FeatureStyle,
  properties: Record<string, unknown> = {},
): Feature {
  return {
    id,
    type,
    geometry,
    layerId: LAYER,
    groupId: undefined,
    visible: true,
    locked: false,
    properties: {
      'maplibre-gl-draw:createdZoom': MAP_SETUPS[map].camera.zoom,
      ...properties,
    },
    style,
  };
}

/** A feature of a kind, on one side of the center of the camera */
function featureOfKind(map: MapName, kind: KindName, side: Side): Feature {
  const at = placesOf(map);
  const x = side === 'a' ? -3 : 3;
  const color = COLORS[side];
  const properties = { side };
  if (kind.startsWith('point-')) {
    const shape = kind.slice('point-'.length) as NonNullable<FeatureStyle['pointShape']>;
    return feature(
      map,
      side,
      'Point',
      { type: 'Point', coordinates: at(x, 0) },
      { pointColor: color, pointRadius: 12, pointShape: shape, pointStrokeWidth: 2 },
      properties,
    );
  }
  if (kind.startsWith('line-')) {
    const lineStyle = kind.slice('line-'.length) as NonNullable<FeatureStyle['lineStyle']>;
    return feature(
      map,
      side,
      'LineString',
      {
        type: 'LineString',
        coordinates: [at(x - 2, -1.5), at(x - 0.7, 1.5), at(x + 0.7, -1.5), at(x + 2, 1.5)],
      },
      { strokeColor: color, strokeWidth: 4, lineStyle },
      properties,
    );
  }
  switch (kind) {
    case 'area':
      return feature(
        map,
        side,
        'Polygon',
        {
          type: 'Polygon',
          coordinates: [
            [at(x - 2, -2), at(x + 2, -2), at(x + 2, 2), at(x, 0.8), at(x - 2, 2), at(x - 2, -2)],
          ],
        },
        { fillColor: color, fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 3 },
        properties,
      );
    case 'image':
      return feature(
        map,
        side,
        'Image',
        { type: 'Point', coordinates: at(x, 0) },
        { imageOpacity: 1 },
        {
          ...properties,
          'maplibre-gl-draw:imageFileId': IMAGE_FILE,
          'maplibre-gl-draw:imageWidth': 4 * UNIT_PX,
          'maplibre-gl-draw:imageHeight': 3 * UNIT_PX,
        },
      );
    case 'circle':
      return feature(
        map,
        side,
        'Circle',
        { type: 'Point', coordinates: at(x, 0) },
        { fillColor: color, fillOpacity: 0.5, strokeColor: '#1b1b3a', strokeWidth: 2 },
        { ...properties, 'maplibre-gl-draw:radiusMeters': 2 * unitMeters(map) },
      );
    case 'freehand': {
      const coordinates: [number, number][] = [];
      for (let i = 0; i <= 16; i++) {
        const t = i / 16;
        coordinates.push(at(x - 2 + 4 * t, 1.5 * Math.sin(t * 2 * Math.PI)));
      }
      return feature(
        map,
        side,
        'Freehand',
        { type: 'LineString', coordinates },
        { strokeColor: color, strokeWidth: 5 },
        properties,
      );
    }
    case 'custom-type':
      return feature(
        map,
        side,
        CUSTOM_TYPE,
        {
          type: 'Polygon',
          coordinates: [[at(x - 2, -2), at(x + 2, -2), at(x, 2), at(x - 2, -2)]],
        },
        { fillColor: color },
        properties,
      );
    default:
      throw new Error(`no feature for the kind ${kind}`);
  }
}

/**
 * The features a layer that stacks the kinds in turn holds besides `a` and `b`, from the back:
 * an area under `a`, a line and a point over it, and an area over `b`
 */
function interleavedFeatures(map: MapName): Feature[] {
  const at = placesOf(map);
  return [
    feature(
      map,
      'under-area',
      'Polygon',
      {
        type: 'Polygon',
        coordinates: [[at(-5, -1), at(-1, -1), at(-1, 3), at(-5, 3), at(-5, -1)]],
      },
      { fillColor: '#3a7d44', fillOpacity: 0.8, strokeColor: '#203a24', strokeWidth: 2 },
    ),
    feature(
      map,
      'over-line',
      'LineString',
      { type: 'LineString', coordinates: [at(-6, -0.5), at(6, 0.5)] },
      { strokeColor: '#ffbf00', strokeWidth: 6 },
    ),
    feature(
      map,
      'over-point',
      'Point',
      { type: 'Point', coordinates: at(-3, -1) },
      { pointColor: '#111111', pointRadius: 9, pointShape: 'square' },
    ),
    feature(
      map,
      'over-area',
      'Polygon',
      {
        type: 'Polygon',
        coordinates: [[at(2, -3), at(6, -3), at(6, 0.5), at(2, 0.5), at(2, -3)]],
      },
      { fillColor: '#5c4d7d', fillOpacity: 0.7, strokeColor: '#2b2140', strokeWidth: 2 },
    ),
  ];
}

/** A style without the keys that hold a color, so that the style rule gives them */
function withoutColors(style: FeatureStyle): FeatureStyle {
  const out: FeatureStyle = { ...style };
  for (const key of COLOR_KEYS) delete out[key];
  return out;
}

/** The document and the calls of a scene */
function sceneOf(map: MapName, kind: KindName, state: StateName): PictureScene {
  let a = featureOfKind(map, kind, 'a');
  let b = featureOfKind(map, kind, 'b');
  const calls: Call[] = [];
  let opacity = 1;
  let styleRule: StyleRule | undefined;
  let features = [a, b];
  let items = ['a', 'b'];
  switch (state) {
    case 'plain':
      break;
    case 'selected':
      calls.push(['selection.set', 'feature', ['a']]);
      break;
    case 'hidden-here':
      calls.push(['hidden.add', 'a']);
      break;
    case 'locked':
      a = { ...a, locked: true };
      features = [a, b];
      break;
    case 'locked-selected':
      a = { ...a, locked: true };
      features = [a, b];
      calls.push(['selection.set', 'feature', ['a']]);
      break;
    case 'layer-opacity':
      opacity = 0.4;
      break;
    case 'style-rule':
      styleRule = RULE;
      a = { ...a, style: withoutColors(a.style) };
      b = { ...b, style: withoutColors(b.style) };
      features = [a, b];
      break;
    case 'interleaved': {
      const [underArea, overLine, overPoint, overArea] = interleavedFeatures(map);
      features = [underArea, a, overLine, overPoint, b, overArea];
      items = features.map((f) => f.id);
      break;
    }
  }
  const document: DrawDocument = {
    version: '3.0.0',
    metadata: { title: 'pictures' },
    layerOrder: [LAYER],
    layers: [
      {
        id: LAYER,
        name: 'Pictures',
        visible: true,
        locked: false,
        opacity,
        styleRule,
        metadata: undefined,
        items,
      },
    ],
    features,
    files: kind === 'image' ? { [IMAGE_FILE]: imageFile() } : undefined,
  };
  return { name: `${map}/${kind}/${state}`, map, kind, state, document, calls };
}

// ============================================================================
// The file of the image: a PNG made here, without a dependency
// ============================================================================

/** The side of a square of the pattern of the image, in pixels of the file */
const IMAGE_CELL = 8;
const IMAGE_WIDTH = 48;
const IMAGE_HEIGHT = 32;
/** The colors of the squares of the pattern (RGBA) */
const IMAGE_COLORS = [
  [255, 0, 255, 255],
  [0, 200, 120, 255],
  [250, 220, 40, 255],
  [30, 30, 160, 200],
] as const;

/** A chunk of a PNG: its length, its type, its data and its CRC */
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed) >>> 0);
  return Buffer.concat([length, typed, crc]);
}

/**
 * The data of a zlib stream that holds `data` in stored blocks, without compression (the image
 * is small, and its bytes need no more)
 */
function storedZlib(data: Buffer): Buffer {
  const blocks: Buffer[] = [Buffer.from([0x78, 0x01])];
  const BLOCK = 0xffff;
  for (let at = 0; at < data.length; at += BLOCK) {
    const part = data.subarray(at, at + BLOCK);
    const head = Buffer.alloc(5);
    head[0] = at + BLOCK >= data.length ? 1 : 0; // the last block
    head.writeUInt16LE(part.length, 1);
    head.writeUInt16LE(~part.length & 0xffff, 3);
    blocks.push(head, part);
  }
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const adler = Buffer.alloc(4);
  adler.writeUInt32BE(((b << 16) | a) >>> 0);
  blocks.push(adler);
  return Buffer.concat(blocks);
}

/** A PNG of RGBA pixels, 8 bits a channel, without filtering */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 4 + 1)] = 0; // no filter
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      rows,
      y * (width * 4 + 1) + 1,
    );
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', storedZlib(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

let imageDataUrl: string | undefined;

/** The file of the image of the scenes: squares of four colors, one of them half transparent */
function imageFile(): { id: string; mimeType: string; dataURL: string } {
  if (imageDataUrl === undefined) {
    const rgba = new Uint8Array(IMAGE_WIDTH * IMAGE_HEIGHT * 4);
    for (let y = 0; y < IMAGE_HEIGHT; y++) {
      for (let x = 0; x < IMAGE_WIDTH; x++) {
        const color =
          IMAGE_COLORS[(Math.floor(x / IMAGE_CELL) + 2 * Math.floor(y / IMAGE_CELL)) % 4];
        rgba.set(color, (y * IMAGE_WIDTH + x) * 4);
      }
    }
    const png = encodePng(IMAGE_WIDTH, IMAGE_HEIGHT, rgba);
    imageDataUrl = `data:image/png;base64,${png.toString('base64')}`;
  }
  return { id: IMAGE_FILE, mimeType: 'image/png', dataURL: imageDataUrl };
}

// ============================================================================
// The scenes
// ============================================================================

/** Every scene: every map, every kind and every state */
export const SCENES: readonly PictureScene[] = MAPS.flatMap((map) =>
  KINDS.flatMap((kind) => STATES.map((state) => sceneOf(map, kind, state))),
);

// ============================================================================
// The scenes of a selection of many features
// ============================================================================

/** The number of features a selection holds at most for its frames to be drawn one by one */
export const FEW_SELECTED = 1_024;

/** The two counts of a selection of many features: one by one, and from the rows */
export const MANY_COUNTS = [FEW_SELECTED, FEW_SELECTED + 1] as const;

/**
 * A scene of a selection of many features: its map, the number of features selected, the
 * document and the calls, and the boxes (in the units of the places) of the parts the pictures of
 * the two counts are compared on
 */
export interface ManyScene {
  /** `<map>/many/<count>` */
  readonly name: string;
  readonly map: MapName;
  readonly count: number;
  readonly document: DrawDocument;
  readonly calls: readonly Call[];
}

/**
 * The parts of a scene of a selection of many features the pictures of the two counts are
 * compared on: the ID of each feature, and the pixels around its box that hold its frame
 *
 * - `image`: the image turned by 30 degrees, selected (its frame is drawn from its feature at
 *   both counts, and turns with it)
 * - `area`: an area selected (its frame is drawn from its row past the count of a few)
 * - `point`: a point selected
 * - `free`: an area not selected, among the features selected (no frame at either count)
 */
export const MANY_PARTS = {
  image: { id: 'image', padPx: 16 },
  area: { id: 'area', padPx: 14 },
  point: { id: 'point', padPx: 24 },
  free: { id: 'free', padPx: 14 },
} as const;

/** The color of the frames of the selection UI, as it is drawn (`#FF2D55`) */
export const FRAME_COLOR = [255, 45, 85] as const;

/** The places of the parts of a scene of a selection of many features */
function manyFeatures(map: MapName, count: number): Feature[] {
  const at = placesOf(map);
  const square = (x0: number, y0: number, x1: number, y1: number) => ({
    type: 'Polygon' as const,
    coordinates: [[at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1), at(x0, y0)]],
  });
  const features: Feature[] = [
    feature(
      map,
      'image',
      'Image',
      { type: 'Point', coordinates: at(-4.2, 1.2) },
      { imageOpacity: 1 },
      {
        'maplibre-gl-draw:imageFileId': IMAGE_FILE,
        'maplibre-gl-draw:imageWidth': 3 * UNIT_PX,
        'maplibre-gl-draw:imageHeight': 2 * UNIT_PX,
        'maplibre-gl-draw:rotation': 30,
      },
    ),
    feature(map, 'area', 'Polygon', square(-0.8, 0.8, 0.2, 1.8), {
      fillColor: COLORS.b,
      fillOpacity: 0.6,
      strokeColor: '#1b1b3a',
      strokeWidth: 2,
    }),
    feature(
      map,
      'point',
      'Point',
      { type: 'Point', coordinates: at(-0.3, -2) },
      { pointColor: COLORS.b, pointRadius: 8, pointShape: 'circle' },
    ),
    feature(map, 'free', 'Polygon', square(-4.7, -2.6, -3.7, -1.6), {
      fillColor: COLORS.b,
      fillOpacity: 0.6,
      strokeColor: '#1b1b3a',
      strokeWidth: 2,
    }),
  ];
  // The rest of the features selected: small points in a block on the right
  const rest = count - 3;
  const side = 32;
  for (let i = 0; i < rest; i++) {
    const x = 3.8 + (2 * (i % side)) / (side - 1);
    const y = -4 + (5 * Math.floor(i / side)) / (side - 1);
    features.push(
      feature(
        map,
        `fill-${i}`,
        'Point',
        { type: 'Point', coordinates: at(x, y) },
        { pointColor: '#3a7d44', pointRadius: 2, pointShape: 'circle' },
      ),
    );
  }
  return features;
}

/** The scene of a selection of `count` features on a map (every feature but `free` selected) */
function manySceneOf(map: MapName, count: number): ManyScene {
  const features = manyFeatures(map, count);
  const ids = features.map((f) => f.id).filter((id) => id !== 'free');
  const document: DrawDocument = {
    version: '3.0.0',
    metadata: { title: 'pictures' },
    layerOrder: [LAYER],
    layers: [
      {
        id: LAYER,
        name: 'Pictures',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
        items: features.map((f) => f.id),
      },
    ],
    features,
    files: { [IMAGE_FILE]: imageFile() },
  };
  return {
    name: `${map}/many/${count}`,
    map,
    count,
    document,
    calls: [['selection.set', 'feature', ids]],
  };
}

/** The scenes of a selection of many features: every map, at the two counts */
export const MANY_SCENES: readonly ManyScene[] = MAPS.flatMap((map) =>
  MANY_COUNTS.map((count) => manySceneOf(map, count)),
);

/**
 * The large circle of the scenes of a selection of many circles: its ID, and the pixels around its
 * box that hold its frame
 */
export const CIRCLE_PART = { id: 'circle', padPx: 14 } as const;

/**
 * The scene of a selection of `count` circles alone on a map: a large circle, two small ones at
 * the corners of the box of all of them, and a block of small ones on the right, every one selected
 */
function circlesSceneOf(map: MapName, count: number): ManyScene {
  const at = placesOf(map);
  const meters = unitMeters(map);
  const circle = (id: string, x: number, y: number, radius: number) =>
    feature(
      map,
      id,
      'Circle',
      { type: 'Point', coordinates: at(x, y) },
      { fillColor: COLORS.b, fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 1 },
      { 'maplibre-gl-draw:radiusMeters': radius * meters },
    );
  const features: Feature[] = [
    circle(CIRCLE_PART.id, -1, 0.2, 1),
    circle('corner-0', -4.5, 2.6, 0.02),
    circle('corner-1', 4.5, -2, 0.02),
  ];
  const side = 32;
  for (let i = 0; features.length < count; i++) {
    const x = 2 + (1.6 * (i % side)) / (side - 1);
    const y = -0.8 + (2 * Math.floor(i / side)) / (side - 1);
    features.push(circle(`fill-${i}`, x, y, 0.02));
  }
  return {
    name: `${map}/many-circles/${count}`,
    map,
    count,
    document: {
      version: '3.0.0',
      metadata: { title: 'pictures' },
      layerOrder: [LAYER],
      layers: [
        {
          id: LAYER,
          name: 'Pictures',
          visible: true,
          locked: false,
          opacity: 1,
          styleRule: undefined,
          metadata: undefined,
          items: features.map((f) => f.id),
        },
      ],
      features,
    },
    calls: [['selection.set', 'feature', features.map((f) => f.id)]],
  };
}

/** The scenes of a selection of many circles alone: every map, at the two counts */
export const CIRCLES_SCENES: readonly ManyScene[] = MAPS.flatMap((map) =>
  MANY_COUNTS.map((count) => circlesSceneOf(map, count)),
);

/**
 * The camera of the scenes of a selection of many features across the antimeridian: a flat map
 * whose view holds both sides of longitude 180, drawn as two copies of the world
 */
export const DATELINE_CAMERA: Camera = { center: [180, 35.68], zoom: 14 };

/**
 * The scene of a selection of `count` features on both sides of the antimeridian: on each side an
 * area, a point and a block of small points, every feature selected
 */
function datelineSceneOf(count: number): ManyScene {
  const unit = unitOf(DATELINE_CAMERA);
  const [lng0, lat0] = DATELINE_CAMERA.center;
  // The longitudes east of 180 are stored on the other side of the line
  const at = (dx: number, dy: number): [number, number] => {
    const lng = lng0 + dx * unit;
    return [lng > 180 ? lng - 360 : lng, lat0 + dy * unit];
  };
  const square = (x0: number, y0: number, x1: number, y1: number) => ({
    type: 'Polygon' as const,
    coordinates: [[at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1), at(x0, y0)]],
  });
  const area = { fillColor: COLORS.b, fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 2 };
  const point = { pointColor: COLORS.b, pointRadius: 8, pointShape: 'circle' as const };
  const features: Feature[] = [
    feature('flat', 'area-west', 'Polygon', square(-3.5, 1, -2, 2.5), area),
    feature('flat', 'point-west', 'Point', { type: 'Point', coordinates: at(-2.7, -2) }, point),
    feature('flat', 'area-east', 'Polygon', square(2, 1, 3.5, 2.5), area),
    feature('flat', 'point-east', 'Point', { type: 'Point', coordinates: at(2.7, -2) }, point),
  ];
  const rest = count - features.length;
  const side = 16;
  for (let i = 0; i < rest; i++) {
    const east = i % 2 === 1;
    const k = Math.floor(i / 2);
    const x = 4.5 + (1.5 * (k % side)) / (side - 1);
    const y = -4 + (5 * Math.floor(k / side)) / (Math.ceil(rest / 2 / side) - 1);
    features.push(
      feature(
        'flat',
        `fill-${i}`,
        'Point',
        { type: 'Point', coordinates: at(east ? x : -x, y) },
        { pointColor: '#3a7d44', pointRadius: 2, pointShape: 'circle' },
      ),
    );
  }
  return {
    name: `dateline/many/${count}`,
    map: 'flat',
    count,
    document: {
      version: '3.0.0',
      metadata: { title: 'pictures' },
      layerOrder: [LAYER],
      layers: [
        {
          id: LAYER,
          name: 'Pictures',
          visible: true,
          locked: false,
          opacity: 1,
          styleRule: undefined,
          metadata: undefined,
          items: features.map((f) => f.id),
        },
      ],
      features,
    },
    calls: [['selection.set', 'feature', features.map((f) => f.id)]],
  };
}

/** The scenes of a selection of many features across the antimeridian, at the two counts */
export const DATELINE_SCENES: readonly ManyScene[] = MANY_COUNTS.map((count) =>
  datelineSceneOf(count),
);

// ============================================================================
// The scenes of shapes across the antimeridian
// ============================================================================

/** The latitude of the scenes of shapes across the antimeridian */
const ACROSS_LAT = 35.68;

/** Where a shape of a scene of shapes across the antimeridian is drawn: on it, or at 0 degrees */
export const ACROSS_PLACES = ['antimeridian', 'zero'] as const;

export type AcrossPlaceName = (typeof ACROSS_PLACES)[number];

/** The names of the scenes of shapes across the antimeridian */
export const ACROSS_NAMES = ['area-8', 'area-14', 'layers', 'split'] as const;

/**
 * A scene of shapes across the antimeridian, drawn on the antimeridian and at 0 degrees: the same
 * shapes half a turn apart, each seen from a camera on the line. The Mercator map draws the two the
 * same, so what a pass over a copy of the world draws twice, leaves out or stacks in another order
 * tells the two apart
 *
 * - `across/area-8/<place>` and `across/area-14/<place>`: a translucent area, stored past 180
 *   degrees, at zoom 8 and at zoom 14
 * - `across/layers/<place>`: an opaque area in the layer below and a translucent one above it
 * - `across/split/<place>`: a translucent area with an outline, stored in two polygons cut at the
 *   antimeridian (one feature), over an opaque area in the layer below
 */
export interface AcrossScene {
  readonly name: string;
  readonly scene: (typeof ACROSS_NAMES)[number];
  readonly place: AcrossPlaceName;
  readonly camera: Camera;
  readonly document: DrawDocument;
}

/** The scene of shapes across the antimeridian of a name, at a place */
function acrossSceneOf(scene: AcrossScene['scene'], place: AcrossPlaceName): AcrossScene {
  const zoom = scene === 'area-14' ? 14 : 8;
  // Half a turn from the stored longitudes: those of the west side end at 0 degrees, and those
  // of the east side start there
  const at = ([lng, dy]: readonly [number, number]): [number, number] => [
    place === 'antimeridian' ? lng : lng >= 0 ? lng - 180 : lng + 180,
    ACROSS_LAT + dy,
  ];
  const area = (
    id: string,
    style: FeatureStyle,
    ...rings: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
  ): Feature => {
    const polygons = rings.map((ring) => [[...ring, ring[0]].map(at)]);
    const geometry: Feature['geometry'] =
      polygons.length === 1
        ? { type: 'Polygon', coordinates: polygons[0] }
        : { type: 'MultiPolygon', coordinates: polygons };
    return feature('flat', id, geometry.type, geometry, style, {
      'maplibre-gl-draw:createdZoom': zoom,
    });
  };
  const translucent = { fillColor: COLORS.a, fillOpacity: 0.5, strokeWidth: 0 };
  const opaque = { fillColor: COLORS.b, fillOpacity: 1, strokeWidth: 0 };
  // Edges that cross the antimeridian at a slant, so that one drawn off its place shows
  const wide = [
    [179.5, -0.2],
    [180.5, -0.3],
    [180.4, 0.25],
    [179.6, 0.3],
  ] as const;
  const layers = ((): Array<{ id: string; features: Feature[] }> => {
    switch (scene) {
      case 'area-8':
        return [{ id: LAYER, features: [area('area', translucent, wide)] }];
      case 'area-14': {
        const near = wide.map(([lng, dy]): [number, number] => [180 + (lng - 180) / 50, dy / 50]);
        return [{ id: LAYER, features: [area('area', translucent, near)] }];
      }
      case 'layers':
        return [
          {
            id: 'below',
            features: [
              area('below', opaque, [
                [179.7, -0.4],
                [180.2, -0.4],
                [180.3, 0.1],
                [179.8, 0.1],
              ]),
            ],
          },
          { id: 'above', features: [area('above', translucent, wide)] },
        ];
      case 'split':
        return [
          {
            id: 'below',
            features: [
              area('below', opaque, [
                [179.7, -0.4],
                [180.2, -0.4],
                [180.3, 0.1],
                [179.8, 0.1],
              ]),
            ],
          },
          {
            id: 'above',
            features: [
              area(
                'above',
                { ...translucent, strokeColor: '#1b1b3a', strokeWidth: 3 },
                [
                  [172, -0.3],
                  [180, -0.3],
                  [180, 0.3],
                  [172, 0.3],
                ],
                [
                  [-180, -0.3],
                  [-170, -0.3],
                  [-170, 0.3],
                  [-180, 0.3],
                ],
              ),
            ],
          },
        ];
    }
  })();
  return {
    name: `across/${scene}/${place}`,
    scene,
    place,
    camera: { center: [place === 'antimeridian' ? 180 : 0, ACROSS_LAT], zoom },
    document: layersDocument(layers),
  };
}

/** The scenes of shapes across the antimeridian: every scene on it and at 0 degrees */
export const ACROSS_SCENES: readonly AcrossScene[] = ACROSS_NAMES.flatMap((scene) =>
  ACROSS_PLACES.map((place) => acrossSceneOf(scene, place)),
);

/** The color of the line of the scene of a line across the antimeridian on the terrain */
export const ACROSS_LINE_COLOR = [255, 0, 0] as const;

/**
 * The positions of the ring that keeps the drape off the terrain in a view this wide: more edges
 * than the drape takes there (`DRAPE_WIDE_EDGE_BUDGET`)
 */
const ACROSS_HEAVY_POSITIONS = 24_000;

/** The scene of a line across the antimeridian on the terrain */
export interface AcrossTerrainScene {
  readonly name: string;
  readonly camera: Camera;
  readonly document: DrawDocument;
}

function acrossTerrainScene(): AcrossTerrainScene {
  const camera: Camera = { center: [180, ACROSS_LAT], zoom: 8 };
  const line = (id: string, coordinates: [number, number][], strokeColor: string): Feature =>
    feature(
      'flat',
      id,
      'LineString',
      { type: 'LineString', coordinates },
      { strokeColor, strokeWidth: 3 },
      { 'maplibre-gl-draw:createdZoom': camera.zoom },
    );
  const ring = Array.from({ length: ACROSS_HEAVY_POSITIONS }, (_, i): [number, number] => {
    const angle = (2 * Math.PI * i) / ACROSS_HEAVY_POSITIONS;
    return [180 + 0.8 * Math.cos(angle), ACROSS_LAT + 0.4 * Math.sin(angle)];
  });
  return {
    name: 'across/terrain-line',
    camera,
    document: layersDocument([
      { id: 'heavy', features: [line('heavy', ring, '#808080')] },
      {
        id: LAYER,
        features: [
          line(
            'line',
            [
              [179.5, ACROSS_LAT - 0.1],
              [180.5, ACROSS_LAT + 0.1],
            ],
            '#ff0000',
          ),
        ],
      },
    ]),
  };
}

/**
 * The scene of a line across the antimeridian on the terrain, `across/terrain-line`: a line stored
 * past 180 degrees, drawn by the program of the rows. A ring of many edges in the layer below, in
 * view around the line, keeps the drape off, which would paint the line on the ground instead. The
 * terrain is a flat one: the elevation of the peak is made from the distance to it, and makes no
 * surface half a world away
 */
export const ACROSS_TERRAIN_SCENE: AcrossTerrainScene = acrossTerrainScene();

// ============================================================================
// The scenes of the points behind the peak
// ============================================================================

/**
 * The camera of the scenes of the points behind the peak: low in the south of the peak of the
 * test terrain, looking north at it, so that its north side is out of sight
 */
export const GHOST_CAMERA: Camera = {
  center: [138.728, 35.33],
  zoom: 12.6,
  pitch: 70,
  bearing: 10,
};

/**
 * The points of the scenes of the points behind the peak that are drawn well away from the others:
 * three far behind the peak (the terrain rises kilometers above the line of sight to them), and
 * three on the plain in front of it (the line of sight passes a hundred meters or more above the
 * ground)
 */
export const GHOST_POINTS = {
  hidden: [
    [138.725, 35.39],
    [138.7379, 35.39],
    [138.755, 35.39],
  ],
  seen: [
    [138.7293, 35.334],
    [138.7421, 35.334],
    [138.755, 35.334],
  ],
} as const satisfies Record<string, ReadonlyArray<readonly [number, number]>>;

/**
 * The grid of the scenes of the points behind the peak: 20 x 20 points over the west shoulder of
 * the peak, from the slope in front of it to the slope behind it, which the line of sight crosses
 */
export const GHOST_GRID = {
  west: 138.695,
  east: 138.7135,
  south: 35.352,
  north: 35.372,
  side: 20,
} as const;

/** The ID of a point of the grid of the scenes of the points behind the peak, by its place */
export function ghostGridId(column: number, row: number): string {
  return `grid-${row * GHOST_GRID.side + column}`;
}

/** The ID of a point of the scenes of the points behind the peak drawn away from the others */
export function ghostPointId(kind: keyof typeof GHOST_POINTS, i: number): string {
  return `${kind}-${i}`;
}

/** The number of points of the block a selection of many of the points behind the peak holds */
const GHOST_FILLERS = FEW_SELECTED - 2 * 3 + 1;

/**
 * A scene of the points behind the peak: its name, the document and the calls after it
 *
 * - `ghost/grid`: the points away from the others and the grid, none selected
 * - `ghost/few`: the points away from the others, selected (their frames drawn one by one)
 * - `ghost/many`: the same points selected with a block of small points in front of the camera,
 *   off the screen, so that more than a few are selected
 */
export interface GhostScene {
  /** `ghost/<grid, few or many>` */
  readonly name: string;
  readonly document: DrawDocument;
  readonly calls: readonly Call[];
}

/** A point of the scenes of the points behind the peak */
function ghostPoint(id: string, at: readonly [number, number], radius: number): Feature {
  return {
    id,
    type: 'Point',
    geometry: { type: 'Point', coordinates: [at[0], at[1]] },
    layerId: LAYER,
    groupId: undefined,
    visible: true,
    locked: false,
    properties: {},
    style: {
      pointColor: '#ff0000',
      pointRadius: radius,
      pointShape: 'circle',
      pointStrokeWidth: 0,
    },
  };
}

/** The scene of the points behind the peak of a name */
function ghostSceneOf(name: 'grid' | 'few' | 'many'): GhostScene {
  // A solid line on the plain, away from the points: the drape paints the frame
  const line: Feature = {
    id: 'line',
    type: 'LineString',
    geometry: {
      type: 'LineString',
      coordinates: [
        [138.765, 35.338],
        [138.775, 35.34],
      ],
    },
    layerId: LAYER,
    groupId: undefined,
    visible: true,
    locked: false,
    properties: { 'maplibre-gl-draw:createdZoom': 13 },
    style: { strokeColor: '#00aa00', strokeWidth: 3 },
  };
  const points: Feature[] = [];
  for (const kind of ['hidden', 'seen'] as const) {
    GHOST_POINTS[kind].forEach((at, i) => {
      points.push(ghostPoint(ghostPointId(kind, i), at, 6));
    });
  }
  const features: Feature[] = [line, ...points];
  if (name === 'grid') {
    const { west, east, south, north, side } = GHOST_GRID;
    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) {
        const lng = west + ((east - west) * column) / (side - 1);
        const lat = south + ((north - south) * row) / (side - 1);
        features.push(ghostPoint(ghostGridId(column, row), [lng, lat], 2));
      }
    }
  }
  if (name === 'many') {
    for (let i = 0; i < GHOST_FILLERS; i++) {
      const at: [number, number] = [138.7 + 0.0005 * (i % 40), 35.29 + 0.0005 * Math.floor(i / 40)];
      features.push(ghostPoint(`filler-${i}`, at, 1));
    }
  }
  const selected = features.filter((f) => f.id !== 'line' && !f.id.startsWith('grid-'));
  return {
    name: `ghost/${name}`,
    document: {
      version: '3.0.0',
      metadata: { title: 'pictures' },
      layerOrder: [LAYER],
      layers: [
        {
          id: LAYER,
          name: 'Pictures',
          visible: true,
          locked: false,
          opacity: 1,
          styleRule: undefined,
          metadata: undefined,
          items: features.map((f) => f.id),
        },
      ],
      features,
    },
    calls: name === 'grid' ? [] : [['selection.set', 'feature', selected.map((f) => f.id)]],
  };
}

/** The scenes of the points behind the peak */
export const GHOST_SCENES: readonly GhostScene[] = (['grid', 'few', 'many'] as const).map((name) =>
  ghostSceneOf(name),
);

// ============================================================================
// The scenes of the textures the rows are read from
// ============================================================================

/**
 * A scene of where the drawing of the rows reads them from its textures: its map, the document and
 * the calls
 *
 * - `rows/address`: one chunk of 1,600 rows and more than 6,000 coordinates, each row of a color
 *   of its own, so that the textures of its coordinates, of the styles of its rows, of the values
 *   of its styles and of the state of its rows all have more than one line; rows past the first
 *   line of the texture of the state (128 rows) and past the first line of the texture of the
 *   styles of the rows (1,024 rows) hidden on this client and selected
 * - `rows/small`: layers of one feature each, whose textures of coordinates are 1, 2, 4 and 8
 *   texels wide: a point, lines of 2, 3 and 5 points, and a square
 * - `rows/layers/<map>`: four layers stacked, one with dashed or dotted rows after one without,
 *   so that one frame draws chunks with dashes and chunks without them in turn
 * - `rows/companions/<map>`: features that have a companion (`LEAD_PROPERTY`) among features that
 *   have none, each over the one before and under the one after, the companions across them
 */
export interface RowsScene {
  /** `rows/<address or small>`, `rows/layers/<map>` or `rows/companions/<map>` */
  readonly name: string;
  readonly map: MapName;
  readonly document: DrawDocument;
  readonly calls: readonly Call[];
}

/** The rows of `rows/address`, and the side of its grid */
export const ADDRESS_ROWS = { count: 1_600, columns: 50 } as const;

/** The rows of `rows/address` hidden on this client: past 128 rows and past 1,024 rows */
export const ADDRESS_HIDDEN: readonly number[] = [
  130, 257, 515, 777, 1_000, 1_030, 1_100, 1_250, 1_400, 1_555,
];

/** The rows of `rows/address` selected: past 128 rows and past 1,024 rows */
export const ADDRESS_SELECTED: readonly number[] = [
  140, 260, 520, 780, 1_010, 1_040, 1_111, 1_260, 1_410, 1_560,
];

/** A color of its own for each of 4,096 numbers */
function colorOfNumber(i: number): string {
  const channel = (v: number) => (40 + v * 13).toString(16).padStart(2, '0');
  return `#${channel(i % 16)}${channel(Math.floor(i / 16) % 16)}${channel(Math.floor(i / 256) % 16)}`;
}

/** A document of layers stacked from the back, each with its features */
function layersDocument(layers: ReadonlyArray<{ id: string; features: Feature[] }>): DrawDocument {
  return {
    version: '3.0.0',
    metadata: { title: 'pictures' },
    layerOrder: layers.map((layer) => layer.id),
    layers: layers.map((layer) => ({
      id: layer.id,
      name: layer.id,
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
      items: layer.features.map((f) => f.id),
    })),
    features: layers.flatMap((layer) => layer.features.map((f) => ({ ...f, layerId: layer.id }))),
  };
}

/** The scene of one chunk of many rows, hidden and selected past the first lines of the textures */
function addressScene(): RowsScene {
  const map: MapName = 'flat';
  const at = placesOf(map);
  const { count, columns } = ADDRESS_ROWS;
  // Cells of 9 units of 1/28 of a unit, the grid centered on the camera
  const cell = 9 / UNIT_PX;
  const left = -(columns * cell) / 2;
  const top = (Math.ceil(count / columns) * cell) / 2;
  const features: Feature[] = [];
  for (let i = 0; i < count; i++) {
    const x = left + (i % columns) * cell;
    const y = top - Math.floor(i / columns) * cell;
    const s = cell * 0.75;
    const color = colorOfNumber(i);
    if (i % 2 === 0) {
      features.push(
        feature(
          map,
          `row-${i}`,
          'LineString',
          {
            type: 'LineString',
            coordinates: [at(x, y), at(x + s / 3, y - s), at(x + (2 * s) / 3, y), at(x + s, y - s)],
          },
          { strokeColor: color, strokeWidth: 2 },
        ),
      );
    } else {
      features.push(
        feature(
          map,
          `row-${i}`,
          'Polygon',
          {
            type: 'Polygon',
            coordinates: [[at(x, y), at(x + s, y), at(x + s, y - s), at(x, y - s), at(x, y)]],
          },
          { fillColor: color, fillOpacity: 0.9, strokeColor: '#202020', strokeWidth: 1 },
        ),
      );
    }
  }
  return {
    name: 'rows/address',
    map,
    document: layersDocument([{ id: LAYER, features }]),
    calls: [
      ...ADDRESS_HIDDEN.map((row): Call => ['hidden.add', `row-${row}`]),
      ['selection.set', 'feature', ADDRESS_SELECTED.map((row) => `row-${row}`)],
    ],
  };
}

/** The scene of layers of one feature each, their textures of coordinates 1 to 8 texels wide */
function smallScene(): RowsScene {
  const map: MapName = 'flat';
  const at = placesOf(map);
  const line = (id: string, points: Array<[number, number]>, color: string): Feature =>
    feature(
      map,
      id,
      'LineString',
      { type: 'LineString', coordinates: points.map(([x, y]) => at(x, y)) },
      { strokeColor: color, strokeWidth: 4 },
    );
  const layers = [
    feature(
      map,
      'one',
      'Point',
      { type: 'Point', coordinates: at(-6, 2) },
      { pointColor: '#d1495b', pointRadius: 8, pointShape: 'circle' },
    ),
    line(
      'two',
      [
        [-4, 3],
        [-2, 1],
      ],
      '#2e86ab',
    ),
    line(
      'three',
      [
        [-1, 3],
        [0, 1],
        [1, 3],
      ],
      '#3a7d44',
    ),
    line(
      'five',
      [
        [2, 1],
        [3, 3],
        [4, 1],
        [5, 3],
        [6, 1],
      ],
      '#5c4d7d',
    ),
    feature(
      map,
      'square',
      'Polygon',
      {
        type: 'Polygon',
        coordinates: [[at(-2, -1), at(2, -1), at(2, -4), at(-2, -4), at(-2, -1)]],
      },
      { fillColor: '#f4a259', fillOpacity: 0.8, strokeColor: '#202020', strokeWidth: 2 },
    ),
  ];
  return {
    name: 'rows/small',
    map,
    document: layersDocument(layers.map((f) => ({ id: `small-${f.id}`, features: [f] }))),
    calls: [],
  };
}

/** The scene of four layers stacked, those with dashed or dotted rows after those without */
function layersScene(map: MapName): RowsScene {
  const at = placesOf(map);
  const square = (x0: number, y0: number, x1: number, y1: number) => ({
    type: 'Polygon' as const,
    coordinates: [[at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1), at(x0, y0)]],
  });
  const line = (points: Array<[number, number]>) => ({
    type: 'LineString' as const,
    coordinates: points.map(([x, y]) => at(x, y)),
  });
  return {
    name: `rows/layers/${map}`,
    map,
    document: layersDocument([
      {
        id: 'solid-under',
        features: [
          feature(map, 'area-under', 'Polygon', square(-5, 3, -1, -1), {
            fillColor: '#3a7d44',
            fillOpacity: 0.8,
            strokeColor: '#203a24',
            strokeWidth: 2,
          }),
          feature(
            map,
            'line-under',
            'LineString',
            line([
              [-6, -2],
              [6, 2],
            ]),
            { strokeColor: '#ffbf00', strokeWidth: 5 },
          ),
        ],
      },
      {
        id: 'dashed',
        features: [
          feature(
            map,
            'line-dashed',
            'LineString',
            line([
              [-6, 2],
              [0, -1],
              [6, 2.5],
            ]),
            { strokeColor: '#2e86ab', strokeWidth: 4, lineStyle: 'dashed' },
          ),
          feature(map, 'area-dashed', 'Polygon', square(1, 3, 5, -1), {
            fillColor: '#5c4d7d',
            fillOpacity: 0.6,
            strokeColor: '#d1495b',
            strokeWidth: 3,
            lineStyle: 'dashed',
          }),
        ],
      },
      {
        id: 'solid-over',
        features: [
          feature(
            map,
            'point-over',
            'Point',
            { type: 'Point', coordinates: at(-3, 1) },
            { pointColor: '#111111', pointRadius: 9, pointShape: 'square' },
          ),
          feature(
            map,
            'line-over',
            'LineString',
            line([
              [-6, 0],
              [6, -0.5],
            ]),
            { strokeColor: '#7b2cbf', strokeWidth: 3 },
          ),
        ],
      },
      {
        id: 'dotted',
        features: [
          feature(
            map,
            'line-dotted',
            'LineString',
            line([
              [-5, -3],
              [5, 3.5],
            ]),
            { strokeColor: '#e07a5f', strokeWidth: 4, lineStyle: 'dotted' },
          ),
        ],
      },
    ]),
    calls: [],
  };
}

/** The attribute of a feature that has a companion: where the line drawn from the feature ends */
export const LEAD_PROPERTY = 'lead-to';

/** The scene of features that have a companion among features that have none, overlapping */
function companionsScene(map: MapName): RowsScene {
  const at = placesOf(map);
  const area = (id: string, x: number, y: number, color: string, lead?: [number, number]) =>
    feature(
      map,
      id,
      'Polygon',
      {
        type: 'Polygon',
        coordinates: [[at(x, y), at(x + 3, y), at(x + 3, y - 3), at(x, y - 3), at(x, y)]],
      },
      { fillColor: color, fillOpacity: 0.8, strokeColor: '#202020', strokeWidth: 2 },
      lead && { [LEAD_PROPERTY]: at(...lead) },
    );
  const point = (id: string, x: number, y: number, color: string, lead?: [number, number]) =>
    feature(
      map,
      id,
      'Point',
      { type: 'Point', coordinates: at(x, y) },
      { pointColor: color, pointRadius: 12, pointShape: 'circle' },
      lead && { [LEAD_PROPERTY]: at(...lead) },
    );
  const line = (id: string, y: number, lineStyle: 'solid' | 'dashed', lead?: [number, number]) =>
    feature(
      map,
      id,
      'LineString',
      { type: 'LineString', coordinates: [at(-6, y), at(0, y + 1), at(6, y)] },
      { strokeColor: '#7b2cbf', strokeWidth: 5, lineStyle },
      lead && { [LEAD_PROPERTY]: at(...lead) },
    );
  return {
    name: `rows/companions/${map}`,
    map,
    document: layersDocument([
      {
        id: 'companions',
        features: [
          // The first row of the chunk
          area('first', -6, 3, '#3a7d44', [-1, -3]),
          area('between', -4, 2, '#f4a259'),
          // Two one after the other
          area('second', -2, 3, '#2e86ab', [4, -3]),
          point('third', -3, 1, '#d1495b', [2, 3]),
          line('under', -1, 'solid'),
          line('fourth', 0, 'solid', [-5, -3]),
          point('over', 0, 0, '#ffbf00'),
          line('fifth', 1, 'dashed', [5, 3]),
          area('sixth', 2, 1, '#5c4d7d', [-3, -2]),
          // The last row
          point('last', 4, 0, '#111111', [0, -3]),
        ],
      },
    ]),
    calls: [],
  };
}

/** The scenes of the textures the rows are read from */
export const ROWS_SCENES: readonly RowsScene[] = [
  addressScene(),
  smallScene(),
  ...MAPS.map((map) => layersScene(map)),
  ...MAPS.map((map) => companionsScene(map)),
];

/**
 * A document with one image at the center of the camera of a map, which the page loads once
 * before the scenes, so that every scene finds the image decoded
 */
export function imageWarmUp(map: MapName): { document: DrawDocument; at: [number, number] } {
  const at = placesOf(map)(0, 0);
  const image = {
    ...featureOfKind(map, 'image', 'a'),
    id: 'warm-up',
    geometry: { type: 'Point' as const, coordinates: at },
  };
  return {
    document: {
      version: '3.0.0',
      layerOrder: [LAYER],
      layers: [
        {
          id: LAYER,
          name: 'Pictures',
          visible: true,
          locked: false,
          opacity: 1,
          styleRule: undefined,
          metadata: undefined,
          items: [image.id],
        },
      ],
      features: [image],
      files: { [IMAGE_FILE]: imageFile() },
    },
    at,
  };
}

// ============================================================================
// A drag of a feature
// ============================================================================

/**
 * The maps of the pictures of a drag: flat, on the terrain seen from far (below the band of the
 * drape, the areas and the lines drawn on the plain), on the terrain in the band of the drape (the
 * areas and the lines painted on the ground), and on the globe
 */
export const DRAG_MAPS = ['flat', 'terrain', 'drape', 'globe'] as const;

/**
 * The kinds of feature dragged: a point, an area, and a point with the points around it, more
 * of them selected than the selection frames one by one (the frame of all of them and the frames
 * of their rows are drawn from the rows)
 */
export const DRAG_KINDS = ['point', 'area', 'many'] as const;

export type DragMapName = (typeof DRAG_MAPS)[number];
export type DragKindName = (typeof DRAG_KINDS)[number];

/** How each map of the pictures of a drag is set up */
export const DRAG_MAP_SETUPS: Readonly<Record<DragMapName, MapSetup>> = {
  flat: MAP_SETUPS.flat,
  terrain: { ...MAP_SETUPS.terrain, camera: { ...MAP_SETUPS.terrain.camera, zoom: 10 } },
  drape: MAP_SETUPS.terrain,
  globe: MAP_SETUPS.globe,
};

/**
 * A scene of a drag: the document of the feature `a` dragged (with the features selected with it)
 * and the feature `b` beside it, the features selected, where the pointer is pressed on `a` and
 * where it is let go of
 */
export interface DragScene {
  /** `drag/<map>/<kind>` */
  readonly name: string;
  readonly map: DragMapName;
  readonly kind: DragKindName;
  readonly document: DrawDocument;
  readonly selected: readonly string[];
  readonly from: [number, number];
  readonly to: [number, number];
}

/** The scene of a drag of a kind of feature on a map */
function dragSceneOf(map: DragMapName, kind: DragKindName): DragScene {
  const { camera } = DRAG_MAP_SETUPS[map];
  const unit = unitOf(camera);
  const at = (dx: number, dy: number): [number, number] => [
    camera.center[0] + dx * unit,
    camera.center[1] + dy * unit,
  ];
  const point = kind !== 'area';
  const featureAt = (id: string, color: string, x: number, y = 0): Feature => ({
    id,
    type: point ? 'Point' : 'Polygon',
    geometry: point
      ? { type: 'Point', coordinates: at(x, y) }
      : {
          type: 'Polygon',
          coordinates: [
            [at(x - 2, -2), at(x + 2, -2), at(x + 2, 2), at(x, 0.8), at(x - 2, 2), at(x - 2, -2)],
          ],
        },
    layerId: LAYER,
    groupId: undefined,
    visible: true,
    locked: false,
    properties: { 'maplibre-gl-draw:createdZoom': camera.zoom },
    style: point
      ? {
          pointColor: color,
          pointRadius: kind === 'many' && id !== 'a' ? 3 : 12,
          pointShape: 'circle',
          pointStrokeWidth: 2,
        }
      : { fillColor: color, fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 3 },
  });
  const features = [featureAt('a', COLORS.a, -3), featureAt('b', COLORS.b, 3)];
  const selected = ['a'];
  if (kind === 'many') {
    // The points around `a`, a grid of 32 by 32 in the box of four units around it
    for (let i = 0; i < FEW_SELECTED; i++) {
      const id = `m${i}`;
      features.push(featureAt(id, COLORS.a, -7 + (i % 32) / 4, -4 + Math.floor(i / 32) / 4));
      selected.push(id);
    }
  }
  const from = kind === 'area' ? at(-3, -0.8) : at(-3, 0);
  const document: DrawDocument = {
    version: '3.0.0',
    metadata: { title: 'pictures' },
    layerOrder: [LAYER],
    layers: [
      {
        id: LAYER,
        name: 'Pictures',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
        items: features.map((f) => f.id),
      },
    ],
    features,
  };
  return {
    name: `drag/${map}/${kind}`,
    map,
    kind,
    document,
    selected,
    from,
    to: [from[0] + 1.5 * unit, from[1] + 1 * unit],
  };
}

/** The scenes of a drag: every kind on every map */
export const DRAG_SCENES: readonly DragScene[] = DRAG_MAPS.flatMap((map) =>
  DRAG_KINDS.map((kind) => dragSceneOf(map, kind)),
);

// ============================================================================
// A drag of a vertex and of a midpoint
// ============================================================================

/** The maps of the pictures of a drag of vertices: flat, on the terrain, and on the globe */
export const VERTEX_DRAG_MAPS = ['flat', 'terrain', 'globe'] as const;

/** What is dragged: a vertex of an area, and the midpoint of one of its edges */
export const VERTEX_DRAG_KINDS = ['vertex', 'midpoint'] as const;

export type VertexDragKindName = (typeof VERTEX_DRAG_KINDS)[number];

/**
 * A scene of a drag of vertices: the area `a`, selected, whose vertex or midpoint is dragged, and
 * the area `b` beside it; where the pointer is pressed (on the vertex, or on the midpoint of the
 * edge) and where it is let go of
 */
export interface VertexDragScene {
  /** `vertex-drag/<map>/<kind>` */
  readonly name: string;
  readonly map: DragMapName;
  readonly kind: VertexDragKindName;
  readonly document: DrawDocument;
  readonly selected: readonly string[];
  readonly from: [number, number];
  readonly to: [number, number];
}

/** The scene of a drag of a vertex or of a midpoint on a map */
function vertexDragSceneOf(map: DragMapName, kind: VertexDragKindName): VertexDragScene {
  const drag = dragSceneOf(map, 'area');
  const { camera } = DRAG_MAP_SETUPS[map];
  const unit = unitOf(camera);
  const at = (dx: number, dy: number): [number, number] => [
    camera.center[0] + dx * unit,
    camera.center[1] + dy * unit,
  ];
  // The corner at the north-east of `a`, or the middle of its edge at the south
  const from = kind === 'vertex' ? at(-1, 2) : at(-3, -2);
  return {
    name: `vertex-drag/${map}/${kind}`,
    map,
    kind,
    document: drag.document,
    selected: ['a'],
    from,
    to: [from[0] + 1.2 * unit, from[1] + (kind === 'vertex' ? 1 : -1.2) * unit],
  };
}

/** The scenes of a drag of vertices: each kind on each map */
export const VERTEX_DRAG_SCENES: readonly VertexDragScene[] = VERTEX_DRAG_MAPS.flatMap((map) =>
  VERTEX_DRAG_KINDS.map((kind) => vertexDragSceneOf(map, kind)),
);

// ============================================================================
// A drag of a handle
// ============================================================================

/**
 * The name of the type of the feature of the scenes of a drag of a handle of a type: a square
 * about its point, with a handle beside it that moves the point with it (the page registers it)
 */
export const GRIP_TYPE = 'PictureGrip';

/** The keys of the type of a handle: the half size of its square and how far its handle is east */
export const GRIP_FIELDS = { half: 'half', reach: 'reach' } as const;

/** What is dragged: the radius of a circle, and the handle of a type that moves its point */
export const HANDLE_DRAG_KINDS = ['radius', 'grip'] as const;

export type HandleDragKindName = (typeof HANDLE_DRAG_KINDS)[number];

/**
 * A scene of a drag of a handle: the feature `a`, selected, whose handle is dragged, and the area
 * `b` beside it; the handle is found where the scene says (the radius handle of the circle is
 * computed from it), and the pointer goes `by` from there
 */
export interface HandleDragScene {
  /** `handle-drag/<map>/<kind>` */
  readonly name: string;
  readonly map: DragMapName;
  readonly kind: HandleDragKindName;
  readonly document: DrawDocument;
  readonly selected: readonly string[];
  /** Where the handle is, for the handle of the type (null for the radius, computed) */
  readonly handle: [number, number] | null;
  /** The move of the pointer from the handle, in degrees */
  readonly by: [number, number];
}

/** The scene of a drag of a handle on a map */
function handleDragSceneOf(map: DragMapName, kind: HandleDragKindName): HandleDragScene {
  const drag = dragSceneOf(map, 'area');
  const { camera } = DRAG_MAP_SETUPS[map];
  const unit = unitOf(camera);
  const meters = unit * 111_320 * Math.cos((camera.center[1] * Math.PI) / 180);
  const at = (dx: number, dy: number): [number, number] => [
    camera.center[0] + dx * unit,
    camera.center[1] + dy * unit,
  ];
  const a: Feature =
    kind === 'radius'
      ? {
          id: 'a',
          type: 'Circle',
          geometry: { type: 'Point', coordinates: at(-4, 0) },
          layerId: LAYER,
          groupId: undefined,
          visible: true,
          locked: false,
          properties: {
            'maplibre-gl-draw:createdZoom': camera.zoom,
            'maplibre-gl-draw:radiusMeters': 1.5 * meters,
          },
          style: { fillColor: COLORS.a, fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 3 },
        }
      : {
          id: 'a',
          type: GRIP_TYPE,
          geometry: { type: 'Point', coordinates: at(-5, 0) },
          layerId: LAYER,
          groupId: undefined,
          visible: true,
          locked: false,
          properties: {
            'maplibre-gl-draw:createdZoom': camera.zoom,
            [GRIP_FIELDS.half]: unit,
            [GRIP_FIELDS.reach]: 2 * unit,
          },
          style: { fillColor: COLORS.a },
        };
  const [, b] = drag.document.features;
  const features = [a, b];
  return {
    name: `handle-drag/${map}/${kind}`,
    map,
    kind,
    document: {
      ...drag.document,
      layers: (drag.document.layers ?? []).map((layer) => ({
        ...layer,
        items: features.map((f) => f.id),
      })),
      features,
    },
    selected: ['a'],
    handle: kind === 'grip' ? at(-3, 0) : null,
    by: kind === 'radius' ? [unit, 0] : [unit, -unit],
  };
}

/** The scenes of a drag of a handle: each kind on each map of the drags of vertices */
export const HANDLE_DRAG_SCENES: readonly HandleDragScene[] = VERTEX_DRAG_MAPS.flatMap((map) =>
  HANDLE_DRAG_KINDS.map((kind) => handleDragSceneOf(map, kind)),
);

// ============================================================================
// A rotation and a resize of the selection
// ============================================================================

/** The name of the type of the features of the transform scenes that declares its fields */
export const SIGN_TYPE = 'PictureSign';

/** The keys of the fields of the type of the transform scenes, and its half size in degrees */
export const SIGN_FIELDS = { rotation: 'angle', size: 'k', base: 'base' } as const;

/** The handles dragged: the rotation handle, and the corner at the north-east */
export const TRANSFORM_KINDS = ['rotate', 'resize'] as const;

export type TransformKindName = (typeof TRANSFORM_KINDS)[number];

/**
 * A scene of a rotation or a resize: an area `a` whose frame holds the other features selected
 * with it (an image, a circle and a feature of a type that declares its fields), so that the
 * frame of the selection is that of `a`; `b` beside it is not selected. The handle is found on
 * the page from the corners of the top of `a`
 */
export interface TransformScene {
  /** `transform/<map>/<kind>` */
  readonly name: string;
  readonly map: DragMapName;
  readonly kind: TransformKindName;
  readonly document: DrawDocument;
  readonly selected: readonly string[];
  /** The top-left and the top-right corners of `a`, and its center */
  readonly top: readonly [[number, number], [number, number]];
  readonly center: readonly [number, number];
}

/** The scene of a rotation or a resize on a map */
function transformSceneOf(map: DragMapName, kind: TransformKindName): TransformScene {
  const { camera } = DRAG_MAP_SETUPS[map];
  const unit = unitOf(camera);
  const meters = unit * 111_320 * Math.cos((camera.center[1] * Math.PI) / 180);
  const at = (dx: number, dy: number): [number, number] => [
    camera.center[0] + dx * unit,
    camera.center[1] + dy * unit,
  ];
  const base = (id: string, type: string, geometry: Feature['geometry']): Feature => ({
    id,
    type,
    geometry,
    layerId: LAYER,
    groupId: undefined,
    visible: true,
    locked: false,
    properties: { 'maplibre-gl-draw:createdZoom': camera.zoom },
    style: {},
  });
  const square = (x: number, y: number, r: number) => [
    [at(x - r, y - r), at(x + r, y - r), at(x + r, y + r), at(x - r, y + r), at(x - r, y - r)],
  ];
  const features: Feature[] = [
    {
      ...base('a', 'Polygon', { type: 'Polygon', coordinates: square(-2, 0, 3) }),
      style: { fillColor: COLORS.a, fillOpacity: 0.35, strokeColor: '#1b1b3a', strokeWidth: 3 },
    },
    {
      ...base('img', 'Image', { type: 'Point', coordinates: at(-3.2, 1.2) }),
      style: { imageOpacity: 1 },
      properties: {
        'maplibre-gl-draw:createdZoom': camera.zoom,
        'maplibre-gl-draw:imageFileId': IMAGE_FILE,
        'maplibre-gl-draw:imageWidth': 2 * UNIT_PX,
        'maplibre-gl-draw:imageHeight': 1.5 * UNIT_PX,
        'maplibre-gl-draw:rotation': 15,
      },
    },
    {
      ...base('cir', 'Circle', { type: 'Point', coordinates: at(-0.8, -1.2) }),
      style: { fillColor: '#3c8d2f', fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 2 },
      properties: {
        'maplibre-gl-draw:createdZoom': camera.zoom,
        'maplibre-gl-draw:radiusMeters': 0.9 * meters,
      },
    },
    {
      ...base('sign', SIGN_TYPE, { type: 'Point', coordinates: at(-0.8, 1.4) }),
      style: { fillColor: '#f4a259' },
      properties: {
        'maplibre-gl-draw:createdZoom': camera.zoom,
        [SIGN_FIELDS.rotation]: 20,
        [SIGN_FIELDS.size]: 1,
        [SIGN_FIELDS.base]: 0.8 * unit,
      },
    },
    {
      ...base('b', 'Polygon', { type: 'Polygon', coordinates: square(4.5, 0, 1.5) }),
      style: { fillColor: COLORS.b, fillOpacity: 0.6, strokeColor: '#1b1b3a', strokeWidth: 3 },
    },
  ];
  const document: DrawDocument = {
    version: '3.0.0',
    metadata: { title: 'pictures' },
    layerOrder: [LAYER],
    layers: [
      {
        id: LAYER,
        name: 'Pictures',
        visible: true,
        locked: false,
        opacity: 1,
        styleRule: undefined,
        metadata: undefined,
        items: features.map((f) => f.id),
      },
    ],
    features,
    files: { [IMAGE_FILE]: imageFile() },
  };
  return {
    name: `transform/${map}/${kind}`,
    map,
    kind,
    document,
    selected: ['a', 'img', 'cir', 'sign'],
    top: [at(-5, 3), at(1, 3)],
    center: at(-2, 0),
  };
}

/** The scenes of a rotation and a resize: each on every map of the drags */
export const TRANSFORM_SCENES: readonly TransformScene[] = DRAG_MAPS.flatMap((map) =>
  TRANSFORM_KINDS.map((kind) => transformSceneOf(map, kind)),
);

// ============================================================================
// A drag of a selection with a locked feature
// ============================================================================

/** The drags of a selection with a locked feature: a move, and a rotation by its handle */
export const LOCK_KINDS = ['move', 'rotate'] as const;

export type LockKindName = (typeof LOCK_KINDS)[number];

/**
 * A scene of a drag of a selection with a locked feature: the area `a` and the image on it, and
 * the area `b` beside them, locked, are selected, so that the frame of the selection holds `b`
 * too. The move takes `a` away from `b`, and the rotation turns it by a small angle about the
 * center of the frame, so that what moves is never drawn over `b`
 */
export interface LockScene {
  /** `lock/<map>/<kind>` */
  readonly name: string;
  readonly map: DragMapName;
  readonly kind: LockKindName;
  readonly document: DrawDocument;
  readonly selected: readonly string[];
  /** The locked feature */
  readonly locked: string;
  /** The corners of the box of the locked feature (south-west, north-east) */
  readonly lockedBox: readonly [[number, number], [number, number]];
  /** The top-left and the top-right corners of the frame, and its center */
  readonly top: readonly [[number, number], [number, number]];
  readonly center: readonly [number, number];
  /** Where a move is pressed, and where it goes */
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
}

/** The scene of a drag of a selection with a locked feature on a map */
function lockSceneOf(map: DragMapName, kind: LockKindName): LockScene {
  const { camera } = DRAG_MAP_SETUPS[map];
  const unit = unitOf(camera);
  const at = (dx: number, dy: number): [number, number] => [
    camera.center[0] + dx * unit,
    camera.center[1] + dy * unit,
  ];
  const transform = transformSceneOf(map, 'rotate');
  const features = transform.document.features.map((feature) =>
    feature.id === 'b' ? { ...feature, locked: true } : feature,
  );
  return {
    name: `lock/${map}/${kind}`,
    map,
    kind,
    document: { ...transform.document, features },
    selected: ['a', 'img', 'b'],
    locked: 'b',
    lockedBox: [at(3, -1.5), at(6, 1.5)],
    top: [at(-5, 3), at(6, 3)],
    center: at(0.5, 0),
    from: at(-3.5, -2),
    to: at(-4.5, -2.5),
  };
}

/** The scenes of a drag of a selection with a locked feature: each on every map of the drags */
export const LOCK_SCENES: readonly LockScene[] = DRAG_MAPS.flatMap((map) =>
  LOCK_KINDS.map((kind) => lockSceneOf(map, kind)),
);
