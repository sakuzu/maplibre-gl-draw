// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The sample features of follow-drag, east of Tokyo Station: an area, a line and a point, each
// with a name for its label, and the move the sketch of the page shows.

import type { FeatureInput, Position } from '@sakuzu/maplibre-gl-draw';

export const PLAZA: FeatureInput = {
  type: 'Polygon',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [139.7712, 35.6798],
        [139.7727, 35.6798],
        [139.7727, 35.6808],
        [139.7712, 35.6808],
        [139.7712, 35.6798],
      ],
    ],
  },
  properties: { name: 'Plaza' },
};

export const WALKING_ROUTE: FeatureInput = {
  type: 'LineString',
  geometry: {
    type: 'LineString',
    coordinates: [
      [139.7715, 35.6822],
      [139.7738, 35.6826],
      [139.7756, 35.6815],
    ],
  },
  properties: { name: 'Walking route' },
};

export const MEETING_POINT: FeatureInput = {
  type: 'Point',
  geometry: { type: 'Point', coordinates: [139.775, 35.68] },
  properties: { name: 'Meeting point' },
};

/** The move the sketch of the page shows the plaza with: about 145 m to the east */
export const PLAZA_MOVE: { from: Position; to: Position } = {
  from: [139.7712, 35.6798],
  to: [139.7728, 35.6798],
};
