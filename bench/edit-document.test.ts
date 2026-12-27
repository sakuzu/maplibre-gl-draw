// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The parts of the editing benchmark that run without a map: the documents it makes and the
// list of its scenes (`npx vitest run --root bench`). The measurements are not tested.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  countFromSearch,
  DEFAULT_COUNT,
  DEFAULT_SCENE_LIMIT_MS,
  dashedFromSearch,
  EDIT_COUNTS,
  featureIdsOf,
  gridOf,
  heightsFromSearch,
  LAYER_ID,
  MAX_COUNT,
  makeAntimeridianDocument,
  makeDocument,
  makeEmptyDocument,
  makeFeatureCollection,
  runLimitFromSearch,
  sceneLimitFromSearch,
} from './edit-document';
import { SCENES } from './edit-scenes';

describe('the scenes', () => {
  it('each has a name, a label and the functions it runs', () => {
    expect(SCENES.length).toBeGreaterThan(0);
    for (const scene of SCENES) {
      expect(scene.name).toMatch(/^[A-Za-z]+$/);
      expect(scene.label.length).toBeGreaterThan(0);
      expect(typeof scene.prepare).toBe('function');
      expect(typeof scene.run).toBe('function');
    }
  });

  it('have names of their own', () => {
    const names = SCENES.map((scene) => scene.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('are the scenes the library has the calls for, in the order of the page', () => {
    expect(SCENES.map((scene) => scene.name)).toEqual([
      'open',
      'pan',
      'zoom',
      'panWithSketch',
      'panCompanioned',
      'panInterleaved',
      'panTerrain',
      'panAntimeridian',
      'selectAll',
      'selectOne',
      'hideOne',
      'clickOne',
      'boxSelect',
      'updateOne',
      'setStyleRule',
      'setBaseStyle',
      'addHigh',
      'updateAll',
      'drag',
      'dragLayer',
      'pressLayer',
      'releaseKept',
      'rotateLayer',
      'scaleLayer',
      'dragUnoutlined',
      'sketchZoomedIn',
      'sketchFewOfMany',
      'dragCompanioned',
      'translateAll',
      'rotateAll',
      'scaleAll',
      'restoreLayerMove',
      'translateLayer',
      'delete',
      'deleteLayerFeatures',
      'deleteLayer',
      'writeLayerFeatures',
      'duplicateLayerFeatures',
      'import',
      'export',
      'stringifyNative',
      'stringifyGeoJSON',
      'iterate',
      'getProperty',
      'storeParts',
      'storeRead',
      'storeMoveBefore',
      'storePages',
      'storeStyleKey',
      'storePropertyKeys',
      'gpuMemory',
    ]);
  });
});

describe('the documents', () => {
  it.each(EDIT_COUNTS)('have the number of features asked for (%i)', (n) => {
    const document = makeDocument(n);
    expect(document.features).toHaveLength(n);
    expect(document.layers?.[0].items).toHaveLength(n);
    expect(makeFeatureCollection(n).features).toHaveLength(n);
    expect(featureIdsOf(n)).toHaveLength(n);
  });

  it('change with the number of features', () => {
    expect(makeDocument(10).features).toHaveLength(10);
    expect(makeDocument(11).features).toHaveLength(11);
  });

  it('hold the features in the order of their IDs, every ID once', () => {
    const n = 1_000;
    const document = makeDocument(n);
    const ids = featureIdsOf(n);
    expect(document.features.map((f) => f.id)).toEqual(ids);
    expect(document.layers?.[0].items).toEqual(ids);
    expect(new Set(ids).size).toBe(n);
    expect(
      makeFeatureCollection(n).features.map((f) => f.properties?.['maplibre-gl-draw:id']),
    ).toEqual(ids);
  });

  it('are half polygons, three in ten lines and the rest points, in one layer', () => {
    const document = makeDocument(1_000);
    const count = (type: string) => document.features.filter((f) => f.type === type).length;
    expect(count('Polygon')).toBe(500);
    expect(count('LineString')).toBe(300);
    expect(count('Point')).toBe(200);
    expect(document.layerOrder).toEqual([LAYER_ID]);
    expect(new Set(document.features.map((f) => f.layerId))).toEqual(new Set([LAYER_ID]));
  });

  it('are the same on every call', () => {
    expect(makeDocument(500)).toEqual(makeDocument(500));
  });

  it('can be empty, with the one layer', () => {
    const document = makeEmptyDocument();
    expect(document.features).toHaveLength(0);
    expect(document.layerOrder).toEqual([LAYER_ID]);
  });
});

describe('the document across the antimeridian', () => {
  const n = 1_000;
  /** The longitudes of the positions of a feature */
  const longitudesOf = (feature: { geometry: unknown }): number[] => {
    const { coordinates } = feature.geometry as { coordinates: unknown[] };
    return (coordinates.flat(2) as number[]).filter((_, i) => i % 2 === 0);
  };

  it('has features on both sides of it in every full row of the grid', () => {
    const { features } = makeAntimeridianDocument(n);
    const { columns } = gridOf(n);
    expect(features).toHaveLength(n);
    const full = Math.floor(n / columns);
    expect(full).toBe(31);
    const inRow = (row: number) => features.slice(row * columns, (row + 1) * columns);
    for (let row = 0; row < full; row++) {
      const west = inRow(row).filter((f) => longitudesOf(f).every((x) => x >= 0));
      const east = inRow(row).filter((f) => longitudesOf(f).every((x) => x < 0));
      expect(west.length, `row ${row}`).toBeGreaterThan(0);
      expect(east.length, `row ${row}`).toBeGreaterThan(0);
    }
    // The last row holds 8 features, all of them west of it
    expect(inRow(full)).toHaveLength(8);
    for (const f of inRow(full)) expect(Math.min(...longitudesOf(f)), f.id).toBeGreaterThan(0);
  });

  it('holds the features of the interleaved document, each moved whole', () => {
    const moved = makeAntimeridianDocument(n);
    const from = makeDocument(n, true);
    const grid = gridOf(n);
    const shift = 180 - (grid.west + grid.east) / 2;
    moved.features.forEach((feature, i) => {
      const before = from.features[i];
      const longitudes = longitudesOf(feature);
      const middle = (Math.min(...longitudes) + Math.max(...longitudes)) / 2;
      expect(Math.abs(middle), feature.id).toBeLessThanOrEqual(180);
      expect({ ...feature, geometry: null }).toEqual({ ...before, geometry: null });
      longitudesOf(before).forEach((x, j) => {
        const turns = (x + shift - longitudes[j]) / 360;
        expect(turns, feature.id).toBeCloseTo(middle < 0 ? 1 : 0, 9);
      });
    });
  });
});

describe('the number of features from the address', () => {
  it('is the default without n', () => {
    expect(countFromSearch('')).toEqual({ n: DEFAULT_COUNT });
  });

  it('is n when it is a whole number in range', () => {
    expect(countFromSearch('?n=100000')).toEqual({ n: 100_000 });
    expect(countFromSearch(`?n=${MAX_COUNT}`)).toEqual({ n: MAX_COUNT });
  });

  it('is an error otherwise', () => {
    for (const value of ['0', '-5', '1.5', 'abc', String(MAX_COUNT + 1)]) {
      expect(countFromSearch(`?n=${value}`)).toHaveProperty('error');
    }
  });
});

describe('the time a scene may run from the address', () => {
  it('is a whole number of milliseconds, or null without it', () => {
    expect(runLimitFromSearch('')).toEqual({ runMs: null });
    expect(runLimitFromSearch('?run=0')).toEqual({ runMs: 0 });
    expect(runLimitFromSearch('?run=500')).toEqual({ runMs: 500 });
  });

  it('gives an error for another value', () => {
    for (const value of ['-1', '1.5', 'abc', '3000000000']) {
      expect(runLimitFromSearch(`?run=${value}`)).toHaveProperty('error');
    }
  });
});

describe('the limit of a scene from the address', () => {
  it('is that of the page without it', () => {
    expect(sceneLimitFromSearch('')).toEqual({ limitMs: DEFAULT_SCENE_LIMIT_MS });
    expect(sceneLimitFromSearch('?limit=&run=0')).toEqual({ limitMs: DEFAULT_SCENE_LIMIT_MS });
  });

  it('reads a whole number of milliseconds', () => {
    expect(sceneLimitFromSearch('?limit=60000')).toEqual({ limitMs: 60_000 });
  });

  it('gives an error for another value', () => {
    for (const value of ['0', '-1', '1.5', 'abc', '3000000000']) {
      expect(sceneLimitFromSearch(`?limit=${value}`)).toHaveProperty('error');
    }
  });
});

describe('the documents with heights in the address', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('are read from the address', () => {
    expect(heightsFromSearch('')).toEqual({ heights: 'none' });
    expect(heightsFromSearch('?n=10&heights=some')).toEqual({ heights: 'some' });
    expect(heightsFromSearch('?heights=1')).toHaveProperty('error');
  });

  it.each([
    ['all', 1],
    ['some', 100],
  ])('have one at each position of the features asked for (%s)', (heights, step) => {
    const flat = makeDocument(1_000);
    vi.stubGlobal('location', { search: `?heights=${heights}` });
    for (const make of [makeDocument, makeAntimeridianDocument]) {
      make(1_000).features.forEach((feature, i) => {
        const high = i % step === 0;
        expect(feature.axes, feature.id).toEqual(high ? { z: 'unknown' } : undefined);
        const text = JSON.stringify(feature.geometry);
        const positions = text.match(/\[[-\d.e]+(,[-\d.e]+)+\]/g) ?? [];
        expect(positions.length).toBeGreaterThan(0);
        for (const p of positions) expect(JSON.parse(p)).toHaveLength(high ? 3 : 2);
      });
    }
    expect(makeDocument(1_000).features[1].id).toBe(flat.features[1].id);
  });
});

describe('the documents with dash=1 in the address', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The document of the page with an address */
  function documentAt(search: string, n: number, interleaved = false) {
    vi.stubGlobal('location', { search });
    try {
      return makeDocument(n, interleaved);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  const isDashed = (feature: { style: unknown }) =>
    JSON.stringify(feature.style) === JSON.stringify({ lineStyle: 'dashed' });

  it('is read from the address', () => {
    expect(dashedFromSearch('?dash=1')).toBe(true);
    expect(dashedFromSearch('?n=1000&dash=1')).toBe(true);
    expect(dashedFromSearch('')).toBe(false);
    expect(dashedFromSearch('?dash=0')).toBe(false);
  });

  it.each([false, true])(
    'dash one polygon in ten and one line in ten, each kind counted apart, and no point (interleaved: %s)',
    (interleaved) => {
      const document = documentAt('?dash=1', 1_000, interleaved);
      const seen: Record<string, number> = { Polygon: 0, LineString: 0, Point: 0 };
      let dashed = 0;
      for (const feature of document.features) {
        const number = seen[feature.type]++;
        const expected = feature.type !== 'Point' && number % 10 === 0;
        expect(isDashed(feature), feature.id).toBe(expected);
        if (!expected) expect(feature.style, feature.id).toEqual({});
        if (expected) dashed++;
      }
      // 50 polygons in 500 and 30 lines in 300
      expect(dashed).toBe(80);
    },
  );

  it.each([1_000, 2_000, 20_000])(
    'dash the features that are not points whose number is a multiple of 10, for %i features one kind after the other',
    (n) => {
      const document = documentAt('?dash=1', n);
      document.features.forEach((feature, i) => {
        expect(isDashed(feature), feature.id).toBe(feature.type !== 'Point' && i % 10 === 0);
      });
    },
  );

  it('are the documents of before without it, to the byte', () => {
    /** The length of the text of a value and its FNV-1a hash */
    const fingerprint = (value: unknown): string => {
      const text = JSON.stringify(value);
      let hash = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      return `${text.length}:${hash.toString(16).padStart(8, '0')}`;
    };
    expect(fingerprint(makeDocument(1_000))).toBe('327508:5d8d7223');
    expect(fingerprint(makeDocument(1_000, true))).toBe('327306:9cf4e053');
    expect(fingerprint(makeDocument(2_000))).toBe('705639:4f3b6a0a');
    expect(fingerprint(documentAt('?n=1000', 1_000))).toBe(fingerprint(makeDocument(1_000)));
  });
});
