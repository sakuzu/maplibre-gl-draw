// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features drawn one at a time are chosen where they are drawn: a feature a sketch draws in
 * the view from outside it is drawn, and one it draws out of the view is not
 *
 * On an instance that draws the features one by one from their list (no drawing of the rows), with
 * a custom type of point whose renderer records what it draws. Every kind of sketch that draws a
 * point elsewhere (a move, a vertex placed, a patch that gives a geometry), added by a drag of the
 * select mode or by an extension.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Feature, SketchEdit } from '../../index.js';
import { createCountedInstance } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** Where a point is in the view, and where it is far out of it */
const IN_VIEW: [number, number] = [0.2, 0];
const OUT_OF_VIEW: [number, number] = [20, 0];

/** The kinds of sketches that draw a point elsewhere */
const KINDS = ['transform', 'placeVertices', 'update'] as const;
type Kind = (typeof KINDS)[number];

/** Who adds the sketches */
const ADDERS = ['drag', 'extension'] as const;

/** The edit of a sketch that draws a point from one place at another */
function editOf(kind: Kind, id: string, from: [number, number], to: [number, number]): SketchEdit {
  switch (kind) {
    case 'transform':
      return { kind, target: [id], operation: { kind: 'translate', from, to } };
    case 'placeVertices':
      return { kind, vertices: [{ featureId: id, vertex: { ring: 0, index: 0 }, position: to }] };
    case 'update':
      return { kind, featureId: id, patch: { geometry: { type: 'Point', coordinates: to } } };
  }
}

/** An instance that draws the features one at a time, with pins whose renderer records them */
function instanceWithPins() {
  const instance = createCountedInstance({ rendering: { cacheGeometry: false } });
  instances.push(instance);
  const { draw } = instance;
  expect(instance.engine.customLayer.getTableRenderer()).toBeNull();
  let drawn: Feature[] = [];
  draw.extensions.featureTypes.add({
    type: 'pin',
    geometry: 'Point',
    renderer: {
      onAdd() {},
      draw(feature: Feature) {
        drawn.push(feature);
      },
      onRemove() {},
    },
  } as never);
  for (const [id, at] of [
    ['comes', OUT_OF_VIEW],
    ['goes', IN_VIEW],
  ] as const) {
    draw.features.create({
      id,
      type: 'pin',
      geometry: { type: 'Point', coordinates: at },
    } as never);
  }
  return {
    instance,
    /** The positions of the pins drawn in a frame, by their IDs */
    frame(): Map<string, unknown> {
      drawn = [];
      instance.map.render();
      return new Map(
        drawn.map((feature) => [
          feature.id,
          (feature.geometry as { coordinates: unknown }).coordinates,
        ]),
      );
    },
  };
}

describe('the features drawn one at a time', () => {
  it('are those in the view, with no sketch', () => {
    const { frame } = instanceWithPins();
    expect([...frame().keys()]).toEqual(['goes']);
  });

  for (const kind of KINDS) {
    for (const adder of ADDERS) {
      it(`are those a sketch draws in the view: ${kind}, ${adder}`, () => {
        const { instance, frame } = instanceWithPins();
        const { draw, engine, store } = instance;
        for (const [id, from, to] of [
          ['comes', OUT_OF_VIEW, IN_VIEW],
          ['goes', IN_VIEW, OUT_OF_VIEW],
        ] as const) {
          const edit = editOf(kind, id, [...from], [...to]);
          if (adder === 'drag') {
            engine.sketches.put({
              id: `maplibre-gl-draw:${id}`,
              edit,
              drag: { operationId: store.createOperationId(), rows: null },
            });
          } else draw.sketches.add({ id, edit });
        }
        const drawn = frame();
        expect([...drawn.keys()]).toEqual(['comes']);
        const [lng, lat] = drawn.get('comes') as [number, number];
        expect(lng).toBeCloseTo(IN_VIEW[0], 9);
        expect(lat).toBeCloseTo(IN_VIEW[1], 9);
      });
    }
  }
});
