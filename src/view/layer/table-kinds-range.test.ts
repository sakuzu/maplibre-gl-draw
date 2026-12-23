// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the origin of the chunks of the tables on a map that draws the frames asked for alone:
 * those drawn by kind across the antimeridian are not built again for each copy of the world, and
 * a chunk of either kind built far from the view is built again near it, without another reason for
 * a frame
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookAt, rowOf, settle } from '../../test-support/turns.js';
import { createCountedInstance } from '../../test-utils.js';
import type { RetainedChunkState } from '../retained/chunk-scheduler.js';

type Instance = ReturnType<typeof createCountedInstance>;
type LngLat = [number, number];

const ends: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const end of ends.splice(0).reverse()) end();
});

/** An instance that shows a view, its layers drawn by kind or in one draw */
function sceneOf(
  shapes: ReadonlyArray<readonly [type: string, coordinates: unknown]>,
  view: readonly [number, number],
  zoom: number,
  byKind: boolean,
) {
  const instance = createCountedInstance();
  ends.push(() => instance.draw.destroy());
  lookAt(instance, view, zoom);
  const made = instance.draw.features.createMany(
    shapes.map(([type, coordinates]) => ({ type, geometry: { type, coordinates } })) as never,
  );
  const ids = (made ?? []).map(({ id }) => id);
  expect(ids).toHaveLength(shapes.length);
  settle(instance);
  if (byKind) {
    instance.engine.customLayer.getTableRenderer()?.setDrawingByKind(true);
    settle(instance);
  }
  expect(rowOf(instance, ids[0]).chunk.type).toBe(byKind ? 'retained' : 'rows');
  return { instance, ids };
}

/** Draws the frames the map is asked for, and tells how many there were */
function drawAsked(instance: Instance): number {
  const asked = vi.mocked(instance.map.map.triggerRepaint);
  let frames = 0;
  while (asked.mock.calls.length > 0) {
    if (++frames > 60) throw new Error('frames are asked for without end');
    asked.mockClear();
    instance.map.render();
  }
  return frames;
}

/** How many chunks the layers have built */
function built(instance: Instance): number {
  return instance.engine.customLayer.getTableRenderer()?.stats.chunksBuilt ?? 0;
}

/** The state of the chunk that holds the row of a feature */
function stateOf(instance: Instance, id: string): RetainedChunkState<unknown> {
  return rowOf(instance, id).chunk as unknown as RetainedChunkState<unknown>;
}

/** The origin of the chunk that holds the row of a feature */
function originOf(instance: Instance, id: string): readonly number[] {
  const { origin } = stateOf(instance, id);
  if (!origin) throw new Error('the chunk is not built');
  return origin;
}

const square = (lng: number, half: number): [LngLat[]] => [
  [
    [lng - half, -half],
    [lng + half, -half],
    [lng + half, half],
    [lng - half, half],
    [lng - half, -half],
  ],
];

describe('the chunks drawn by kind', () => {
  it.each([
    ['points', [179.9999, -179.9998].map((lng) => ['Point', [lng, 0]] as const)],
    ['areas', [179.9999, -179.9998].map((lng) => ['Polygon', square(lng, 0.0001)] as const)],
    [
      'an area parted at the antimeridian',
      [['MultiPolygon', [square(179.95, 0.05), square(-179.95, 0.05)]] as const],
    ],
  ])('are not built again across the antimeridian once settled, with %s', (_name, shapes) => {
    const { instance, ids } = sceneOf(shapes, [179.95, 180.05], 14, true);
    const [west, , east] = stateOf(instance, ids[0]).bounds;
    expect(east - west).toBeGreaterThan(359);
    const before = built(instance);
    vi.mocked(instance.map.map.triggerRepaint).mockClear();
    for (let frame = 0; frame < 5; frame++) {
      instance.map.render();
      expect(built(instance), `frame ${frame}`).toBe(before);
      expect(instance.draw.hasPendingWork()).toBe(false);
    }
    expect(instance.map.map.triggerRepaint).not.toHaveBeenCalled();
  });

  it('move their origin once in frames that tell their box alone', () => {
    const { instance, ids } = sceneOf(
      [
        ['Point', [100, 0]],
        ['Point', [139.7, 0]],
      ],
      [90, 150],
      4,
      true,
    );
    expect(originOf(instance, ids[0])[0]).toBeCloseTo(119.85, 9);
    // A viewport filter that does not tell what the whole frame shows
    const table = instance.engine.customLayer.getTableRenderer();
    if (!table) throw new Error('no drawing of the tables');
    const drawLayer = table.drawLayer.bind(table);
    vi.spyOn(table, 'drawLayer').mockImplementation((id, layer, frame, deps) => {
      const { range: _range, shift: _shift, ...rest } = frame;
      return drawLayer(id, layer, rest, deps);
    });
    const before = built(instance);
    lookAt(instance, [139.697, 139.703], 18);
    instance.map.render();
    settle(instance);
    expect(built(instance)).toBe(before + 1);
    expect(originOf(instance, ids[0])[0]).toBeCloseTo(139.7, 2);
    for (let frame = 0; frame < 3; frame++) instance.map.render();
    expect(built(instance)).toBe(before + 1);
  });
});

describe('a still map whose layers are made again', () => {
  it.each([
    ['in one draw', false],
    ['by kind', true],
  ])('holds the part in view from an origin near it, with the layers drawn %s', (_name, byKind) => {
    // An area in Tokyo and one at 100 degrees west, seen over Tokyo
    const { instance, ids } = sceneOf(
      [
        ['Polygon', square(139.7, 0.0001)],
        ['Polygon', square(-100, 0.0001)],
      ],
      [139.697, 139.703],
      18,
      byKind,
    );
    drawAsked(instance);
    vi.mocked(instance.map.map.triggerRepaint).mockClear();
    const before = instance.engine.customLayer.getTableRenderer();
    instance.draw.options.update({
      selectionStyle: {
        boundingBox: {
          stroke: { width: 2, color: '#ff0000', opacity: 1, lineStyle: 'solid' },
          margin: 4,
        },
      },
    });
    // The update makes the drawing of the layers again: nothing is built, in this one
    const table = instance.engine.customLayer.getTableRenderer();
    expect(table).not.toBe(before);
    table?.setDrawingByKind(byKind);
    expect(built(instance)).toBe(0);
    expect(drawAsked(instance)).toBeGreaterThan(0);
    expect(rowOf(instance, ids[0]).chunk.type).toBe(byKind ? 'retained' : 'rows');
    // About the center of the extent, then about the view
    expect(built(instance)).toBe(2);
    expect(originOf(instance, ids[0])[0]).toBeCloseTo(139.7, 2);
    expect(instance.draw.hasPendingWork()).toBe(false);
  });
});
