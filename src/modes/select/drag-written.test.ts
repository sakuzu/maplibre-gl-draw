// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The end of the write of a drag let go of, and what a drag shows where it is let go of:
 * drag.written comes once for each drag drag.ended told not cancelled, after the last change of
 * its operation (in parts, at once, refused or nothing written), with the sketch of the drag gone;
 * a drag cancelled tells none. A drag of a handle whose patch changes where it is let go of tells
 * that patch with drag.changed before drag.ended, and not when it stays the same.
 */

import { describe, expect, it } from 'vitest';
import { createBulkEdits } from '../../api/impl/bulk-edits.js';
import { summaryOfChange } from '../../api/impl/document-access/summary.js';
import { createTransformStarter } from '../../api/impl/features.js';
import type { Feature, FeaturePatch, HandleProvider } from '../../index.js';
import { idSetOfIds } from '../../shared/utils/id-set-view.js';
import type { Coordinate } from '../../store/types.js';
import {
  createDragScene,
  type DragScene,
  dragEventAt,
  featureOf,
  testFeatureBulk,
} from '../../test-utils.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';

/** A line of three vertices */
const LINE = featureOf('ln', {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [10, 0],
    [20, 0],
  ],
});

/** A square of 10 degrees from a corner */
function square(id: string, minX: number, minY: number): Feature {
  return featureOf(id, {
    type: 'Polygon',
    coordinates: [
      [
        [minX, minY],
        [minX + 10, minY],
        [minX + 10, minY + 10],
        [minX, minY + 10],
        [minX, minY],
      ],
    ],
  });
}

/** The hit of the handle of the provider `grips` on the line */
const HANDLE: HandleHitResult = {
  type: 'auxiliary',
  featureId: 'ln',
  auxiliary: { providerId: 'grips', handleId: 'h', featureId: 'ln' },
};

/** A patch that ends the line where the pointer is */
function lineTo(at: Coordinate): FeaturePatch {
  return {
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [10, 0],
        [at[0], at[1]],
      ],
    },
  };
}

/**
 * Puts the handle `h` of the provider `grips` at the end of the line: the patch is what `patchOf`
 * gives for the position of the pointer
 */
function provideGrip(
  scene: DragScene,
  patchOf: (at: Coordinate) => FeaturePatch | null = lineTo,
): void {
  const provider: HandleProvider = {
    name: 'grips',
    listHandles: (feature: Feature) =>
      feature.id === 'ln' ? [{ id: 'h', position: [20, 0], kind: 'grip' }] : [],
    onDragStart: () => true,
    onDrag: (_feature, _handle, event) => patchOf([event.lngLat[0], event.lngLat[1]] as Coordinate),
    onDragEnd: () => undefined,
  };
  scene.provide(provider);
}

/**
 * What happened, in order: the drag events (`cancelled` for a drag.ended that says so), and each
 * change of the operation of the drag (`part` with more parts to come, `change` for the last)
 */
function watch(scene: DragScene): string[] {
  const log: string[] = [];
  let operationId: number | null = null;
  scene.emitter.on('drag.started', (payload) => {
    operationId = payload.operationId;
    log.push('drag.started');
  });
  scene.emitter.on('drag.changed', () => log.push('drag.changed'));
  scene.emitter.on('drag.ended', (payload) =>
    log.push(payload.cancelled ? 'cancelled' : 'drag.ended'),
  );
  scene.emitter.on('drag.written', () => {
    // The sketch of the drag is gone when it fires
    log.push(scene.parts.sketches.list().length === 0 ? 'drag.written' : 'drag.written, sketched');
  });
  scene.store.subscribe((change) => {
    const summary = summaryOfChange(change);
    if (summary && summary.operationId === operationId) {
      log.push(summary.hasMoreParts ? 'part' : 'change');
    }
  });
  return log;
}

describe('drag.written', () => {
  it('comes once for a move written in parts, after the change of its operation that ends it', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `m${i}`);
    const scene = createDragScene(ids.map((id, i) => square(id, i * 20, 0)));
    // Each part is written when the test runs it
    const queued: Array<() => void> = [];
    const bulkEdits = createBulkEdits(scene.store, scene.rows, {
      budgetMs: 0,
      now: () => 0,
      schedule: (fn) => queued.push(fn),
    });
    scene.context.bulkEdits = bulkEdits;
    scene.context.transforms = testFeatureBulk(bulkEdits).transforms;
    const log = watch(scene);

    scene.grab({ type: 'move' } as HandleHitResult, [5, 5], ids);
    scene.handler.updateDrag(dragEventAt(6, 6, [5, 5]));
    scene.handler.endDrag(scene.context);
    while (queued.length > 0) queued.shift()?.();
    await bulkEdits.waitForWrites();
    await Promise.resolve();

    const parts = log.filter((entry) => entry === 'part').length;
    expect(parts).toBeGreaterThan(0);
    expect(log).toEqual([
      'drag.started',
      'drag.changed',
      'drag.ended',
      ...Array.from({ length: parts }, () => 'part'),
      'change',
      'drag.written',
    ]);
  });

  it('comes when the computation refuses the write, and the operation changes nothing', async () => {
    const scene = createDragScene([square('sq', 0, 0)]);
    const bulk = testFeatureBulk(scene.parts.bulkEdits);
    scene.context.transforms = createTransformStarter({
      ...bulk,
      extensions: {
        getTransformProvider: () => ({ name: 'refuses', accepts: () => false, apply() {} }),
      } as unknown as typeof bulk.extensions,
    });
    const log = watch(scene);

    scene.grab({ type: 'move' } as HandleHitResult, [5, 5], ['sq']);
    scene.handler.updateDrag(dragEventAt(6, 6, [5, 5]));
    scene.handler.endDrag(scene.context);
    await scene.settle();
    await Promise.resolve();

    expect(log).toEqual(['drag.started', 'drag.changed', 'drag.ended', 'drag.written']);
    expect(scene.store.getFeature('sq')?.geometry).toEqual(square('sq', 0, 0).geometry);
  });

  it('comes once when the write throws, with the sketch gone', () => {
    const scene = createDragScene([square('sq', 0, 0)]);
    scene.context.transforms = {
      start: () => {
        throw new Error('the write');
      },
      rotationCenterOf: () => undefined,
    };
    const log = watch(scene);

    scene.grab({ type: 'move' } as HandleHitResult, [5, 5], ['sq']);
    scene.handler.updateDrag(dragEventAt(6, 6, [5, 5]));

    expect(() => scene.handler.endDrag(scene.context)).toThrow('the write');
    expect(log).toEqual(['drag.started', 'drag.changed', 'drag.ended', 'drag.written']);
  });

  it('comes after the change a drag of a handle writes at once', async () => {
    const scene = createDragScene([LINE]);
    provideGrip(scene);
    const log = watch(scene);

    scene.grab(HANDLE, [20, 0], ['ln']);
    scene.handler.updateDrag(dragEventAt(21, 1, [20, 0]));
    scene.handler.endDrag(scene.context, dragEventAt(21, 1, [20, 0]));
    await scene.settle();

    expect(log).toEqual(['drag.started', 'drag.changed', 'drag.ended', 'change', 'drag.written']);
  });

  it('comes right after drag.ended for a handle that never gave a patch', () => {
    const scene = createDragScene([LINE]);
    provideGrip(scene, () => null);
    const log = watch(scene);

    scene.grab(HANDLE, [20, 0], ['ln']);
    scene.handler.updateDrag(dragEventAt(21, 1, [20, 0]));
    scene.handler.endDrag(scene.context, dragEventAt(22, 1, [20, 0]));

    expect(log).toEqual(['drag.started', 'drag.ended', 'drag.written']);
  });

  it('comes right after drag.ended for a drag of a vertex let go of without moving', () => {
    const scene = createDragScene([LINE]);
    const log = watch(scene);

    scene.grab(
      { type: 'vertex', featureId: 'ln', vertexRef: { ring: 0, index: 1 } },
      [10, 0],
      ['ln'],
    );
    scene.handler.endDrag(scene.context, dragEventAt(10, 0, [10, 0]));

    expect(log).toEqual(['drag.started', 'drag.ended', 'drag.written']);
    expect(scene.store.getFeature('ln')?.geometry).toEqual(LINE.geometry);
  });

  it('does not come for a drag cancelled, by Escape or with nothing left in it', () => {
    const scene = createDragScene([square('sq', 0, 0), LINE]);
    const log = watch(scene);

    scene.grab({ type: 'move' } as HandleHitResult, [5, 5], ['sq']);
    scene.handler.updateDrag(dragEventAt(6, 6, [5, 5]));
    scene.handler.cancel(scene.context);
    scene.grab({ type: 'move' } as HandleHitResult, [5, 5], ['sq']);
    scene.handler.updateDrag(dragEventAt(6, 6, [5, 5]));
    scene.handler.takeOut({ ids: idSetOfIds(['sq']) });

    expect(log.filter((entry) => entry.startsWith('drag.written'))).toEqual([]);
    expect(log.filter((entry) => entry === 'cancelled')).toHaveLength(2);
  });
});

describe('a drag of a handle let go of', () => {
  /** The patches the drag.changed of the drag carried, in order */
  function patchesOf(scene: DragScene): (FeaturePatch | null)[] {
    return scene.eventsNamed('drag.changed').map((payload) => payload.patch);
  }

  it('tells the patch it gives there with drag.changed before drag.ended, and writes it', async () => {
    const scene = createDragScene([LINE]);
    provideGrip(scene);
    const log = watch(scene);

    scene.grab(HANDLE, [20, 0], ['ln']);
    scene.handler.updateDrag(dragEventAt(21, 1, [20, 0]));
    scene.handler.endDrag(scene.context, dragEventAt(23, 2, [20, 0]));
    await scene.settle();

    expect(log).toEqual([
      'drag.started',
      'drag.changed',
      'drag.changed',
      'drag.ended',
      'change',
      'drag.written',
    ]);
    expect(patchesOf(scene)).toEqual([lineTo([21, 1]), lineTo([23, 2])]);
    expect(scene.store.getFeature('ln')?.geometry).toEqual(lineTo([23, 2]).geometry);
  });

  it('tells the first patch it gives there the same way, and writes it', async () => {
    const scene = createDragScene([LINE]);
    // A patch only past 22 degrees
    provideGrip(scene, (at) => (at[0] > 22 ? lineTo(at) : null));
    const log = watch(scene);

    scene.grab(HANDLE, [20, 0], ['ln']);
    scene.handler.updateDrag(dragEventAt(21, 1, [20, 0]));
    scene.handler.endDrag(scene.context, dragEventAt(23, 2, [20, 0]));
    await scene.settle();

    expect(log).toEqual(['drag.started', 'drag.changed', 'drag.ended', 'change', 'drag.written']);
    expect(patchesOf(scene)).toEqual([lineTo([23, 2])]);
    expect(scene.store.getFeature('ln')?.geometry).toEqual(lineTo([23, 2]).geometry);
  });

  it('tells no drag.changed more where the patch stays the same as the last move', () => {
    const scene = createDragScene([LINE]);
    provideGrip(scene);
    const log = watch(scene);

    scene.grab(HANDLE, [20, 0], ['ln']);
    scene.handler.updateDrag(dragEventAt(21, 1, [20, 0]));
    scene.handler.endDrag(scene.context, dragEventAt(21, 1, [20, 0]));

    expect(log.slice(0, 3)).toEqual(['drag.started', 'drag.changed', 'drag.ended']);
    expect(patchesOf(scene)).toEqual([lineTo([21, 1])]);
  });

  it('ends cancelled once, with no write and no drag.written, when a listener of that drag.changed takes the feature out', async () => {
    const scene = createDragScene([LINE]);
    provideGrip(scene);
    const log = watch(scene);
    let moves = 0;
    scene.emitter.on('drag.changed', () => {
      moves += 1;
      // The one told where it is let go of
      if (moves === 2) scene.handler.takeOut({ ids: idSetOfIds(['ln']) });
    });

    scene.grab(HANDLE, [20, 0], ['ln']);
    scene.handler.updateDrag(dragEventAt(21, 1, [20, 0]));
    scene.handler.endDrag(scene.context, dragEventAt(23, 2, [20, 0]));
    await scene.settle();

    expect(log).toEqual(['drag.started', 'drag.changed', 'drag.changed', 'cancelled']);
    expect(scene.store.getFeature('ln')?.geometry).toEqual(LINE.geometry);
    expect(scene.parts.sketches.list()).toEqual([]);
  });
});
