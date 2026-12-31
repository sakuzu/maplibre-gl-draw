// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing the playground opens on: the plan of a street fair east of Tokyo Station
 *
 * A drawing someone could have made with the tools of the toolbar, one or a few of each kind,
 * large and apart from each other, so that a visitor sees what there is to press: two areas and
 * a circle, the route of a parade and a way around it, four places and a picture.
 *
 * Plain data, with nothing of the page: the test of the sample geometry imports it.
 */

import type { DrawDocument, DrawProperties, Position } from '@sakuzu/maplibre-gl-draw';
import { buildDocument, type SceneFeature, type SceneLayer } from './scene';

/** The box of the drawing, which the page fits the map to */
export const OVERVIEW_BOUNDS: [number, number, number, number] = [
  139.7658, 35.6738, 139.7806, 35.6858,
];

/** The feature the pictures of the README select, to show its frame and its vertex handles */
export const SELECTED_FEATURE = 'market';

/** The layer new drawings go into */
export const ACTIVE_LAYER = 'layer-places';

/** The ID of the embedded image */
const IMAGE_FILE = 'file-station';

/** The zoom the features were drawn at, which their sizes in pixels are given for */
const DRAWN_AT_ZOOM = 15;

/** A name in English and in Japanese */
type Name = readonly [en: string, ja: string];

type Shape = Omit<SceneFeature, 'properties'> & { name: Name; properties?: DrawProperties };

const AREAS: Shape[] = [
  {
    id: 'walk',
    name: ['Five minutes on foot', '歩いて 5 分'],
    type: 'Circle',
    geometry: { type: 'Point', coordinates: [139.77405, 35.68225] },
    properties: {
      'maplibre-gl-draw:radiusMeters': 330,
      'maplibre-gl-draw:radiusHandleAngle': 45,
    },
    style: { fillColor: '#3A86FF', fillOpacity: 0.16, strokeColor: '#3A86FF', strokeWidth: 2.5 },
  },
  {
    id: 'market',
    name: ['Market', '市場'],
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [139.77455, 35.67925],
          [139.77835, 35.67985],
          [139.77925, 35.67765],
          [139.77715, 35.67655],
          [139.77465, 35.67715],
          [139.77455, 35.67925],
        ],
      ],
    },
    style: { fillColor: '#8338EC', fillOpacity: 0.4, strokeColor: '#5A189A', strokeWidth: 3 },
  },
  {
    id: 'garden',
    name: ['Garden', '庭'],
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [139.7781, 35.6846],
          [139.7801, 35.6849],
          [139.7804, 35.6829],
          [139.7786, 35.6823],
          [139.7781, 35.6846],
        ],
      ],
    },
    style: { fillColor: '#06D6A0', fillOpacity: 0.45, strokeColor: '#04836B', strokeWidth: 2.5 },
  },
];

const ROUTES: Shape[] = [
  {
    id: 'detour',
    name: ['Way around', '回り道'],
    type: 'LineString',
    geometry: {
      type: 'LineString',
      coordinates: [
        [139.77435, 35.6844],
        [139.7768, 35.6836],
        [139.7771, 35.6811],
        [139.7801, 35.6806],
      ],
    },
    style: { strokeColor: '#E85D04', strokeWidth: 4, strokeOpacity: 1, lineStyle: 'dashed' },
  },
  {
    id: 'parade',
    name: ['Parade', 'パレード'],
    type: 'LineString',
    geometry: {
      type: 'LineString',
      coordinates: [
        [139.77435, 35.6844],
        [139.77375, 35.6822],
        [139.7718, 35.67925],
        [139.77025, 35.6768],
        [139.7683, 35.6746],
      ],
    },
    style: { strokeColor: '#F72585', strokeWidth: 8, strokeOpacity: 1 },
  },
];

/** A place: its shape and its color */
function place(
  id: string,
  name: Name,
  pointShape: 'circle' | 'square' | 'triangle' | 'star',
  pointColor: string,
  coordinates: Position,
): Shape {
  return {
    id,
    name,
    type: 'Point',
    geometry: { type: 'Point', coordinates },
    style: {
      pointShape,
      pointColor,
      pointRadius: pointShape === 'star' ? 17 : 13,
      pointStrokeColor: '#1F2937',
      pointStrokeWidth: 2,
    },
  };
}

const PLACES: Shape[] = [
  place('start', ['Start', '出発'], 'circle', '#F72585', [139.77435, 35.6844]),
  place('stage', ['Stage', '舞台'], 'star', '#FFBE0B', [139.7768, 35.6784]),
  place('information', ['Information', '案内所'], 'square', '#3A86FF', [139.77265, 35.6817]),
  place('goal', ['Goal', '到着'], 'triangle', '#F72585', [139.7683, 35.6746]),
  {
    id: 'station',
    name: ['Station', '駅'],
    type: 'Image',
    geometry: { type: 'Point', coordinates: [139.7683, 35.6796] },
    properties: {
      'maplibre-gl-draw:imageFileId': IMAGE_FILE,
      'maplibre-gl-draw:imageWidth': 150,
      'maplibre-gl-draw:imageHeight': 100,
      'maplibre-gl-draw:rotation': 0,
    },
    style: { imageOpacity: 1 },
  },
];

/** The features of the drawing, under the names of one language */
function named(shapes: Shape[], ja: boolean): SceneFeature[] {
  return shapes.map(({ name, properties, ...feature }) => ({
    ...feature,
    properties: {
      name: name[ja ? 1 : 0],
      'maplibre-gl-draw:createdZoom': DRAWN_AT_ZOOM,
      ...properties,
    },
  }));
}

/** The layers of the drawing, from the back */
function createLayers(ja: boolean): SceneLayer[] {
  return [
    { id: 'layer-areas', name: ja ? 'エリア' : 'Areas', features: named(AREAS, ja) },
    { id: 'layer-routes', name: ja ? '道' : 'Routes', features: named(ROUTES, ja) },
    { id: ACTIVE_LAYER, name: ja ? '場所' : 'Places', features: named(PLACES, ja) },
  ];
}

/** The layers in English, for the test of the sample geometry */
export const OVERVIEW_LAYERS = createLayers(false);

/** The document of the drawing, with the picture of the station */
export function createOverviewDocument(image: string, ja: boolean): DrawDocument {
  return buildDocument(ja ? '街の催し' : 'Street fair', createLayers(ja), [
    { id: IMAGE_FILE, mimeType: 'image/png', dataURL: image },
  ]);
}
