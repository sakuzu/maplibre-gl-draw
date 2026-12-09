// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The hidden vertex handles of a feature another sketch gives a geometry to: through the select
 * mode, over a built-in Store and the sketches and shapes as they are drawn
 *
 * The vertices of such a feature are named on the geometry the document holds, not on the one
 * drawn, so the select mode shows none of its vertex and midpoint handles (change 200). Where such
 * a handle would be drawn, the select mode acts as where no handle is: a click selects no vertex,
 * the cursor is that of moving the feature, and a press moves the feature, as a press elsewhere on
 * it. The Delete key deletes no vertex of it, and a vertex of it selected before the sketch came
 * is no longer selected. Each is read with the sketch there from the start, and with the sketch
 * added after a vertex was selected.
 */

import { describe, expect, it, vi } from 'vitest';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import type {
  DragNormalizedEvent,
  KeyNormalizedEvent,
  MouseNormalizedEvent,
} from '../../dispatcher/types.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { Coordinate, Feature } from '../../store/types.js';
import { selectDragParts } from '../../test-utils.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import type { EngineModeContext } from '../handler.js';
import { SelectMode } from './mode.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

/** The ring of `p` in the document: a vertex in the middle of its south side (index 1) */
const DOCUMENT_RING: Coordinate[] = [
  [0, 0],
  [10, 0],
  [20, 0],
  [20, 20],
  [0, 20],
  [0, 0],
];

/** The geometry the other sketch gives `p`: a vertex inside its box (index 3) */
const PATCHED: Feature['geometry'] = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [20, 0],
      [20, 20],
      [10, 8],
      [0, 20],
      [0, 0],
    ],
  ],
};

/** Where the vertex 3 of the geometry the sketch gives would have its handle */
const HIDDEN_VERTEX: Coordinate = [10, 8];

/** Where the midpoint between the vertices 2 and 3 of that geometry would have its handle */
const HIDDEN_MIDPOINT: Coordinate = [15, 14];

/** When the sketch comes: before anything, or after the vertex 1 of the document was selected */
const ARRIVALS = ['there from the start', 'added after a vertex was selected'] as const;

/** A map that draws 1 degree as 10 pixels, with dragPan and one canvas */
function makeMap() {
  const dragPan = {
    enabled: true,
    disable: vi.fn(() => {
      dragPan.enabled = false;
    }),
    enable: vi.fn(() => {
      dragPan.enabled = true;
    }),
    isEnabled: () => dragPan.enabled,
  };
  const canvas = { style: { cursor: '' } };
  return {
    dragPan,
    canvas,
    getCanvas: () => canvas,
    getZoom: () => 10,
    triggerRepaint: vi.fn(),
    project: (lngLat: [number, number] | { lng: number; lat: number }) => {
      const lng = Array.isArray(lngLat) ? lngLat[0] : lngLat.lng;
      const lat = Array.isArray(lngLat) ? lngLat[1] : lngLat.lat;
      return { x: lng * 10, y: -lat * 10 };
    },
    unproject: (p: [number, number] | { x: number; y: number }) => {
      const x = Array.isArray(p) ? p[0] : p.x;
      const y = Array.isArray(p) ? p[1] : p.y;
      return { lng: x / 10, lat: -y / 10 };
    },
  };
}

function mouseAt(type: 'click' | 'mousemove', at: Coordinate): MouseNormalizedEvent {
  return {
    type,
    point: { x: at[0] * 10, y: -at[1] * 10 },
    lngLat: { lng: at[0], lat: at[1] },
    originalEvent: { preventDefault: () => {} } as MouseEvent,
    modifiers: { ...NO_MODIFIERS },
  };
}

function dragAt(
  type: 'dragstart' | 'dragmove' | 'dragend',
  at: Coordinate,
  from: Coordinate,
): DragNormalizedEvent {
  return {
    ...mouseAt('click', at),
    type,
    dragStartPoint: { x: from[0] * 10, y: -from[1] * 10 },
    dragStartLngLat: { lng: from[0], lat: from[1] },
  };
}

const DELETE_KEY: KeyNormalizedEvent = {
  type: 'keydown',
  key: 'Delete',
  code: 'Delete',
  modifiers: { ...NO_MODIFIERS },
  originalEvent: { preventDefault: () => {} } as KeyboardEvent,
};

/**
 * The select mode over a Store with `p` selected, and the sketch of an extension that gives `p`
 * the geometry `PATCHED`: added before anything, or after a click selected the vertex 1 of the
 * document (whose selection is read then)
 */
function scene(arrival: (typeof ARRIVALS)[number]) {
  const rows = createStore();
  const store = createDocumentAccess(rows);
  store.createLayer({
    id: 'l1',
    name: 'l1',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  store.createFeature({
    id: 'p',
    type: 'Polygon',
    geometry: { type: 'Polygon', coordinates: [DOCUMENT_RING] },
    layerId: 'l1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  });
  const parts = selectDragParts(store, rows);
  const map = makeMap();
  const context = {
    store,
    map,
    hitTestService: { hitTest: () => null },
    // The pointer is on `p` wherever it is
    hitTestTopmost: () => ({ kind: 'store', feature: store.getFeature('p') }),
    plugins: undefined,
    selectionScope: createSelectionScope(),
    ...parts,
  } as unknown as EngineModeContext;
  const mode = new SelectMode();
  mode.onStart(context);
  store.setSelection('feature', ['p']);
  /** The vertices selected just before the sketch came (null when it was there from the start) */
  let selectedBefore: unknown = null;
  if (arrival === 'added after a vertex was selected') {
    mode.onClick(mouseAt('click', [10, 0]));
    selectedBefore = store.getVertexSelection();
  }
  parts.sketches.put({
    id: 'other',
    edit: { kind: 'update', featureId: 'p', patch: { geometry: PATCHED } },
  });
  /** The geometries of `p` written, read from the changes of the document */
  const written: unknown[] = [];
  store.subscribe((change) => {
    for (const entry of change.features?.updated ?? []) {
      if (entry.id === 'p' && entry.feature.geometry !== entry.previous.geometry) {
        written.push(entry.feature.geometry);
      }
    }
  });
  return { store, map, mode, parts, selectedBefore, written };
}

describe('the vertex handles of a feature another sketch gives a geometry to', () => {
  for (const arrival of ARRIVALS) {
    it(`leaves no vertex of it selected: the sketch ${arrival}`, () => {
      const { store, selectedBefore } = scene(arrival);
      if (arrival === 'added after a vertex was selected') {
        expect(selectedBefore).toEqual({ featureId: 'p', vertices: [{ ring: 0, index: 1 }] });
      }
      expect(store.getVertexSelection()).toBeNull();
    });

    it(`selects no vertex on a click where a hidden handle would be: the sketch ${arrival}`, () => {
      const { store, mode } = scene(arrival);
      mode.onClick(mouseAt('click', HIDDEN_VERTEX));
      expect(store.getVertexSelection()).toBeNull();
      expect(store.getSelection().ids.toArray()).toEqual(['p']);
    });

    it(`shows the cursor of a move where a hidden handle would be: the sketch ${arrival}`, () => {
      const { map, mode } = scene(arrival);
      for (const at of [HIDDEN_VERTEX, HIDDEN_MIDPOINT]) {
        map.canvas.style.cursor = '';
        mode.onMouseMove(mouseAt('mousemove', at));
        expect(map.canvas.style.cursor, `${at}`).toBe('move');
      }
    });

    it(`deletes no vertex of it with the Delete key: the sketch ${arrival}`, () => {
      const { store, mode, written } = scene(arrival);
      // A vertex selected while the sketch is there, as `draw.vertexSelection.set` selects it
      if (arrival === 'there from the start') {
        store.setSelectedVertices({ featureId: 'p', vertices: [{ ring: 0, index: 1 }] });
      }
      mode.onKeyDown(DELETE_KEY);
      expect(written).toEqual([]);
      if (arrival === 'there from the start') {
        expect(store.getFeature('p')?.geometry).toEqual({
          type: 'Polygon',
          coordinates: [DOCUMENT_RING],
        });
      }
    });

    for (const [name, at] of [
      ['vertex', HIDDEN_VERTEX],
      ['midpoint', HIDDEN_MIDPOINT],
    ] as const) {
      it(`moves the feature on a press where a hidden ${name} handle would be: the sketch ${arrival}`, () => {
        const { store, map, mode } = scene(arrival);
        mode.onDragStart(dragAt('dragstart', at, at));
        mode.onDragMove(dragAt('dragmove', [at[0] + 1, at[1] + 1], at));
        expect(store.getDragState()?.operation).toBe('move');
        expect(map.dragPan.isEnabled()).toBe(false);
        mode.onDragEnd(dragAt('dragend', [at[0] + 1, at[1] + 1], at));
      });
    }
  }
});
