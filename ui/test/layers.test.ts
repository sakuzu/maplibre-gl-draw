// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import type { TreeNode } from '@sakuzu/kata/svelte';
import {
  createIdSet,
  type DocumentChange,
  type DocumentLayer,
  type StyleRule,
} from '@sakuzu/maplibre-gl-draw';
import { describe, expect, it } from 'vitest';
import { datasetShape, layerShape, legendBlocks, legendShape } from '../src/layers/legend.js';
import { coreIndex, planMove } from '../src/layers/move.js';
import {
  buildNodes,
  canDropInto,
  canGroup,
  changesRows,
  countId,
  DATASET_ICON,
  GROUP_ICON,
  indexNodes,
  inSelectedOrder,
  LAYER_ICON,
  type LayerTreeNode,
  selectedIds,
  selectionOf,
} from '../src/layers/tree.js';
import { resolveMessages } from '../src/messages.js';
import { fakeDraw, feature, group, layer } from './fake-draw.js';

const en = resolveMessages('en');

/**
 * Two layers: l1 at the back holds a, the group g1 (c and d) and b, from the back; l2 in front
 * holds e and has a style rule
 */
function sample() {
  return fakeDraw({
    doc: {
      layers: [
        layer('l1', ['a', 'g1', 'b']),
        layer('l2', ['e'], {
          name: 'Places',
          styleRule: {
            kind: 'categorical',
            property: 'kind',
            map: { park: '#00aa00', shop: '#aa0000' },
            other: '#999999',
          },
        }),
      ],
      groups: [group('g1', 'l1', ['c', 'd'])],
      features: [
        feature('a', 'l1', 'Point', { style: { pointColor: '#ff0000' } }),
        feature('b', 'l1', 'LineString', {
          properties: { name: 'River' },
          style: { strokeColor: '#0000ff' },
        }),
        feature('c', 'l1', 'Polygon', { groupId: 'g1', style: { fillColor: '#00ff00' } }),
        feature('d', 'l1', 'Circle', { groupId: 'g1' }),
        feature('e', 'l2', 'Star'),
      ],
    },
  });
}

/** The IDs of the tree, as nested arrays: [id, [children]] */
function shape(nodes: readonly TreeNode[]): unknown[] {
  return nodes.map((n) => (n.children ? [n.id, shape(n.children)] : n.id));
}

/**
 * What core is asked for a node dropped between the rows, with the child it landed next to as the
 * tree reports it
 */
function planDrop(
  move: { id: string; parentId: string | null; index: number },
  nodes: readonly LayerTreeNode[],
) {
  const parent = move.parentId === null ? undefined : indexNodes(nodes).get(move.parentId)?.node;
  const others = (move.parentId === null ? nodes : (parent?.children ?? [])).filter(
    (node) => node.id !== move.id,
  );
  return planMove(
    { ...move, ref: (others[move.index] ?? others[move.index - 1])?.id ?? null },
    nodes,
  );
}

describe('the nodes of the layer tree', () => {
  it('list the layers, their items and the features of the groups from the front', () => {
    const fake = sample();
    const nodes = buildNodes(fake.draw, en);
    expect(shape(nodes)).toEqual([
      ['l2', ['e']],
      ['l1', ['b', ['g1', ['d', 'c']], 'a']],
    ]);
    expect(nodes.map((n) => n.kind)).toEqual(['layer', 'layer']);
    const l1 = nodes[1].children as LayerTreeNode[];
    expect(l1.map((n) => n.kind)).toEqual(['feature', 'group', 'feature']);
    expect(nodes[1].data).toBe(fake.draw.layers.get('l1'));
  });

  it('name a feature by properties.name, or by its type', () => {
    const nodes = buildNodes(sample().draw, en);
    const names = new Map<string, string>();
    const walk = (list: readonly TreeNode[]) => {
      for (const n of list) {
        names.set(n.id, n.name);
        if (n.children) walk(n.children);
      }
    };
    walk(nodes);
    expect(Object.fromEntries(names)).toEqual({
      l2: 'Places',
      e: 'Star',
      l1: 'Layer l1',
      b: 'River',
      g1: 'Group g1',
      d: 'Circle',
      c: 'Polygon',
      a: 'Point',
    });
    expect(buildNodes(sample().draw, resolveMessages('ja'))[1].children?.[2].name).toBe('点');
  });

  it('mark a feature with the icon of its type in the color it is drawn with', () => {
    const nodes = buildNodes(sample().draw, en);
    const [b, g1, a] = nodes[1].children as LayerTreeNode[];
    const [d, c] = g1.children as LayerTreeNode[];
    expect([a.icon, a.iconColor]).toEqual(['point', '#ff0000']);
    expect([b.icon, b.iconColor]).toEqual(['polyline', '#0000ff']);
    expect([c.icon, c.iconColor]).toEqual(['polygon', '#00ff00']);
    expect(d.iconColor).toBe('#3388ff');
    expect(typeof d.icon).toBe('function');
    expect(nodes[0].icon).toBe(LAYER_ICON);
    expect(g1.icon).toBe(GROUP_ICON);
  });

  it('show the groups alone without the features', () => {
    const nodes = buildNodes(sample().draw, en, { features: false });
    expect(shape(nodes)).toEqual([
      ['l2', []],
      ['l1', ['g1']],
    ]);
  });

  it('show as hidden what the document or this client hides', () => {
    const fake = sample();
    fake.change(({ layers }) => {
      layers.set('l2', { ...(layers.get('l2') as DocumentLayer), visible: false });
    });
    fake.hide('a');
    const nodes = buildNodes(fake.draw, en);
    expect(nodes[0].visible).toBe(false);
    expect(nodes[1].visible).toBe(true);
    expect(nodes[1].children?.[2].visible).toBe(false);
  });

  it('leave out the entries of the stacking order that are neither layers nor datasets', () => {
    const fake = sample();
    const draw = { ...fake.draw, layers: { ...fake.draw.layers, getOrder: () => ['l1', 'ds'] } };
    expect(buildNodes(draw, en).map((n) => n.id)).toEqual(['l1']);
  });
});

describe('the limit of the features of the layer tree', () => {
  /** l1 holds 5 features, two of them in a group; l2 holds 2 */
  function counted() {
    return fakeDraw({
      doc: {
        layers: [layer('l1', ['a', 'g1', 'b', 'c']), layer('l2', ['d', 'e'])],
        groups: [group('g1', 'l1', ['f', 'h'])],
        features: [
          ...['a', 'b', 'c', 'f', 'h'].map((id) =>
            feature(id, 'l1', 'Point', id === 'f' || id === 'h' ? { groupId: 'g1' } : {}),
          ),
          feature('d', 'l2'),
          feature('e', 'l2'),
        ],
      },
    });
  }

  it('counts the features of a layer that holds more, those of its groups included', () => {
    const { draw } = counted();
    const listed: string[] = [];
    const layers = {
      ...draw.layers,
      listItemIds(id: string, range: { start: number; end: number }) {
        listed.push(id);
        return draw.layers.listItemIds(id, range);
      },
    };
    const nodes = buildNodes({ ...draw, layers }, en, { features: true, limit: 4 });
    expect(shape(nodes)).toEqual([
      ['l2', ['e', 'd']],
      ['l1', [countId('l1')]],
    ]);
    // The items of the layer that counts are not read
    expect(listed).toEqual(['l2']);
    expect(nodes[1].children?.[0]).toMatchObject({
      kind: 'count',
      name: '5 features. Select them on the map.',
      count: 5,
      data: null,
    });
    expect(canDropInto(nodes[1].children?.[0] as LayerTreeNode, nodes[1])).toBe(false);
  });

  it('takes a feature dropped into a layer that counts to the back of it', () => {
    const nodes = buildNodes(counted().draw, en, { features: true, limit: 4 });
    for (const index of [0, 1]) {
      expect(planDrop({ id: 'd', parentId: 'l1', index }, nodes)).toEqual({
        kind: 'feature',
        id: 'd',
        to: { layerId: 'l1', index: 0 },
      });
    }
  });

  it('lists the features of a layer that holds as many as the limit', () => {
    const nodes = buildNodes(counted().draw, en, { features: true, limit: 5 });
    expect(shape(nodes)[1]).toEqual(['l1', ['c', 'b', ['g1', ['h', 'f']], 'a']]);
  });

  it('counts with the separators of thousands, in the words of the locale', () => {
    const many = Array.from({ length: 12_345 }, (_, i) => `f${i}`);
    const fake = fakeDraw({
      doc: { layers: [layer('l1', many)], features: many.map((id) => feature(id, 'l1')) },
    });
    expect(buildNodes(fake.draw, en, { features: true, limit: 1000 })[0].children?.[0].name).toBe(
      '12,345 features. Select them on the map.',
    );
    expect(
      buildNodes(fake.draw, resolveMessages('ja'), { features: true, limit: 1000 })[0].children?.[0]
        .name,
    ).toBe('12,345 件の地物。地図の上で選んでください。');
  });

  it('counts nothing without the features', () => {
    const nodes = buildNodes(counted().draw, en, { features: false, limit: 0 });
    expect(shape(nodes)).toEqual([
      ['l2', []],
      ['l1', ['g1']],
    ]);
  });
});

describe('the datasets in the layer tree', () => {
  /** Two layers with a dataset between them, one in front of them all and one behind them all */
  function stacked() {
    return fakeDraw({
      doc: {
        layers: [layer('l1'), layer('l2')],
        datasets: [
          { id: 'buildings', rows: 12_345 },
          { id: 'places', order: 'aboveLayers', rows: 7 },
          { id: 'roads', order: 'belowLayers', rows: 3, visible: false },
          { id: 'unplaced' },
        ],
        order: ['l1', 'buildings', 'l2'],
      },
    });
  }

  it('are rows at the root in their place in the stack, from the front', () => {
    const nodes = buildNodes(stacked().draw, en);
    expect(shape(nodes)).toEqual(['places', ['l2', []], 'buildings', ['l1', []], 'roads']);
    const [places, , buildings, , roads] = nodes;
    expect(buildings).toMatchObject({
      kind: 'dataset',
      name: 'buildings',
      icon: DATASET_ICON,
      visible: true,
      locked: false,
      count: 12_345,
    });
    expect(places.count).toBe(7);
    expect(roads.visible).toBe(false);
  });

  it('are left out with datasets: false', () => {
    const nodes = buildNodes(stacked().draw, en, { features: true, datasets: false });
    expect(nodes.map((n) => n.id)).toEqual(['l2', 'l1']);
  });

  it('move among the layers, and join the stacking order where they are dropped', () => {
    const nodes = buildNodes(stacked().draw, en);
    const [places, l2, buildings, , roads] = nodes;
    expect(canDropInto(buildings, null)).toBe(true);
    expect(canDropInto(buildings, l2)).toBe(false);
    expect(canDropInto(places, null)).toBe(true);
    expect(canDropInto(roads, null)).toBe(true);
    expect(canDropInto(places, l2)).toBe(false);
    // The dataset to the front of the layers: the datasets in front of every layer are not
    // entries of the stacking order
    expect(planDrop({ id: 'buildings', parentId: null, index: 0 }, nodes)).toEqual({
      kind: 'layers',
      order: ['l1', 'l2', 'buildings'],
    });
    // A layer behind the dataset
    expect(planDrop({ id: 'l2', parentId: null, index: 2 }, nodes)).toEqual({
      kind: 'layers',
      order: ['l1', 'l2', 'buildings'],
    });
    // The dataset in front of every layer dropped between the layers: it joins the stacking order
    // there, and goes back to aboveLayers when the reorder is refused
    expect(planDrop({ id: 'places', parentId: null, index: 1 }, nodes)).toEqual({
      kind: 'layers',
      order: ['l1', 'buildings', 'places', 'l2'],
      join: { id: 'places', order: 'aboveLayers' },
    });
    // The dataset behind every layer dropped in front of them all
    expect(planDrop({ id: 'roads', parentId: null, index: 0 }, nodes)).toEqual({
      kind: 'layers',
      order: ['l1', 'buildings', 'l2', 'roads'],
      join: { id: 'roads', order: 'belowLayers' },
    });
  });
});

describe('the selection of the tree', () => {
  const kinds: Record<string, 'layer' | 'group' | 'feature'> = {
    l1: 'layer',
    g1: 'group',
    a: 'feature',
    b: 'feature',
  };
  const kindOf = (id: string) => kinds[id];

  it('mirrors what draw has selected and has a row for', () => {
    const rows = indexNodes(buildNodes(sample().draw, en));
    const of = (type: 'feature' | 'layer' | null, ids: string[]) =>
      selectedIds({ type, ids: createIdSet(ids) }, rows);
    expect(of('feature', ['a', 'b'])).toEqual(['a', 'b']);
    expect(of('feature', ['a', 'elsewhere', 'b'])).toEqual(['a', 'b']);
    expect(of('layer', ['l1'])).toEqual(['l1']);
    expect(of(null, [])).toEqual([]);
  });

  it('reads the rows, not the selection, when more is selected than the tree has rows', () => {
    const rows = new Map([
      ['x', 1],
      ['a', 1],
      ['b', 1],
    ]);
    const selected = createIdSet(['b', 'p', 'q', 'a']);
    const ids = {
      ...selected,
      count: () => selected.count(),
      has: (id: string) => selected.has(id),
      iterate: (): never => {
        throw new Error('the selection was read');
      },
    };
    expect(selectedIds({ type: 'feature', ids }, rows)).toEqual(['a', 'b']);
    // As many as the rows: in the order they were selected
    const few = createIdSet(['b', 'p', 'a']);
    expect(selectedIds({ type: 'feature', ids: few }, rows)).toEqual(['b', 'a']);
  });

  it('selects what was selected in the order it had, then what is added', () => {
    const before = { type: 'feature' as const, ids: createIdSet(['c', 'a', 'b']) };
    expect(inSelectedOrder(before, ['a', 'b', 'c', 'd'])).toEqual(['c', 'a', 'b', 'd']);
    expect(inSelectedOrder(before, ['e', 'b', 'd', 'c'])).toEqual(['c', 'b', 'e', 'd']);
    expect(inSelectedOrder({ type: null, ids: createIdSet([]) }, ['b', 'a'])).toEqual(['b', 'a']);
  });

  it('keeps the kind of the row pressed last', () => {
    expect(selectionOf(['a', 'l1', 'b'], kindOf, 'feature')).toEqual({
      type: 'feature',
      ids: ['a', 'b'],
    });
    expect(selectionOf(['a', 'l1'], kindOf, 'layer')).toEqual({ type: 'layer', ids: ['l1'] });
    expect(selectionOf(['a', 'g1'], kindOf)).toEqual({ type: 'group', ids: ['g1'] });
    expect(selectionOf([], kindOf)).toBeNull();
    expect(selectionOf(['gone'], kindOf)).toBeNull();
  });

  it('can group two features or more of one layer', () => {
    const fake = sample();
    const of = (list: string[]) => {
      const ids = createIdSet(list);
      return { ids, summary: fake.draw.features.summarize(ids) };
    };
    expect(canGroup(of(['a', 'b']))).toBe(true);
    expect(canGroup(of(['a']))).toBe(false);
    expect(canGroup(of(['a', 'e']))).toBe(false);
    expect(canGroup(null)).toBe(false);
  });
});

describe('the changes the tree is built again for', () => {
  const none = createIdSet([]);
  const some = createIdSet(['a']);
  const change = (
    extra: Partial<Omit<DocumentChange, 'features'>>,
    features: Partial<DocumentChange['features']> = {},
  ): DocumentChange => ({
    source: 'local',
    operationId: 1,
    hasMoreParts: true,
    stopped: false,
    reset: false,
    features: { created: none, updated: none, deleted: none, moved: none, ...features },
    ...extra,
  });

  it('are the parts of a bulk edit that make, delete or move features', () => {
    expect(changesRows(change({}, { created: some }))).toBe(true);
    expect(changesRows(change({}, { deleted: some }))).toBe(true);
    expect(changesRows(change({}, { moved: some }))).toBe(true);
    expect(changesRows(change({}, { updated: some }))).toBe(false);
  });

  it('are the parts that change a layer or a group, and the end of every edit', () => {
    expect(changesRows(change({ layers: {} }, { updated: some }))).toBe(true);
    expect(changesRows(change({ groups: {} }, { updated: some }))).toBe(true);
    expect(changesRows(change({ hasMoreParts: false }, { updated: some }))).toBe(true);
  });
});

describe('dropping in the tree', () => {
  const node = (kind: string) => ({ id: kind, kind, name: kind, visible: true, locked: false });

  it('lets a layer go to the root, a group into a layer, a feature into a layer or a group', () => {
    expect(canDropInto(node('layer'), null)).toBe(true);
    expect(canDropInto(node('layer'), node('layer'))).toBe(false);
    expect(canDropInto(node('group'), node('layer'))).toBe(true);
    expect(canDropInto(node('group'), node('group'))).toBe(false);
    expect(canDropInto(node('group'), null)).toBe(false);
    expect(canDropInto(node('feature'), node('layer'))).toBe(true);
    expect(canDropInto(node('feature'), node('group'))).toBe(true);
    expect(canDropInto(node('feature'), null)).toBe(false);
  });

  it('places an item just in front of the one behind it in the list of core', () => {
    expect(coreIndex(['a', 'g1', 'b'], 'a', 'b')).toBe(2);
    expect(coreIndex(['a', 'g1', 'b'], 'b', undefined)).toBe(0);
    expect(coreIndex(['x', 'a', 'g1', 'b'], 'a', 'g1')).toBe(2);
  });

  it('reorders the layers from the back', () => {
    const fake = sample();
    const nodes = buildNodes(fake.draw, en);
    expect(planDrop({ id: 'l1', parentId: null, index: 0 }, nodes)).toEqual({
      kind: 'layers',
      order: ['l2', 'l1'],
    });
    expect(planDrop({ id: 'l2', parentId: null, index: 1 }, nodes)).toEqual({
      kind: 'layers',
      order: ['l2', 'l1'],
    });
  });

  // Each drop is applied to the document, and the tree built again shows the node where it was
  // dropped
  const drops: [string, { id: string; parentId: string; index: number }, unknown[]][] = [
    [
      'a feature to the front of its layer',
      { id: 'a', parentId: 'l1', index: 0 },
      ['a', 'b', 'g1'],
    ],
    ['a feature to the back of its layer', { id: 'b', parentId: 'l1', index: 2 }, ['g1', 'a', 'b']],
    ['a feature one step up', { id: 'a', parentId: 'l1', index: 1 }, ['b', 'a', 'g1']],
    ['a group to the front', { id: 'g1', parentId: 'l1', index: 0 }, ['g1', 'b', 'a']],
  ];
  for (const [what, move, children] of drops) {
    it(`moves ${what}`, () => {
      const fake = sample();
      const plan = planDrop(move, buildNodes(fake.draw, en));
      if (plan?.kind === 'feature') fake.draw.features.move(plan.id, plan.to);
      else if (plan?.kind === 'group') fake.draw.groups.move(plan.id, plan.to);
      else throw new Error('no plan');
      const l1 = buildNodes(fake.draw, en)[1];
      expect(l1.children?.map((n) => n.id)).toEqual(children);
    });
  }

  it('moves a feature into a group, at the place it was dropped', () => {
    const fake = sample();
    const plan = planDrop({ id: 'a', parentId: 'g1', index: 1 }, buildNodes(fake.draw, en));
    expect(plan).toEqual({ kind: 'feature', id: 'a', to: { groupId: 'g1', index: 1 } });
    fake.draw.features.move('a', { groupId: 'g1', index: 1 });
    const g1 = buildNodes(fake.draw, en)[1].children?.find((n) => n.id === 'g1');
    expect(g1?.children?.map((n) => n.id)).toEqual(['d', 'a', 'c']);
  });

  it('moves a feature out of its group into another layer', () => {
    const fake = sample();
    const plan = planDrop({ id: 'c', parentId: 'l2', index: 0 }, buildNodes(fake.draw, en));
    expect(plan).toEqual({ kind: 'feature', id: 'c', to: { layerId: 'l2', index: 1 } });
  });

  it('moves a group into another layer', () => {
    const fake = sample();
    const plan = planDrop({ id: 'g1', parentId: 'l2', index: 1 }, buildNodes(fake.draw, en));
    expect(plan).toEqual({ kind: 'group', id: 'g1', to: { layerId: 'l2', index: 0 } });
  });

  it('refuses a drop the tree does not allow', () => {
    const nodes = buildNodes(sample().draw, en);
    expect(planDrop({ id: 'a', parentId: null, index: 0 }, nodes)).toBeNull();
    expect(planDrop({ id: 'g1', parentId: 'g1', index: 0 }, nodes)).toBeNull();
    expect(planDrop({ id: 'l1', parentId: 'l2', index: 0 }, nodes)).toBeNull();
    expect(planDrop({ id: 'gone', parentId: 'l1', index: 0 }, nodes)).toBeNull();
  });

  it('counts the items the tree does not show', () => {
    const fake = fakeDraw({
      doc: {
        layers: [layer('l1', ['a', 'g1', 'b', 'g2'])],
        groups: [group('g1', 'l1', []), group('g2', 'l1', [])],
        features: [feature('a', 'l1'), feature('b', 'l1')],
      },
    });
    // Without the features, the tree shows g2 and g1 alone; g1 dropped on top goes in front of g2
    const nodes = buildNodes(fake.draw, en, { features: false });
    expect(shape(nodes)).toEqual([['l1', ['g2', 'g1']]]);
    const plan = planDrop({ id: 'g1', parentId: 'l1', index: 0 }, nodes);
    expect(plan).toEqual({ kind: 'group', id: 'g1', to: { layerId: 'l1', index: 3 } });
  });

  it('puts a node dropped on a layer itself in front of the items the tree does not show', () => {
    const fake = fakeDraw({
      doc: {
        layers: [layer('l1', ['g1']), layer('l2', ['a', 'g2', 'b']), layer('l3', ['c'])],
        groups: [group('g1', 'l1', []), group('g2', 'l2', [])],
        features: [feature('a', 'l2'), feature('b', 'l2'), feature('c', 'l3')],
      },
    });
    const nodes = buildNodes(fake.draw, en, { features: false });
    const into = (parentId: string) => planMove({ id: 'g1', parentId, index: 0, ref: null }, nodes);
    expect(into('l2')).toEqual({ kind: 'group', id: 'g1', to: { layerId: 'l2', index: 3 } });
    expect(into('l3')).toEqual({ kind: 'group', id: 'g1', to: { layerId: 'l3', index: 1 } });
  });
});

describe('the legend', () => {
  it('has the rows of the rule of each layer that has one, from the front', () => {
    const fake = sample();
    fake.change(({ layers }) => {
      layers.set('l1', {
        ...(layers.get('l1') as DocumentLayer),
        styleRule: { kind: 'single', color: '#123456' },
      });
    });
    const blocks = legendBlocks(fake.draw, en);
    expect(blocks).toEqual([
      {
        kind: 'layer',
        id: 'l2',
        name: 'Places',
        entries: [
          { label: 'park', color: '#00aa00' },
          { label: 'shop', color: '#aa0000' },
          { label: 'Other', color: '#999999' },
        ],
        shape: 'area',
      },
      {
        kind: 'layer',
        id: 'l1',
        name: 'Layer l1',
        entries: [{ label: 'All', color: '#123456' }],
        shape: 'box',
      },
    ]);
  });

  it('leaves out the layers without a rule', () => {
    const fake = sample();
    fake.change(({ layers }) => {
      layers.set('l2', { ...(layers.get('l2') as DocumentLayer), styleRule: undefined });
    });
    expect(legendBlocks(fake.draw, en)).toEqual([]);
  });

  it('labels the classes with the words of the locale', () => {
    const fake = sample();
    fake.change(({ layers }) => {
      layers.set('l2', {
        ...(layers.get('l2') as DocumentLayer),
        styleRule: {
          kind: 'graduated',
          property: 'n',
          breaks: [10, 20],
          colors: ['#000000', '#888888', '#ffffff'],
          other: '#ff0000',
        },
      });
    });
    const labels = (locale: 'en' | 'ja') =>
      legendBlocks(fake.draw, resolveMessages(locale))[0].entries.map((e) => e.label);
    expect(labels('en')).toEqual(['Below 10', '10 to below 20', '20 or more', 'Other']);
    expect(labels('ja')).toEqual(['10 未満', '10 以上 20 未満', '20 以上', 'その他']);
  });

  it('has the rows of the rule of each dataset that has one, in the order of the stack', () => {
    const area: StyleRule = {
      kind: 'graduated',
      property: 'area',
      breaks: [200, 500],
      colors: ['#fde0dd', '#fa9fb5', '#7a0177'],
      other: '#d9d9d9',
    };
    const fake = fakeDraw({
      doc: {
        layers: [
          layer('l1', [], { name: 'Survey', styleRule: { kind: 'single', color: '#fbbf24' } }),
          layer('l2', [], { name: 'Route' }),
        ],
        datasets: [
          {
            id: 'water',
            order: 'belowLayers',
            rows: 3,
            styleRule: { kind: 'single', color: '#00f' },
          },
          { id: 'buildings', rows: 12, styleRule: area },
          { id: 'roads', rows: 5 },
          { id: 'places', order: 'aboveLayers', rows: 7, rowType: 'Point', styleRule: area },
          // Not listed by the stacking order, so not drawn
          { id: 'stray', rows: 1, styleRule: area },
        ],
        order: ['l1', 'buildings', 'roads', 'l2'],
      },
    });
    const blocks = legendBlocks(fake.draw, en);
    expect(blocks.map((b) => [b.kind, b.id, b.name, b.shape])).toEqual([
      ['dataset', 'places', 'places', 'dot'],
      ['dataset', 'buildings', 'buildings', 'area'],
      ['layer', 'l1', 'Survey', 'box'],
      ['dataset', 'water', 'water', 'area'],
    ]);
    expect(blocks[1].entries).toEqual([
      { label: 'Below 200', color: '#fde0dd' },
      { label: '200 to below 500', color: '#fa9fb5' },
      { label: '500 or more', color: '#7a0177' },
      { label: 'Other', color: '#d9d9d9' },
    ]);
  });

  it('reads the shape of a dataset from its first thousand rows, a box when it has none', () => {
    const fake = fakeDraw({
      doc: { layers: [], datasets: [{ id: 'big', rows: 200_000, rowType: 'LineString' }] },
    });
    const big = fake.datasets[0];
    expect(datasetShape(big as never)).toBe('line');
    expect(big.getRowType).toHaveBeenCalledTimes(1000);
    big.setRowCount(0);
    expect(datasetShape(big as never)).toBe('box');
  });

  it('draws the swatches after what the features of the layer are', () => {
    expect(legendShape(['Point', 'MultiPoint'])).toBe('dot');
    expect(legendShape(['LineString', 'Freehand'])).toBe('line');
    expect(legendShape(['Polygon', 'Circle', 'Image'])).toBe('area');
    expect(legendShape(['Point', 'Polygon'])).toBe('box');
    expect(legendShape(['Image'])).toBe('box');
    expect(legendShape(['Star'])).toBe('area');
    expect(legendShape([])).toBe('box');
  });

  it('reads the shape of a layer as the types of all its features give it', () => {
    const types = ['Point', 'MultiPoint', 'LineString', 'Polygon', 'Circle', 'Image', 'Star'];
    // Every set of the types, each type twice, in a layer beside another one
    for (let set = 0; set < 1 << types.length; set++) {
      const held = types.filter((_, i) => set & (1 << i)).flatMap((type) => [type, type]);
      const fake = fakeDraw({
        doc: {
          layers: [layer('l1'), layer('l2')],
          features: [
            feature('other', 'l2', 'Freehand'),
            ...held.map((type, i) => feature(`f${i}`, 'l1', type)),
          ],
        },
      });
      expect([held, layerShape(fake.draw.features, 'l1')]).toEqual([held, legendShape(held)]);
      // The look of the features is read for a mixed layer only
      expect(fake.draw.features.summarize).toHaveBeenCalledTimes(held.length > 2 ? 1 : 0);
      expect(fake.draw.features.list).not.toHaveBeenCalled();
    }
  });
});
