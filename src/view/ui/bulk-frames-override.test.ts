// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The frames of a selection of many points whose type is overridden by a definition that takes
 * some of them (`appliesTo`)
 *
 * Every point selected is framed once: one the definition takes, drawn at once, from its feature,
 * and one it leaves to the built-in type, drawn in a chunk, from its row.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureTypeDefinition } from '../../api/extension/feature-type.js';
import { createHighlights } from '../../api/impl/highlights.js';
import { createCountedInstance, gridPoints } from '../../test-utils.js';
import type { DrawnRowGroup } from '../layer/table-group-cache.js';
import { type BulkFrameRows, BulkFramesRenderer, buildFrameInstances } from './bulk-frames.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
  vi.restoreAllMocks();
});

function settle({ map, draw }: Instance): void {
  for (let frame = 0; frame < 60; frame++) {
    map.render();
    if (!draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 60 frames');
}

/** Points of which one in four has the attribute `kind: 'special'`, and their IDs */
function pointsIn({ draw }: Instance, size: number) {
  const inputs = gridPoints(size).map((each, i) => ({
    ...each,
    style: { pointRadius: 7 },
    properties: i % 4 === 0 ? { kind: 'special' } : {},
  }));
  const made = draw.features.createMany(inputs as never) as unknown as Array<{ id: string }>;
  const ids = made.map((feature) => feature.id);
  return { ids, special: ids.filter((_, i) => i % 4 === 0) };
}

const renderer: FeatureTypeDefinition['renderer'] = { onAdd() {}, draw() {}, onRemove() {} };

function override(instance: Instance, members: Partial<FeatureTypeDefinition>): void {
  instance.draw.extensions.featureTypes.override({
    type: 'Point',
    geometry: 'Point',
    ...members,
  } as FeatureTypeDefinition);
}

/** What frames each feature selected: `row`, its half extent, or `feature` */
function framedBy(instance: Instance, ids: string[]) {
  settle(instance);
  const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawGroups');
  instance.draw.selection.set('feature', ids);
  instance.map.render();
  expect(draws).toHaveBeenCalled();
  const rows = draws.mock.calls[draws.mock.calls.length - 1][1] as BulkFrameRows;
  const table = instance.engine.customLayer.getTableRenderer();
  const groups: DrawnRowGroup[] = [];
  table?.forEachDrawnGroup((entry) => {
    groups.push(entry);
  });
  const framed = new Map<string, unknown>();
  for (const entry of groups) {
    const built = buildFrameInstances(entry, rows);
    for (let i = 0; i < built.count; i++) {
      const [row, halfWidth, halfHeight] = built.data.subarray(i * 8 + 4, i * 8 + 7);
      const id = rows.reader.idOf(rows.reader.refOf(entry.group, row)) as string;
      expect(framed.has(id)).toBe(false);
      framed.set(id, [halfWidth, halfHeight]);
    }
  }
  table?.forEachDrawnAtOnce((feature, _group, _row, selected) => {
    if (!selected) return;
    expect(framed.has(feature.id)).toBe(false);
    framed.set(feature.id, 'feature');
  });
  return framed;
}

const isSpecial: FeatureTypeDefinition['appliesTo'] = (feature) =>
  feature.getProperty('kind') === 'special';

describe('the frames of a selection of many points overridden by a definition', () => {
  it('frame every point once: those it takes from their features, the others from their rows', () => {
    const instance = instanceOf();
    const plain = instanceOf();
    override(instance, { appliesTo: isSpecial, renderer, getBounds: () => null });
    const { ids, special } = pointsIn(instance, 1_500);
    const framed = framedBy(instance, ids);
    const builtIn = framedBy(plain, pointsIn(plain, 1_500).ids);
    const extent = [...builtIn.values()][0];
    expect(framed.size).toBe(ids.length);
    const taken = new Set(special);
    for (const id of ids) expect(framed.get(id)).toEqual(taken.has(id) ? 'feature' : extent);
  });

  it('give a point it leaves the extent of the built-in marker, whatever it takes without attributes', () => {
    const instance = instanceOf();
    const plain = instanceOf();
    // A feature without attributes, which the extent of a marker is asked with, is one it takes
    override(instance, {
      appliesTo: (feature) => feature.getProperty('kind') !== 'left',
      renderer,
      hitTest: () => null,
      getBounds: () => ({ min: [-90, -90], max: [90, 90] }),
    });
    const leave = (target: Instance) =>
      (
        target.draw.features.createMany(
          gridPoints(1_500).map((each) => ({
            ...each,
            style: { pointRadius: 20 },
            properties: { kind: 'left' },
          })) as never,
        ) as unknown as Array<{ id: string }>
      ).map((feature) => feature.id);
    const framed = framedBy(instance, leave(instance));
    const builtIn = framedBy(plain, leave(plain));
    expect(framed.size).toBe(1_500);
    expect(new Set([...framed.values()].map(String))).toEqual(
      new Set([...builtIn.values()].map(String)),
    );
  });

  it('frame a point once its write makes the definition take it, or leave it, while selected', () => {
    const instance = instanceOf();
    override(instance, { appliesTo: isSpecial, renderer });
    const { ids, special } = pointsIn(instance, 1_500);
    framedBy(instance, ids);
    const [taken, left] = [special[1], ids[ids.indexOf(special[1]) + 1]];
    instance.draw.features.update(taken, { properties: { kind: 'plain' } });
    instance.draw.features.update(left, { properties: { kind: 'special' } });
    const framed = framedBy(instance, ids);
    expect(framed.size).toBe(ids.length);
    expect(framed.get(taken)).not.toBe('feature');
    expect(framed.get(left)).toBe('feature');
  });

  it('frame the points of a set framed in a color, those it leaves from their rows', () => {
    const instance = instanceOf();
    override(instance, { appliesTo: isSpecial, renderer });
    const { ids, special } = pointsIn(instance, 8);
    settle(instance);
    const draws = vi.spyOn(BulkFramesRenderer.prototype, 'drawSets');
    const highlights = createHighlights(instance.engine.highlights, {
      store: instance.engine.context.store,
    });
    highlights.set({ id: 'set', target: ids, color: '#ff0000' });
    instance.map.render();
    const rows = draws.mock.calls[draws.mock.calls.length - 1][1] as BulkFrameRows;
    const framed = new Set<string>();
    instance.engine.customLayer.getTableRenderer()?.forEachDrawnGroup((entry) => {
      const built = buildFrameInstances(entry, rows);
      for (let i = 0; i < built.count; i++) {
        framed.add(
          rows.reader.idOf(rows.reader.refOf(entry.group, built.data[i * 8 + 4])) as string,
        );
      }
    });
    expect([...framed].sort()).toEqual(ids.filter((id) => !special.includes(id)).sort());
  });

  it('frame the areas it leaves from their rows, where it gives the box of those it takes', () => {
    const instance = instanceOf();
    instance.draw.extensions.featureTypes.override({
      type: 'Polygon',
      geometry: 'Polygon',
      appliesTo: isSpecial,
      renderer,
      getBounds: () => null,
    } as FeatureTypeDefinition);
    const made = instance.draw.features.createMany(
      Array.from({ length: 1_500 }, (_, i) => {
        const [x, y] = [(i % 50) / 100, Math.floor(i / 50) / 100];
        const ring = [
          [x, y],
          [x + 0.005, y],
          [x + 0.005, y + 0.005],
          [x, y],
        ];
        return {
          type: 'Polygon',
          geometry: { type: 'Polygon', coordinates: [ring] },
          properties: i % 4 === 0 ? { kind: 'special' } : {},
        };
      }) as never,
    ) as unknown as Array<{ id: string }>;
    const framed = framedBy(
      instance,
      made.map((feature) => feature.id),
    );
    expect(framed.size).toBe(1_500);
    expect([...framed.values()].filter((by) => by === 'feature')).toHaveLength(375);
  });

  it('frame them all from their features where the definition takes every point', () => {
    const instance = instanceOf();
    override(instance, { renderer });
    const { ids } = pointsIn(instance, 1_500);
    const framed = framedBy(instance, ids);
    expect(framed.size).toBe(ids.length);
    expect(new Set(framed.values())).toEqual(new Set(['feature']));
  });
});

function instanceOf(): Instance {
  const instance = createCountedInstance();
  instances.push(instance);
  return instance;
}
