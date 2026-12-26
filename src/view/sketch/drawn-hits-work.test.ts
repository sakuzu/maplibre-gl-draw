// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The work of a hit and of a box selection while a sketch moves every feature of a layer, on an
 * instance
 *
 * The features made by a hit at one point (`ctx.hitTest` of a mode) and by the selection of a box
 * of 50 pixels by 50 (a drag with Shift held in the select mode) are no more than the candidates
 * the index of the shapes as they are drawn gives them, with 100,000 features moved. The features
 * are laid out at the same density whatever their number, so the candidates of the box are as many
 * at 1,000 features as at 10,000, and so must be the features made (less than twice as many).
 * The features made are counted by the calls of the document that make them.
 *
 * The points of the hit on the ground (the terrain on) are read as they are drawn without the ID
 * of a point a move alone draws elsewhere, a scaling whose factors differ included: only the point
 * a patch names is read by its ID. They are made once while the sketches do not change, however
 * many hits read them.
 *
 * A hit makes no feature with companions that no sketch moves. It asks the sketches nothing of
 * those no sketch names, and asks no edit as drawn of those a sketch names but does not apply to
 * (its write wrote them).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureTypeDefinition, ModeContext, TransformOperation } from '../../index.js';
import { createCountedInstance, expectNotProportional } from '../../test-utils.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

/** How far apart the points are, in degrees, whatever their number */
const SPACING = 0.02;

/** `count` points on a square grid about (0, 0), `SPACING` apart */
function pointsAbout(count: number) {
  const side = Math.ceil(Math.sqrt(count));
  return Array.from({ length: count }, (_, i) => ({
    type: 'Point' as const,
    geometry: {
      type: 'Point' as const,
      coordinates: [((i % side) - side / 2) * SPACING, (Math.floor(i / side) - side / 2) * SPACING],
    },
  }));
}

/** The screen point of a position on the map stub (one degree is one hundred pixels) */
function screenOf([lng, lat]: [number, number]) {
  return { x: lng * 100 + 400, y: 300 - lat * 100 };
}

/** A drag of the pointer with Shift held, from one position to another: a box selection */
function boxDrag(instance: Instance, from: [number, number], to: [number, number]): void {
  const { inputRouter } = instance.engine;
  const modifiers = { shift: true, ctrl: false, alt: false, meta: false };
  const start = { point: screenOf(from), lngLat: { lng: from[0], lat: from[1] } };
  const original = (type: string, point: { x: number; y: number }) =>
    ({
      type,
      button: 0,
      buttons: type === 'mouseup' || type === 'dragend' ? 0 : 1,
      clientX: point.x,
      clientY: point.y,
      shiftKey: true,
      target: null,
      preventDefault() {},
      stopPropagation() {},
    }) as unknown as MouseEvent;
  const at = (lngLat: [number, number]) => ({
    point: screenOf(lngLat),
    lngLat: { lng: lngLat[0], lat: lngLat[1] },
  });
  const mouse = (type: 'mousemove' | 'mousedown' | 'mouseup', lngLat: [number, number]) =>
    inputRouter.dispatch({
      type,
      ...at(lngLat),
      originalEvent: original(type, screenOf(lngLat)),
      modifiers,
      snap: false,
    });
  const drag = (type: 'dragstart' | 'dragmove' | 'dragend', lngLat: [number, number]) =>
    inputRouter.dispatch({
      type,
      ...at(lngLat),
      originalEvent: original(type, screenOf(lngLat)),
      modifiers,
      dragStartPoint: start.point,
      dragStartLngLat: start.lngLat,
    });
  mouse('mousemove', from);
  mouse('mousedown', from);
  drag('dragstart', from);
  drag('dragmove', to);
  drag('dragend', to);
  mouse('mouseup', to);
}

/** The move of the scenes: a translation of a quarter of the spacing */
const TRANSLATION: TransformOperation = {
  kind: 'translate',
  from: [0, 0],
  to: [SPACING / 4, SPACING / 4],
};

/** A scaling whose factors differ, so that the points are moved as the type of each says */
const SCALING: TransformOperation = {
  kind: 'scale',
  center: [0, 0],
  eastFactor: 1.02,
  northFactor: 0.98,
  sizeFactor: 1.01,
};

/** The scene: `size` points, all moved by a sketch of their layer, and a mode that hits */
function sceneOf(
  size: number,
  operation: TransformOperation = TRANSLATION,
  type?: FeatureTypeDefinition,
) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  if (type) draw.extensions.featureTypes.override(type);
  const made = draw.features.createMany(pointsAbout(size)) as Array<{ layerId: string }>;
  draw.sketches.add({
    id: 'move',
    edit: {
      kind: 'transform',
      target: { layerIds: [made[0].layerId] },
      operation,
    },
  });
  let ctx: ModeContext | null = null;
  draw.extensions.modes.add('probe', (given) => {
    ctx = given;
    return {};
  });
  const document = engine.context.store;
  const index = engine.context.drawnIndex;
  /** The features made and the candidates given while `fn` ran */
  const during = (fn: () => void): { features: number; candidates: number } => {
    let features = 0;
    let candidates = 0;
    const getFeature = document.getFeature.bind(document);
    const findInBounds = index.findInBounds;
    const findNear = index.findNear;
    vi.spyOn(document, 'getFeature').mockImplementation((id) => {
      features++;
      return getFeature(id);
    });
    const whole = [
      'listFeatures',
      'listFeaturesInOrder',
      'iterateFeatures',
      'featuresMatchingSample',
    ] as const;
    for (const name of whole) {
      vi.spyOn(document, name).mockImplementation(() => {
        throw new Error(`${name} reads every feature`);
      });
    }
    vi.spyOn(index, 'findInBounds').mockImplementation((box) => {
      const found = findInBounds(box);
      candidates += found.length;
      return found;
    });
    vi.spyOn(index, 'findNear').mockImplementation((at, tolerance) => {
      const found = findNear(at, tolerance);
      candidates += found.length;
      return found;
    });
    try {
      fn();
    } finally {
      vi.restoreAllMocks();
    }
    return { features, candidates };
  };
  return {
    /** A hit at one point, by `ctx.hitTest` of a mode */
    hit(): { features: number; candidates: number } {
      if (draw.getMode() !== 'probe') draw.setMode('probe');
      const probe = ctx as unknown as ModeContext;
      const point: [number, number] = [screenOf([0, 0]).x, screenOf([0, 0]).y];
      probe.hitTest(point);
      return during(() => probe.hitTest(point));
    },
    /**
     * The IDs read while `fn` runs: the reads of the tables of the Store that give the ID of a row,
     * as the counting Store counts them
     */
    idReads(fn: () => void): number {
      const before = instance.storeWork.calls.get('getRowId') ?? 0;
      fn();
      return (instance.storeWork.calls.get('getRowId') ?? 0) - before;
    },
    /** A hit at one point on the ground (the terrain on), by `ctx.hitTest` of a mode */
    groundHit(): void {
      if (draw.getMode() !== 'probe') draw.setMode('probe');
      const probe = ctx as unknown as ModeContext;
      engine.context.attachAnchorProjector({ project: (lng, lat) => screenOf([lng, lat]) });
      try {
        probe.hitTest([screenOf([0, 0]).x, screenOf([0, 0]).y]);
      } finally {
        engine.context.attachAnchorProjector(null);
      }
    },
    /** A patch that draws one point elsewhere (a point a sketch names by its ID) */
    patchOne(): void {
      const id = (made[0] as unknown as { id: string }).id;
      draw.sketches.add({
        id: 'patch',
        edit: {
          kind: 'update',
          featureId: id,
          patch: { geometry: { type: 'Point', coordinates: [5, 5] } },
        },
      });
    },
    draw,
    ids: made.map((feature) => (feature as unknown as { id: string }).id),
    index,
    /** The selection of a box of 50 pixels by 50 about (0, 0) */
    box(): { features: number; candidates: number } {
      if (draw.getMode() !== 'select') draw.setMode('select');
      return during(() => boxDrag(instance, [-0.25, -0.25], [0.25, 0.25]));
    },
  };
}

describe('the work of the hits while a sketch moves every feature', () => {
  it('makes no more features than the candidates, for a hit and a box, with 100,000 moved', () => {
    const scene = sceneOf(100_000);
    for (const work of [scene.hit(), scene.box()]) {
      expect(work.candidates).toBeGreaterThan(0);
      expect(work.features).toBeLessThanOrEqual(work.candidates);
    }
  });

  it('makes as many features for a hit at 1,000 features as at 10,000', () => {
    expectNotProportional((size) => sceneOf(size).hit().features, 'the features of a hit');
  });

  it('makes as many features for a box at 1,000 features as at 10,000', () => {
    expectNotProportional((size) => sceneOf(size).box().features, 'the features of a box');
  });
});

describe('the points of the hit on the ground while a sketch moves every point', () => {
  for (const [name, operation] of [
    ['a translation', TRANSLATION],
    ['a scaling whose factors differ', SCALING],
  ] as const) {
    it(`reads the ID of no point a move draws elsewhere, with 100,000 moved: ${name}`, () => {
      const scene = sceneOf(100_000, operation);
      scene.patchOne();
      let moved = 0;
      const reads = scene.idReads(() => {
        const points = scene.index.shownPoints();
        for (let i = 0; i < points.coordinates.length; i += 2) {
          if (points.coordinates[i] !== 0 || points.coordinates[i + 1] !== 0) moved++;
        }
      });
      // Every point is drawn elsewhere, and only the one the patch names is read by its ID
      expect(moved).toBeGreaterThan(99_000);
      expect(reads).toBe(1);
    });

    it(`reads as many IDs for a hit on the ground at 1,000 points as at 10,000: ${name}`, () => {
      expectNotProportional((size) => {
        const scene = sceneOf(size, operation);
        return scene.idReads(() => scene.groundHit());
      }, 'the IDs read by a hit on the ground');
    });
  }

  it('reads the IDs of the points of a type that takes some of its features by them', () => {
    // A definition that overrides the points, declares fields and takes some of its features: the
    // fields of each point are asked of its feature, so it is read by its ID under a scaling whose
    // factors differ (and not under a translation, nor for another type)
    const taking: FeatureTypeDefinition = {
      type: 'Point',
      geometry: 'Point',
      renderer: { onAdd() {}, draw() {}, onRemove() {} },
      appliesTo: () => true,
      transformFields: { isScaledUniformly: true },
    };
    const scaled = sceneOf(1_000, SCALING, taking);
    expect(scaled.idReads(() => scaled.index.shownPoints())).toBe(1_000);
    const moved = sceneOf(1_000, TRANSLATION, taking);
    expect(moved.idReads(() => moved.index.shownPoints())).toBe(0);
  });

  it('makes the points once for the hits while the sketches do not change', () => {
    const scene = sceneOf(10_000);
    scene.groundHit();
    const made = scene.index.work.pointsMade;
    const first = scene.index.shownPoints().coordinates;
    for (let i = 0; i < 3; i++) scene.groundHit();
    expect(scene.index.work.pointsMade).toBe(made);
    expect(scene.index.shownPoints().coordinates).toBe(first);
    // A change of the sketches makes them again, once
    scene.patchOne();
    scene.groundHit();
    scene.groundHit();
    expect(scene.index.work.pointsMade).toBe(made + 1);
    expect(scene.index.shownPoints().coordinates).not.toBe(first);
  });

  it('makes the points again when a layer of the points a sketch moves is locked', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const made = draw.features.createMany(pointsAbout(4)) as unknown as Array<{
      id: string;
      layerId: string;
    }>;
    draw.sketches.add({
      id: 'layer',
      edit: { kind: 'transform', target: { layerIds: [made[0].layerId] }, operation: TRANSLATION },
    });
    const index = engine.context.drawnIndex;
    const held = engine.context.store.listShownPoints().coordinates;
    expect(index.shownPoints().coordinates).not.toEqual(held);
    const revision = engine.sketches.revision;
    draw.layers.update(made[0].layerId, { locked: true });
    // The sketches did not change: a locked feature is drawn where the document holds it
    expect(engine.sketches.revision).toBe(revision);
    expect(index.shownPoints().coordinates).toEqual(held);
  });

  it('makes the points again when the feature of a point a sketch moves is locked', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const made = draw.features.createMany(pointsAbout(4)) as unknown as Array<{ id: string }>;
    draw.sketches.add({
      id: 'one',
      edit: { kind: 'transform', target: [made[0].id], operation: TRANSLATION },
    });
    const index = engine.context.drawnIndex;
    const held = engine.context.store.listShownPoints().coordinates;
    expect(index.shownPoints().coordinates).not.toEqual(held);
    const revision = engine.sketches.revision;
    draw.features.update(made[0].id, { locked: true });
    // Neither the sketches nor the points the document shows changed: a locked feature is drawn
    // where the document holds it
    expect(engine.sketches.revision).toBe(revision);
    expect(engine.context.store.listShownPoints().coordinates).toEqual(held);
    expect(index.shownPoints().coordinates).toEqual(held);
  });

  it('makes the points again when the document changes a point no sketch names', () => {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const made = draw.features.createMany(pointsAbout(3)) as unknown as Array<{ id: string }>;
    draw.sketches.add({
      id: 'one',
      edit: { kind: 'transform', target: [made[0].id], operation: TRANSLATION },
    });
    const index = engine.context.drawnIndex;
    /** Where the points read as drawn put a point */
    const positionOf = (id: string): number[] => {
      const points = index.shownPoints();
      for (let k = 0; k < points.types.length; k++) {
        if (points.idOf(k) !== id) continue;
        const at = points.starts[k] * 2;
        return [points.coordinates[at], points.coordinates[at + 1]];
      }
      return [];
    };
    expect(positionOf(made[2].id)).not.toEqual([3, 3]);
    const revision = engine.sketches.revision;
    draw.features.update(made[2].id, { geometry: { type: 'Point', coordinates: [3, 3] } });
    // The sketches did not change: the points the document shows did
    expect(engine.sketches.revision).toBe(revision);
    expect(positionOf(made[2].id)).toEqual([3, 3]);
  });
});

describe('the features with companions of a hit', () => {
  /**
   * The features made by a hit away from every feature (`ctx.hitTest` of a mode), with `size`
   * points that all have companions, and a sketch that moves one of them when `sketched`
   */
  function companionHit(size: number, sketched: boolean): number {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    draw.extensions.companionProviders.add({
      name: 'every',
      has: () => true,
      draw() {},
      hitTest: () => null,
    });
    const made = draw.features.createMany(pointsAbout(size)) as unknown as Array<{ id: string }>;
    if (sketched) {
      draw.sketches.add({
        id: 'one',
        edit: {
          kind: 'transform',
          target: [made[0].id],
          operation: TRANSLATION,
        },
      });
    }
    let ctx: ModeContext | null = null;
    draw.extensions.modes.add('probe', (given) => {
      ctx = given;
      return {};
    });
    draw.setMode('probe');
    const probe = ctx as unknown as ModeContext;
    const away = screenOf([3, 3]);
    // The first hit follows the features with companions; the next reads them as they are kept
    probe.hitTest([away.x, away.y]);
    const document = engine.context.store;
    const getFeature = document.getFeature.bind(document);
    let features = 0;
    vi.spyOn(document, 'getFeature').mockImplementation((id) => {
      features++;
      return getFeature(id);
    });
    try {
      probe.hitTest([away.x, away.y]);
    } finally {
      vi.restoreAllMocks();
    }
    return features;
  }

  it('makes no feature with no sketch, however many features have companions', () => {
    expect(companionHit(1_000, false)).toBe(0);
  });

  it('makes no feature of those a sketch leaves where the document holds them', () => {
    expect(companionHit(1_000, true)).toBe(0);
  });

  /**
   * What a hit away from every feature asks the sketches (`ctx.hitTest` of a mode), with 1,000
   * points that all have companions: the rows whose sketches are asked (`atRow`) and the features
   * whose edit as drawn is asked (`drawnEditOf`). A sketch moves the first point alone; when
   * `written`, a sketch moves them all too, and its write wrote every point (so it names them all
   * and is applied to none)
   */
  function companionAsks(written: boolean) {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine, store } = instance;
    const document = engine.context.store;
    draw.extensions.companionProviders.add({
      name: 'every',
      has: () => true,
      draw() {},
      hitTest: () => null,
    });
    const made = draw.features.createMany(pointsAbout(1_000)) as unknown as Array<{
      id: string;
      layerId: string;
    }>;
    const { sketches } = engine;
    if (written) {
      draw.sketches.add({
        id: 'all',
        edit: {
          kind: 'transform',
          target: { layerIds: [made[0].layerId] },
          operation: TRANSLATION,
        },
      });
      sketches.markBeingWritten('all');
      store.transact(
        () => {
          for (const { id } of made) {
            const geometry = document.getFeature(id)?.geometry;
            if (geometry) document.updateFeature(id, { geometry });
          }
        },
        'remote',
        { operationId: store.createOperationId() },
      );
    }
    draw.sketches.add({
      id: 'one',
      edit: { kind: 'transform', target: [made[0].id], operation: TRANSLATION },
    });
    let ctx: ModeContext | null = null;
    draw.extensions.modes.add('probe', (given) => {
      ctx = given;
      return {};
    });
    draw.setMode('probe');
    const probe = ctx as unknown as ModeContext;
    const away = screenOf([3, 3]);
    probe.hitTest([away.x, away.y]);
    const atRow = sketches.atRow.bind(sketches);
    const drawnEditOf = sketches.drawnEditOf.bind(sketches);
    const rows: number[] = [];
    const edits: string[] = [];
    vi.spyOn(sketches, 'atRow').mockImplementation((ref) => {
      rows.push(ref);
      return atRow(ref);
    });
    vi.spyOn(sketches, 'drawnEditOf').mockImplementation((id, ref) => {
      edits.push(id);
      return drawnEditOf(id, ref);
    });
    try {
      probe.hitTest([away.x, away.y]);
    } finally {
      vi.restoreAllMocks();
    }
    const refOf = (id: string): number | undefined => document.getTables().getRowRef(id);
    return { rows, edits, first: made[0].id, last: made[made.length - 1].id, refOf, sketches };
  }

  it('asks the sketches nothing of the features with companions no sketch names', () => {
    const { rows, edits, first, refOf } = companionAsks(false);
    const named = refOf(first);
    // The one the sketch names is asked of; none of the other 999 features with companions
    expect(named).toBeDefined();
    expect(rows).toContain(named);
    expect(rows.filter((ref) => ref !== named)).toEqual([]);
    expect(edits.filter((id) => id !== first)).toEqual([]);
  });

  it('asks no edit as drawn of the features with companions a sketch names but does not move', () => {
    const { rows, edits, first, last, refOf, sketches } = companionAsks(true);
    const ref = refOf(last) as number;
    // The sketch that moves them all names the last point, and its write wrote it
    expect(sketches.namesRow(ref)).toBe(true);
    expect(sketches.atRow(ref).transform).toBeNull();
    expect(rows).toContain(ref);
    // The edit as drawn is asked of the first point alone, which the other sketch moves
    expect(edits.filter((id) => id !== first)).toEqual([]);
  });
});

describe('the sizes of the features a sketch moves', () => {
  /** The targets of the sketches: the features of a layer, and an array of their IDs */
  const TARGETS = ['layer', 'IDs'] as const;

  /**
   * `count` features about (0, 0): points, circles and lines of 1 to 100 km in turn, all moved by a
   * sketch of `target`
   */
  function sizedScene(count: number, target: (typeof TARGETS)[number]) {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw, engine } = instance;
    const inputs = pointsAbout(count).map(
      (
        {
          geometry: {
            coordinates: [x, y],
          },
        },
        k,
      ) => {
        if (k % 3 === 0)
          return {
            type: 'Point' as const,
            geometry: { type: 'Point' as const, coordinates: [x, y] },
          };
        if (k % 3 === 1) {
          return {
            type: 'Circle' as const,
            geometry: { type: 'Point' as const, coordinates: [x, y] },
            properties: { 'maplibre-gl-draw:radiusMeters': 500 },
          };
        }
        const length = 0.01 * 10 ** ((k % 7) % 3);
        return {
          type: 'LineString' as const,
          geometry: {
            type: 'LineString' as const,
            coordinates: [
              [x, y],
              [x + length, y + length],
            ],
          },
        };
      },
    );
    const made = draw.features.createMany(inputs) as unknown as Array<{
      id: string;
      layerId: string;
    }>;
    const given = target === 'layer' ? { layerIds: [made[0].layerId] } : made.map(({ id }) => id);
    const put = (operation: TransformOperation) =>
      draw.sketches.add({ id: 'move', edit: { kind: 'transform', target: given, operation } });
    put(TRANSLATION);
    // The spatial index of the document reads the boxes of the circles once, at its first query
    engine.context.spatialIndex.findInBounds({ minX: 30, minY: 30, maxX: 31, maxY: 31 });
    const index = engine.context.drawnIndex;
    /** A query away from every feature, as drawn and as held */
    const away = () => index.findInBounds({ minX: 30, minY: 30, maxX: 31, maxY: 31 });
    /** The IDs read while `fn` runs */
    const idReads = (fn: () => void): number => {
      const before = instance.storeWork.calls.get('getRowId') ?? 0;
      fn();
      return (instance.storeWork.calls.get('getRowId') ?? 0) - before;
    };
    /** Draws frames until the drawing has no work left (the rows deleted are let go of then) */
    const settle = (): void => {
      for (let frame = 0; frame < 200; frame++) {
        instance.map.render();
        if (!draw.hasPendingWork()) return;
      }
      throw new Error('the drawing still has work after 200 frames');
    };
    return { draw, engine, index, put, away, idReads, made, settle };
  }

  /**
   * What follows a change that only deletes rows of the target, once they are let go of, before
   * two queries away:
   * - the tile size set: the sizes are counted again, with no change told
   * - a write inside a transaction: the sizes are counted again for the write, its change not told
   * - a transaction with no write: the sizes kept hold (not counted again)
   * - the tile size set in a transaction with no write: the sizes are counted again, with no write
   *   and no change told
   */
  const AFTER_DELETED = [
    'the tile size set',
    'a write inside a transaction',
    'a transaction with no write',
    'the tile size set in a transaction with no write',
  ] as const;

  for (const target of TARGETS) {
    it(`counts the sizes without an ID read, circles among the features: ${target}`, () => {
      const scene = sizedScene(10_000, target);
      expect(scene.index.work.sizesCounted).toBe(0);
      const reads = scene.idReads(() => scene.away());
      // Counted once, at the first query, for the 10,000 features and their circles
      expect(scene.index.work.sizesCounted).toBe(1);
      expect(reads, 'the IDs read counting the sizes').toBe(0);
    });

    it(`does not count the sizes again when the move alone changes: ${target}`, () => {
      const scene = sizedScene(1_000, target);
      scene.away();
      expect(scene.index.work.sizesCounted).toBe(1);
      for (const operation of [SCALING, { ...TRANSLATION, to: [1, 1] as [number, number] }]) {
        scene.put(operation);
        scene.away();
        scene.away();
      }
      expect(scene.index.work.sizesCounted).toBe(1);
      // Another target counts them again, once
      scene.draw.sketches.add({
        id: 'move',
        edit: { kind: 'transform', target: [scene.made[0].id], operation: TRANSLATION },
      });
      scene.away();
      scene.away();
      expect(scene.index.work.sizesCounted).toBe(2);
    });

    it(`counts the sizes again once after a write, at the next query, without an ID read: ${target}`, () => {
      const scene = sizedScene(1_000, target);
      scene.away();
      // A line of the target written much longer while the sketch is shown
      const line = scene.made[2].id;
      scene.draw.features.update(line, {
        geometry: {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [3, 3],
          ],
        },
      });
      expect(scene.index.work.sizesCounted, 'not counted by the change itself').toBe(1);
      const reads = scene.idReads(() => {
        scene.away();
        scene.away();
      });
      expect(reads, 'the IDs read by the queries').toBe(0);
      expect(scene.index.work.sizesCounted, 'once for the change, not per query').toBe(2);
    });

    it(`does not count the sizes again for a change that only deletes rows: ${target}`, () => {
      const scene = sizedScene(1_000, target);
      scene.away();
      scene.draw.features.delete(scene.made[0].id);
      scene.draw.features.delete(scene.made[2].id);
      scene.away();
      expect(scene.index.work.sizesCounted).toBe(1);
    });

    it(`walks no row of the target deleted at each query after the sizes are counted again: ${target}`, () => {
      const scene = sizedScene(1_000, target);
      const sketches = scene.engine.context.sketches;
      scene.away();
      const asked = vi.spyOn(sketches, 'atRow');
      scene.away();
      const before = asked.mock.calls.length;
      expect(before, 'the rows asked by a query away').toBe(0);
      // Most of the target deleted at once, then one write: the sizes are counted again
      scene.draw.transact(() => {
        for (const { id } of scene.made.slice(0, 900)) scene.draw.features.delete(id);
      });
      scene.draw.features.update(scene.made[999].id, { properties: { note: 1 } });
      scene.away();
      expect(scene.index.work.sizesCounted).toBe(2);
      asked.mockClear();
      scene.away();
      scene.away();
      expect(asked.mock.calls.length, 'the rows asked by two queries away').toBe(before);
    });

    for (const after of AFTER_DELETED) {
      it(`walks no row of the target deleted, ${after}: ${target}`, () => {
        const scene = sizedScene(1_000, target);
        const sketches = scene.engine.context.sketches;
        scene.away();
        const asked = vi.spyOn(sketches, 'atRow');
        scene.away();
        const before = asked.mock.calls.length;
        expect(before, 'the rows asked by a query away').toBe(0);
        // The rows deleted, by their references: no query asks one of them. A row written may be
        // asked, for the set of motion the sketch of 1,000 features holds
        const tables = scene.engine.context.store.getTables();
        const deleted = new Set(scene.made.slice(0, 900).map(({ id }) => tables.getRowRef(id)));
        scene.draw.transact(() => {
          for (const { id } of scene.made.slice(0, 900)) scene.draw.features.delete(id);
        });
        scene.settle();
        scene.away();
        const counted = scene.index.work.sizesCounted;
        const twoAway = (): void => {
          asked.mockClear();
          scene.away();
          scene.away();
        };
        if (after === 'the tile size set') {
          scene.engine.context.spatialIndex.setTileSize(256);
          twoAway();
        } else {
          scene.draw.transact(() => {
            if (after === 'a write inside a transaction')
              scene.draw.features.update(scene.made[999].id, { properties: { note: 1 } });
            if (after === 'the tile size set in a transaction with no write')
              scene.engine.context.spatialIndex.setTileSize(256);
            twoAway();
          });
        }
        const deletedAsked = asked.mock.calls.filter(([ref]) => deleted.has(ref)).length;
        expect(deletedAsked, 'the rows deleted asked by two queries away').toBe(0);
        expect(scene.index.work.sizesCounted, 'counted again').toBe(
          counted + (after === 'a transaction with no write' ? 0 : 1),
        );
      });
    }

    it(`counts the sizes again when the spatial index sizes the images again: ${target}`, () => {
      const scene = sizedScene(1_000, target);
      scene.away();
      // Another tile size: the images take another size, by which their sizes are counted
      scene.engine.context.spatialIndex.setTileSize(256);
      scene.away();
      scene.away();
      expect(scene.index.work.sizesCounted).toBe(2);
    });
  }

  it('does not count the sizes again when the sketch leaves other features out', () => {
    const scene = sizedScene(1_000, 'layer');
    const layerIds = [scene.made[0].layerId];
    const put = (exceptIds?: readonly string[]) =>
      scene.draw.sketches.add({
        id: 'move',
        edit: { kind: 'transform', target: { layerIds, exceptIds }, operation: TRANSLATION },
      });
    put([scene.made[2].id]);
    scene.away();
    const counted = scene.index.work.sizesCounted;
    // The features left out are counted among the target: leaving others out changes nothing
    put([scene.made[5].id, scene.made[8].id]);
    scene.away();
    put();
    scene.away();
    expect(scene.index.work.sizesCounted).toBe(counted);
  });
});
