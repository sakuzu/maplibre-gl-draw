// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames and the boxes of the sets of features framed in a color (`draw.highlights`) follow
 * the features a sketch draws elsewhere
 *
 * Every kind of sketch that draws a feature elsewhere (a move, a vertex placed, a patch that gives
 * a geometry), added by a drag of the select mode or by an extension, on an instance that draws the
 * rows and on one that draws the features one at a time: the box of the set is the box of its
 * features where they are drawn (`draw.rendered.get`), and the features framed one at a time are
 * the features as they are drawn.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHighlights } from '../../api/impl/highlights.js';
import type { Feature, SketchEdit } from '../../index.js';
import { createCountedInstance } from '../../test-utils.js';
import { SelectionUIRenderer } from './selection-ui/renderer.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** The kinds of sketches that draw a feature elsewhere */
const KINDS = ['transform', 'placeVertices', 'update'] as const;
type Kind = (typeof KINDS)[number];

/** Who adds the sketches */
const ADDERS = ['drag', 'extension'] as const;

/** The ways the instance draws: from the rows, or the features one at a time */
const DRAWINGS = ['rows', 'one at a time'] as const;

/** The edit of a sketch that draws a point 0.3 degrees east of where the document holds it */
function editOf(kind: Kind, id: string, at: [number, number]): SketchEdit {
  const to: [number, number] = [at[0] + 0.3, at[1]];
  switch (kind) {
    case 'transform':
      return { kind, target: [id], operation: { kind: 'translate', from: at, to } };
    case 'placeVertices':
      return { kind, vertices: [{ featureId: id, vertex: { ring: 0, index: 0 }, position: to }] };
    case 'update':
      return { kind, featureId: id, patch: { geometry: { type: 'Point', coordinates: to } } };
  }
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

/** The position of a point feature */
function positionOf(feature: Feature | undefined): [number, number] {
  if (!feature) throw new Error('no feature');
  return (feature.geometry as unknown as { coordinates: [number, number] }).coordinates;
}

describe('the frames and the boxes of a set', () => {
  for (const drawing of DRAWINGS) {
    for (const kind of KINDS) {
      for (const adder of ADDERS) {
        it(`follow the features a sketch draws elsewhere: ${kind}, ${adder}, ${drawing}`, () => {
          const instance = createCountedInstance(
            drawing === 'rows' ? {} : { rendering: { cacheGeometry: false } },
          );
          instances.push(instance);
          const { draw, engine, store } = instance;
          const places: Record<string, [number, number]> = { a: [-0.5, -0.2], b: [0.1, 0.4] };
          for (const [id, at] of Object.entries(places)) {
            draw.features.create({
              id,
              type: 'Point',
              geometry: { type: 'Point', coordinates: at },
            });
          }
          settle(instance);
          createHighlights(engine.highlights, { store: engine.context.store }).set({
            id: 'set',
            target: ['a', 'b'],
            color: '#ff0000',
          });
          settle(instance);
          for (const [id, at] of Object.entries(places)) {
            const edit = editOf(kind, id, at);
            if (adder === 'drag') {
              engine.sketches.put({
                id: `maplibre-gl-draw:${id}`,
                edit,
                drag: { operationId: store.createOperationId(), rows: null },
              });
            } else draw.sketches.add({ id, edit });
          }
          const framed = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetFrames');
          settle(instance);
          const [a, b] = ['a', 'b'].map((id) => positionOf(draw.rendered.get(id)));
          expect(a[0]).toBeCloseTo(places.a[0] + 0.3, 9);
          const box = engine.highlightBox('set');
          const expected = [
            Math.min(a[0], b[0]),
            Math.min(a[1], b[1]),
            Math.max(a[0], b[0]),
            Math.max(a[1], b[1]),
          ];
          expect(box).not.toBeNull();
          for (let i = 0; i < 4; i++) expect(box?.[i]).toBeCloseTo(expected[i], 9);
          if (drawing === 'one at a time') {
            const calls = framed.mock.calls;
            const last = calls[calls.length - 1][0].map((entry) => entry.feature);
            expect(new Map(last.map((feature) => [feature.id, positionOf(feature)]))).toEqual(
              new Map([
                ['a', a],
                ['b', b],
              ]),
            );
          }
        });
      }
    }
  }
});
