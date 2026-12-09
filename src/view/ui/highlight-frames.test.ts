// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of the sets of features framed in a color
 *
 * A set marks the rows of its features with its number in the bytes of the state of the rows, and
 * the frames of those rows are drawn on the GPU in one draw per row group that holds one, in the
 * color of the number, outside the frame of the selection. The features drawn one at a time get
 * their frames from their features, up to the number the sets hold over every set. A feature in
 * several sets takes the color of the set set last. A feature of a set not in the document is
 * framed once it comes, and one deleted and restored is framed again; a feature added to a layer
 * after a set of the layer was set is not, nor is a feature given the reference of the row of a
 * feature deleted. With a selection of many features, the sets are framed from the row groups read
 * for it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHighlights } from '../../api/impl/highlights.js';
import type { FeatureValues } from '../../api/model.js';
import { DEFAULT_SELECTION_CONFIG } from '../../shared/config/selection.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { Feature } from '../../store/types.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import { highlightFrameStyle } from '../highlight-sets.js';
import type { TableLayerRenderer } from '../layer/table-retained.js';
import { BulkFramesRenderer, buildBulkFramesVertexSource } from './bulk-frames.js';
import { SelectionUIRenderer } from './selection-ui/renderer.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) {
    if (!instance.engine.isDestroyed()) instance.draw.destroy();
  }
  vi.restoreAllMocks();
});

function instanceOf(options: Parameters<typeof createCountedInstance>[0] = {}): Instance {
  const instance = createCountedInstance(options);
  instances.push(instance);
  return instance;
}

/** The sets of features framed in a color of an instance */
function highlightsOf(instance: Instance) {
  return createHighlights(instance.engine.highlights, { store: instance.engine.context.store });
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

/** The IDs of the features made */
function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

function tableOf(instance: Instance): TableLayerRenderer {
  const table = instance.engine.customLayer.getTableRenderer();
  if (!table) throw new Error('the instance draws no rows');
  return table;
}

/** The row group a feature is drawn from now (none for a feature not in the document) */
function groupOf(instance: Instance, id: string): RowGroup | undefined {
  const reader = tableOf(instance).rowsRead;
  const ref = reader.refOfId(id);
  return ref === undefined ? undefined : reader.placeOf(ref)?.group;
}

/** The number of the set the byte of the row of a feature marks (0 for none or no row) */
function numberOf(instance: Instance, id: string): number {
  const table = tableOf(instance);
  const reader = table.rowsRead;
  const ref = reader.refOfId(id);
  const place = ref === undefined ? undefined : reader.placeOf(ref);
  return place ? table.rowHighlight(place.group, place.row) : 0;
}

/** What reads the rows of the sets of the drawing of the rows */
function litOf(table: TableLayerRenderer): { numberOf(ref: number): number } {
  return (table as unknown as { lit: { numberOf(ref: number): number } }).lit;
}

/** What the frames of the sets are drawn with */
function watchSets() {
  const gpu = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
  const one = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetFrames');
  return {
    gpu,
    one,
    /** The row groups with a row in a set of the last draw on the GPU */
    lit(): ReadonlySet<RowGroup> {
      const calls = gpu.mock.calls;
      return calls.length === 0 ? new Set() : calls[calls.length - 1][3];
    },
    /** The draws made on the GPU for the sets */
    draws(): number {
      let draws = 0;
      for (const context of new Set(gpu.mock.contexts)) {
        draws += (context as BulkFramesRenderer).setDraws;
      }
      return draws;
    },
    /** The features framed one at a time in the last frame */
    framed(): Feature[] {
      const calls = one.mock.calls;
      return calls.length === 0 ? [] : calls[calls.length - 1][0].map((entry) => entry.feature);
    },
  };
}

/** Adds a custom type of point, drawn one at a time */
function addPins(instance: Instance): void {
  instance.draw.extensions.featureTypes.add({
    type: 'pin',
    geometry: 'Point',
    renderer: { onAdd() {}, draw() {}, onRemove() {} },
  } as never);
}

describe('a set', () => {
  it('marks the rows of its features with its number, drawn once per row group in its color', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(30) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    const watch = watchSets();
    highlights.set({ id: 'a', target: ids.slice(0, 10), color: '#ff0000' });
    instance.map.render();
    expect(numberOf(instance, ids[0])).toBe(1);
    expect(numberOf(instance, ids[9])).toBe(1);
    expect(numberOf(instance, ids[10])).toBe(0);
    const group = groupOf(instance, ids[0]) as RowGroup;
    expect(watch.lit().has(group)).toBe(true);
    expect(watch.draws()).toBe(1);
    const colors = watch.gpu.mock.calls[0][4];
    expect(Array.from(colors.colors.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    // Replaced: the rows of the features no longer in it are 0
    highlights.set({ id: 'a', target: ids.slice(5, 15), color: '#00ff00' });
    instance.map.render();
    expect(numberOf(instance, ids[0])).toBe(0);
    expect(numberOf(instance, ids[12])).toBe(1);
    const replaced = watch.gpu.mock.calls[watch.gpu.mock.calls.length - 1][4];
    expect(Array.from(replaced.colors.subarray(0, 4))).toEqual([0, 255, 0, 255]);
    // Removed: every row is 0, and nothing is drawn for it
    watch.gpu.mockClear();
    expect(highlights.remove('a')).toBe(true);
    instance.map.render();
    for (const id of ids) expect(numberOf(instance, id)).toBe(0);
    expect(watch.gpu).not.toHaveBeenCalled();
  });

  it('frames none of a feature deleted, is listed still, and frames it again once restored', async () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(30) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    // Another set, so that the frames of the sets are drawn whatever happens to the first
    highlights.set({ id: 'other', target: ids.slice(20, 25), color: '#0000ff' });
    // The feature of the first set is made after: a part of the delta, a row group of its own
    const [id] = idsOf(instance.draw.features.createMany(gridPoints(1) as never));
    instance.map.render();
    const others = () => new Set(ids.slice(20, 25).map((each) => groupOf(instance, each)));
    expect(others().has(groupOf(instance, id))).toBe(false);
    highlights.set({ id: 'a', target: [id], color: '#ff0000' });
    const values: FeatureValues[] = [];
    instance.draw.document.subscribe(
      (change) => {
        if (change.previousValues) values.push(change.previousValues);
      },
      { previousValues: ['local'] },
    );
    const watch = watchSets();
    instance.map.render();
    const table = tableOf(instance);
    const ref = table.rowsRead.refOfId(id) as number;
    const before = groupOf(instance, id) as RowGroup;
    expect(numberOf(instance, id)).toBe(2);
    expect(litOf(table).numberOf(ref)).toBe(2);
    expect(watch.lit().has(before)).toBe(true);
    instance.draw.features.delete(id);
    instance.map.render();
    expect(groupOf(instance, id)).toBeUndefined();
    expect(highlights.list().map((set) => set.id)).toEqual(['other', 'a']);
    // The row deleted leaves the set: it frames nothing, and its group is drawn for no set
    expect(litOf(table).numberOf(ref)).toBe(0);
    expect(watch.lit().has(before)).toBe(false);
    for (const group of watch.lit()) expect(others().has(group)).toBe(true);
    await instance.draw.features.restore(values);
    const draws = watch.draws();
    instance.map.render();
    expect(numberOf(instance, id)).toBe(2);
    const restored = groupOf(instance, id) as RowGroup;
    expect(others().has(restored)).toBe(false);
    expect(watch.lit().has(restored)).toBe(true);
    expect(watch.draws()).toBeGreaterThan(draws);
    // Removed after: the row is 0 and its group is not drawn for it
    highlights.remove('a');
    instance.map.render();
    expect(numberOf(instance, id)).toBe(0);
    expect(watch.lit().has(restored)).toBe(false);
  });

  it('frames no other feature given the reference of the row of a feature deleted', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(30) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: [ids[0]], color: '#ff0000' });
    instance.map.render();
    const table = tableOf(instance);
    const ref = table.rowsRead.refOfId(ids[0]) as number;
    expect(numberOf(instance, ids[0])).toBe(1);
    // Nothing keeps the row deleted: its reference is let go of once the change is told
    instance.draw.features.delete(ids[0]);
    settle(instance);
    const [taken] = idsOf(instance.draw.features.createMany(gridPoints(1) as never));
    instance.map.render();
    // The new feature has the reference of the row deleted, and is in no set
    expect(table.rowsRead.refOfId(taken)).toBe(ref);
    expect(numberOf(instance, taken)).toBe(0);
    expect(litOf(table).numberOf(ref)).toBe(0);
    expect(highlights.list().map((set) => set.id)).toEqual(['a']);
  });

  it('frames a feature of an ID that was not in the document once it comes, in a part of the delta', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(30) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'other', target: ids.slice(0, 5), color: '#0000ff' });
    highlights.set({ id: 'a', target: ['late'], color: '#ff0000' });
    const watch = watchSets();
    instance.map.render();
    const draws = watch.draws();
    instance.draw.features.create({
      id: 'late',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0.5, 0.5] },
    } as never);
    instance.map.render();
    expect(numberOf(instance, 'late')).toBe(2);
    const group = groupOf(instance, 'late') as RowGroup;
    const reader = tableOf(instance).rowsRead;
    const layerId = instance.draw.features.get('late')?.layerId as string;
    const table = reader.table(layerId);
    const parts = table ? [...reader.deltaParts(table)].map((part) => part.group) : [];
    expect(parts).toContain(group);
    expect(watch.lit().has(group)).toBe(true);
    expect(watch.draws()).toBeGreaterThan(draws + 1);
    // Removed: the row is 0, and its part is drawn for no set
    highlights.remove('a');
    instance.map.render();
    expect(numberOf(instance, 'late')).toBe(0);
    expect(watch.lit().has(group)).toBe(false);
  });

  it('of layers frames the features they had when it was set, not those added afterwards', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(10) as never));
    const layerId = instance.draw.features.get(ids[0])?.layerId as string;
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: { layerIds: [layerId] }, color: '#ff0000' });
    instance.map.render();
    const [added] = idsOf(instance.draw.features.createMany(gridPoints(1) as never));
    settle(instance);
    expect(numberOf(instance, ids[0])).toBe(1);
    expect(numberOf(instance, ids[9])).toBe(1);
    expect(numberOf(instance, added)).toBe(0);
  });

  it('takes the color of the set set last for a feature in several, and gives it back when removed', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(10) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: [ids[0]], color: '#ff0000' });
    highlights.set({ id: 'b', target: [ids[0], ids[1]], color: '#00ff00' });
    instance.map.render();
    expect(numberOf(instance, ids[0])).toBe(2);
    // Set again, the first takes the feature back (its number kept)
    highlights.set({ id: 'a', target: [ids[0]], color: '#ff0000' });
    instance.map.render();
    expect(numberOf(instance, ids[0])).toBe(1);
    expect(numberOf(instance, ids[1])).toBe(2);
    highlights.set({ id: 'b', target: [ids[0], ids[1]], color: '#00ff00' });
    instance.map.render();
    expect(numberOf(instance, ids[0])).toBe(2);
    // The last one removed: the feature takes the color of the set left
    highlights.remove('b');
    instance.map.render();
    expect(numberOf(instance, ids[0])).toBe(1);
    expect(numberOf(instance, ids[1])).toBe(0);
  });

  it('frames no feature hidden, on the GPU nor one at a time', () => {
    const source = buildBulkFramesVertexSource('', '');
    expect(source).toContain('if (rowStateHidden(state) || setNumber == 0u)');
    const instance = instanceOf();
    addPins(instance);
    const pins = idsOf(
      instance.draw.features.createMany(
        gridPoints(5).map((each) => ({ ...each, type: 'pin' })) as never,
      ),
    );
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: pins, color: '#ff0000' });
    const watch = watchSets();
    instance.map.render();
    expect(watch.framed().map((feature) => feature.id)).toEqual(pins);
    instance.draw.hidden.add(pins[0]);
    settle(instance);
    expect(watch.framed().map((feature) => feature.id)).toEqual(pins.slice(1));
  });

  it('frames the features drawn one at a time up to the number the sets hold, over every set', () => {
    const instance = instanceOf();
    addPins(instance);
    const pins = idsOf(
      instance.draw.features.createMany(
        gridPoints(20).map((each) => ({ ...each, type: 'pin' })) as never,
      ),
    );
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: pins.slice(0, 12), color: '#ff0000' });
    highlights.set({ id: 'b', target: pins.slice(12), color: '#00ff00' });
    const watch = watchSets();
    instance.map.render();
    expect(watch.framed()).toHaveLength(20);
    instance.engine.highlights.framesOneAtATime = 5;
    instance.map.render();
    expect(watch.framed()).toHaveLength(5);
  });

  it('frames, without the drawing of the rows, the features drawn that are in a set, one at a time', () => {
    const instance = instanceOf({ rendering: { cacheGeometry: false } });
    expect(instance.engine.customLayer.getTableRenderer()).toBeNull();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(20) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: ids.slice(0, 12), color: '#ff0000' });
    highlights.set({ id: 'b', target: ids.slice(10), color: '#00ff00' });
    const watch = watchSets();
    instance.map.render();
    expect(watch.gpu).not.toHaveBeenCalled();
    const framed = watch.framed().map((feature) => feature.id);
    expect(new Set(framed)).toEqual(new Set(ids));
    // A feature in both takes the color of the set set last
    const entries = watch.one.mock.calls[watch.one.mock.calls.length - 1][0];
    const color = entries.find((entry) => entry.feature.id === ids[10])?.color;
    expect(Array.from(color ?? [])).toEqual([0, 1, 0]);
    instance.engine.highlights.framesOneAtATime = 5;
    instance.map.render();
    expect(watch.framed()).toHaveLength(5);
  });

  it('is framed with the width of the frame of the selection, 2 px outside it, on the GPU and one at a time', () => {
    const style = highlightFrameStyle(DEFAULT_SELECTION_CONFIG);
    const { margin, stroke } = DEFAULT_SELECTION_CONFIG.boundingBox;
    expect(style).toEqual({ width: stroke.width, margin: margin + stroke.width + 2 });
    expect(style.margin).toBe(14);
    const instance = instanceOf();
    addPins(instance);
    const ids = idsOf(
      instance.draw.features.createMany([
        ...gridPoints(5),
        { type: 'pin', geometry: { type: 'Point', coordinates: [0.5, 0.5] } },
      ] as never),
    );
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#ff0000' });
    const prototype = BulkFramesRenderer.prototype as unknown as {
      drawEach(view: unknown): number;
    };
    const each = vi.spyOn(prototype, 'drawEach');
    const extensions = instance.engine.context.selectionScope.extensions;
    const corners = vi.spyOn(extensions, 'resolvePointFrameCorners');
    const watch = watchSets();
    instance.map.render();
    expect(watch.gpu.mock.calls[0][5]).toEqual(style);
    expect(watch.one.mock.calls[0][1]).toEqual(style);
    // The margin the GPU is given, and the one of the frame of the point drawn one at a time
    const view = each.mock.calls[0][0] as { config: typeof DEFAULT_SELECTION_CONFIG };
    expect(view.config.boundingBox.margin).toBe(style.margin);
    expect(view.config.boundingBox.stroke.width).toBe(style.width);
    expect(view.config.boundingBox.stroke.lineStyle).toBe('solid');
    expect(corners).toHaveBeenCalled();
    for (const call of corners.mock.calls) expect(call[2]).toBe(style.margin);
  });

  it('is framed from the row groups read for a selection of many features drawn with it', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(1_200) as never));
    settle(instance);
    // More features selected than the layer keeps: the selection is framed from its row groups
    instance.draw.selection.set('feature', ids);
    highlightsOf(instance).set({ id: 'a', target: ids.slice(0, 10), color: '#ff0000' });
    const selection = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
    const watch = watchSets();
    instance.map.render();
    expect(selection).toHaveBeenCalled();
    expect(watch.gpu).toHaveBeenCalled();
    // The same row groups are read for both
    const [, , groups] = watch.gpu.mock.calls[watch.gpu.mock.calls.length - 1];
    expect(groups).toBe(selection.mock.calls[selection.mock.calls.length - 1][2]);
    const group = groupOf(instance, ids[0]) as RowGroup;
    expect(watch.lit().has(group)).toBe(true);
    expect(numberOf(instance, ids[0])).toBe(1);
    expect(numberOf(instance, ids[10])).toBe(0);
    expect(watch.draws()).toBeGreaterThan(0);
  });

  it('makes no chunk drawn by kind again when it is set or removed', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(200) as never));
    const table = tableOf(instance);
    table.setDrawingByKind(true);
    settle(instance);
    const built = table.stats.chunksBuilt;
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: ids.slice(0, 100), color: '#ff0000' });
    settle(instance);
    highlights.remove('a');
    settle(instance);
    expect(numberOf(instance, ids[0])).toBe(0);
    expect(table.stats.chunksBuilt).toBe(built);
    // Hiding one does (its batch leaves it out)
    instance.draw.hidden.add(ids[0]);
    settle(instance);
    expect(table.stats.chunksBuilt).toBeGreaterThan(built);
  });
});
