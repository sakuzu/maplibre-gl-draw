// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The vertex arrays of the passes of the extents and of the frames drawn from them, kept once the
 * sketch went: no attribute of one names a buffer deleted (a buffer a vertex array names is freed
 * only with the vertex array), on the GL that counts its calls seen through a wrapper that keeps
 * the buffer each attribute of each vertex array names
 */

import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { createDrawOnEngine } from '../../api/impl/create-draw.js';
import { createEngine } from '../../api/impl/engine.js';
import { checkDrawOptions, toEngineOptions } from '../../api/impl/options.js';
import type { Draw } from '../../index.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { createStore } from '../../store/index.js';
import { createCountingGL, createDrawingMapStub, gridPoints } from '../../test-utils.js';

/** The ID of the sketch of the select mode that moves the features (it holds set 1) */
const MOVE = `${DRAW_PROPERTY_PREFIX}move`;

/** The counting GL through a wrapper that keeps what the attributes of the vertex arrays name */
function attributesGL(base: WebGL2RenderingContext) {
  /** The buffer each attribute names, by the vertex array (null: the one of the context) */
  const arrays = new Map<unknown, Map<number, unknown>>([[null, new Map()]]);
  const deleted = new Set<unknown>();
  /** The buffers an attribute was pointed at */
  const named = new Set<unknown>();
  let array: unknown = null;
  let buffer: unknown = null;
  const target = base as unknown as Record<string, unknown>;
  const call = (name: string) => target[name] as (...args: unknown[]) => unknown;
  const point =
    (name: string) =>
    (...args: unknown[]) => {
      arrays.get(array)?.set(args[0] as number, buffer);
      if (buffer) named.add(buffer);
      return call(name)(...args);
    };
  const tracked: Record<string, (...args: unknown[]) => unknown> = {
    createVertexArray: () => {
      const made = call('createVertexArray')();
      arrays.set(made, new Map());
      return made;
    },
    bindVertexArray: (next) => {
      array = next ?? null;
      return call('bindVertexArray')(next);
    },
    deleteVertexArray: (gone) => {
      arrays.delete(gone);
      if (array === gone) array = null;
      return call('deleteVertexArray')(gone);
    },
    bindBuffer: (at, next) => {
      if (at === target.ARRAY_BUFFER) buffer = next ?? null;
      return call('bindBuffer')(at, next);
    },
    deleteBuffer: (gone) => {
      deleted.add(gone);
      if (buffer === gone) buffer = null;
      // The vertex array bound lets go of it at once, the others do not
      const bound = arrays.get(array);
      for (const [location, held] of bound ?? []) if (held === gone) bound?.set(location, null);
      return call('deleteBuffer')(gone);
    },
    vertexAttribPointer: point('vertexAttribPointer'),
    vertexAttribIPointer: point('vertexAttribIPointer'),
  };
  return {
    gl: new Proxy(target, {
      get: (_target, prop) => (typeof prop === 'string' && tracked[prop]) || target[prop as string],
    }) as unknown as WebGL2RenderingContext,
    /** The attributes of the vertex arrays held that name a buffer deleted */
    keeping(): number {
      let count = 0;
      for (const attributes of arrays.values()) {
        for (const held of attributes.values()) if (held && deleted.has(held)) count++;
      }
      return count;
    },
    /** The buffers deleted an attribute was pointed at */
    released: (): number => [...named].filter((each) => deleted.has(each)).length,
  };
}

const instances: Draw[] = [];

afterEach(() => {
  for (const draw of instances.splice(0)) draw.destroy();
});

/** An instance on a map stub that draws on the GL that keeps what the attributes name */
function instanceOf() {
  const counting = createCountingGL();
  const attributes = attributesGL(counting.gl);
  const map = createDrawingMapStub(attributes.gl);
  const options = { store: createStore() };
  checkDrawOptions(options);
  const engine = createEngine(
    map.map as MapLibreMap,
    toEngineOptions(options, () => false),
    { deferDefaultMode: true },
  );
  const draw = createDrawOnEngine(engine, options);
  engine.enterDefaultMode();
  instances.push(draw);
  const settle = (): void => {
    for (let frame = 0; frame < 60; frame++) {
      map.render();
      if (!draw.hasPendingWork()) return;
    }
    throw new Error('the drawing still has work after 60 frames');
  };
  return { engine, draw, settle, ...attributes };
}

/** The operations of the drags: the edge pass writes for the first alone */
const OPERATIONS: readonly TransformOperation[] = [
  { kind: 'translate', from: [0, 0], to: [0.1, 0] },
  { kind: 'rotate', center: [0, 0], counterclockwiseDegrees: 20 },
];

describe('the vertex arrays kept once the sketch went', () => {
  for (const [label, selected] of [
    ['a few', 300],
    ['many', 1_500],
  ] as const) {
    it(`name no buffer deleted: ${label} selected, and a set framed in a color`, async () => {
      const { engine, draw, settle, keeping, released } = instanceOf();
      const ids = (draw.features.createMany(gridPoints(2_000)) ?? []).map((f) => f.id);
      settle();
      draw.highlights.set({ id: 'a', target: ids.slice(0, 40), color: '#ff0000' });
      draw.selection.set('feature', ids.slice(0, selected));
      settle();
      const before = released();
      for (const operation of OPERATIONS) {
        engine.sketches.put({ id: MOVE, edit: { kind: 'transform', target: ids, operation } });
        settle();
        const runs = engine.customLayer.getRowExtents()?.passRuns;
        expect(runs?.edge).toBeGreaterThan(0);
        expect(runs?.gather).toBeGreaterThan(0);
        engine.sketches.remove(MOVE);
        settle();
        expect(keeping()).toBe(0);
      }
      // The instances gathered were held in a buffer, and it was given back
      expect(released()).toBeGreaterThan(before);
      // Every row deleted: the buffers of the chunks the edge pass read go too
      await draw.features.deleteMany(ids);
      settle();
      expect(keeping()).toBe(0);
    });
  }
});
