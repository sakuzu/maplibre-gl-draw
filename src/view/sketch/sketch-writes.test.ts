// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features a sketch marked as being written draws as the document holds them, on a real
 * instance: one table of who added the sketch, its kind and target, how it was marked, and the
 * change that comes after
 *
 * The expectations come from the text of the declaration (`SketchInput.isBeingWritten`) and the
 * answers taken for it: once marked, a feature whose shape a change wrote is drawn as the
 * document holds it. For a sketch of the select mode, the features the changes of its operation
 * updated; for another, the features any change updated whose geometry, or a field their type
 * moves, was written. The fields written are known by layer: a change that writes the shape of
 * one row writes the shape of every row it updated in that layer. Added again still marked, a
 * sketch keeps what was written; unmarked, it forgets it and nothing more is written. A deleted
 * feature, or a document replaced, is taken out of what was written. The features of layers are
 * those there when the sketch was first added: a feature deleted and made again is not one of them.
 */

import { describe, expect, it } from 'vitest';
import { makeIdSet } from '../../api/impl/id-set.js';
import type { SketchEdit } from '../../api/sketches.js';
import { createCountedInstance, rowWrites } from '../../test-utils.js';
import type { SketchInput } from './sketches.js';

const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** Who adds the sketch: a drag of the select mode (with its operation), or the code outside */
const ADDERS = ['drag', 'outside'] as const;
type Adder = (typeof ADDERS)[number];

/** The kinds and targets of the sketches, each naming `f` and `c` (a patch names `f` only) */
const EDITS = {
  'a move of an array of IDs': (): SketchEdit => ({
    kind: 'transform',
    target: ['f', 'c'],
    operation: { kind: 'translate', from: [0, 0], to: [1, 0] },
  }),
  'a move of an IdSet': (): SketchEdit => ({
    kind: 'transform',
    target: makeIdSet(['f', 'c']),
    operation: { kind: 'translate', from: [0, 0], to: [1, 0] },
  }),
  'a move of the features of a layer': (): SketchEdit => ({
    kind: 'transform',
    target: { layerIds: ['L'], exceptIds: ['g'] },
    operation: { kind: 'translate', from: [0, 0], to: [1, 0] },
  }),
  'vertices placed': (): SketchEdit => ({
    kind: 'placeVertices',
    vertices: [
      { featureId: 'f', vertex: { ring: 0, index: 0 }, position: [5, 5] },
      { featureId: 'c', vertex: { ring: 0, index: 0 }, position: [5, 5] },
    ],
  }),
  'a patch': (): SketchEdit => ({
    kind: 'update',
    featureId: 'f',
    patch: { properties: { shown: true } },
  }),
} satisfies Record<string, () => SketchEdit>;
type EditName = keyof typeof EDITS;

/** How the sketch is marked, and whether what was written before is kept */
const MARKS = [
  'marked once added',
  'added again marked, after a change',
  'added again unmarked, after a change',
] as const;

/**
 * The changes after the mark: whose operation writes (that of the drag, for a sketch of a drag;
 * another for any), and which fields of which rows
 */
const CHANGES = [
  'its operation writes the geometry of f',
  'another operation writes the geometry of f',
  'its operation writes a field of f not of the shape',
  'its operation writes the geometry of g and a field of f not of the shape',
  'its operation writes the radius of c',
  'its operation writes the geometry of f, then of c, in two parts',
  'f is deleted and made again',
  'the document is replaced',
] as const;
type Change = (typeof CHANGES)[number];

/** The features each change has the sketch draw as the document holds them, by who added it */
function writtenBy(change: Change, adder: Adder): readonly string[] {
  switch (change) {
    case 'its operation writes the geometry of f':
      return ['f'];
    case 'another operation writes the geometry of f':
      return adder === 'outside' ? ['f'] : [];
    case 'its operation writes a field of f not of the shape':
      return adder === 'drag' ? ['f'] : [];
    case 'its operation writes the geometry of g and a field of f not of the shape':
      // The fields written are known by layer: f is written with g
      return ['f'];
    case 'its operation writes the radius of c':
      return ['c'];
    case 'its operation writes the geometry of f, then of c, in two parts':
      return ['f', 'c'];
    case 'f is deleted and made again':
    case 'the document is replaced':
      return [];
  }
}

/** A line of the document moved a little */
const line = (x: number) => ({
  type: 'LineString' as const,
  coordinates: [
    [x, 0],
    [x + 1, 0],
  ],
});

/** Builds an instance with the features `f`, `g` (lines) and `c` (a circle) in the layer L */
function scene() {
  const instance = createCountedInstance();
  const { draw, engine, store } = instance;
  draw.layers.create({ id: 'L', name: 'L' });
  draw.layers.setActive('L');
  draw.features.createMany([
    { id: 'f', type: 'LineString', geometry: line(0) },
    { id: 'g', type: 'LineString', geometry: line(2) },
    {
      id: 'c',
      type: 'Circle',
      geometry: { type: 'Point', coordinates: [0, 2] },
      properties: { [RADIUS]: 1000 },
    },
  ]);
  const document = engine.context.store;
  /** Writes in a transaction of the Store from outside, as a part of an operation */
  const write = (operationId: number, fn: () => void, hasMoreParts = false) =>
    store.transact(fn, 'remote', { operationId, hasMoreParts });
  return { ...instance, document, write };
}

/** Runs a change of the table, with the number of the operation of the sketch */
function runChange(
  { document, store, write }: ReturnType<typeof scene>,
  change: Change,
  own: number,
): void {
  switch (change) {
    case 'its operation writes the geometry of f':
      write(own, () => document.updateFeature('f', { geometry: line(0.5) }));
      return;
    case 'another operation writes the geometry of f':
      write(store.createOperationId(), () => document.updateFeature('f', { geometry: line(0.5) }));
      return;
    case 'its operation writes a field of f not of the shape':
      write(own, () => document.updateFeature('f', { properties: { name: 'x' } }));
      return;
    case 'its operation writes the geometry of g and a field of f not of the shape':
      write(own, () => {
        document.updateFeature('g', { geometry: line(2.5) });
        document.updateFeature('f', { properties: { name: 'x' } });
      });
      return;
    case 'its operation writes the radius of c':
      write(own, () => document.updateFeature('c', { properties: { [RADIUS]: 2000 } }));
      return;
    case 'its operation writes the geometry of f, then of c, in two parts':
      write(own, () => document.updateFeature('f', { geometry: line(0.5) }), true);
      write(own, () =>
        document.updateFeature('c', { geometry: { type: 'Point', coordinates: [0, 2.5] } }),
      );
      return;
    case 'f is deleted and made again': {
      const feature = document.getFeature('f');
      write(own, () => document.deleteFeature('f'));
      if (feature) write(store.createOperationId(), () => document.createFeature(feature));
      return;
    }
    case 'the document is replaced': {
      const layer = document.getLayer('L');
      const features = document.listFeaturesInOrder();
      write(own, () => {
        store.clear();
        if (layer) store.createLayer(layer);
        const rows = rowWrites(store);
        for (const feature of features) rows.createFeature(feature);
      });
      return;
    }
  }
}

describe('the features a sketch marked as being written draws as the document holds them', () => {
  for (const adder of ADDERS) {
    for (const editName of Object.keys(EDITS) as EditName[]) {
      for (const mark of MARKS) {
        for (const change of CHANGES) {
          it(`${adder}: ${editName}, ${mark}, ${change}`, () => {
            const built = scene();
            const { draw, engine, store } = built;
            try {
              const own = store.createOperationId();
              const edit = EDITS[editName]();
              const input = (isBeingWritten: boolean): SketchInput => ({
                id: adder === 'drag' ? 'maplibre-gl-draw:drag' : 'outside',
                edit,
                isBeingWritten,
                ...(adder === 'drag' && { drag: { operationId: own, rows: null } }),
              });
              const { sketches } = engine;
              const named = editName === 'a patch' ? ['f'] : ['f', 'c'];
              const drawnNow = () => named.filter((id) => sketches.draws(id));
              /** Adds the sketch marked (the drag adds it, then marks it when it is let go of) */
              const marked = (): void => {
                if (adder === 'drag' && !sketches.get(input(true).id)) {
                  sketches.put(input(false));
                  sketches.markBeingWritten(input(true).id);
                } else {
                  sketches.put(input(true));
                }
              };

              marked();
              expect(drawnNow(), 'before any change').toEqual(named);
              let expected = named.filter((id) => !writtenBy(change, adder).includes(id));
              if (mark === 'marked once added') {
                runChange(built, change, own);
              } else {
                // A first write of f, then the sketch added again
                runChange(built, 'its operation writes the geometry of f', own);
                expect(drawnNow(), 'after the first write').toEqual(
                  named.filter((id) => id !== 'f'),
                );
                if (mark === 'added again marked, after a change') {
                  marked();
                  expect(drawnNow(), 'what was written is kept').toEqual(
                    named.filter((id) => id !== 'f'),
                  );
                  runChange(built, change, own);
                  // f written before stays written, unless the change took it out
                  const forgets =
                    change === 'f is deleted and made again' ||
                    change === 'the document is replaced';
                  if (!forgets) expected = expected.filter((id) => id !== 'f');
                } else {
                  // Unmarked: what was written is forgotten, and nothing more is written
                  const unmarked = input(false);
                  sketches.put(unmarked);
                  expect(sketches.get(unmarked.id)?.isBeingWritten).toBe(false);
                  expect(drawnNow(), 'what was written is forgotten').toEqual(named);
                  runChange(built, change, own);
                  expected = named;
                }
              }
              // The features of layers are those there when the sketch was first added, named by
              // their rows: f made again is another feature, which it does not name
              if (
                editName === 'a move of the features of a layer' &&
                change === 'f is deleted and made again'
              ) {
                expected = expected.filter((id) => id !== 'f');
              }
              expect(drawnNow(), 'after the change').toEqual(expected);
            } finally {
              draw.destroy();
            }
          });
        }
      }
    }
  }
});
