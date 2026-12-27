// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The chunks of the rows of a document, written by any path, once the drawing has no work left:
 * written in one change, loaded in parts with frames between them or not, written to the Store in
 * parts with a few frames between them, none, or the drawing settled between them, and given as
 * pages of the size of the blocks of a document opened, in order or not, or as the pages of one
 * builder for each parent carried over its blocks, for a layer with or without a group. The rows
 * of the table settle into the same row groups and the same chunks drawn, whatever the path.
 */

import { LngLatBounds } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { geometryColumnOf, newRowFields } from '../../api/impl/feature-rows.js';
import type { DocumentGroup, DocumentLayer, DrawDocument, Feature, Layer } from '../../index.js';
import { createRowPageBuilder } from '../../store/built-in/pages.js';
import type { RowInput, Store } from '../../store/built-in/types.js';
import { createCountedInstance, testTimeout } from '../../test-utils.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import type { TableLayerRenderer } from './table-retained.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

// ============================================================================
// The documents
// ============================================================================

const LAYER_ID = 'l';
const GROUP_ID = 'g';
const CELL = 0.003;
const ORIGIN: [number, number] = [139.4, 35.6];
const MIXED_KINDS = ['p', 'l', 'pt', 'p', 'l', 'p', 'l', 'p', 'pt', 'p'] as const;

/** A random number generator from a seed (mulberry32) */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function columnsOf(n: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(n)));
}

function boxOf(n: number): [number, number, number, number] {
  const columns = columnsOf(n);
  const rows = Math.max(1, Math.ceil(n / columns));
  return [ORIGIN[0], ORIGIN[1], ORIGIN[0] + columns * CELL, ORIGIN[1] + rows * CELL];
}

type Kind = 'mixed' | 'lines';

/** The geometry of the feature `i` of `n` */
function geometryAt(kind: Kind, n: number, i: number, vertices: number): Feature['geometry'] {
  const columns = columnsOf(n);
  const x = ORIGIN[0] + (i % columns) * CELL;
  const y = ORIGIN[1] + Math.floor(i / columns) * CELL;
  const s = CELL * 0.8;
  if (kind === 'lines') {
    const coordinates: [number, number][] = [];
    for (let k = 0; k < vertices; k++) {
      coordinates.push([x + (s * k) / vertices, y + (k % 2 === 0 ? 0 : s)]);
    }
    return { type: 'LineString', coordinates };
  }
  const what = MIXED_KINDS[i % MIXED_KINDS.length];
  if (what === 'p') {
    const ring: [number, number][] = [];
    if (i % 5 === 4) {
      const r = CELL * 0.4;
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        ring.push([x + r + r * Math.cos(a), y + r + r * Math.sin(a)]);
      }
    } else {
      ring.push([x, y], [x + s, y], [x + s, y + s], [x, y + s]);
    }
    ring.push(ring[0]);
    return { type: 'Polygon', coordinates: [ring] };
  }
  if (what === 'l') {
    return {
      type: 'LineString',
      coordinates: [
        [x, y],
        [x + s * 0.25, y + s],
        [x + s * 0.5, y],
        [x + s * 0.75, y + s],
        [x + s, y],
      ],
    };
  }
  return { type: 'Point', coordinates: [x + CELL * 0.4, y + CELL * 0.4] };
}

/** The key of the place of the item `i` of the layer, or of the member `i` of the group */
function keyOf(prefix: string, i: number): string {
  return `${prefix}${String(i).padStart(7, '0')}`;
}

/** A document of `n` features: its features in the order of their keys, and their places */
interface Doc {
  readonly kind: Kind;
  readonly n: number;
  readonly features: Feature[];
  /** The places of the features, as the Store writes them */
  readonly places: { parent: string; orderKey: string }[];
  /** The group, when the document has one: the key of its place among the items of the layer */
  readonly group: { orderKey: string; from: number; size: number } | null;
}

/**
 * `n` features with the ids `f<i>`, in one layer, the ones from `group.from` in a group of
 * `group.size` there
 */
function docOf(kind: Kind, n: number, group?: { from: number; size: number }): Doc {
  const draw = random(1);
  const features: Feature[] = [];
  const places: { parent: string; orderKey: string }[] = [];
  for (let i = 0; i < n; i++) {
    const vertices = kind === 'lines' ? 60 + Math.floor(draw() * 81) : 0;
    const inGroup = group !== undefined && i >= group.from && i < group.from + group.size;
    const geometry = geometryAt(kind, n, i, vertices);
    features.push({
      id: `f${i}`,
      type: geometry.type as Feature['type'],
      geometry,
      layerId: LAYER_ID,
      groupId: inGroup ? GROUP_ID : undefined,
      properties: {},
      style: {},
      visible: true,
      locked: false,
    });
    places.push(
      inGroup
        ? { parent: GROUP_ID, orderKey: keyOf('m', i - (group as { from: number }).from) }
        : { parent: LAYER_ID, orderKey: keyOf('k', i) },
    );
  }
  return {
    kind,
    n,
    features,
    places,
    group: group ? { ...group, orderKey: keyOf('k', group.from) } : null,
  };
}

function layerOf(): Layer {
  return {
    id: LAYER_ID,
    name: LAYER_ID,
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  };
}

/** The document as `document.load` reads it */
function drawDocumentOf(doc: Doc): DrawDocument {
  const items: string[] = [];
  const members: string[] = [];
  for (const [i, feature] of doc.features.entries()) {
    if (feature.groupId) {
      if (doc.group && i === doc.group.from) items.push(GROUP_ID);
      members.push(feature.id);
    } else {
      items.push(feature.id);
    }
  }
  const layer: DocumentLayer = { ...layerOf(), items };
  const groups: DocumentGroup[] = doc.group
    ? [
        {
          id: GROUP_ID,
          layerId: LAYER_ID,
          name: GROUP_ID,
          visible: true,
          locked: false,
          featureIds: members,
        },
      ]
    : [];
  return {
    version: '3.0.0',
    layers: [layer],
    layerOrder: [LAYER_ID],
    groups,
    features: doc.features,
    files: {},
  };
}

// ============================================================================
// The instance
// ============================================================================

function instanceOver(n: number): Instance {
  const box = boxOf(n);
  const instance = createCountedInstance({ defaultMode: 'select' });
  instances.push(instance);
  const map = instance.map.map as unknown as Record<string, unknown>;
  map.getCenter = () => ({ lng: (box[0] + box[2]) / 2, lat: (box[1] + box[3]) / 2 });
  map.getBounds = () => new LngLatBounds([box[0], box[1]], [box[2], box[3]]);
  return instance;
}

function rendererOf(instance: Instance): TableLayerRenderer {
  const renderer = instance.engine.customLayer.getTableRenderer();
  if (!renderer) throw new Error('the instance draws no rows');
  return renderer;
}

/** Draws frames until the drawing has no work left */
function settle(instance: Instance): void {
  for (let frame = 1; frame <= 5_000; frame++) {
    instance.map.render();
    if (!instance.draw.hasPendingWork()) return;
  }
  throw new Error('the drawing still has work after 5,000 frames');
}

/** What the renderer of the rows keeps of a group and of its chunks, read by the tests */
interface ChunkInternals {
  type: string;
  range: { from: number; to: number; kind: string };
  batches: RowsChunk | null;
}
interface RendererInternals {
  layers: Map<
    string,
    {
      groups: Map<number, { chunks: ChunkInternals[] | null }>;
      extras: Map<unknown, { chunks: ChunkInternals[] | null }>;
    }
  >;
  reader: {
    table(
      layerId: string,
    ):
      | { groupCount: number; groupAt(g: number): { handle: number; state: Uint16Array } }
      | undefined;
  };
}

/** The row groups of the layer, and the chunks drawn of each */
interface Settled {
  /** The IDs of the rows of the layer, in the order of the table */
  ids: string[];
  /** The rows of each row group */
  rows: number[];
  /** The chunks drawn of each row group, and of the parts of the delta drawn apart */
  chunks: string[][];
  /** The parts of the delta drawn apart */
  extras: number;
}

/** The row groups of the layer of an instance, and the chunks it draws of them */
function settledOf(instance: Instance): Settled {
  const renderer = rendererOf(instance) as unknown as RendererInternals;
  const table = renderer.reader.table(LAYER_ID);
  const layer = renderer.layers.get(LAYER_ID);
  if (!table || !layer) throw new Error('the layer is not drawn');
  const describe = (chunks: ChunkInternals[] | null | undefined): string[] =>
    (chunks ?? []).map((chunk) => {
      const gpu = chunk.batches;
      const drawn = gpu
        ? ` rows=${gpu.data.rows} instances=${gpu.data.instanceCount} coords=${gpu.data.coordCount}`
        : ' not drawn';
      return `${chunk.type} ${chunk.range.kind} ${chunk.range.from}-${chunk.range.to}${drawn}`;
    });
  const rows: number[] = [];
  const chunks: string[][] = [];
  for (let g = 0; g < table.groupCount; g++) {
    const group = table.groupAt(g);
    rows.push(group.state.length);
    chunks.push(describe(layer.groups.get(group.handle)?.chunks));
  }
  for (const extra of layer.extras.values()) chunks.push(describe(extra.chunks));
  const rowTable = instance.store.tables.get(LAYER_ID);
  if (!rowTable) throw new Error('the layer holds no rows');
  const ids = [...rowTable.listRowRefs(0, rowTable.rowCount)].map(
    (ref) => instance.store.tables.getRowId(ref) as string,
  );
  return { ids, rows, chunks, extras: layer.extras.size };
}

// ============================================================================
// The paths
// ============================================================================

/** Creates the layer, and the group of the document */
function createParents(store: Store, doc: Doc): void {
  store.transact(() => {
    store.createLayer(layerOf());
    if (doc.group) {
      store.createGroup({
        id: GROUP_ID,
        layerId: LAYER_ID,
        orderKey: doc.group.orderKey,
        name: GROUP_ID,
        visible: true,
        locked: false,
      });
    }
  }, 'remote');
}

/** Writes the features `[from, to)` of a document in one write */
function writeRange(store: Store, doc: Doc, from: number, to: number): void {
  const features = doc.features.slice(from, to);
  const ok = store.transact(
    () =>
      store.createRows({
        ids: features.map((f) => f.id),
        fields: newRowFields(features, doc.places.slice(from, to)),
        geometry: geometryColumnOf(features),
      }),
    'remote',
  );
  if (!ok) throw new Error('the rows were not written');
}

async function oneChange(doc: Doc): Promise<Settled> {
  const instance = instanceOver(doc.n);
  settle(instance);
  createParents(instance.store, doc);
  writeRange(instance.store, doc, 0, doc.n);
  settle(instance);
  return settledOf(instance);
}

/**
 * Loads the document through `draw.document.load`
 *
 * @param step How far the clock moves whenever it is read (ms): the budgets of the parts and of the
 *   frames run out, and the load is written in many parts. 0 for a clock that stands still: a part
 *   of the most rows a first part has, then the rest
 */
async function loadInParts(doc: Doc, frames: boolean, step: number): Promise<Settled> {
  const instance = instanceOver(doc.n);
  settle(instance);
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
    now += step;
    return now;
  });
  let parts = 0;
  const stop = instance.draw.document.subscribe(() => {
    parts++;
  });
  let done = false;
  const loading = instance.draw.document.load(drawDocumentOf(doc)).then((result) => {
    done = true;
    if (!result) throw new Error('the document was not loaded');
  });
  if (frames) {
    while (!done) {
      instance.map.render();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  await loading;
  stop();
  clock.mockRestore();
  if (step === 0) expect(parts).toBe(2);
  else expect(parts).toBeGreaterThan(doc.n < 20_000 ? 2 : 5);
  settle(instance);
  return settledOf(instance);
}

/**
 * The frames drawn between the parts written and between the blocks of pages: more than the frames
 * new rows wait for more rows of the same creation, so that each part makes a creation of its own
 */
const FRAMES_BETWEEN = 5;

/** What is drawn between the parts: nothing, a few frames, or frames until no work is left */
type Between = 'nothing' | 'frames' | 'settled';

async function storeInParts(doc: Doc, part: number, between: Between): Promise<Settled> {
  const instance = instanceOver(doc.n);
  settle(instance);
  createParents(instance.store, doc);
  for (let from = 0; from < doc.n; from += part) {
    writeRange(instance.store, doc, from, Math.min(doc.n, from + part));
    if (between === 'frames') {
      for (let frame = 0; frame < FRAMES_BETWEEN; frame++) instance.map.render();
    } else if (between === 'settled') {
      settle(instance);
    }
  }
  settle(instance);
  return settledOf(instance);
}

/**
 * The blocks of a document opened: the rows of each parent, in the order of their keys, cut into
 * blocks of 400 to 2,100 rows (of the size of the blocks a document opened comes in, about 1,600
 * rows),
 * the parents in the order of their ids
 */
function blocksOf(doc: Doc): RowInput[][] {
  const draw = random(2);
  const byParent = new Map<string, RowInput[]>();
  for (const [i, feature] of doc.features.entries()) {
    const place = doc.places[i];
    let list = byParent.get(place.parent);
    if (!list) {
      list = [];
      byParent.set(place.parent, list);
    }
    list.push({
      id: feature.id,
      type: feature.type,
      geometry: feature.geometry,
      orderKey: place.orderKey,
      ...(feature.groupId && { groupId: feature.groupId }),
    });
  }
  const blocks: RowInput[][] = [];
  for (const parent of [...byParent.keys()].sort()) {
    const rows = byParent.get(parent) as RowInput[];
    for (let from = 0; from < rows.length; ) {
      const size = 400 + Math.floor(draw() * 1_701);
      blocks.push(rows.slice(from, from + size));
      from += size;
    }
  }
  return blocks;
}

async function pagesPath(doc: Doc, mixed: boolean): Promise<Settled> {
  const instance = instanceOver(doc.n);
  settle(instance);
  createParents(instance.store, doc);
  const blocks = blocksOf(doc);
  if (mixed) {
    const draw = random(3);
    for (let i = blocks.length - 1; i > 0; i--) {
      const j = Math.floor(draw() * (i + 1));
      [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
    }
  }
  const groups = doc.group ? [{ id: GROUP_ID, orderKey: doc.group.orderKey }] : [];
  for (const block of blocks) {
    const builder = createRowPageBuilder({ groups });
    for (const row of block) builder.addRow(row);
    const pages = builder.finish();
    const ok = instance.store.transact(
      () => instance.store.createRowsFromPages(LAYER_ID, pages),
      'remote',
    );
    if (!ok) throw new Error('the pages were not taken');
    for (let frame = 0; frame < FRAMES_BETWEEN; frame++) instance.map.render();
  }
  settle(instance);
  return settledOf(instance);
}

/**
 * The blocks of a document opened, as the pages of one builder for each parent carried over its
 * blocks: the pages decided after each block (`finishReady`), and the rest at the last block of the
 * parent (`finish`)
 */
async function carriedPagesPath(doc: Doc): Promise<Settled> {
  const instance = instanceOver(doc.n);
  settle(instance);
  createParents(instance.store, doc);
  const blocks = blocksOf(doc);
  const groups = doc.group ? [{ id: GROUP_ID, orderKey: doc.group.orderKey }] : [];
  const parentOf = (block: RowInput[]): string => block[0].groupId ?? LAYER_ID;
  const builders = new Map<string, ReturnType<typeof createRowPageBuilder>>();
  for (const [b, block] of blocks.entries()) {
    const parent = parentOf(block);
    let builder = builders.get(parent);
    if (!builder) {
      builder = createRowPageBuilder({ groups });
      builders.set(parent, builder);
    }
    for (const row of block) builder.addRow(row);
    const last = b === blocks.length - 1 || parentOf(blocks[b + 1]) !== parent;
    const pages = last ? builder.finish() : builder.finishReady();
    if (pages.length > 0) {
      const ok = instance.store.transact(
        () => instance.store.createRowsFromPages(LAYER_ID, pages),
        'remote',
      );
      if (!ok) throw new Error('the pages were not taken');
    }
    for (let frame = 0; frame < FRAMES_BETWEEN; frame++) instance.map.render();
  }
  settle(instance);
  return settledOf(instance);
}

// ============================================================================
// The paths compared
// ============================================================================

type Path = { name: string; run: (doc: Doc) => Promise<Settled> };

const PATHS: Path[] = [
  { name: 'loaded in two parts, frames between them', run: (doc) => loadInParts(doc, true, 0) },
  { name: 'loaded in two parts, no frames between them', run: (doc) => loadInParts(doc, false, 0) },
  { name: 'loaded in many parts, frames between them', run: (doc) => loadInParts(doc, true, 2) },
  {
    name: 'loaded in many parts, no frames between them',
    run: (doc) => loadInParts(doc, false, 2),
  },
  {
    name: 'written to the Store 4,350 at a time, frames between them',
    run: (doc) => storeInParts(doc, 4_350, 'frames'),
  },
  {
    name: 'written to the Store 4,350 at a time, no frames between them',
    run: (doc) => storeInParts(doc, 4_350, 'nothing'),
  },
  {
    name: 'written to the Store 4,350 at a time, the drawing settled between them',
    run: (doc) => storeInParts(doc, 4_350, 'settled'),
  },
  {
    name: 'written to the Store 1,000 at a time, frames between them',
    run: (doc) => storeInParts(doc, 1_000, 'frames'),
  },
  {
    name: 'written to the Store 1,000 at a time, no frames between them',
    run: (doc) => storeInParts(doc, 1_000, 'nothing'),
  },
  {
    name: 'written to the Store 1,000 at a time, the drawing settled between them',
    run: (doc) => storeInParts(doc, 1_000, 'settled'),
  },
  { name: 'given as pages of blocks, in order', run: (doc) => pagesPath(doc, false) },
  { name: 'given as pages of blocks, shuffled', run: (doc) => pagesPath(doc, true) },
  {
    name: 'given as pages of one builder for each parent carried over its blocks',
    run: (doc) => carriedPagesPath(doc),
  },
];

const DOCS: { name: string; doc: () => Doc; groups: number }[] = [
  { name: '2,000 features', doc: () => docOf('mixed', 2_000), groups: 1 },
  { name: '20,000 features', doc: () => docOf('mixed', 20_000), groups: 2 },
  {
    name: '20,000 lines of 60 to 140 points (cut by their points)',
    doc: () => docOf('lines', 20_000),
    groups: 2,
  },
  {
    name: '2,000 features, 200 of them in a group in the middle',
    doc: () => docOf('mixed', 2_000, { from: 900, size: 200 }),
    groups: 1,
  },
  {
    name: '20,000 features, 2,000 of them in a group in the middle',
    doc: () => docOf('mixed', 20_000, { from: 9_000, size: 2_000 }),
    groups: 2,
  },
];

describe('the chunks of the rows of a document, written by any path', () => {
  for (const { name, doc, groups } of DOCS) {
    describe(`of ${name}`, () => {
      let one: Settled | null = null;
      const oneOf = async (d: Doc): Promise<Settled> => {
        if (!one) {
          one = await oneChange(d);
          for (const instance of instances.splice(0)) instance.draw.destroy();
        }
        return one;
      };

      it('written in one change, are drawn, with no part of the delta drawn apart', async () => {
        const d = doc();
        const settled = await oneOf(d);
        expect(settled.ids).toHaveLength(d.n);
        expect(settled.rows.length).toBeGreaterThanOrEqual(groups);
        expect(settled.extras).toBe(0);
        for (const chunks of settled.chunks) {
          expect(chunks.length).toBeGreaterThan(0);
          for (const chunk of chunks) expect(chunk).not.toContain('not drawn');
        }
      });

      for (const path of PATHS) {
        it(`${path.name}, are those written in one change`, {
          timeout: testTimeout(30_000),
        }, async () => {
          const d = doc();
          const expected = await oneOf(d);
          expect(await path.run(d)).toEqual(expected);
        });
      }
    });
  }
});
