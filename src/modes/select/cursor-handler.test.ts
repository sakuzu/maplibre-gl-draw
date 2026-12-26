// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the suppression of the operation cursor in updateCursorForSelection
 *
 * No operation cursor such as move or resize is shown where a drag of the selection does not
 * start, and it falls through to the feature hit test (pointer / default): in read-only, under
 * the interaction lock, for a selection whose features are all locked, and inside the frame over
 * a locked feature selected. A selection with a feature that is not locked shows the cursor of
 * its handles, since the drag moves that feature. The cursor reads the rule the drag start reads
 * (`selectionDragOf`), so it agrees with what is actually possible.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { MouseNormalizedEvent } from '../../dispatcher/types.js';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { Feature } from '../../store/types.js';
import { createTestDocument, testDrawnShapes, zoomOfPixelsPerDegree } from '../../test-utils.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import type { EngineModeContext } from '../handler.js';
import { updateCursorForSelection } from './cursor-handler.js';

function polygon(id: string, layerId: string): Feature {
  return {
    groupId: undefined,
    id,
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    },
    layerId,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

// A mock that maps longitude and latitude naively and linearly (1 degree = 10px). It has
// project / unproject as a pair so that the real coordinate computation of the hit test runs
// through unchanged.
function makeMap(canvas: { style: { cursor: string } }) {
  return {
    getCanvas: () => canvas,
    getZoom: () => zoomOfPixelsPerDegree(10),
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

let store: InstanceDocument;
let canvas: { style: { cursor: string } };
let context: EngineModeContext;
let hit: Feature | null;

// The screen coordinate of the polygon center (5,5). Being inside the bbox, it normally becomes
// the move cursor.
const centerEvent = { point: { x: 50, y: -50 } } as unknown as MouseNormalizedEvent;

beforeEach(() => {
  store = createTestDocument();
  store.createLayer({
    id: 'l1',
    name: 'l1',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  store.createFeature(polygon('f1', 'l1'));
  store.setSelection('feature', ['f1']);
  canvas = { style: { cursor: '' } };
  hit = null;
  context = {
    store,
    map: makeMap(canvas),
    hitTestService: { hitTest: () => hit },
    // A stub for the unified z traversal (it returns only Store features)
    hitTestTopmost: () => (hit ? { kind: 'store', feature: hit } : null),
    selectionScope: createSelectionScope(),
    // The features as they are drawn: the document, with no sketch
    drawn: testDrawnShapes(),
  } as unknown as EngineModeContext;
});

describe('updateCursorForSelection', () => {
  it('a normal selection shows the move cursor inside the bbox (control)', () => {
    updateCursorForSelection(centerEvent, context, DEFAULT_SELECTION_CONFIG);
    expect(canvas.style.cursor).toBe('move');
  });

  it('while locked no operation cursor is shown in the bbox; over a feature it is pointer', () => {
    store.setInteractionLock(true);
    hit = store.getFeature('f1') ?? null;
    updateCursorForSelection(centerEvent, context, DEFAULT_SELECTION_CONFIG);
    expect(canvas.style.cursor).toBe('pointer');
  });

  it('while read-only no operation cursor is shown; outside a feature it is default', () => {
    store.setReadOnly(true);
    hit = null;
    updateCursorForSelection(centerEvent, context, DEFAULT_SELECTION_CONFIG);
    expect(canvas.style.cursor).toBe('default');
  });

  it('no operation cursor is shown for a selection of a locked feature either', () => {
    store.updateFeature('f1', { locked: true });
    hit = store.getFeature('f1') ?? null;
    updateCursorForSelection(centerEvent, context, DEFAULT_SELECTION_CONFIG);
    expect(canvas.style.cursor).toBe('pointer');
  });

  describe('a selection with a locked feature', () => {
    // f2 beside f1, locked: the frame of the two spans from (0, 0) to (30, 10)
    beforeEach(() => {
      store.createFeature({
        ...polygon('f2', 'l1'),
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [20, 0],
              [30, 0],
              [30, 10],
              [20, 10],
              [20, 0],
            ],
          ],
        },
        locked: true,
      });
      store.setSelection('feature', ['f1', 'f2']);
    });

    // The resize handle at the north-east corner of the frame, 10 px (1 degree) outside it
    const cornerEvent = { point: { x: 310, y: -110 } } as unknown as MouseNormalizedEvent;
    // Inside the frame, over f2
    const overLockedEvent = { point: { x: 250, y: -50 } } as unknown as MouseNormalizedEvent;

    it('shows the cursor of a handle, which moves the feature that is not locked', () => {
      updateCursorForSelection(cornerEvent, context, DEFAULT_SELECTION_CONFIG);
      expect(canvas.style.cursor).toBe('ne-resize');
    });

    it('shows the move cursor over the feature that is not locked', () => {
      hit = store.getFeature('f1') ?? null;
      updateCursorForSelection(centerEvent, context, DEFAULT_SELECTION_CONFIG);
      expect(canvas.style.cursor).toBe('move');
    });

    it('shows no move cursor over the locked feature, which a drag does not move', () => {
      hit = store.getFeature('f2') ?? null;
      updateCursorForSelection(overLockedEvent, context, DEFAULT_SELECTION_CONFIG);
      expect(canvas.style.cursor).toBe('pointer');
    });

    it('shows no cursor of a handle when every feature selected is locked', () => {
      store.updateFeature('f1', { locked: true });
      updateCursorForSelection(cornerEvent, context, DEFAULT_SELECTION_CONFIG);
      expect(canvas.style.cursor).toBe('default');
    });
  });
});
