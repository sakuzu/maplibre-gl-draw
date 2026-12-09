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
 * it, or, out of the box of the feature, is left to the map. A vertex of it selected stays
 * selected, its mark not drawn, and the Delete key of the select mode deletes nothing then,
 * neither a vertex nor the feature. Once the sketch is removed, the
 * vertex handles and the mark of the vertex selected are drawn again. Each is read with the sketch
 * there from the start, and with the sketch added after a vertex was selected. The public
 * `draw.vertexSelection.delete()` still deletes the vertices its caller names.
 */

import type { CustomRenderMethodInput } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import type {
  DragNormalizedEvent,
  KeyNormalizedEvent,
  MouseNormalizedEvent,
} from '../../dispatcher/types.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { Coordinate, Feature } from '../../store/types.js';
import { createCountedInstance, selectDragParts } from '../../test-utils.js';
import { computeSelectionBoundingBox } from '../../view/ui/helper.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import { renderSelectionUI } from '../../view/ui/selection-ui-drawer.js';
import type { EngineModeContext } from '../handler.js';
import { SelectMode } from './mode.js';

// The midpoint handles are given a size whose half (20 pixels) is more than the margin of the
// selection box (10 pixels), so that a hidden midpoint handle reaches out of the box: with the
// sizes the select mode draws (the half of every handle less than the margin), no handle reaches
// out of it, and a press on a hidden handle inside the box moves the feature either way
vi.mock('../../shared/config/selection.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../shared/config/selection.js')>();
  const config = original.DEFAULT_SELECTION_CONFIG;
  return {
    ...original,
    DEFAULT_SELECTION_CONFIG: {
      ...config,
      midpointHandle: {
        ...config.midpointHandle,
        point: { ...config.midpointHandle.point, size: 40 },
      },
    },
  };
});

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

/**
 * A point out of the box of `p` (1 degree below its south side, 10 pixels, and the margin of the
 * box) and off `p`, but within the hidden handle of the midpoint between the vertices 0 and 1 of
 * the geometry the sketch gives, at (10, 0)
 */
const OUT_OF_THE_BOX: Coordinate = [10, -1.5];

/** When the sketch comes: before anything, or after the vertex 1 of the document was selected */
const ARRIVALS = ['there from the start', 'added after a vertex was selected'] as const;

/** The vertex selected in the cells that select one: the vertex 1 of the document */
const SELECTED = { featureId: 'p', vertices: [{ ring: 0, index: 1 }] };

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

function mouseAt(type: 'click' | 'mousedown' | 'mousemove', at: Coordinate): MouseNormalizedEvent {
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
    // The pointer is on `p` within the box [0, 0] to [20, 20] of the geometry the sketch gives
    hitTestTopmost: (point: { x: number; y: number }) => {
      const lng = point.x / 10;
      const lat = -point.y / 10;
      const on = lng >= 0 && lng <= 20 && lat >= 0 && lat <= 20;
      return on ? { kind: 'store', feature: store.getFeature('p') } : null;
    },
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

/**
 * The vertex handles the selection UI draws for `p` as it is drawn, with the vertex selection of
 * the Store: whether they are drawn, and the vertices drawn with the mark of a vertex selected
 */
function vertexHandlesOf(built: ReturnType<typeof scene>): {
  shown: boolean;
  marked: readonly unknown[];
} {
  const options: {
    showVertex?: boolean;
    selectedVertices?: readonly unknown[];
  }[] = [];
  const renderer = {
    setTransform: vi.fn(),
    setProjectionData: vi.fn(),
    draw: vi.fn(),
    computeCombinedFeatureBoundingBox: (features: Feature[]) =>
      computeSelectionBoundingBox(features),
    computeFeatureBoundingBox: (feature: Feature) => computeSelectionBoundingBox([feature]),
  };
  const handles = {
    setTransform: vi.fn(),
    setProjectionData: vi.fn(),
    drawAllHandles: (_feature: Feature, _bbox: unknown, shown: (typeof options)[number]) =>
      options.push(shown),
  };
  const { store, parts } = built;
  renderSelectionUI(
    [parts.drawn.over(store.getFeature('p') as Feature)],
    10,
    {} as CustomRenderMethodInput['defaultProjectionData'],
    {
      selectionUIRenderer: renderer as never,
      selectionHandlesRenderer: handles as never,
      pointInstanceRenderer: null,
      map: { ...built.map, getBounds: () => null } as never,
      scope: createSelectionScope(),
      anchorProjector: null,
      givesGeometry: (id) => parts.drawn.givesGeometry(id),
    },
    null,
    store.getVertexSelection(),
  );
  const shown = options.some((option) => option.showVertex === true);
  // The drawer still passes the vertices selected while it hides the vertex handles: the marks are
  // drawn only with the vertex handles (`showVertex`, read in `drawAllHandles` of handles.ts), so
  // none is read as marked then. This rests on that rule of handles.ts, not checked here
  return {
    shown,
    marked: shown ? options.flatMap((option) => option.selectedVertices ?? []) : [],
  };
}

/** Instances made by the cells, destroyed after each */
const instances: ReturnType<typeof createCountedInstance>[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

describe('the vertex handles of a feature another sketch gives a geometry to', () => {
  for (const arrival of ARRIVALS) {
    it(`keeps the vertex selected before the sketch came: the sketch ${arrival}`, () => {
      const { store, selectedBefore } = scene(arrival);
      const before = arrival === 'added after a vertex was selected' ? SELECTED : null;
      expect(selectedBefore).toEqual(before);
      expect(store.getVertexSelection()).toEqual(before);
    });

    it(`draws the vertex selected again once the sketch is removed: the sketch ${arrival}`, () => {
      const built = scene(arrival);
      const { store, parts } = built;
      // A vertex selected while the sketch is there, as `draw.vertexSelection.set` selects it
      if (arrival === 'there from the start') store.setSelectedVertices(SELECTED);
      expect(vertexHandlesOf(built)).toEqual({ shown: false, marked: [] });
      parts.sketches.remove('other');
      expect(store.getVertexSelection()).toEqual(SELECTED);
      expect(vertexHandlesOf(built)).toEqual({
        shown: true,
        marked: SELECTED.vertices,
      });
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

    it(`deletes neither a vertex nor the feature with the Delete key: the sketch ${arrival}`, async () => {
      const { store, mode, written } = scene(arrival);
      // A vertex selected while the sketch is there, as `draw.vertexSelection.set` selects it
      if (arrival === 'there from the start') store.setSelectedVertices(SELECTED);
      mode.onKeyDown(DELETE_KEY);
      // A deletion of features is written in parts, which nothing waits for
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(written).toEqual([]);
      expect(store.getFeature('p')?.geometry).toEqual({
        type: 'Polygon',
        coordinates: [DOCUMENT_RING],
      });
      expect(store.getVertexSelection()).toEqual(SELECTED);
      expect(store.getSelection().ids.toArray()).toEqual(['p']);
    });

    for (const [name, at] of [
      ['vertex', HIDDEN_VERTEX],
      ['midpoint', HIDDEN_MIDPOINT],
    ] as const) {
      it(`moves the feature on a press where a hidden ${name} handle would be: the sketch ${arrival}`, () => {
        const { store, map, mode } = scene(arrival);
        // The press is in the box of `p`: the select mode takes it, as where no handle is
        expect(mode.onMouseDown(mouseAt('mousedown', at))).toBe(true);
        expect(map.dragPan.isEnabled()).toBe(false);
        mode.onDragStart(dragAt('dragstart', at, at));
        mode.onDragMove(dragAt('dragmove', [at[0] + 1, at[1] + 1], at));
        expect(store.getDragState()?.operation).toBe('move');
        expect(map.dragPan.isEnabled()).toBe(false);
        mode.onDragEnd(dragAt('dragend', [at[0] + 1, at[1] + 1], at));
      });
    }

    it(`leaves to the map a press out of the box where a hidden handle would be: the sketch ${arrival}`, () => {
      const { store, map, mode } = scene(arrival);
      // Nothing of the select mode is there: the press is not taken and the map pans
      expect(mode.onMouseDown(mouseAt('mousedown', OUT_OF_THE_BOX))).toBe(false);
      expect(map.dragPan.isEnabled()).toBe(true);
      const to: Coordinate = [OUT_OF_THE_BOX[0] + 1, OUT_OF_THE_BOX[1] - 1];
      mode.onDragStart(dragAt('dragstart', OUT_OF_THE_BOX, OUT_OF_THE_BOX));
      mode.onDragMove(dragAt('dragmove', to, OUT_OF_THE_BOX));
      expect(store.getDragState()).toBeNull();
      expect(map.dragPan.isEnabled()).toBe(true);
      expect(store.getFeature('p')?.geometry).toEqual({
        type: 'Polygon',
        coordinates: [DOCUMENT_RING],
      });
    });
  }
});

describe('draw.vertexSelection.delete() on a feature another sketch gives a geometry to', () => {
  it('deletes the vertices named on the geometry the document holds', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw } = instance;
    draw.features.create({
      id: 'p',
      type: 'Polygon',
      geometry: { type: 'Polygon', coordinates: [DOCUMENT_RING] },
    });
    draw.sketches.add({
      id: 'other',
      edit: { kind: 'update', featureId: 'p', patch: { geometry: PATCHED } },
    });
    draw.vertexSelection.set('p', SELECTED.vertices);
    expect(draw.vertexSelection.delete()).toBe(true);
    expect(draw.features.get('p')?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [DOCUMENT_RING.filter((_, index) => index !== 1)],
    });
  });
});
