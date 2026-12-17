// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The outlines of the features selected drawn one at a time beside a selection of many features,
 * fitted with those of its box in a frame: the reading of the selection is given them
 * (`ManySelectionRows.besides`, from `FrameBoxesReader.frameOutlines`), and their frames are read
 * with the outlines it fitted (`ManySelection.fitted`), read again when they change while the
 * sketches move as they did
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SketchEdit } from '../../index.js';
import type { Feature, TransformOperation } from '../../store/types.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { FrameShape } from '../sketch/convex-hull.js';
import { type ManySelection, type ManySelectionRows, SelectedRows } from '../ui/bulk-selection.js';

/** The features of the scene: more than are framed one by one */
const COUNT = 1_100;

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** Draws frames until the drawing has no work left */
function settle({ map, draw }: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** A ring of a region 40 degrees wide about the middle of the map */
function regionRing(): [number, number][] {
  const ring: [number, number][] = [];
  for (let i = 0; i < 400; i++) {
    const angle = (2 * Math.PI * i) / 400;
    ring.push([20 * Math.cos(angle), 10 * Math.sin(angle)]);
  }
  ring.push(ring[0]);
  return ring;
}

/**
 * A layer of points and one region of a type drawn one at a time (a custom type with a renderer),
 * all of it selected
 */
function selectedLayer() {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw } = instance;
  draw.extensions.featureTypes.add({
    type: 'Region',
    geometry: 'Polygon',
    renderer: { onAdd() {}, draw() {}, onRemove() {} },
  } as never);
  draw.features.createMany(gridPoints(COUNT) as never);
  const [region] = draw.features.createMany([
    { type: 'Region', geometry: { type: 'Polygon', coordinates: [regionRing()] } },
  ] as never) as unknown as Feature[];
  const layerIds = [draw.layers.list()[0].id];
  settle(instance);
  draw.selection.set('layer', layerIds);
  settle(instance);
  return { instance, region, layerIds };
}

/** A move of the features of layers to the east */
function moveOf(layerIds: string[], x: number): SketchEdit {
  return {
    kind: 'transform',
    target: { layerIds },
    operation: { kind: 'translate', from: [0, 0], to: [x, 0] },
  };
}

/** The outlines read for the features drawn one at a time, by the top operation of each sketch */
type Besides = ReadonlyMap<TransformOperation, readonly FrameShape[]>;

describe('the outline of a large feature drawn one at a time beside a selection of many features', () => {
  it('is fitted with those of the box, and its frame is read with the outlines fitted', () => {
    const { instance, region, layerIds } = selectedLayer();
    const { drawn } = instance.engine;
    const outlines = vi.spyOn(drawn, 'frameOutlines');
    const reads = vi.spyOn(SelectedRows.prototype, 'read');
    const frames = vi.spyOn(drawn, 'frameBoxes');
    instance.engine.sketches.put({ id: 'move', edit: moveOf(layerIds, 0.3) });
    instance.map.render();
    // The outline of the region, as the reading of the selection is given it
    const besides = outlines.mock.results.at(-1)?.value as Besides;
    const own = [...besides.values()].flat();
    expect(own).toHaveLength(1);
    const rows = reads.mock.calls.at(-1)?.[1] as ManySelectionRows;
    expect(rows.besides).toBe(besides);
    const selection = reads.mock.results.at(-1)?.value as ManySelection;
    expect(selection.fitted?.has(own[0])).toBe(true);
    // The frame of the region read with the outlines fitted
    const framing = frames.mock.calls.filter(([features]) =>
      features.some((feature) => feature.id === region.id),
    );
    expect(framing.length).toBeGreaterThan(0);
    for (const [, , fitted] of framing) expect(fitted).toBe(selection.fitted);
  });

  it('is fitted again when it changes, the sketches moving as they did', () => {
    const { instance, layerIds } = selectedLayer();
    const { drawn } = instance.engine;
    instance.engine.sketches.put({ id: 'move', edit: moveOf(layerIds, 0.3) });
    instance.map.render();
    const reads = vi.spyOn(SelectedRows.prototype, 'read');
    instance.map.render();
    const before = reads.mock.results.at(-1)?.value as ManySelection;
    // The same outlines as new objects: as a feature drawn one at a time that changed
    const read = drawn.frameOutlines.bind(drawn);
    const copies: FrameShape[] = [];
    vi.spyOn(drawn, 'frameOutlines').mockImplementation((features, extensions) => {
      const out = new Map<TransformOperation, FrameShape[]>();
      for (const [operation, shapes] of read(features, extensions)) {
        const copied = shapes.map((shape) => ({ ...shape }));
        copies.push(...copied);
        out.set(operation, copied);
      }
      return out;
    });
    instance.map.render();
    const after = reads.mock.results.at(-1)?.value as ManySelection;
    expect(copies.length).toBeGreaterThan(0);
    expect(after.fitted).not.toBe(before.fitted);
    expect(after.fitted?.has(copies.at(-1) as FrameShape)).toBe(true);
  });
});
