// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the sets of features framed in a color
 *
 * The box of a set is that of its features drawn, where they are drawn (a drag included), a
 * feature not drawn left out (hidden by itself, by its group or by its layer, in the document or
 * on this client). It is drawn for two features drawn or more, or for one of a set without frames,
 * always in dashes of the color of the set, outside the frames of the features. A set without
 * frames marks no row with its number. A box is read again only when something it was read from
 * may have changed, and the same box is read from the rows of a large set as from its features.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentChange } from '../../api/events.js';
import { createHighlights } from '../../api/impl/highlights.js';
import { FEATURES_KEPT } from '../../store/document-access.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  gridPoints,
  workDuring,
} from '../../test-utils.js';
import {
  HIGHLIGHT_BOX_DASH,
  HighlightSets,
  highlightBoxStyle,
  highlightFrameStyle,
} from '../highlight-sets.js';
import { emptyClientState, RowHighlights, readClientState } from '../layer/row-highlights.js';
import type { TableLayerRenderer } from '../layer/table-retained.js';
import { StrokeRenderer } from '../renderers/stroke.js';
import { SelectionUIRenderer } from './selection-ui/renderer.js';
import type { SetBoxes } from './set-boxes.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Box = [number, number, number, number];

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

function highlightsOf(instance: Instance) {
  return createHighlights(instance.engine.highlights, { store: instance.engine.context.store });
}

/** Sets again the set of an ID with frames or without (the public input comes with 10.13 step 3) */
function setFrames(instance: Instance, id: string, frames: boolean): void {
  const set = instance.engine.highlights.list().find((each) => each.id === id);
  if (!set) throw new Error(`no set ${id}`);
  instance.engine.highlights.set({ ...set, frames });
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 30; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 30 frames');
}

function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

function tableOf(instance: Instance): TableLayerRenderer {
  const table = instance.engine.customLayer.getTableRenderer();
  if (!table) throw new Error('the instance draws no rows');
  return table;
}

function boxesOf(instance: Instance): SetBoxes {
  const boxes = instance.engine.customLayer.getSetBoxes();
  if (!boxes) throw new Error('the instance has no sets');
  return boxes;
}

function boxOf(instance: Instance, id: string): Box | null {
  return instance.engine.customLayer.getHighlightBox(id);
}

/** The number of the set the state of the row of a feature marks (0 for none or no row) */
function numberOf(instance: Instance, id: string): number {
  const table = tableOf(instance);
  const reader = table.rowsRead;
  const ref = reader.refOfId(id);
  const place = ref === undefined ? undefined : reader.placeOf(ref);
  return place ? table.rowHighlight(place.group, place.row) : 0;
}

/** The boxes drawn in the last frame, by the ID of their set */
function watchBoxes() {
  const spy = vi.spyOn(SelectionUIRenderer.prototype, 'drawSetBox');
  return {
    spy,
    /** The boxes drawn by the frame `render` draws */
    during(render: () => void) {
      spy.mockClear();
      render();
      return spy.mock.calls.map(([box, color, style]) => ({ box, color, style }));
    },
  };
}

/** The box of points, as `[west, south, east, north]` */
function boxOfPoints(points: ReturnType<typeof gridPoints>): Box {
  const xs = points.map((p) => p.geometry.coordinates[0]);
  const ys = points.map((p) => p.geometry.coordinates[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function expectBox(actual: Readonly<Box> | null, expected: Readonly<Box>): void {
  expect(actual).not.toBeNull();
  for (let i = 0; i < 4; i++) expect(actual?.[i]).toBeCloseTo(expected[i], 9);
}

describe('the box of a set', () => {
  it('is drawn for two features drawn or more, or one of a set without frames', () => {
    const instance = instanceOf();
    const points = gridPoints(9);
    const ids = idsOf(instance.draw.features.createMany(points as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'two', target: [ids[0], ids[8]], color: '#ff0000' });
    highlights.set({ id: 'one', target: [ids[4]], color: '#00ff00' });
    const watch = watchBoxes();
    let drawn = watch.during(() => instance.map.render());
    expect(drawn).toHaveLength(1);
    expectBox(drawn[0].box, boxOfPoints([points[0], points[8]]));
    expect(drawn[0].color).toEqual([1, 0, 0]);
    // The box of a set of one feature is read, though not drawn
    expectBox(boxOf(instance, 'one'), boxOfPoints([points[4]]));
    // Without frames, the box of one feature is drawn
    setFrames(instance, 'one', false);
    drawn = watch.during(() => instance.map.render());
    expect(drawn.map((d) => d.color)).toEqual([
      [1, 0, 0],
      [0, 1, 0],
    ]);
    expect(boxOf(instance, 'none')).toBeNull();
  });

  it('leaves out a feature the document hides, though a patch drawn over it shows it', () => {
    const instance = instanceOf();
    const points = gridPoints(9);
    const ids = idsOf(instance.draw.features.createMany(points as never));
    instance.draw.features.update(ids[8], { visible: false });
    instance.draw.sketches.add({
      id: 's',
      edit: { kind: 'update', featureId: ids[8], patch: { visible: true } },
    });
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'two', target: [ids[0], ids[4], ids[8]], color: '#ff0000' });
    settle(instance);
    expectBox(boxOf(instance, 'two'), boxOfPoints([points[0], points[4]]));
  });

  it('is drawn in dashes as wide as the line of the selection, outside the frames of the features', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(4) as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#0000ff' });
    const watch = watchBoxes();
    const [{ style }] = watch.during(() => instance.map.render());
    const frames = highlightFrameStyle((watch.spy.mock.contexts[0] as SelectionUIRenderer).config);
    expect(style).toEqual({ width: 2, margin: 18, dash: [6, 4] });
    expect(HIGHLIGHT_BOX_DASH).toEqual([6, 4]);
    // Outside the frames: their margin, their width and a gap of 2 px
    expect(style.margin).toBe(frames.margin + frames.width + 2);
    expect(style.width).toBe(frames.width);
  });

  it('follows the line and the margin of the box of the selection', () => {
    const instance = instanceOf({
      selectionStyle: {
        boundingBox: {
          stroke: { width: 3, color: '#000000', opacity: 1, lineStyle: 'solid' },
          margin: 20,
        },
      },
    });
    const ids = idsOf(instance.draw.features.createMany(gridPoints(4) as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#0000ff' });
    const watch = watchBoxes();
    const [{ style }] = watch.during(() => instance.map.render());
    // The frames 20 + 3 + 2 out, 3 wide; the box 3 + 2 beyond them
    expect(style).toEqual({ width: 3, margin: 30, dash: [6, 4] });
    const config = (watch.spy.mock.contexts[0] as SelectionUIRenderer).config;
    expect(highlightBoxStyle(config)).toEqual(style);
  });

  it('is stroked in dashes of its color, 18 px out, though the box of the selection is solid', () => {
    const instance = instanceOf();
    const points = gridPoints(4);
    const ids = idsOf(instance.draw.features.createMany(points as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#0000ff' });
    const draw = vi.spyOn(StrokeRenderer.prototype, 'draw');
    instance.map.render();
    const dashed = draw.mock.calls.filter(([, stroke]) => stroke.lineStyle === 'dashed');
    expect(dashed).toHaveLength(1);
    const [coords, stroke] = dashed[0];
    expect(stroke).toEqual({
      width: 2,
      color: [0, 0, 1, 1],
      opacity: 1,
      lineStyle: 'dashed',
      dashArray: [6, 4],
    });
    // 18 px out: as far again as nine tenths of the 10 px of the box of the selection
    instance.draw.selection.set('feature', ids);
    draw.mockClear();
    instance.map.render();
    const solid = draw.mock.calls.filter(([, each]) => each.lineStyle === 'solid');
    const [west, south, east, north] = boxOfPoints(points);
    const out = (path: readonly (readonly number[])[]) => {
      const xs = path.map((c) => c[0]);
      const ys = path.map((c) => c[1]);
      return [
        west - Math.min(...xs),
        south - Math.min(...ys),
        Math.max(...xs) - east,
        Math.max(...ys) - north,
      ];
    };
    const selection = solid.map(([path]) => out(path)).sort((a, b) => b[0] - a[0])[0];
    const box = out(coords);
    for (let i = 0; i < 4; i++) expect(box[i] / selection[i]).toBeCloseTo(1.8, 2);
  });
});

describe('a set without frames', () => {
  it('marks no row with its number: a row in it keeps that of a set with frames', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(20) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: ids.slice(0, 6), color: '#ff0000' });
    highlights.set({ id: 'b', target: ids.slice(3, 9), color: '#00ff00' });
    setFrames(instance, 'b', false);
    instance.map.render();
    const numbers = new Map(instance.engine.highlights.list().map((s) => [s.id, s.number]));
    expect(numberOf(instance, ids[4])).toBe(numbers.get('a'));
    expect(numberOf(instance, ids[7])).toBe(0);
  });

  it('keeps its number when its frames are turned off and on again', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(20) as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids.slice(0, 1), color: '#ff0000' });
    instance.map.render();
    const number = instance.engine.highlights.list()[0].number;
    expect(numberOf(instance, ids[0])).toBe(number);
    const watch = watchBoxes();
    setFrames(instance, 'a', false);
    let drawn = watch.during(() => instance.map.render());
    expect(instance.engine.highlights.list()[0].number).toBe(number);
    expect(numberOf(instance, ids[0])).toBe(0);
    expect(drawn).toHaveLength(1);
    setFrames(instance, 'a', true);
    drawn = watch.during(() => instance.map.render());
    expect(numberOf(instance, ids[0])).toBe(number);
    expect(drawn).toHaveLength(0);
  });
});

describe('the box of a set as the features change', () => {
  it('follows a drag of a feature of it, and the document once it is written', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    const points = gridPoints(9);
    const ids = idsOf(draw.features.createMany(points as never));
    draw.options.update({ snapping: { enabled: false } });
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: [ids[0], ids[4]], color: '#ff0000' });
    const at = points[4].geometry.coordinates;
    draw.selection.set('feature', [ids[4]]);
    settle(instance);
    instance.input.move(at);
    const drag = createSyntheticDrag(instance.engine);
    drag.start(at);
    const to: [number, number] = [at[0] + 0.5, at[1] + 0.5];
    drag.move(to);
    instance.map.render();
    expectBox(boxOf(instance, 'a'), [points[0].geometry.coordinates[0], -1, to[0], to[1]]);
    drag.end(to);
    await draw.waitForWrites();
    settle(instance);
    expectBox(boxOf(instance, 'a'), [-1, -1, to[0], to[1]]);
    draw.features.update(ids[4], { geometry: { type: 'Point', coordinates: [2, 3] } } as never);
    expectBox(boxOf(instance, 'a'), [-1, -1, 2, 3]);
  });

  it('leaves out a feature deleted, and follows a feature translated', async () => {
    const instance = instanceOf();
    const { draw } = instance;
    const points = gridPoints(9);
    const ids = idsOf(draw.features.createMany(points as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: [ids[0], ids[4], ids[8]], color: '#ff0000' });
    expectBox(boxOf(instance, 'a'), boxOfPoints([points[0], points[8]]));
    draw.features.delete(ids[8]);
    expectBox(boxOf(instance, 'a'), boxOfPoints([points[0], points[4]]));
    const from = points[0].geometry.coordinates;
    const counts = await draw.features.translate([ids[0]], { from, to: [-2, -3] });
    expect(counts).not.toBeNull();
    settle(instance);
    const moved = draw.features.get(ids[0])?.geometry as GeoJSON.Point;
    expect(moved.coordinates[0]).toBeCloseTo(-2, 6);
    const at = points[4].geometry.coordinates;
    expectBox(boxOf(instance, 'a'), [moved.coordinates[0], moved.coordinates[1], at[0], at[1]]);
  });

  it('reads again only the boxes of the sets a change touches', () => {
    const instance = instanceOf();
    const { draw } = instance;
    const ids = idsOf(draw.features.createMany(gridPoints(30) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    highlights.set({ id: 'a', target: ids.slice(0, 5), color: '#ff0000' });
    highlights.set({ id: 'b', target: ids.slice(10, 15), color: '#00ff00' });
    instance.map.render();
    const readings = boxesOf(instance).readings;
    const a = readings.get('a') ?? 0;
    const b = readings.get('b') ?? 0;
    expect(a).toBeGreaterThan(0);
    // A feature of a
    draw.features.update(ids[2], { geometry: { type: 'Point', coordinates: [3, 3] } } as never);
    instance.map.render();
    expect(readings.get('a')).toBe(a + 1);
    expect(readings.get('b')).toBe(b);
    // A feature of neither
    draw.features.update(ids[20], { geometry: { type: 'Point', coordinates: [4, 4] } } as never);
    instance.map.render();
    instance.map.render();
    expect(readings.get('a')).toBe(a + 1);
    expect(readings.get('b')).toBe(b);
    // Another set
    highlights.set({ id: 'c', target: ids.slice(20, 25), color: '#0000ff' });
    instance.map.render();
    expect(readings.get('a')).toBe(a + 1);
    expect(readings.get('b')).toBe(b);
    expectBox(boxOf(instance, 'a'), [-1, -1, 3, 3]);
  });
});

for (const size of [20, FEATURES_KEPT + 100]) {
  const path = size > FEATURES_KEPT ? 'its rows' : 'its features';
  describe(`the box of a set of ${size} features, read from ${path}`, () => {
    /** An instance with a set of every feature, and the IDs of the bottom line of the grid */
    function made() {
      const instance = instanceOf();
      const points = gridPoints(size);
      const ids = idsOf(instance.draw.features.createMany(points as never));
      settle(instance);
      highlightsOf(instance).set({ id: 'a', target: ids, color: '#ff0000' });
      const side = Math.ceil(Math.sqrt(size));
      const bottom = ids.slice(0, side);
      const full = boxOfPoints(points);
      const above = boxOfPoints(points.slice(side));
      expectBox(boxOf(instance, 'a'), full);
      return { instance, ids, bottom, full, above };
    }

    it('leaves out the features hidden by themselves', () => {
      const { instance, bottom, above } = made();
      instance.draw.features.updateMany(bottom.map((id) => ({ id, patch: { visible: false } })));
      expectBox(boxOf(instance, 'a'), above);
    });

    it('leaves out the features of a group hidden', () => {
      const { instance, bottom, above } = made();
      const group = instance.draw.groups.create({ featureIds: bottom }) as { id: string };
      instance.draw.groups.update(group.id, { visible: false });
      expectBox(boxOf(instance, 'a'), above);
    });

    it('leaves out the features of a layer hidden', () => {
      const { instance, ids } = made();
      const layerId = instance.draw.features.get(ids[0])?.layerId as string;
      instance.draw.layers.update(layerId, { visible: false });
      expect(boxOf(instance, 'a')).toBeNull();
      instance.draw.layers.update(layerId, { visible: true });
      expect(boxOf(instance, 'a')).not.toBeNull();
    });

    it('leaves out what this client hides: features, a group, a layer', () => {
      const { instance, ids, bottom, full, above } = made();
      instance.draw.hidden.addMany(bottom);
      expectBox(boxOf(instance, 'a'), above);
      instance.draw.hidden.clear();
      expectBox(boxOf(instance, 'a'), full);
      const group = instance.draw.groups.create({ featureIds: bottom }) as { id: string };
      instance.draw.hidden.add(group.id);
      expectBox(boxOf(instance, 'a'), above);
      instance.draw.hidden.clear();
      const layerId = instance.draw.features.get(ids[0])?.layerId as string;
      instance.draw.hidden.add(layerId);
      expect(boxOf(instance, 'a')).toBeNull();
    });

    it('leaves out the rows the filter of their layer hides, and takes them in again', () => {
      const { instance, ids, bottom, full, above } = made();
      const { draw } = instance;
      draw.features.updateMany(bottom.map((id) => ({ id, patch: { properties: { kind: 'x' } } })));
      const layerId = draw.features.get(ids[0])?.layerId as string;
      expectBox(boxOf(instance, 'a'), full);
      draw.rowFilters.set(layerId, {
        propertyKeys: ['kind'],
        isShown: ([kind]) => kind !== 'x',
      });
      expectBox(boxOf(instance, 'a'), above);
      draw.rowFilters.remove(layerId);
      expectBox(boxOf(instance, 'a'), full);
    });
  });
}

describe('the box of a large set', () => {
  it('is the same read from its rows as from its features', () => {
    const shapes = [
      ...gridPoints(FEATURES_KEPT + 100),
      {
        type: 'Polygon',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [1.5, 1.5],
              [2.5, 1.5],
              [2.5, 2.25],
              [1.5, 1.5],
            ],
          ],
        },
      },
      {
        type: 'LineString',
        geometry: {
          type: 'LineString',
          coordinates: [
            [-2, 0],
            [-1.5, -1.75],
          ],
        },
      },
    ];
    const boxes: Array<Box | null> = [];
    for (const cacheGeometry of [true, false]) {
      const instance = instanceOf({ rendering: { cacheGeometry } });
      const ids = idsOf(instance.draw.features.createMany(shapes as never));
      settle(instance);
      highlightsOf(instance).set({ id: 'a', target: ids, color: '#ff0000' });
      const work = workDuring(instance.counts, () => boxes.push(boxOf(instance, 'a')));
      // From the rows, no feature is made per row: only those of the types framed by feature
      if (cacheGeometry) expect(work.objectsCreated).toBeLessThan(10);
      else expect(work.objectsCreated).toBeGreaterThan(FEATURES_KEPT);
    }
    expectBox(boxes[0], [-2, -1.75, 2.5, 2.25]);
    expectBox(boxes[1], boxes[0] as Box);
  });
});

describe('the box of a set read between frames', () => {
  it('is a copy: changed by the caller, neither the next box nor the box drawn changes', () => {
    const instance = instanceOf();
    const points = gridPoints(9);
    const ids = idsOf(instance.draw.features.createMany(points as never));
    settle(instance);
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#ff0000' });
    const box = boxOf(instance, 'a') as Box;
    box[0] = 100;
    expectBox(boxOf(instance, 'a'), boxOfPoints(points));
    const watch = watchBoxes();
    const [drawn] = watch.during(() => instance.map.render());
    expectBox(drawn.box as Box, boxOfPoints(points));
  });

  it('keeps no more rows to write than the rows, however often the sets change between frames', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(400) as never));
    settle(instance);
    const highlights = highlightsOf(instance);
    const original = RowHighlights.prototype.read;
    let written = 0;
    vi.spyOn(RowHighlights.prototype, 'read').mockImplementation(function (
      this: RowHighlights,
      write,
    ) {
      return original.call(this, (ref) => {
        written++;
        write(ref);
      });
    });
    // As in a tab in the background: no frame is drawn
    for (let round = 0; round < 200; round++) {
      highlights.set({
        id: 'a',
        target: round % 2 === 0 ? ids.slice(0, 200) : ids,
        color: '#ff0000',
      });
      boxOf(instance, 'a');
    }
    instance.map.render();
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThanOrEqual(ids.length);
    // The last set is framed: the rows of the whole target
    expect(numberOf(instance, ids[399])).toBe(instance.engine.highlights.list()[0].number);
  });
});

describe('the box of a set without the drawing of the rows', () => {
  it('is read before the map draws, and with the geometry not kept', () => {
    const instance = instanceOf({ rendering: { cacheGeometry: false } });
    expect(instance.engine.customLayer.getTableRenderer()).toBeNull();
    const points = gridPoints(9);
    const ids = idsOf(instance.draw.features.createMany(points as never));
    highlightsOf(instance).set({ id: 'a', target: ids, color: '#ff0000' });
    expectBox(boxOf(instance, 'a'), boxOfPoints(points));
    instance.draw.features.update(ids[0], {
      geometry: { type: 'Point', coordinates: [-3, -3] },
    } as never);
    expectBox(boxOf(instance, 'a'), [-3, -3, 1 - 2 / 3, 1 - 2 / 3]);
  });

  it('keeps no rows for a drawing of the rows while none is attached', () => {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(20) as never));
    settle(instance);
    const reader = tableOf(instance).rowsRead;
    const sets = new HighlightSets(() => {});
    const lit = new RowHighlights(instance.engine.context.store, reader, sets);
    const written: number[] = [];
    // Read with nothing attached: nothing is kept
    for (let i = 0; i < 10; i++) {
      sets.set({ ...setInput(instance, `s${i}`, ids.slice(i, i + 5)) });
      lit.refresh();
    }
    const detach = lit.attach();
    lit.read((ref) => written.push(ref));
    expect(written).toHaveLength(0);
    // Attached, the rows of a set changed are kept until they are read
    sets.remove('s0');
    lit.refresh();
    lit.read((ref) => written.push(ref));
    expect(written).toHaveLength(5);
    // Detached, what is kept is dropped
    sets.remove('s1');
    lit.refresh();
    detach();
    const again = lit.attach();
    written.length = 0;
    lit.read((ref) => written.push(ref));
    expect(written).toHaveLength(0);
    again();
  });
});

describe('the rows of the sets read again after features are deleted', () => {
  /**
   * An instance with points, sets of them read by a reading of its own, and one read anew. The
   * values of the features deleted are kept to bring them back, unless `keep` is false: their
   * rows are let go of then, and their references may be given to other rows
   */
  function readingOf(count = 60, keep = true) {
    const instance = instanceOf();
    const ids = idsOf(instance.draw.features.createMany(gridPoints(count) as never));
    settle(instance);
    const store = instance.engine.context.store;
    const reader = tableOf(instance).rowsRead;
    const sets = new HighlightSets(() => {});
    const lit = new RowHighlights(store, reader, sets);
    const detach = lit.attach();
    const changes: DocumentChange[] = [];
    if (keep) {
      instance.draw.document.subscribe((change) => changes.push(change), {
        previousValues: true,
      });
    }
    /** The rows `read` gives the drawing of the rows, as a set */
    const written = (): Set<number> => {
      const out = new Set<number>();
      lit.read((ref) => out.add(ref));
      return out;
    };
    /** Compares every set read with what a reading made now reads, row by row */
    const expectAsNew = (): void => {
      const fresh = new RowHighlights(store, reader, sets);
      fresh.refresh();
      lit.refresh();
      for (const set of sets.list()) {
        const kept = lit.rowsOf(set);
        const anew = fresh.rowsOf(set);
        expect([...(kept?.refs ?? [])].sort((a, b) => a - b)).toEqual(
          [...(anew?.refs ?? [])].sort((a, b) => a - b),
        );
        for (const ref of new Set([...(kept?.refs ?? []), ...(kept?.gone ?? [])])) {
          expect(kept?.bits.has(ref)).toBe(anew?.bits.has(ref) ?? false);
          expect(lit.numberOf(ref)).toBe(fresh.numberOf(ref));
        }
      }
    };
    /** Deletes a feature, and gives the values that bring it back */
    const remove = (id: string) => {
      instance.draw.features.delete(id);
      const removal = changes[changes.length - 1]?.previousValues;
      if (!removal) throw new Error(`no values kept for ${id}`);
      return removal;
    };
    return { instance, ids, store, reader, sets, lit, detach, written, expectAsNew, remove };
  }

  it('reads, for a feature of several sets deleted, the rows read before without it', () => {
    const { instance, ids, store, sets, lit, written, expectAsNew, remove } = readingOf();
    sets.set(setInput(instance, 'a', ids.slice(0, 20)));
    sets.set(setInput(instance, 'b', ids.slice(10, 30)));
    sets.set(setInput(instance, 'c', ids.slice(40, 50)));
    lit.refresh();
    written();
    const [a, b, c] = sets.list();
    const before = [lit.rowsOf(a), lit.rowsOf(b), lit.rowsOf(c)];
    const ref = tableOf(instance).rowsRead.refOfId(ids[15]) as number;
    remove(ids[15]);
    // The sets of the rows are made with the bits read before, without the row deleted
    const made = vi.spyOn(store, 'featureSetOfRows');
    lit.refresh();
    expect(made.mock.calls).toHaveLength(2);
    for (const [refs, bits] of made.mock.calls) {
      expect(bits).toBeDefined();
      expect([...refs].filter((each) => each === ref)).toEqual([]);
    }
    made.mockRestore();
    expectAsNew();
    // Read from the rows read before: the rows deleted only, which are those written again
    expect(lit.rowsOf(a)?.previous).toBe(before[0]);
    expect(lit.rowsOf(b)?.previous).toBe(before[1]);
    expect([...(lit.rowsOf(a)?.gone ?? [])]).toEqual([ref]);
    expect(lit.rowsOf(c)).toBe(before[2]);
    expect([...written()]).toEqual([ref]);
  });

  it('reads anew a feature brought back, and lets go of the rows read before', async () => {
    const { instance, ids, sets, lit, expectAsNew, remove } = readingOf();
    sets.set(setInput(instance, 'a', ids.slice(0, 20)));
    sets.set(setInput(instance, 'b', ids.slice(20, 40)));
    lit.refresh();
    const [a, b] = sets.list();
    const removal = remove(ids[5]);
    expectAsNew();
    expect(lit.rowsOf(a)?.previous).toBeDefined();
    // Another feature deleted: the set not read again lets go of the rows read before it
    remove(ids[25]);
    expectAsNew();
    expect(lit.rowsOf(a)?.previous).toBeUndefined();
    expect(lit.rowsOf(b)?.previous).toBeDefined();
    await instance.draw.features.restore([removal]);
    settle(instance);
    expectAsNew();
    expect(lit.rowsOf(a)?.previous).toBeUndefined();
    expect(lit.rowsOf(a)?.refs).toHaveLength(20);
  });

  it('frames no new feature that takes the row of a feature deleted, and frames a feature it names taking one', () => {
    const { instance, ids, sets, lit, expectAsNew } = readingOf(60, false);
    const rows = tableOf(instance).rowsRead;
    sets.set(setInput(instance, 'a', ids.slice(0, 20)));
    lit.refresh();
    const [a] = sets.list();
    // A new feature takes the row let go of before the set is read again: it is not framed
    const first = rows.refOfId(ids[3]);
    instance.draw.features.delete(ids[3]);
    settle(instance);
    const [taker] = idsOf(instance.draw.features.createMany(gridPoints(1) as never));
    settle(instance);
    expect(rows.refOfId(taker)).toBe(first);
    expectAsNew();
    expect(lit.rowsOf(a)?.previous).toBeDefined();
    expect(lit.rowsOf(a)?.refs).toHaveLength(19);
    // A feature of an ID the set names, made again, takes the row of another deleted: it is framed
    const second = rows.refOfId(ids[4]);
    instance.draw.features.delete(ids[4]);
    settle(instance);
    expectAsNew();
    expect(lit.rowsOf(a)?.refs).toHaveLength(18);
    instance.draw.features.create({ ...gridPoints(1)[0], id: ids[3] } as never);
    settle(instance);
    expect(rows.refOfId(ids[3])).toBe(second);
    expectAsNew();
    expect(lit.rowsOf(a)?.previous).toBeUndefined();
    expect(lit.rowsOf(a)?.refs).toHaveLength(19);
  });

  it('reads, after each of deletions, restorations and sets changed at random, the rows read anew', async () => {
    const { instance, ids, sets, lit, written, expectAsNew, remove } = readingOf(120);
    let seed = 11;
    const random = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    const pick = (n: number) => ids.filter(() => random() < n / ids.length);
    for (let s = 0; s < 4; s++) sets.set(setInput(instance, `s${s}`, pick(40)));
    lit.refresh();
    written();
    const removals: ReturnType<typeof remove>[] = [];
    let quick = 0;
    for (let step = 0; step < 40; step++) {
      const kind = Math.floor(random() * 6);
      const before = new Map(sets.list().map((set) => [set, lit.rowsOf(set)]));
      const there = ids.filter((id) => instance.draw.features.get(id) !== undefined);
      if (kind <= 2 && there.length > 0) {
        removals.push(remove(there[Math.floor(random() * there.length)]));
      } else if (kind === 3 && removals.length > 0) {
        await instance.draw.features.restore([removals.pop() as (typeof removals)[number]]);
        settle(instance);
      } else if (kind === 4) {
        sets.set(setInput(instance, `s${Math.floor(random() * 5)}`, pick(40)));
      } else if (sets.list().length > 1) {
        sets.remove(sets.list()[Math.floor(random() * sets.list().length)].id);
      }
      expectAsNew();
      for (const set of sets.list()) {
        const now = lit.rowsOf(set);
        if (now?.previous !== undefined && now.previous === before.get(set)) quick++;
      }
      written();
    }
    expect(quick).toBeGreaterThan(0);
  });

  it('keeps the rows selected on this client when a feature selected is deleted', () => {
    const { instance, ids, store, reader } = readingOf();
    const selected = store.featureSetOfRows(
      Int32Array.from(ids.slice(0, 20).map((id) => reader.refOfId(id) as number)),
    );
    instance.draw.features.delete(ids[4]);
    const local = {
      listHidden: () => [] as string[],
      listFilteredRows: store.listFilteredRows,
      getLayer: store.getLayer,
      getGroup: store.getGroup,
      getSelection: () => ({ type: 'feature' as const, ids: selected }),
      rowsOfFeatureSet: store.rowsOfFeatureSet,
    };
    const first = readClientState(local as never, emptyClientState(), null);
    const second = readClientState(local as never, first.next, first.read);
    expect(first.next.selectedRows.count).toBe(19);
    // The same rows, the same array: the rows selected are not made again in every frame
    expect(second.next.selectedRows).toBe(first.next.selectedRows);
  });
});

/** The input of a set of features, as the public set makes it */
function setInput(instance: Instance, id: string, target: string[]) {
  const probe = highlightsOf(instance);
  probe.set({ id: '__probe', target, color: '#000000' });
  const set = instance.engine.highlights.list().find((each) => each.id === '__probe');
  instance.engine.highlights.remove('__probe');
  if (!set) throw new Error('no probe');
  return { id, color: '#000000', target: set.target, ids: set.ids };
}
