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
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModeContext } from '../../index.js';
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

/** The scene: `size` points, all moved by a sketch of their layer, and a mode that hits */
function sceneOf(size: number) {
  const instance = createCountedInstance();
  instances.push(instance);
  const { draw, engine } = instance;
  const made = draw.features.createMany(pointsAbout(size)) as Array<{ layerId: string }>;
  draw.sketches.add({
    id: 'move',
    edit: {
      kind: 'transform',
      target: { layerIds: [made[0].layerId] },
      operation: { kind: 'translate', from: [0, 0], to: [SPACING / 4, SPACING / 4] },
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
    for (const name of ['listFeatures', 'listFeaturesInOrder', 'iterateFeatures'] as const) {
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
