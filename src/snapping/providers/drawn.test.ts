// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The candidates of the features of the Store read as they are drawn: a feature whose vertices a
 * sketch places is a candidate with its vertices and its edges where they are drawn, found by the
 * index of the shapes as they are drawn also where the spatial index of the document does not have
 * it, and the vertex dragged is left out
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { BoundingBox, Feature } from '../../store/types.js';
import { builtInFields, selectDragParts } from '../../test-utils.js';
import { createDrawnIndex, type DrawnIndex } from '../../view/sketch/drawn-hits.js';
import type { SnapProviderContext } from '../types.js';
import { createStoreEdgeSnapProvider, createStoreVertexSnapProvider } from './store.js';

/** A line of the layer */
function line(id: string, coordinates: number[][]): Feature {
  return {
    id,
    type: 'LineString',
    geometry: { type: 'LineString', coordinates },
    layerId: 'l1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

let store: InstanceDocument;
let parts: ReturnType<typeof selectDragParts>;
let deps: { store: InstanceDocument; spatialIndex: StoreSpatialIndex | DrawnIndex };
/** The index of the shapes as they are drawn, over the index of the document */
let drawnIndex: DrawnIndex;

beforeEach(() => {
  const rows = createStore();
  store = createDocumentAccess(rows);
  store.createLayer({
    id: 'l1',
    name: 'l1',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  parts = selectDragParts(store, rows);
  const index = new StoreSpatialIndex(store);
  drawnIndex = createDrawnIndex({
    index,
    sketches: parts.sketches,
    drawn: parts.drawn,
    document: store,
    fieldsOf: builtInFields,
  });
  // The providers query the index of the shapes as they are drawn, as in an instance
  deps = { store, spatialIndex: drawnIndex };
  store.createFeature(
    line('ln', [
      [0, 0],
      [1, 0],
      [2, 0],
    ]),
  );
  // The vertex in the middle is drawn far from where the document has it
  parts.sketches.put({
    id: 's',
    edit: {
      kind: 'placeVertices',
      vertices: [{ featureId: 'ln', vertex: { ring: 0, index: 1 }, position: [1, 50] }],
    },
  });
});

/**
 * The context of a query about a position, with the features read as they are drawn or as the
 * document holds them
 */
function contextAt(lng: number, lat: number, drawn: boolean): SnapProviderContext {
  return {
    zoom: 10,
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    lngLat: { lng, lat },
    point: { x: lng * 10, y: -lat * 10 },
    tolerancePx: 10,
    toleranceLngDeg: 0.5,
    toleranceLatDeg: 0.5,
    excludeVertex: { featureId: 'ln', vertex: { ring: 0, index: 1 } },
    ...(drawn ? { drawn: drawnIndex } : {}),
  };
}

/** The box of a query about a position */
function boxAt(lng: number, lat: number): BoundingBox {
  return { minX: lng - 0.5, minY: lat - 0.5, maxX: lng + 0.5, maxY: lat + 0.5 };
}

describe('the candidates of a feature whose vertices a sketch places', () => {
  it('are its vertices where they are drawn, but the vertex dragged', () => {
    const vertices = createStoreVertexSnapProvider(deps);
    const all = (lng: number, lat: number) => ({
      ...contextAt(lng, lat, true),
      excludeVertex: undefined,
    });
    // Where the document has the vertex in the middle, no vertex is drawn
    expect(vertices.candidates(boxAt(1, 0), all(1, 0))).toEqual([]);
    // Where it is drawn, it is a candidate, and the vertex dragged is left out
    expect(vertices.candidates(boxAt(1, 50), all(1, 50))).toEqual([
      { kind: 'vertex', coordinate: [1, 50], featureId: 'ln', vertex: { ring: 0, index: 1 } },
    ]);
    expect(vertices.candidates(boxAt(1, 50), contextAt(1, 50, true))).toEqual([]);
    // Without the shapes as they are drawn, the vertex of the document is a candidate
    expect(
      vertices.candidates(boxAt(1, 0), { ...contextAt(1, 0, false), excludeVertex: undefined }),
    ).toHaveLength(1);
    // The first vertex is a candidate where it is drawn (and is)
    expect(vertices.candidates(boxAt(0, 0), contextAt(0, 0, true))).toEqual([
      { kind: 'vertex', coordinate: [0, 0], featureId: 'ln', vertex: { ring: 0, index: 0 } },
    ]);
  });

  it('are its edges where they are drawn, also where the index of the document has none', () => {
    const edges = createStoreEdgeSnapProvider(deps);
    // An edge not touching the vertex dragged is drawn far from the document: none is there
    expect(edges.candidates(boxAt(1, 25), contextAt(1, 25, true))).toEqual([]);
    store.createFeature(
      line('other', [
        [5, 5],
        [6, 5],
      ]),
    );
    // A vertex not dragged moves the edges where they are drawn: the edges of the line are
    // found where the index of the document does not have the line
    parts.sketches.put({
      id: 's',
      edit: {
        kind: 'placeVertices',
        vertices: [{ featureId: 'ln', vertex: { ring: 0, index: 2 }, position: [1, 50] }],
      },
    });
    const found = edges.candidates(boxAt(1, 25), {
      ...contextAt(1, 25, true),
      excludeVertex: undefined,
    });
    expect(found).toEqual([
      {
        kind: 'edge',
        start: [1, 0],
        end: [1, 50],
        startRef: { ring: 0, index: 1 },
        endRef: { ring: 0, index: 2 },
        featureId: 'ln',
      },
    ]);
    // Without the shapes as they are drawn, nothing is there
    expect(edges.candidates(boxAt(1, 25), contextAt(1, 25, false))).toEqual([]);
  });
});
