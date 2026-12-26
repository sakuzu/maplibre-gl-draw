// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.sketches`, `draw.rendered` and `draw.drag` on a real instance
 *
 * - An input of the wrong shape is refused with `invalidInput` by the functions of the writes it
 *   shows (the same input refused by `features.translate`, `rotate`, `scale` and `update`), and a
 *   refused `add` changes nothing (a sketch added again and refused stays as it was)
 * - The three kinds draw what the writes they show write
 * - `rendered.get` is the feature with the sketches applied, `undefined` when it is not there or
 *   not drawn; `getMany(ids)[i]` is `get(ids[i])`
 * - `drag.remove` takes features or vertices out of the drag going on
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draw, IdSet, SketchEdit, SketchInput, TransformOperation } from '../../index.js';
import { createCountedInstance, createSyntheticDrag, MAP_STUB_ZOOM } from '../../test-utils.js';
import { makeIdSet } from './id-set.js';

type Position = [number, number];

/** A line from (0, 0) to (1, 0) to (2, 0) */
const LINE = {
  type: 'LineString' as const,
  coordinates: [
    [0, 0],
    [1, 0],
    [2, 0],
  ],
};

/** Builds an instance with the lines `a` and `b`, the point `p` and the circle `c` in layer L */
function scene() {
  const instance = createCountedInstance({}, { zoom: MAP_STUB_ZOOM });
  const { draw } = instance;
  draw.options.update({ snapping: { enabled: false } });
  draw.layers.create({ id: 'L', name: 'L' });
  draw.layers.setActive('L');
  draw.features.createMany([
    { id: 'a', type: 'LineString', geometry: LINE },
    {
      id: 'b',
      type: 'LineString',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 1],
          [1, 1],
        ],
      },
    },
    { id: 'p', type: 'Point', geometry: { type: 'Point', coordinates: [3, 3] } },
    {
      id: 'c',
      type: 'Circle',
      geometry: { type: 'Point', coordinates: [0, -2] },
      properties: { 'maplibre-gl-draw:radiusMeters': 1000 },
    },
  ]);
  return instance;
}

let draws: Draw[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  for (const draw of draws) draw.destroy();
  draws = [];
  vi.useRealTimers();
});

/** An instance of the scene, destroyed after the test */
function instance() {
  const built = scene();
  draws.push(built.draw);
  return built;
}

const translate: TransformOperation = { kind: 'translate', from: [0, 0], to: [1, 0] };

/** A good input, the base each refused input changes one key of */
const good = (): Record<string, unknown> => ({
  id: 's',
  edit: { kind: 'transform', target: ['a'], operation: { ...translate } },
});

/** The edits of the wrong shape, by the key of the input they are wrong in */
const WRONG_INPUTS: Record<string, unknown> = {
  'an input that is not an object': 3,
  'an input with an unknown key': { ...good(), other: 1 },
  'an ID that is not a string': { ...good(), id: 3 },
  'an ID that starts with the prefix of the library': { ...good(), id: 'maplibre-gl-draw:x' },
  'no edit': { id: 's' },
  'an edit of an unknown kind': { id: 's', edit: { kind: 'other' } },
  'an edit with an unknown key': {
    id: 's',
    edit: { kind: 'transform', target: ['a'], operation: translate, other: 1 },
  },
  'a target that is a number': {
    id: 's',
    edit: { kind: 'transform', target: 3, operation: translate },
  },
  'a target of an ID that is not a string': {
    id: 's',
    edit: { kind: 'transform', target: [3], operation: translate },
  },
  'layerIds that are not an array': {
    id: 's',
    edit: { kind: 'transform', target: { layerIds: 'L' }, operation: translate },
  },
  'exceptIds that are a number': {
    id: 's',
    edit: { kind: 'transform', target: { layerIds: ['L'], exceptIds: 3 }, operation: translate },
  },
  'a target of layers with an unknown key': {
    id: 's',
    edit: { kind: 'transform', target: { layerIds: ['L'], other: 1 }, operation: translate },
  },
  'no operation': { id: 's', edit: { kind: 'transform', target: ['a'] } },
  'an operation of an unknown kind': {
    id: 's',
    edit: { kind: 'transform', target: ['a'], operation: { kind: 'skew' } },
  },
  'a vertices that are not an array': { id: 's', edit: { kind: 'placeVertices', vertices: 3 } },
  'a placement without a feature': {
    id: 's',
    edit: {
      kind: 'placeVertices',
      vertices: [{ vertex: { ring: 0, index: 0 }, position: [0, 0] }],
    },
  },
  'a placement of a wrong vertex': {
    id: 's',
    edit: {
      kind: 'placeVertices',
      vertices: [{ featureId: 'a', vertex: { ring: -1, index: 0 }, position: [0, 0] }],
    },
  },
  'a placement whose position is not finite': {
    id: 's',
    edit: {
      kind: 'placeVertices',
      vertices: [{ featureId: 'a', vertex: { ring: 0, index: 0 }, position: [Number.NaN, 0] }],
    },
  },
  'a placement whose position has one value': {
    id: 's',
    edit: {
      kind: 'placeVertices',
      vertices: [{ featureId: 'a', vertex: { ring: 0, index: 0 }, position: [0] }],
    },
  },
  'a placement whose added is not a boolean': {
    id: 's',
    edit: {
      kind: 'placeVertices',
      vertices: [{ featureId: 'a', vertex: { ring: 0, index: 0 }, position: [0, 0], added: 1 }],
    },
  },
  'a patch of a feature that is not a string': {
    id: 's',
    edit: { kind: 'update', featureId: 3, patch: {} },
  },
  'a look of the wrong kind': { ...good(), style: { strokeWidth: Number.POSITIVE_INFINITY } },
  'a look that is not an object': { ...good(), style: 3 },
  'an isBeingWritten that is not a boolean': { ...good(), isBeingWritten: 'yes' },
};

/** The operations of the wrong shape, each refused by the bulk edit it shows too */
const WRONG_OPERATIONS: Record<string, Record<string, unknown>> = {
  'a move from a position that is not finite': {
    kind: 'translate',
    from: [Number.NaN, 0],
    to: [1, 0],
  },
  'a move to a position of one value': { kind: 'translate', from: [0, 0], to: [1] },
  'a rotation of an angle that is not finite': {
    kind: 'rotate',
    center: [0, 0],
    counterclockwiseDegrees: Number.POSITIVE_INFINITY,
  },
  'a rotation without a center': { kind: 'rotate', counterclockwiseDegrees: 10 },
  'a scaling of a factor of 0': {
    kind: 'scale',
    center: [0, 0],
    eastFactor: 0,
    northFactor: 1,
    sizeFactor: 1,
  },
  'a scaling of a factor below 0': {
    kind: 'scale',
    center: [0, 0],
    eastFactor: 1,
    northFactor: -2,
    sizeFactor: 1,
  },
  'a scaling of a factor that is not finite': {
    kind: 'scale',
    center: [0, 0],
    eastFactor: 1,
    northFactor: 1,
    sizeFactor: Number.NaN,
  },
};

/** The patches of the wrong shape, each refused by `features.update` too */
const WRONG_PATCHES: Record<string, unknown> = {
  'a patch that is not an object': 3,
  'a patch with an unknown key': { other: 1 },
  'a geometry of another type': { geometry: { type: 'Point', coordinates: [0, 0] } },
  'a geometry whose positions have three values in a layer of two': {
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, 0, 1],
        [1, 0, 1],
      ],
    },
  },
  'a geometry with a position that is not finite': {
    geometry: {
      type: 'LineString',
      coordinates: [
        [0, Number.NaN],
        [1, 0],
      ],
    },
  },
  'a look of the wrong kind': { style: { strokeWidth: 'wide' } },
};

const isInvalidInput = expect.objectContaining({ code: 'invalidInput' });

describe('an input of the wrong shape given to sketches.add', () => {
  /** Checks that add refuses an input, and that the list and the sketch before stay */
  function refuses(draw: Draw, input: unknown): void {
    const before = draw.sketches.add({
      id: 's',
      edit: { kind: 'transform', target: ['b'], operation: { ...translate } },
    });
    const list = draw.sketches.list();
    expect(() => draw.sketches.add(input as SketchInput)).toThrow(isInvalidInput);
    expect(draw.sketches.list()).toEqual(list);
    expect(draw.sketches.get('s')).toBe(before);
  }

  for (const [name, input] of Object.entries(WRONG_INPUTS)) {
    it(`is refused: ${name}`, () => {
      refuses(instance().draw, input);
    });
  }

  for (const [name, operation] of Object.entries(WRONG_OPERATIONS)) {
    it(`is refused, as the bulk edit refuses it: ${name}`, async () => {
      const { draw } = instance();
      refuses(draw, { id: 's', edit: { kind: 'transform', target: ['a'], operation } });
      const { kind, ...rest } = operation;
      const write =
        kind === 'translate'
          ? draw.features.translate(['a'], rest as never)
          : kind === 'rotate'
            ? draw.features.rotate(['a'], rest as never)
            : draw.features.scale(['a'], rest as never);
      await expect(write).rejects.toEqual(isInvalidInput);
    });
  }

  for (const [name, patch] of Object.entries(WRONG_PATCHES)) {
    it(`is refused, as features.update refuses it: ${name}`, () => {
      const { draw } = instance();
      refuses(draw, { id: 's', edit: { kind: 'update', featureId: 'a', patch } });
      expect(() => draw.features.update('a', patch as never)).toThrow(isInvalidInput);
    });
  }

  it('is not refused for a key of the look the library does not know, which it keeps', () => {
    const { draw } = instance();
    const sketch = draw.sketches.add({
      ...good(),
      style: { strokeColor: '#ff0000', glow: 3 },
    } as unknown as SketchInput);
    expect(sketch.style).toEqual({ strokeColor: '#ff0000', glow: 3 });
    // Handed to the renderers with the feature as drawn
    expect(draw.rendered.get('a')?.style).toEqual({ strokeColor: '#ff0000', glow: 3 });
  });

  it('is not refused for a patch of a feature that is not there, which it draws nothing for', () => {
    const { draw } = instance();
    draw.sketches.add({
      id: 's',
      edit: { kind: 'update', featureId: 'none', patch: { properties: { x: 1 } } },
    });
    expect(draw.rendered.get('none')).toBeUndefined();
  });

  const WRONG_ABSENT_GEOMETRIES = {
    'a position that is not finite': {
      type: 'LineString',
      coordinates: [
        [Number.NaN, 0],
        [1, 0],
      ],
    },
    'a number in place of a geometry': 3,
    'a geometry of an unknown kind': { type: 'Curve', coordinates: [0, 0] },
    'positions of different numbers of values': {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 0, 2],
      ],
    },
    'a ring that is not closed': {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
      ],
    },
  };
  for (const [name, geometry] of Object.entries(WRONG_ABSENT_GEOMETRIES)) {
    it(`is refused for a patch of a feature that is not there: ${name}`, () => {
      refuses(instance().draw, {
        id: 's',
        edit: { kind: 'update', featureId: 'later', patch: { geometry } },
      });
    });
  }

  it('draws the geometry of a patch of a feature not there yet only when it fits the feature that comes', () => {
    const { draw } = instance();
    const line = {
      type: 'LineString' as const,
      coordinates: [
        [5, 5],
        [6, 6],
      ],
    };
    draw.sketches.add({
      id: 'line',
      edit: { kind: 'update', featureId: 'later', patch: { geometry: line } },
    });
    draw.sketches.add({
      id: 'point',
      edit: {
        kind: 'update',
        featureId: 'other',
        patch: { geometry: { type: 'Point', coordinates: [7, 7] } },
      },
    });
    // A point comes for the line given, and a point for the point given
    draw.features.create({
      id: 'later',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    draw.features.create({
      id: 'other',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [1, 1] },
    });
    expect(draw.rendered.get('later')?.geometry).toEqual({ type: 'Point', coordinates: [1, 1] });
    expect(draw.rendered.get('other')?.geometry).toEqual({ type: 'Point', coordinates: [7, 7] });
  });
});

describe('the sketches of draw.sketches', () => {
  it('get an ID made when none is given, and list those of the select mode', () => {
    const { draw, engine } = instance();
    const sketch = draw.sketches.add({
      edit: { kind: 'transform', target: ['a'], operation: { ...translate } },
    });
    expect(typeof sketch.id).toBe('string');
    expect(draw.sketches.get(sketch.id)).toBe(sketch);

    draw.selection.set('feature', ['p']);
    const drag = createSyntheticDrag(engine);
    drag.start([3, 3]);
    drag.move([3.1, 3]);
    const ids = draw.sketches.list().map((s) => s.id);
    expect(ids[0]).toBe(sketch.id);
    expect(ids).toHaveLength(2);
    expect(ids[1].startsWith('maplibre-gl-draw:')).toBe(true);
    drag.end([3.2, 3]);
  });

  it('stay once the extension that added them is removed', () => {
    const { draw } = instance();
    draw.extensions.plugins.add({
      name: 'adds',
      onAdd: (ctx) => {
        ctx.draw.sketches.add({
          id: 'kept',
          edit: { kind: 'transform', target: ['a'], operation: { ...translate } },
        });
      },
    });
    draw.extensions.plugins.remove('adds');
    expect(draw.sketches.list().map((s) => s.id)).toEqual(['kept']);
  });

  it('remove one of the select mode too, and say false for no such ID', () => {
    const { draw, engine } = instance();
    draw.selection.set('feature', ['p']);
    const drag = createSyntheticDrag(engine);
    drag.start([3, 3]);
    drag.move([3.1, 3]);
    const [own] = draw.sketches.list();
    expect(draw.sketches.remove(own.id)).toBe(true);
    expect(draw.sketches.remove(own.id)).toBe(false);
    expect(draw.sketches.remove(3 as never)).toBe(false);
    drag.end([3.2, 3]);
  });
});

/** The geometry a feature has once a write ran (its promise and the timers it waits for) */
async function afterWrite(draw: Draw, id: string, write: () => unknown): Promise<unknown> {
  const done = write();
  await vi.runAllTimersAsync();
  await done;
  return draw.features.get(id)?.geometry;
}

describe('the three kinds of sketches', () => {
  const OPERATIONS: Record<string, TransformOperation> = {
    'a move': translate,
    'a rotation': { kind: 'rotate', center: [0.5, 0.5], counterclockwiseDegrees: 30 },
    'a scaling': {
      kind: 'scale',
      center: [0.5, 0.5],
      eastFactor: 2,
      northFactor: 0.5,
      sizeFactor: 1,
    },
  };
  for (const [name, operation] of Object.entries(OPERATIONS)) {
    for (const target of ['IDs', 'a set', 'layers'] as const) {
      it(`draw ${name} of ${target} as the bulk edit writes it`, async () => {
        const { draw } = instance();
        const edit: SketchEdit = {
          kind: 'transform',
          target:
            target === 'IDs'
              ? ['a', 'b']
              : target === 'a set'
                ? makeIdSet(['a', 'b'])
                : { layerIds: ['L'], exceptIds: ['p', 'c'] },
          operation: { ...operation } as never,
        };
        draw.sketches.add({ id: 's', edit });
        const drawn = draw.rendered.getMany(['a', 'b']).map((feature) => feature?.geometry);
        draw.sketches.remove('s');
        const { kind, ...rest } = operation;
        const written = [];
        const write =
          kind === 'translate'
            ? () => draw.features.translate(['a', 'b'], rest as never)
            : kind === 'rotate'
              ? () => draw.features.rotate(['a', 'b'], rest as never)
              : () => draw.features.scale(['a', 'b'], rest as never);
        written.push(await afterWrite(draw, 'a', write));
        written.push(draw.features.get('b')?.geometry);
        expect(drawn).toEqual(written);
        // The feature left out is drawn as the document holds it
        expect(draw.rendered.get('p')).toEqual(draw.features.get('p'));
      });
    }
  }

  it('draw the vertices named placed, and only those', () => {
    const { draw } = instance();
    draw.sketches.add({
      id: 's',
      edit: {
        kind: 'placeVertices',
        vertices: [
          { featureId: 'a', vertex: { ring: 0, index: 1 }, position: [1, 5] },
          { featureId: 'a', vertex: { ring: 0, index: 2 }, position: [9, 9], added: true },
        ],
      },
    });
    expect(draw.rendered.get('a')?.geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 5],
        [9, 9],
        [2, 0],
      ],
    });
    expect(draw.rendered.get('b')).toEqual(draw.features.get('b'));
  });

  it('leave out a placement of a vertex or a feature that is not there', () => {
    const { draw } = instance();
    draw.sketches.add({
      id: 's',
      edit: {
        kind: 'placeVertices',
        vertices: [
          { featureId: 'a', vertex: { ring: 0, index: 99 }, position: [1, 5] },
          { featureId: 'none', vertex: { ring: 0, index: 0 }, position: [1, 5] },
        ],
      },
    });
    expect(draw.rendered.get('a')).toEqual(draw.features.get('a'));
    expect(draw.rendered.get('none')).toBeUndefined();
  });

  it('draw a patch put over the feature as features.update writes it', () => {
    const { draw } = instance();
    const patch = {
      geometry: {
        type: 'LineString' as const,
        coordinates: [
          [5, 5],
          [6, 6],
        ],
      },
      properties: { name: 'x' },
      style: { strokeColor: '#00ff00' },
    };
    draw.sketches.add({ id: 's', edit: { kind: 'update', featureId: 'a', patch } });
    const drawn = draw.rendered.get('a');
    draw.sketches.remove('s');
    draw.features.update('a', patch);
    expect(drawn).toEqual(draw.features.get('a'));
  });

  it('give the features as drawn read in drag.changed the move of that event', () => {
    const { draw, engine } = instance();
    draw.selection.set('feature', ['p']);
    const seen: { drawn: unknown; expected: unknown }[] = [];
    draw.on('drag.changed', ({ operation }) => {
      const drawn = draw.rendered.get('p')?.geometry;
      // The move of the event, applied to the point as the document holds it
      const point = draw.features.get('p')?.geometry as GeoJSON.Point;
      const [x, y] = point.coordinates;
      const t = operation as { kind: string; from: Position; to: Position };
      seen.push({
        drawn,
        expected:
          t.kind === 'translate'
            ? { type: 'Point', coordinates: [x + t.to[0] - t.from[0], y + t.to[1] - t.from[1]] }
            : null,
      });
    });
    const drag = createSyntheticDrag(engine);
    drag.start([3, 3]);
    drag.move([3.1, 3]);
    drag.move([3.2, 3.1]);
    drag.end([3.2, 3.1]);
    expect(seen).toHaveLength(2);
    for (const { drawn, expected } of seen) {
      const [dx, dy] = (drawn as GeoJSON.Point).coordinates;
      const [ex, ey] = (expected as GeoJSON.Point).coordinates;
      expect(dx).toBeCloseTo(ex, 9);
      expect(dy).toBeCloseTo(ey, 9);
    }
  });
});

describe('draw.rendered', () => {
  /** The states of the features asked for, each made on the scene before the reads */
  const STATES: Record<string, (draw: Draw) => { id: string; drawn: boolean }> = {
    'a feature drawn moved': (draw) => {
      draw.sketches.add({
        id: 's',
        edit: { kind: 'transform', target: ['a'], operation: { ...translate } },
      });
      return { id: 'a', drawn: true };
    },
    'a feature not there': () => ({ id: 'none', drawn: false }),
    'a feature hidden in the document': (draw) => {
      draw.features.update('a', { visible: false });
      return { id: 'a', drawn: false };
    },
    'a feature of a hidden group': (draw) => {
      draw.groups.create({ id: 'g', featureIds: ['a'] });
      draw.groups.update('g', { visible: false });
      return { id: 'a', drawn: false };
    },
    'a feature of a hidden layer': (draw) => {
      draw.layers.update('L', { visible: false });
      return { id: 'a', drawn: false };
    },
    'a feature hidden on this client': (draw) => {
      draw.hidden.add('a');
      return { id: 'a', drawn: false };
    },
    'a feature a patch drawn over it hides': (draw) => {
      draw.sketches.add({
        id: 's',
        edit: { kind: 'update', featureId: 'a', patch: { visible: false } },
      });
      return { id: 'a', drawn: false };
    },
    // A feature the document hides is drawn by no sketch
    'a hidden feature a patch drawn over it would show': (draw) => {
      draw.features.update('a', { visible: false });
      draw.sketches.add({
        id: 's',
        edit: { kind: 'update', featureId: 'a', patch: { visible: true } },
      });
      return { id: 'a', drawn: false };
    },
    'a locked feature': (draw) => {
      draw.features.update('a', { locked: true });
      draw.sketches.add({
        id: 's',
        edit: { kind: 'transform', target: ['a'], operation: { ...translate } },
      });
      return { id: 'a', drawn: true };
    },
    'a feature of exceptIds': (draw) => {
      draw.sketches.add({
        id: 's',
        edit: {
          kind: 'transform',
          target: { layerIds: ['L'], exceptIds: ['a'] },
          operation: { ...translate },
        },
      });
      return { id: 'a', drawn: true };
    },
  };

  for (const [name, make] of Object.entries(STATES)) {
    it(`gives the same answer for ${name} from get and from getMany`, () => {
      const { draw } = instance();
      const { id, drawn } = make(draw);
      const one = draw.rendered.get(id);
      expect(one === undefined, 'undefined').toBe(!drawn);
      // The same ID twice, a missing ID and another feature around it
      const many = draw.rendered.getMany([id, 'none', id, 'b']);
      expect(many).toEqual([one, undefined, one, draw.rendered.get('b')]);
      expect(draw.rendered.getMany([])).toEqual([]);
    });
  }

  it('leaves the features of the document as they are', () => {
    const { draw } = instance();
    draw.sketches.add({
      id: 's',
      edit: { kind: 'transform', target: ['a'], operation: { ...translate } },
    });
    expect(draw.features.get('a')?.geometry).toEqual(LINE);
    expect(draw.rendered.get('a')?.geometry).not.toEqual(LINE);
  });

  it('draws a locked feature as the document holds it', () => {
    const { draw } = instance();
    draw.features.update('a', { locked: true });
    draw.sketches.add({
      id: 's',
      edit: { kind: 'transform', target: ['a'], operation: { ...translate } },
    });
    expect(draw.rendered.get('a')).toEqual(draw.features.get('a'));
  });

  it('refuses IDs that are not an array', () => {
    const { draw } = instance();
    expect(() => draw.rendered.getMany('a' as never)).toThrow(isInvalidInput);
  });
});

/** The drags of `draw.drag.remove`, by what is selected and where it is pressed and moved */
const DRAGS = {
  'a move': {
    selected: ['a', 'b'],
    vertex: null,
    path: [
      [1, 0],
      [1.1, 0],
      [1.2, 0],
    ],
  },
  'a resize': {
    selected: ['a', 'b'],
    vertex: null,
    path: [
      [2.1, 1.1],
      [2.2, 1.2],
      [2.3, 1.3],
    ],
  },
  'a drag of a vertex': {
    selected: ['a'],
    vertex: { ring: 0, index: 1 },
    path: [
      [1, 0],
      [1.1, 0.1],
      [1.2, 0.2],
    ],
  },
  'a drag of the radius of a circle': {
    selected: ['c'],
    vertex: null,
    path: [
      [0.0064, -2.0064],
      [0.008, -2.008],
      [0.009, -2.009],
    ],
  },
} as const;

/** What is taken out, by the features of the drag */
const TAKEN = {
  'a part of its features': (ids: readonly string[]) => (ids.length > 1 ? [ids[0]] : null),
  'all of its features': (ids: readonly string[]) => [...ids],
  'a feature not in it': () => ['p'],
  'a set of its features': (ids: readonly string[]) => makeIdSet(ids),
  'a vertex of a feature': () => ({ featureId: 'a', vertices: [{ ring: 0, index: 1 }] }),
} as const;

describe('draw.drag.remove', () => {
  for (const [dragName, { selected, vertex, path }] of Object.entries(DRAGS)) {
    for (const [takenName, take] of Object.entries(TAKEN)) {
      it(`takes ${takenName} out of ${dragName}`, async () => {
        const { draw, engine } = instance();
        draw.selection.set('feature', [...selected]);
        if (vertex) draw.vertexSelection.set('a', [vertex]);
        let started: string[] = [];
        let changed: string[] | null = null;
        let ended: { featureIds: string[]; cancelled: boolean } | null = null;
        let operationId = -1;
        draw.on('drag.started', (payload) => {
          started = payload.featureIds.toArray();
          operationId = payload.operationId;
        });
        draw.on('drag.changed', ({ featureIds }) => {
          changed = featureIds.toArray();
        });
        draw.on('drag.ended', ({ featureIds, cancelled }) => {
          ended = { featureIds: featureIds.toArray(), cancelled };
        });
        const written = new Set<string>();
        draw.document.subscribe((change) => {
          if (change.operationId !== operationId) return;
          for (const id of change.features.updated.iterate()) written.add(id);
        });
        const [from, first, last] = path as unknown as readonly Position[];
        const drag = createSyntheticDrag(engine);
        drag.start(from);
        drag.move(first);
        const target = take(started);
        if (target === null) return;
        const ids =
          Array.isArray(target) || 'count' in target
            ? Array.isArray(target)
              ? (target as string[])
              : (target as IdSet).toArray()
            : null;
        // A vertex is taken out of a drag of vertices only; a feature only of a drag it is in
        const expected =
          ids === null ? dragName === 'a drag of a vertex' : ids.some((id) => started.includes(id));
        expect(draw.drag.remove(target as never)).toBe(expected);
        const left =
          ids === null ? (expected ? [] : started) : started.filter((id) => !ids.includes(id));
        for (const id of started) {
          const isLeft = left.includes(id);
          // A feature taken out is drawn as the document holds it
          if (!isLeft) expect(draw.rendered.get(id), id).toEqual(draw.features.get(id));
        }
        drag.move(last);
        drag.end(last);
        await vi.runAllTimersAsync();
        await draw.waitForWrites();
        expect(ended).not.toBeNull();
        const end = ended as unknown as { featureIds: string[]; cancelled: boolean };
        if (left.length === 0) {
          expect(end.cancelled).toBe(true);
          expect([...written]).toEqual([]);
        } else {
          expect(end.featureIds.sort()).toEqual([...left].sort());
          if (changed) expect([...(changed as string[])].sort()).toEqual([...left].sort());
          for (const id of written) expect(left).toContain(id);
        }
        expect(draw.sketches.list()).toEqual([]);
      });
    }
  }

  for (const kind of ['layer', 'group'] as const) {
    it(`says false and tells nothing for features a drag of a ${kind} does not change`, () => {
      const { draw, engine } = instance();
      draw.layers.create({ id: 'M', name: 'M' });
      draw.features.create({
        id: 'x',
        type: 'Point',
        layerId: 'M',
        geometry: { type: 'Point', coordinates: [5, 5] },
      });
      draw.features.create({
        id: 'lk',
        type: 'Point',
        layerId: 'L',
        geometry: { type: 'Point', coordinates: [0.5, 0.5] },
        locked: true,
      });
      draw.groups.create({ id: 'g', featureIds: ['a', 'b', 'lk'] });
      draw.selection.set(kind, [kind === 'layer' ? 'L' : 'g']);
      let changes = 0;
      draw.on('drag.changed', () => {
        changes += 1;
      });
      const drag = createSyntheticDrag(engine);
      drag.start([1, 0]);
      drag.move([1.1, 0]);
      // A feature created in the layer once the drag started is not one it changes either
      draw.features.create({
        id: 'later',
        type: 'Point',
        layerId: 'L',
        geometry: { type: 'Point', coordinates: [0.2, 0.2] },
      });
      const before = changes;
      for (const id of ['x', 'lk', 'later', 'none']) {
        expect(draw.drag.remove([id]), id).toBe(false);
      }
      expect(changes).toBe(before);
      expect(draw.drag.remove(['a'])).toBe(true);
      expect(changes).toBe(before + 1);
      // Taken out once: not in it any more
      expect(draw.drag.remove(['a'])).toBe(false);
      drag.end([1.2, 0]);
    });
  }

  it('called from a listener of drag.changed, reaches the later listeners after that event', () => {
    const { draw, engine } = instance();
    draw.selection.set('feature', ['a', 'b']);
    let removed = false;
    draw.on('drag.changed', () => {
      if (removed) return;
      removed = true;
      draw.drag.remove(['a']);
    });
    const seen: string[][] = [];
    draw.on('drag.changed', ({ featureIds }) => {
      seen.push(featureIds.toArray().sort());
    });
    const drag = createSyntheticDrag(engine);
    drag.start([1, 0]);
    drag.move([1.1, 0]);
    expect(seen).toEqual([['a', 'b'], ['b']]);
    drag.end([1.2, 0]);
  });

  it('called from a listener of drag.started, reaches the later listeners after drag.started', () => {
    const { draw, engine } = instance();
    draw.selection.set('feature', ['a', 'b']);
    draw.on('drag.started', () => {
      draw.drag.remove(['a', 'b']);
    });
    const seen: string[] = [];
    for (const name of ['drag.started', 'drag.changed', 'drag.ended'] as const) {
      draw.on(name, () => {
        seen.push(name);
      });
    }
    const drag = createSyntheticDrag(engine);
    drag.start([1, 0]);
    drag.move([1.1, 0]);
    drag.end([1.2, 0]);
    expect(seen).toEqual(['drag.started', 'drag.ended']);
  });

  it('says false with no drag going on', () => {
    const { draw } = instance();
    expect(draw.drag.remove(['a'])).toBe(false);
  });

  const WRONG = {
    'a number': 3,
    'an array of numbers': [3],
    'a vertex target without its vertices': { featureId: 'a' },
    'a vertex target of a wrong vertex': { featureId: 'a', vertices: [{ ring: -1, index: 0 }] },
    'a vertex target with an unknown key': { featureId: 'a', vertices: [], other: 1 },
  };
  for (const [name, target] of Object.entries(WRONG)) {
    it(`refuses ${name}`, () => {
      const { draw } = instance();
      expect(() => draw.drag.remove(target as never)).toThrow(isInvalidInput);
    });
  }
});

describe('a sketch over a locked feature', () => {
  const LOCKS = {
    'the feature': (draw: Draw) => draw.features.update('a', { locked: true }),
    'its group': (draw: Draw) => {
      draw.groups.create({ id: 'g', featureIds: ['a'] });
      draw.groups.update('g', { locked: true });
    },
    'its layer': (draw: Draw) => draw.layers.update('L', { locked: true }),
  };
  const EDITS: Record<string, SketchEdit> = {
    'a move': { kind: 'transform', target: ['a'], operation: translate },
    'vertices placed': {
      kind: 'placeVertices',
      vertices: [{ featureId: 'a', vertex: { ring: 0, index: 0 }, position: [5, 5] }],
    },
    'a patch': {
      kind: 'update',
      featureId: 'a',
      patch: {
        geometry: {
          type: 'LineString',
          coordinates: [
            [5, 5],
            [6, 6],
          ],
        },
      },
    },
  };
  for (const adder of ['the select mode', 'the code outside'] as const) {
    for (const [lockName, lock] of Object.entries(LOCKS)) {
      for (const [editName, edit] of Object.entries(EDITS)) {
        it(`draws it as the document holds it: ${adder}, ${lockName} locked, ${editName}`, () => {
          const { draw, engine } = instance();
          const add = () =>
            adder === 'the code outside'
              ? draw.sketches.add({ id: 's', edit })
              : engine.sketches.put({
                  id: 'maplibre-gl-draw:drag',
                  edit,
                  drag: { operationId: 1, rows: null },
                });
          // Locked before the sketch is added, and after
          lock(draw);
          add();
          const drawn = draw.rendered.get('a');
          expect(drawn, 'drawn, not hidden').toBeDefined();
          expect(drawn).toEqual(draw.features.get('a'));
          expect(engine.drawn.drawsElsewhere('a')).toBe(false);
        });
      }
    }
  }
});

describe('the features a sketch names that are not drawn', () => {
  const add = (draw: Draw) =>
    draw.sketches.add({
      id: 's',
      edit: { kind: 'transform', target: ['a', 'later'], operation: translate },
    });
  it('leave out a feature deleted, hidden or not there, and draw it once it is there', () => {
    const { draw } = instance();
    add(draw);
    draw.features.delete('b');
    draw.features.update('a', { visible: false });
    expect(draw.rendered.getMany(['a', 'b', 'later'])).toEqual([undefined, undefined, undefined]);
    draw.features.update('a', { visible: true });
    draw.features.create({
      id: 'later',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0, 0] },
    });
    const later = draw.rendered.get('later')?.geometry as GeoJSON.Point;
    const [x, y] = later.coordinates;
    expect(x).toBeCloseTo(1, 6);
    expect(y).toBeCloseTo(0, 6);
    expect(draw.rendered.get('a')?.geometry).not.toEqual(LINE);
  });

  it('draw their features moved while the document is read-only', () => {
    const { draw } = instance();
    draw.setReadOnly(true);
    add(draw);
    const line = draw.rendered.get('a')?.geometry as GeoJSON.LineString;
    const [first] = line.coordinates;
    expect(first[0]).toBeCloseTo(1, 6);
    expect(first[1]).toBeCloseTo(0, 6);
  });
});
