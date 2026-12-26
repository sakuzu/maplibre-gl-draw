// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The features a drag of the selection started with: the features drawn moved, the features its
 * events carry and the features its write writes are one set
 *
 * Every selection (features by their IDs, a whole layer, a group), every change of the list of the
 * changes that may change the rows of a drag (made through the instance, and in a transaction of
 * the source `'remote'`), every drag of the selection (a move, a resize, a rotation) and every time
 * of the change (before the first move of the pointer, between two moves). After each move, the
 * features drawn moved (`drawsElsewhere`) are the features of the last `featureIds`; once it is
 * let go of, the features the changes of its operation updated are those of the `featureIds` of
 * drag.ended (none, when it was given up). A feature created meanwhile is none of them; a feature
 * hidden is all of them.
 */

import { describe, expect, it } from 'vitest';
import type { Draw } from '../../index.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  DRAG_ROW_CHANGES,
  type DragRowChange,
  type DragRowWrite,
  fillDragRowDocument,
  MAP_STUB_ZOOM,
} from '../../test-utils.js';

/** The points of the document, and a square that gives the selection an area */
const SIZE = 12;

const SELECTIONS = {
  'features by their IDs': (draw: Draw) =>
    draw.selection.set('feature', [...Array.from({ length: SIZE }, (_, i) => `p${i}`), 'sq']),
  'a whole layer': (draw: Draw) => draw.selection.set('layer', ['la']),
  'a group': (draw: Draw) => draw.selection.set('group', ['g1']),
} as const;

/**
 * The drags of the selection, by where they are pressed and moved: the frame of every selection
 * is the box from (-1, -1) to (0.9, 0.9), with its handles 10 pixels out of it
 */
const DRAGS: Record<string, readonly [number, number][]> = {
  'a move': [
    [-1, -1],
    [-0.9, -0.9],
    [-0.8, -0.8],
    [-0.7, -0.7],
  ],
  'a resize': [
    [1, 1],
    [1.1, 1.1],
    [1.2, 1.2],
    [1.3, 1.3],
  ],
  'a rotation': [
    [-0.05, 1.1],
    [0.2, 1],
    [0.4, 0.9],
    [0.6, 0.8],
  ],
};

/** When the change is made */
const TIMES = ['before the first move', 'between two moves'] as const;

/** How the writes of the change are made */
const SOURCES: Record<string, (draw: Draw) => DragRowWrite> = {
  'through the instance': () => (write) => write(),
  'in a transaction of the source remote': (draw) => (write) =>
    draw.transact(write, { source: 'remote' }),
};

/** The IDs of a set, sorted */
const sorted = (ids: Iterable<string>): string[] => [...ids].sort();

async function run(
  selection: keyof typeof SELECTIONS,
  change: DragRowChange,
  source: string,
  drag: string,
  time: (typeof TIMES)[number],
): Promise<void> {
  const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
  const { draw, engine } = instance;
  try {
    draw.options.update({ snapping: { enabled: false } });
    fillDragRowDocument(draw, SIZE);
    draw.features.create({
      id: 'sq',
      type: 'Polygon',
      layerId: 'la',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0.6, 0.6],
            [0.9, 0.6],
            [0.9, 0.9],
            [0.6, 0.9],
            [0.6, 0.6],
          ],
        ],
      },
    });
    draw.features.move('sq', { groupId: 'g1' });
    instance.map.render();
    SELECTIONS[selection](draw);

    let operationId: number | null = null;
    let now: string[] = [];
    let ended: string[] | null = null;
    let cancelled = false;
    draw.on('drag.started', (payload) => {
      operationId = payload.operationId;
      now = payload.featureIds.toArray();
    });
    draw.on('drag.changed', ({ featureIds }) => {
      now = featureIds.toArray();
    });
    draw.on('drag.ended', (payload) => {
      ended = payload.featureIds.toArray();
      cancelled = payload.cancelled;
    });
    const written = new Set<string>();
    draw.document.subscribe((documentChange) => {
      if (documentChange.operationId !== operationId) return;
      for (const id of documentChange.features.updated.iterate()) written.add(id);
    });
    const everyId = (): string[] => draw.features.list().map((feature) => feature.id);
    const moving = (): string[] => everyId().filter((id) => engine.drawn.drawsElsewhere(id));

    const [from, ...moves] = DRAGS[drag];
    const pointer = createSyntheticDrag(engine);
    pointer.start(from);
    expect(operationId, 'the drag started').not.toBeNull();
    const makeChange = () => DRAG_ROW_CHANGES[change](draw, SIZE, SOURCES[source](draw));
    if (time === 'before the first move') await makeChange();
    for (const [i, to] of moves.entries()) {
      pointer.move(to);
      if (ended) break;
      expect(sorted(moving()), `drawn moved, at the move ${i + 1}`).toEqual(sorted(now));
      if (i === 0 && time === 'between two moves') {
        await makeChange();
        if (ended) break;
      }
    }
    pointer.end(moves[moves.length - 1]);
    await draw.waitForWrites();
    expect(ended, 'the drag ended').not.toBeNull();
    const told = ended as unknown as string[];
    // The drag ends with the features it was told to change last
    expect(sorted(told), 'drag.ended').toEqual(sorted(now));
    // A drag given up writes nothing
    expect(sorted(written), 'written').toEqual(cancelled ? [] : sorted(told));
    const created = everyId().filter((id) => !/^p\d+$/.test(id) && id !== 'sq');
    for (const id of created) expect(written.has(id), `${id} created meanwhile`).toBe(false);
  } finally {
    draw.destroy();
  }
}

describe('the features drawn moved, told and written by a drag of the selection', () => {
  for (const selection of Object.keys(SELECTIONS) as (keyof typeof SELECTIONS)[]) {
    for (const change of Object.keys(DRAG_ROW_CHANGES) as DragRowChange[]) {
      for (const source of Object.keys(SOURCES)) {
        for (const drag of Object.keys(DRAGS)) {
          for (const time of TIMES) {
            it(`${selection}, ${change} ${source}, ${drag}, ${time}`, async () => {
              await run(selection, change, source, drag, time);
            });
          }
        }
      }
    }
  }
});

describe('the selection a drag of the selection starts with', () => {
  // The drags above start with one kind of selection each: a selection holds features, groups or
  // layers, never a mix of them. Every way to mix them is tried, and each is refused
  const IDS = { feature: 'p1', group: 'g1', layer: 'la' } as const;
  type Kind = keyof typeof IDS;
  for (const held of Object.keys(IDS) as Kind[]) {
    for (const added of Object.keys(IDS) as Kind[]) {
      if (added === held) continue;
      it(`of the kind ${held} takes no ${added}`, () => {
        const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
        const { draw } = instance;
        try {
          fillDragRowDocument(draw, SIZE);
          draw.selection.set(held, [held === 'feature' ? 'p2' : IDS[held]]);
          const before = draw.selection.get();
          expect(() => draw.selection.add([IDS[added]])).toThrow(
            expect.objectContaining({ code: 'notFound' }),
          );
          const after = draw.selection.get();
          expect(after.type).toBe(held);
          expect(after.ids.toArray()).toEqual(before.ids.toArray());
        } finally {
          draw.destroy();
        }
      });
    }
  }

  it('of the features of layers holds features, not the layers', () => {
    const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
    const { draw } = instance;
    try {
      fillDragRowDocument(draw, SIZE);
      draw.selection.set('feature', { layerIds: ['la'] });
      expect(draw.selection.get().type).toBe('feature');
      expect(() => draw.selection.set('layer', { layerIds: ['la'] })).toThrow(
        expect.objectContaining({ code: 'invalidInput' }),
      );
    } finally {
      draw.destroy();
    }
  });
});

describe('the write of a drag of the selection', () => {
  for (const selection of Object.keys(SELECTIONS) as (keyof typeof SELECTIONS)[]) {
    it(`of ${selection} does not move a feature made with the ID of one deleted in drag.ended`, async () => {
      const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
      const { draw, engine } = instance;
      try {
        draw.options.update({ snapping: { enabled: false } });
        fillDragRowDocument(draw, SIZE);
        instance.map.render();
        if (selection === 'features by their IDs') {
          draw.selection.set(
            'feature',
            Array.from({ length: SIZE }, (_, i) => `p${i}`),
          );
        } else {
          SELECTIONS[selection](draw);
        }
        let ended: string[] = [];
        draw.on('drag.ended', ({ featureIds }) => {
          ended = featureIds.toArray();
          draw.features.delete('p1');
          draw.features.create({
            id: 'p1',
            type: 'Point',
            layerId: 'la',
            geometry: { type: 'Point', coordinates: [0.25, 0.25] },
          });
        });
        const pointer = createSyntheticDrag(engine);
        pointer.start([-1, -1]);
        pointer.move([-0.9, -0.9]);
        pointer.end([-0.8, -0.8]);
        await draw.waitForWrites();
        expect(ended).toContain('p1');
        expect(draw.features.get('p1')?.geometry).toEqual({
          type: 'Point',
          coordinates: [0.25, 0.25],
        });
      } finally {
        draw.destroy();
      }
    });
  }
});
