// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The zoom a layer gives the widths of its lines and outlines (`maplibre-gl-draw:createdZoom` in
 * its `metadata`): every way of drawing gives a feature without a zoom of its own what it gives one
 * that has the same number, for the lines and the areas alone; and the rows are packed again when
 * the zoom of the layer changes, and not when another key of the metadata does
 */

import type { Geometry } from 'geojson';
import type { ProjectionData } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureType } from '../../index.js';
import { DRAW_PROPERTY_KEYS } from '../../shared/properties.js';
import { settle } from '../../test-support/turns.js';
import { createCountedInstance } from '../../test-utils.js';
import { BatchManager } from '../renderers/batch-manager.js';
import type { FeatureDrawer } from '../renderers/drawer.js';
import { SDFLineRenderer } from '../renderers/line/sdf-line.js';
import { FillShaderManager } from '../renderers/polygon/fill.js';
import { SDFPolygonRenderer } from '../renderers/polygon/sdf-polygon.js';
import { type RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { collectDrapeElements } from '../terrain/drape/pass.js';
import { drapeRowsOf } from './table-drape-rows.js';

type Instance = ReturnType<typeof createCountedInstance>;

const ZOOM = DRAW_PROPERTY_KEYS.createdZoom;
const LAYER = 'L';
const FEATURE = 'f';

const LINE = [
  [0, 0],
  [0.5, 0.5],
];
const RING = [
  [0, 0],
  [0.5, 0],
  [0.5, 0.5],
  [0, 0],
];

/** The types with a line or an outline, with a geometry of each */
const STROKED: ReadonlyArray<readonly [type: FeatureType, geometry: Geometry]> = [
  ['LineString', { type: 'LineString', coordinates: LINE }],
  ['MultiLineString', { type: 'MultiLineString', coordinates: [LINE] }],
  ['Freehand', { type: 'LineString', coordinates: LINE }],
  ['Polygon', { type: 'Polygon', coordinates: [RING] }],
  ['MultiPolygon', { type: 'MultiPolygon', coordinates: [[RING]] }],
  ['Circle', { type: 'Point', coordinates: [0, 0] }],
];

/** Where the zoom is: on the row, on the layer, or nowhere */
type Place = 'row' | 'layer' | 'none';

const instances: Instance[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

/** An instance with one feature in a layer, the zoom 12 at a place */
function sceneOf(type: FeatureType, geometry: Geometry, place: Place): Instance {
  const instance = createCountedInstance({ initDefaultLayer: false });
  instances.push(instance);
  instance.draw.layers.create({
    id: LAYER,
    name: LAYER,
    ...(place === 'layer' && { metadata: { [ZOOM]: 12 } }),
  });
  instance.draw.features.create({
    id: FEATURE,
    type,
    layerId: LAYER,
    geometry,
    properties: {
      ...(type === 'Circle' && { [DRAW_PROPERTY_KEYS.radiusMeters]: 20_000 }),
      ...(place === 'row' && { [ZOOM]: 12 }),
    },
  });
  return instance;
}

/** The styles of the rows of every chunk, as each is written to the GPU */
function watchUploads(): number[][] {
  const uploaded: number[][] = [];
  const proto = RowsRenderer.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const upload = proto.uploadChunk;
  vi.spyOn(proto, 'uploadChunk').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const { packed, disposed } = args[0] as RowsChunk;
    if (packed && !disposed) uploaded.push(Array.from(packed.rowStyles));
    return upload.apply(this, args);
  });
  return uploaded;
}

/** Draws an instance to its end, and gives what draws its features one by one */
function settledManager(instance: Instance): BatchManager {
  const asked = vi.spyOn(BatchManager.prototype, 'getRetainedRenderers');
  settle(instance);
  const manager = asked.mock.contexts[0] as BatchManager | undefined;
  if (!manager) throw new Error('the instance has drawn no frame');
  return manager;
}

const DRAPE = 'the drape of the terrain';
const DRAPE_ALONE = 'the drape of the terrain, feature by feature';

/** What each way of drawing gives the widths of the feature of a scene */
const WAYS: Readonly<Record<string, (instance: Instance) => unknown>> = {
  'the rows drawn in one draw': (instance) => {
    const uploaded = watchUploads();
    settle(instance);
    return uploaded.at(-1);
  },
  'the rows drawn by kind': (instance) => {
    const lines = vi.spyOn(SDFLineRenderer.prototype, 'buildRetainedBatch');
    const polygons = vi.spyOn(SDFPolygonRenderer.prototype, 'buildRetained');
    settle(instance);
    instance.engine.customLayer.getTableRenderer()?.setDrawingByKind(true);
    settle(instance);
    return [
      ...lines.mock.calls.flatMap(([items]) =>
        items.map((item) => [item.strokeWidth, item.createdZoom]),
      ),
      ...polygons.mock.calls.flatMap(([items]) =>
        items.map((item) => [item.style.strokeWidth, item.createdZoom]),
      ),
    ];
  },
  'the features drawn one by one': (instance) => {
    const drawn: unknown[] = [];
    vi.spyOn(SDFLineRenderer.prototype, 'drawAll').mockImplementation((items) => {
      for (const item of items) drawn.push([item.strokeWidth, item.createdZoom]);
    });
    vi.spyOn(SDFPolygonRenderer.prototype, 'drawBatch').mockImplementation((items) => {
      for (const item of items) drawn.push([item.style.strokeWidth, item.createdZoom]);
      return items.length;
    });
    const manager = settledManager(instance);
    drawn.length = 0;
    const { store } = instance.engine.context;
    manager.beginFrame({} as ProjectionData, 14, store.getLayer(LAYER));
    manager.processFeature(store.getFeature(FEATURE) as never, false);
    manager.endFrame();
    return drawn;
  },
  [DRAPE]: (instance) => {
    const styles = settledManager(instance).getRetainedRenderers()?.styles;
    const reader = instance.engine.customLayer.getTableRenderer()?.rowsRead;
    if (!reader || !styles) throw new Error('the instance draws no rows');
    const { store } = instance.engine.context;
    const rows = drapeRowsOf(reader, store, styles);
    return collectDrapeElements(store, styles, 1, 1, [], (feature) => feature, rows).elements.map(
      ({ strokeWidthPx, widthZoom }) => [strokeWidthPx, widthZoom],
    );
  },
  [DRAPE_ALONE]: (instance) => {
    const styles = settledManager(instance).getRetainedRenderers()?.styles;
    if (!styles) throw new Error('the instance draws no rows');
    const { store } = instance.engine.context;
    return collectDrapeElements(store, styles, 1, 1, [], (feature) => feature).elements.map(
      ({ strokeWidthPx, widthZoom }) => [strokeWidthPx, widthZoom],
    );
  },
  'a feature drawn alone': (instance) => {
    const drawn: unknown[] = [];
    const { featureDrawer } = settledManager(instance) as unknown as {
      featureDrawer: FeatureDrawer;
    };
    vi.spyOn(FillShaderManager.prototype, 'drawPolygonRings').mockImplementation(() => {});
    vi.spyOn(FillShaderManager.prototype, 'drawPolygon').mockImplementation(() => {});
    vi.spyOn(SDFLineRenderer.prototype, 'draw').mockImplementation((_, style, options) => {
      drawn.push([style.width, options.createdZoom]);
    });
    vi.spyOn(SDFLineRenderer.prototype, 'drawClosed').mockImplementation((_, style, options) => {
      drawn.push([style.width, options.createdZoom]);
    });
    const { store } = instance.engine.context;
    const feature = store.getFeature(FEATURE);
    if (!feature) throw new Error('the feature is gone');
    featureDrawer.drawFeature(feature, {} as ProjectionData, 14, store.getLayer(LAYER));
    return drawn;
  },
};

describe('the zoom of a layer', () => {
  for (const [way, widthsOf] of Object.entries(WAYS)) {
    // A Circle is not put on the drape
    const types = way.startsWith(DRAPE) ? STROKED.filter(([type]) => type !== 'Circle') : STROKED;
    it.each(types)(`gives a %s its width in ${way}`, (type, geometry) => {
      const widths = (place: Place) => {
        const given = widthsOf(sceneOf(type, geometry, place));
        vi.restoreAllMocks();
        return given;
      };
      const own = widths('row');
      expect((own as unknown[]).length).toBeGreaterThan(0);
      expect(widths('layer')).toEqual(own);
      expect(widths('none')).not.toEqual(own);
    });
  }

  it('leaves the points as they are', () => {
    const uploaded = watchUploads();
    const at: Geometry = { type: 'Point', coordinates: [0, 0] };
    settle(sceneOf('Point', at, 'none'));
    const alone = uploaded.at(-1);
    uploaded.length = 0;
    settle(sceneOf('Point', at, 'layer'));
    expect(alone).toBeDefined();
    expect(uploaded.at(-1)).toEqual(alone);
  });

  it('has the rows packed again when it changes, and another key of the metadata does not', () => {
    const [type, geometry] = STROKED[0];
    const instance = sceneOf(type, geometry, 'layer');
    settle(instance);
    const uploaded = watchUploads();
    instance.draw.layers.update(LAYER, { metadata: { [ZOOM]: 12, note: 'x' } });
    settle(instance);
    expect(uploaded).toEqual([]);
    instance.draw.layers.update(LAYER, { metadata: { [ZOOM]: 9, note: 'x' } });
    settle(instance);
    expect(uploaded.at(-1)?.slice(1, 3)).toEqual([9, 1]);
    instance.draw.layers.update(LAYER, { metadata: { note: 'x' } });
    settle(instance);
    expect(uploaded.at(-1)?.slice(1, 3)).toEqual([0, 0]);
  });
});
