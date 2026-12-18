// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of a layer of many features selected, turned or scaled by the sketch of an extension
 * once the sets of motion are all taken
 *
 * Five extensions that name many features take sets 3 to 7. The sketch that turns or scales the
 * layer after them holds no set: its rows are moved by a sketch without a set, and the frame of
 * each is the horizontal box around the corners of the box the document holds it in, moved by the
 * operation of that sketch. A diamond turned is so framed wider than the box of the diamond drawn.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SketchEdit, TransformOperation } from '../../index.js';
import { drawnRowsOf } from '../../store/built-in/drawn-rows.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { PlacedRows } from '../sketch/drawn-shapes.js';
import { type BulkFrameRows, BulkFramesRenderer, buildFrameInstances } from './bulk-frames.js';
import { movedCorners } from './bulk-frames-motion.js';

/** The floats of an instance: its box, its row, the half extent of its marker, its kind */
const FLOATS = 8;

/** The points of the layer: more than are framed one by one */
const COUNT = 1_100;

/** The box the document holds the diamond in */
const DIAMOND_BOX = [0.1, 0, 0.3, 0.2];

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

function idsOf(made: unknown): string[] {
  return (made as Array<{ id: string }>).map((feature) => feature.id);
}

/** The box of points, as `[west, south, east, north]` */
function boxOfPoints(points: readonly (readonly number[])[]): number[] {
  const xs = points.map((p) => p[0] as number);
  const ys = points.map((p) => p[1] as number);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The box around the corners of a box moved by an operation, as `[west, south, east, north]` */
function movedHull(operation: TransformOperation, box: readonly number[]): number[] {
  const moved = movedCorners(
    operation,
    box[0] as number,
    box[1] as number,
    box[2] as number,
    box[3] as number,
  );
  return boxOfPoints([0, 1, 2, 3].map((k) => [moved[k * 2] as number, moved[k * 2 + 1] as number]));
}

/** The box of the outer ring of an area as it is drawn */
function drawnBox(instance: Instance, id: string): number[] {
  const geometry = instance.draw.rendered.get(id)?.geometry as GeoJSON.Polygon | undefined;
  if (!geometry) throw new Error(`${id} is not drawn`);
  return boxOfPoints(geometry.coordinates[0] as number[][]);
}

/** The box the instance of the row of each feature frames, as `[west, south, east, north]` */
function framedBoxes(instance: Instance, rows: BulkFrameRows): Map<string, number[]> {
  const out = new Map<string, number[]>();
  instance.engine.customLayer.getTableRenderer()?.forEachDrawnGroup((entry) => {
    const built = buildFrameInstances(entry.group, rows, (row) => entry.drawnAtOnce(row));
    for (let i = 0; i < built.count; i++) {
      const values = built.data.subarray(i * FLOATS, (i + 1) * FLOATS);
      const ref = rows.reader.refOf(entry.group, values[4] as number);
      if (rows.reader.placeOf(ref)?.group !== entry.group) continue;
      const from = (values[7] as number) >= 2 ? built.second : built.origin;
      out.set(rows.reader.idOf(ref) as string, [
        (values[0] as number) + (from[0] as number),
        (values[1] as number) + (from[1] as number),
        (values[2] as number) + (from[0] as number),
        (values[3] as number) + (from[1] as number),
      ]);
    }
  });
  return out;
}

function expectBox(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined();
  // The instance holds Float32 offsets from its origin
  for (let i = 0; i < 4; i++) expect(actual?.[i]).toBeCloseTo(expected[i] as number, 5);
}

/**
 * A layer of points with a diamond, selected, its frames watched, the five sets of the extensions
 * taken by five sketches that move it by nothing
 */
function takenScene() {
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const { draw, engine } = instance;
  draw.features.createMany(gridPoints(COUNT) as never);
  const [diamond] = idsOf(
    draw.features.createMany([
      {
        type: 'Polygon',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [0.2, 0],
              [0.3, 0.1],
              [0.2, 0.2],
              [0.1, 0.1],
              [0.2, 0],
            ],
          ],
        },
      },
    ] as never),
  );
  settle(instance);
  const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  const layerIds = [draw.layers.list()[0].id];
  draw.selection.set('layer', layerIds);
  const still: SketchEdit = {
    kind: 'transform',
    target: { layerIds },
    operation: { kind: 'translate', from: [0, 0], to: [0, 0] },
  };
  for (let k = 0; k < 5; k++) engine.sketches.put({ id: `filler-${k}`, edit: still });
  settle(instance);
  expect([3, 4, 5, 6, 7].map((set) => engine.sketches.motionSets.holderOf(set))).toEqual(
    [0, 1, 2, 3, 4].map((k) => `filler-${k}`),
  );
  /** What the frames of the rows were drawn from in the last draw */
  const rows = (): BulkFrameRows => {
    const call = draws.mock.calls.at(-1);
    if (!call) throw new Error('no frame of the rows was drawn');
    return call[1] as BulkFrameRows;
  };
  /** Moves the layer by the sketch of an extension, after the five */
  const move = (operation: TransformOperation): void => {
    engine.sketches.put({
      id: 'turn',
      edit: { kind: 'transform', target: { layerIds }, operation },
    });
    settle(instance);
  };
  return { instance, diamond: diamond as string, rows, move };
}

/** The sketch that moves the row of a feature without a set, as the frames read it */
function movingSketchOf(instance: Instance, rows: BulkFrameRows, id: string): string | undefined {
  const base = drawnRowsOf(instance.engine.context.store.getTables());
  const place = base?.placeOf(base.refOfId(id) as number);
  if (!place) throw new Error(`${id} has no row`);
  return (rows.reader as PlacedRows).movingSketchOf(place.group, place.row)?.id;
}

describe('the frames of a layer of many features moved by an extension once the sets are taken', () => {
  it('frame a turned row by the horizontal box around the corners of its box turned', () => {
    const { instance, diamond, rows, move } = takenScene();
    const operation: TransformOperation = {
      kind: 'rotate',
      center: [0.2, 0.1],
      counterclockwiseDegrees: 45,
    };
    move(operation);
    const sets = instance.engine.sketches.motionSets;
    expect([3, 4, 5, 6, 7].map((set) => sets.holderOf(set))).not.toContain('turn');
    expect(movingSketchOf(instance, rows(), diamond)).toBe('turn');
    const framed = framedBoxes(instance, rows()).get(diamond);
    expectBox(framed, movedHull(operation, DIAMOND_BOX));
    // Wider than the box of the diamond turned, which is about the box it had
    const drawn = drawnBox(instance, diamond);
    expect((framed?.[2] ?? 0) - (framed?.[0] ?? 0)).toBeGreaterThan(drawn[2] - drawn[0] + 0.05);
  });

  it('frame a scaled row by the horizontal box around the corners of its box scaled', () => {
    const { instance, diamond, rows, move } = takenScene();
    const operation: TransformOperation = {
      kind: 'scale',
      center: [0, 0],
      eastFactor: 1.6,
      northFactor: 0.8,
      sizeFactor: 1.2,
    };
    move(operation);
    expect(movingSketchOf(instance, rows(), diamond)).toBe('turn');
    const framed = framedBoxes(instance, rows()).get(diamond);
    expectBox(framed, movedHull(operation, DIAMOND_BOX));
    // The box of the diamond scaled, as it is drawn: a scaling keeps the box a box
    expectBox(framed, drawnBox(instance, diamond));
  });

  it('frame the turned rows again at each change of the operation', () => {
    const { instance, diamond, rows, move } = takenScene();
    for (const degrees of [30, 60]) {
      const operation: TransformOperation = {
        kind: 'rotate',
        center: [0.2, 0.1],
        counterclockwiseDegrees: degrees,
      };
      move(operation);
      expectBox(framedBoxes(instance, rows()).get(diamond), movedHull(operation, DIAMOND_BOX));
    }
  });
});
