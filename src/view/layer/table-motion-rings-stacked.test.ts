// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The Circles of a set composed for a drag started again while the write of the one before arrives
 * (5.4, 6.2, 6.4): the bound of their rings is taken over the chain of the operations, as that of
 * the dashes is, so that the drawing reads the composed set for them while the rings placed about
 * their centers moved lie within half a pixel of the rings written, and packs them as drawn past
 * it.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { TransformOperation } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { createCountedInstance } from '../../test-utils.js';
import type { TableLayerRenderer } from './table-retained.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

function rendererOf(instance: Instance): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

const TOKYO: [number, number] = [139.7, 35.68];
const SAPPORO: [number, number] = [141.3544, 43.0621];
const FIRST = `${DRAW_PROPERTY_PREFIX}drag-1`;
const SECOND = `${DRAW_PROPERTY_PREFIX}drag-2`;

const move = (from: [number, number], to: [number, number]): TransformOperation => ({
  kind: 'translate',
  from,
  to,
});

/**
 * Circles of a radius around Tokyo at zoom 18, dragged by an operation (set 1) that is then being
 * written, and dragged again over it (set 1 composed): the exceptions of set 1 before the drag
 * started again and after it
 */
function scene(count: number, radius: number, first: TransformOperation) {
  const instance = createCountedInstance();
  instances.push(instance);
  Object.assign(instance.map.map as object, { getZoom: () => 18 });
  const inputs: unknown[] = [];
  for (let i = 0; i < count; i++) {
    inputs.push({
      type: 'Circle',
      geometry: {
        type: 'Point',
        coordinates: [TOKYO[0] + (i % 20) * 0.01, TOKYO[1] + Math.floor(i / 20) * 0.01],
      },
      properties: { [`${DRAW_PROPERTY_PREFIX}radiusMeters`]: radius },
    });
  }
  const made = instance.draw.features.createMany(inputs as never) as unknown as Array<{
    id: string;
  }>;
  const ids = made.map((feature) => feature.id);
  settle(instance);
  const { sketches } = instance.engine;
  const { motion } = rendererOf(instance);
  sketches.put({ id: FIRST, edit: { kind: 'transform', target: ids, operation: first } });
  settle(instance);
  const alone = motion.cachedRowsOf(1).length;
  sketches.markBeingWritten(FIRST);
  const second = (k: number) => move(TOKYO, [TOKYO[0] + 0.0001 * k, TOKYO[1]]);
  sketches.put({ id: SECOND, edit: { kind: 'transform', target: ids, operation: second(1) } });
  settle(instance);
  expect(sketches.stacks.chainOfSet(1, FIRST)?.under.length, 'set 1 composed').toBe(1);
  const stacked = motion.cachedRowsOf(1).length;
  const { stats } = rendererOf(instance);
  const written = stats.rowsWrittenInPlace;
  for (let k = 2; k < 7; k++) {
    sketches.put({ id: SECOND, edit: { kind: 'transform', target: ids, operation: second(k) } });
    instance.map.render();
  }
  return { alone, stacked, writtenPerMove: (stats.rowsWrittenInPlace - written) / 5 };
}

describe('the Circles of a set composed for a drag started again', () => {
  it('reads the composed set for Circles whose rings stay within the bound', () => {
    const COUNT = 200;
    const { alone, stacked, writtenPerMove } = scene(
      COUNT,
      500,
      move(TOKYO, [TOKYO[0] + 0.001, TOKYO[1]]),
    );
    expect(alone, 'the exceptions of set 1 alone').toBe(0);
    expect(stacked, 'the exceptions of set 1 composed').toBe(0);
    expect(writtenPerMove, 'the rows written in place per move').toBe(0);
  });

  it('packs the Circles of the composed set as drawn when the moves under it take the rings past the bound', () => {
    // Moved to Sapporo by the drag before, a hair by the drag after: the drag after alone keeps the
    // rings within the bound, the chain does not
    const COUNT = 60;
    const { stacked, writtenPerMove } = scene(COUNT, 5_000, move(TOKYO, SAPPORO));
    expect(stacked, 'the exceptions of set 1 composed').toBe(COUNT);
    expect(writtenPerMove, 'the rows written in place per move').toBe(COUNT);
  });
});
