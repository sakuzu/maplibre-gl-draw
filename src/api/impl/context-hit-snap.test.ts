// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The hit test and the snap of the context of every extension (`ExtensionContext.hitTest` and
 * `snap`), on a real instance
 *
 * - The context of a mode, the context of a plugin, and the context of that plugin read from the
 *   `onDrag` of a handle it added, while the handle is dragged, give one answer for one point
 * - The context of a plugin removed, and that of a mode left and removed, hit nothing and snap to
 *   nothing (the point as it is), and do not throw
 * - A hit leaves out the features `exceptIds` names and their companions, and hits what lies
 *   under them; with `datasets: false` it hits no row of a dataset but the feature under it
 * - A snap asked through a context changes neither the mark of the snap nor `snap.changed`
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createCountedInstance, createSyntheticDrag } from '../../test-utils.js';
import type { ModeContext, PluginContext } from '../extension/context.js';
import type { Hit } from '../extension/provider.js';
import type { SnapResult } from '../state.js';

type Instance = ReturnType<typeof createCountedInstance>;
type Position = [number, number];

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** The screen point of a position on the map stub (one degree is one hundred pixels) */
function pointOf([lng, lat]: Position): [number, number] {
  return [lng * 100 + 400, 300 - lat * 100];
}

/** A square ring about a center */
function square([x, y]: Position, half: number): Position[] {
  return [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
    [x - half, y - half],
  ];
}

/** Where the handle that belongs to no feature sits, away from every feature */
const GRIP: Position = [3, 2];

/**
 * An instance with a mode and a plugin that keep their contexts; the plugin adds a handle that
 * belongs to no feature, and `duringDrag` asks its context from the `onDrag` of that handle
 */
function instanceWithContexts() {
  const instance = createCountedInstance({
    snapping: { kinds: { guide: false, intersection: false } },
  });
  instances.push(instance);
  const { draw, engine } = instance;
  let mode: ModeContext | null = null;
  let plugin: PluginContext | null = null;
  let onDrag: ((ctx: PluginContext) => void) | null = null;
  draw.extensions.modes.add('probe', (ctx) => {
    mode = ctx;
    return {};
  });
  draw.extensions.plugins.add({
    name: 'asker',
    onAdd(ctx) {
      plugin = ctx;
      ctx.extensions.handleProviders.add({
        name: 'grip',
        listHandles: () => [],
        listGlobalHandles: () => [{ id: 'g', position: GRIP, kind: 'grip' }],
        onDrag: () => {
          if (onDrag) onDrag(ctx);
          return null;
        },
      });
    },
  });
  return {
    instance,
    /** The context of the mode (the mode is entered) */
    mode(): ModeContext {
      if (draw.getMode() !== 'probe') draw.setMode('probe');
      if (!mode) throw new Error('the mode was not entered');
      return mode;
    },
    /** The context of the plugin */
    plugin(): PluginContext {
      if (!plugin) throw new Error('the plugin was not added');
      return plugin;
    },
    /** What the context of the plugin answers in the `onDrag` of its handle, while it is dragged */
    duringDrag<T>(ask: (ctx: PluginContext) => T): T {
      if (draw.getMode() !== 'select') draw.setMode('select');
      let answer: { value: T } | null = null;
      onDrag = (ctx) => {
        answer ??= { value: ask(ctx) };
      };
      const synthetic = createSyntheticDrag(engine);
      synthetic.start(GRIP);
      synthetic.move([GRIP[0] + 0.1, GRIP[1] + 0.1]);
      synthetic.end([GRIP[0] + 0.1, GRIP[1] + 0.1]);
      onDrag = null;
      if (!answer) throw new Error('the handle was not dragged');
      return (answer as { value: T }).value;
    },
  };
}

describe('the contexts of a mode, a plugin and a plugin removed', () => {
  /** A feature moved by a sketch, from where the document holds it to where it is drawn */
  const HELD: Position = [0, -0.5];
  const DRAWN: Position = [0.6, -0.5];
  /** The positions asked: on features, on a companion, on a row, near vertices, on nothing */
  const PROBES: readonly Position[] = [
    [-0.5, 0],
    [-0.598, 0.098],
    [0.3, 0.3],
    [0.3, 0.8],
    HELD,
    DRAWN,
    [0.598, -0.402],
    [-0.4, 0.6],
    [1.5, 1.5],
  ];

  function scene() {
    const contexts = instanceWithContexts();
    const { draw } = contexts.instance;
    draw.features.createMany([
      {
        id: 'a',
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [square([-0.5, 0], 0.1)] },
      },
      {
        id: 'b',
        type: 'Point',
        geometry: { type: 'Point', coordinates: [0.3, 0.3] },
        properties: { companion: true },
      },
      { id: 'm', type: 'Polygon', geometry: { type: 'Polygon', coordinates: [square(HELD, 0.1)] } },
    ]);
    // The companion of b, half a degree above it
    draw.extensions.companionProviders.add({
      name: 'tag',
      has: (feature) => feature.getProperty('companion') === true,
      draw() {},
      hitTest: (feature, ctx) => {
        if (feature.geometry.type !== 'Point') return null;
        const [x, y] = ctx.lngLat as Position;
        const [px, py] = feature.geometry.coordinates;
        return Math.hypot(px - x, py + 0.5 - y) < 0.05
          ? { kind: 'companion', id: 'tag', featureId: feature.id, distancePx: 0 }
          : null;
      },
    });
    draw.datasets.add({
      id: 'rows',
      order: 'aboveLayers',
      interactive: true,
      rows: [
        {
          type: 'Feature',
          id: 'r',
          geometry: { type: 'Polygon', coordinates: [square([-0.4, 0.6], 0.1)] },
          properties: {},
        },
      ],
    });
    draw.sketches.add({
      id: 'moved',
      edit: {
        kind: 'transform',
        target: ['m'],
        operation: { kind: 'translate', from: HELD, to: DRAWN },
      },
    });
    return contexts;
  }

  /** What a context answers at every probe */
  function answersOf(ctx: Pick<PluginContext, 'hitTest' | 'snap'>) {
    return PROBES.map((at) => ({
      hit: ctx.hitTest(pointOf(at)),
      snap: ctx.snap(pointOf(at)),
    }));
  }

  it('gives one answer for one point from the mode, the plugin and the onDrag of its handle', () => {
    const contexts = scene();
    const ofMode = answersOf(contexts.mode());
    const ofPlugin = answersOf(contexts.plugin());
    const ofHandle = contexts.duringDrag((ctx) => answersOf(ctx));
    expect(ofPlugin).toEqual(ofMode);
    expect(ofHandle).toEqual(ofMode);
    // The answers say something: the features where they are drawn, the companion, the row, the
    // vertices near, and nothing on nothing
    const hits = ofMode.map(({ hit }) => (hit ? `${hit.kind}:${hit.featureId ?? hit.id}` : null));
    expect(hits).toEqual([
      'feature:a',
      'feature:a',
      'feature:b',
      'companion:b',
      null,
      'feature:m',
      'feature:m',
      'dataset:r',
      null,
    ]);
    const snapped = ofMode.map(({ snap }) => snap.target?.featureId ?? null);
    expect(snapped[1]).toBe('a');
    expect(snapped[6]).toBe('m');
    expect(snapped[8]).toBeNull();
  });

  it('hits nothing and snaps to nothing once the plugin is removed, and does not throw', () => {
    const contexts = scene();
    const plugin = contexts.plugin();
    expect(plugin.hitTest(pointOf([-0.5, 0]))).not.toBeNull();
    contexts.instance.draw.extensions.plugins.remove('asker');
    for (const at of PROBES) {
      let hit: Hit | null | undefined;
      let snap: SnapResult | undefined;
      expect(() => {
        hit = plugin.hitTest(pointOf(at), { tolerancePx: 4 });
        snap = plugin.snap(pointOf(at));
      }).not.toThrow();
      expect(hit).toBeNull();
      // The point as it is, and nothing snapped to
      expect(Object.keys(snap ?? {})).toEqual(['lngLat']);
      expect(snap?.lngLat[0]).toBeCloseTo(at[0], 9);
      expect(snap?.lngLat[1]).toBeCloseTo(at[1], 9);
    }
    // The context of the mode still answers
    expect(contexts.mode().hitTest(pointOf([-0.5, 0]))?.featureId).toBe('a');
  });

  it('hits nothing and snaps to nothing once the mode is left and removed, and does not throw', () => {
    const contexts = scene();
    const { draw } = contexts.instance;
    const mode = contexts.mode();
    expect(mode.hitTest(pointOf([-0.5, 0]))?.featureId).toBe('a');
    expect(mode.snap(pointOf([-0.598, 0.098])).target?.featureId).toBe('a');
    /** The context of the mode kept, asked at every probe */
    const expectNothing = () => {
      for (const at of PROBES) {
        let hit: Hit | null | undefined;
        let snap: SnapResult | undefined;
        expect(() => {
          hit = mode.hitTest(pointOf(at), { tolerancePx: 4 });
          snap = mode.snap(pointOf(at));
        }).not.toThrow();
        expect(hit).toBeNull();
        // The point as it is, and nothing snapped to
        expect(Object.keys(snap ?? {})).toEqual(['lngLat']);
        expect(snap?.lngLat[0]).toBeCloseTo(at[0], 9);
        expect(snap?.lngLat[1]).toBeCloseTo(at[1], 9);
      }
    };
    draw.setMode('select');
    expectNothing();
    draw.extensions.modes.remove('probe');
    expectNothing();
    // The context of the plugin still answers
    expect(contexts.plugin().hitTest(pointOf([-0.5, 0]))?.featureId).toBe('a');
  });
});

describe('a hit of a context leaves out the features named and their companions', () => {
  /**
   * A feature over another, the one under larger; the companion of the one over sits inside the
   * one under, outside the one over
   */
  function scene(withCompanion: boolean, withDataset: boolean) {
    const contexts = instanceWithContexts();
    const { draw } = contexts.instance;
    draw.features.createMany([
      {
        id: 'under',
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [square([0, 0], 0.3)] },
      },
      {
        id: 'over',
        type: 'Polygon',
        geometry: { type: 'Polygon', coordinates: [square([0, 0], 0.1)] },
        properties: { companion: true },
      },
    ]);
    if (withCompanion) {
      draw.extensions.companionProviders.add({
        name: 'tag',
        has: (feature) => feature.getProperty('companion') === true,
        draw() {},
        hitTest: (feature, ctx) => {
          // Two tenths of a degree above the middle of the feature as it is given
          const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0];
          const cx = (ring[0][0] + ring[2][0]) / 2;
          const cy = (ring[0][1] + ring[2][1]) / 2;
          const [x, y] = ctx.lngLat as Position;
          return Math.hypot(x - cx, y - cy - 0.2) < 0.05
            ? { kind: 'companion', id: 'tag', featureId: feature.id, distancePx: 0 }
            : null;
        },
      });
    }
    // A dataset far away: the hits walk the datasets and the layers together
    if (withDataset) {
      draw.datasets.add({
        id: 'far',
        rows: [
          {
            type: 'Feature',
            id: 'r',
            geometry: { type: 'Point', coordinates: [-2, -2] },
            properties: {},
          },
        ],
      });
    }
    return contexts;
  }

  /** What a hit names: the feature, or the feature of a companion */
  const nameOf = (hit: Hit | null): string | null =>
    hit ? `${hit.kind}:${hit.featureId ?? hit.id}` : null;

  for (const withCompanion of [false, true]) {
    for (const withDataset of [false, true]) {
      const title = `${withCompanion ? 'with' : 'without'} a companion, ${withDataset ? 'with' : 'without'} a dataset`;
      it(`hits what lies under the feature left out: ${title}`, () => {
        const contexts = scene(withCompanion, withDataset);
        for (const ctx of [contexts.mode(), contexts.plugin()]) {
          const at = pointOf([0, 0]);
          expect(nameOf(ctx.hitTest(at))).toBe('feature:over');
          expect(nameOf(ctx.hitTest(at, { exceptIds: new Set(['over']) }))).toBe('feature:under');
          expect(ctx.hitTest(at, { exceptIds: new Set(['over', 'under']) })).toBeNull();
          // An empty set leaves out nothing
          expect(nameOf(ctx.hitTest(at, { exceptIds: new Set() }))).toBe('feature:over');
          const onCompanion = pointOf([0, 0.2]);
          expect(nameOf(ctx.hitTest(onCompanion))).toBe(
            withCompanion ? 'companion:over' : 'feature:under',
          );
          expect(nameOf(ctx.hitTest(onCompanion, { exceptIds: new Set(['over']) }))).toBe(
            'feature:under',
          );
        }
      });
    }
  }

  it('leaves out a feature where a sketch draws it, and its companion there', () => {
    const contexts = scene(true, false);
    const { draw } = contexts.instance;
    draw.sketches.add({
      id: 'moved',
      edit: {
        kind: 'transform',
        target: ['over', 'under'],
        operation: { kind: 'translate', from: [0, 0], to: [1, 0] },
      },
    });
    const ctx = contexts.plugin();
    expect(nameOf(ctx.hitTest(pointOf([1, 0])))).toBe('feature:over');
    expect(nameOf(ctx.hitTest(pointOf([1, 0]), { exceptIds: new Set(['over']) }))).toBe(
      'feature:under',
    );
    expect(nameOf(ctx.hitTest(pointOf([1, 0.2])))).toBe('companion:over');
    expect(nameOf(ctx.hitTest(pointOf([1, 0.2]), { exceptIds: new Set(['over']) }))).toBe(
      'feature:under',
    );
  });
});

describe('a hit of a context with datasets: false', () => {
  /** A feature under the row of a dataset stacked above the layers */
  function scene(interactive: boolean) {
    const contexts = instanceWithContexts();
    const { draw } = contexts.instance;
    draw.features.create({
      id: 'f',
      type: 'Polygon',
      geometry: { type: 'Polygon', coordinates: [square([0, 0], 0.2)] },
    });
    draw.datasets.add({
      id: 'above',
      order: 'aboveLayers',
      interactive,
      rows: [
        {
          type: 'Feature',
          id: 'r',
          geometry: { type: 'Polygon', coordinates: [square([0, 0], 0.1)] },
          properties: {},
        },
      ],
    });
    return contexts;
  }

  for (const interactive of [true, false]) {
    it(`hits the feature under the row: ${interactive ? 'interactive' : 'not interactive'}`, () => {
      const contexts = scene(interactive);
      for (const ctx of [contexts.mode(), contexts.plugin()]) {
        const at = pointOf([0, 0]);
        // A row that cannot be clicked still hides what is under it
        const top = ctx.hitTest(at);
        if (interactive) expect(top).toMatchObject({ kind: 'dataset', datasetId: 'above' });
        else expect(top).toBeNull();
        expect(ctx.hitTest(at, { datasets: true })).toEqual(top);
        expect(ctx.hitTest(at, { datasets: false })).toMatchObject({
          kind: 'feature',
          featureId: 'f',
        });
        // Away from the row, the feature either way
        expect(ctx.hitTest(pointOf([0.15, 0.15]))?.featureId).toBe('f');
      }
    });
  }
});

describe('a snap asked through a context', () => {
  /** Two points, and the snaps the instance has told */
  function scene() {
    const contexts = instanceWithContexts();
    const { draw } = contexts.instance;
    draw.features.createMany([
      { id: 'a', type: 'Point', geometry: { type: 'Point', coordinates: [0, 0] } },
      { id: 'b', type: 'Point', geometry: { type: 'Point', coordinates: [0.5, 0] } },
    ]);
    const told: Array<string | null> = [];
    draw.on('snap.changed', ({ result }) => {
      told.push(result?.target?.featureId ?? null);
    });
    return { ...contexts, told };
  }

  it('changes neither the mark of the snap nor snap.changed', () => {
    const { instance, told, mode, plugin, duringDrag } = scene();
    const { snapService } = instance.engine.context;
    const near = (at: Position) => pointOf([at[0] + 0.002, at[1] + 0.002]);
    const askers = [mode, plugin];
    // No snap kept: one asked is not kept
    for (const ctx of askers) {
      expect(ctx().snap(near([0.5, 0])).target?.featureId).toBe('b');
      expect(snapService.getResult()).toBeNull();
    }
    expect(told).toEqual([]);
    // The pointer snapped to a: one asked of b leaves a kept, and tells nothing
    mode();
    instance.input.move([0.002, 0.002]);
    const kept = snapService.getResult();
    expect(kept?.target?.featureId).toBe('a');
    const toldBefore = [...told];
    expect(toldBefore).toEqual(['a']);
    for (const ctx of askers) {
      expect(ctx().snap(near([0.5, 0])).target?.featureId).toBe('b');
      expect(snapService.getResult()).toBe(kept);
      // A point that snaps to nothing does not clear it either
      expect(ctx().snap(pointOf([1.5, 1.5])).target).toBeUndefined();
      expect(snapService.getResult()).toBe(kept);
    }
    expect(told).toEqual(toldBefore);
    // From the onDrag of a handle of the plugin, while it is dragged
    const fromHandle = duringDrag((ctx) => {
      const before = snapService.getResult();
      const toldNow = told.length;
      const answer = ctx.snap(near([0.5, 0])).target?.featureId;
      return { answer, same: snapService.getResult() === before, told: told.length - toldNow };
    });
    expect(fromHandle).toEqual({ answer: 'b', same: true, told: 0 });
  });
});
