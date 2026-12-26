// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The hits and the snapping of a real instance read the features as they are drawn: one table of
 * the kinds of sketches, the ways a point is hit or snapped to, who adds the sketch and the state
 * of the feature
 *
 * The ways a point is hit or snapped to are the click, the box selection, the snapping of the
 * pointer, the hit test and the snap of the context of a mode, of a plugin, and of that plugin from
 * the `onDrag` of a handle it added while it is dragged, and the tests of the extensions.
 *
 * The shape expected is the one `draw.rendered.get` gives (the shapes as they are drawn, which the
 * tests of the sketches check against the writes): a point is hit when it lies in that shape, and
 * snapped to when it is near one of its vertices. So a feature a sketch draws elsewhere is hit
 * where it is drawn and not where the document holds it, a feature drawn as the document holds it
 * (locked, left out, written after the mark, created after a sketch of a drag) is hit where the
 * document holds it, and a feature the patch of a sketch hides is hit nowhere. A box selection
 * takes no locked feature, and a snap of this client leaves out the features the move of its own
 * drag draws. The extension's tests of a type that overrides a built-in one (its `hitTest`,
 * `boxSelect` and `listSnapCandidates`) and of a companion are given the feature as it is drawn, and
 * test it as the table does. Every combination is run, also those where the sketch cannot draw
 * the feature elsewhere (a radius on a point), which then is hit where the document holds it.
 *
 * A box that holds the feature wholly where the document holds it takes it only where it is drawn
 * (a feature a sketch draws round the box included, whose row the box holds wholly), and a feature
 * the patch of a sketch hides is taken by no box.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { PointBoxSelectionStrategy } from '../../dispatcher/hit-test/box-strategies.js';
import type {
  Feature,
  FeatureTypeDefinition,
  Hit,
  IdSet,
  ModeContext,
  PluginContext,
  SketchEdit,
  SnapResult,
} from '../../index.js';
import type { EngineModeContext } from '../../modes/handler.js';
import { queryFeaturesInBox } from '../../modes/select/box-selection.js';
import type { BoxSelection } from '../../store/types.js';
import {
  createCountedInstance,
  createSyntheticDrag,
  createTestDocument,
} from '../../test-utils.js';
import type { DrawnIndex } from './drawn-hits.js';

type Instance = ReturnType<typeof createCountedInstance>;

const instances: Instance[] = [];

afterEach(() => {
  for (const instance of instances.splice(0)) instance.draw.destroy();
});

const RADIUS = 'maplibre-gl-draw:radiusMeters';
/** Meters per degree along the equator, as the circle tests of this file read them */
const METERS_PER_DEGREE = 111_320;
/** Degrees per pixel of the map stub (one degree is one hundred pixels) */
const PX = 0.01;
/**
 * How far from a vertex the pointer is put, in degrees: within the tolerance of snapping, which
 * reads the pixels at the zoom of the map stub (10 pixels are about 0.007 degrees there)
 */
const NEAR = 0.002;
/** How near a vertex the pointer snaps to it, in degrees (below the tolerance of snapping) */
const SNAP_REACH = 0.005;

/** The kinds of sketches, and the kinds put together (`stacked`: a patch and a move) */
const KINDS = [
  'translate',
  'rotate',
  'scale',
  'placeVertices',
  'patch shape',
  'patch radius',
  'stacked',
] as const;
type Kind = (typeof KINDS)[number];

/** The shapes of the feature: an area or a line (a circle for a radius), or a point */
const SHAPES = ['area', 'point'] as const;
type Shape = (typeof SHAPES)[number];

/** Who adds the sketches: a drag of the select mode of this client, or an extension */
const ADDERS = ['drag', 'extension'] as const;
type Adder = (typeof ADDERS)[number];

/** The states of the feature */
const STATES = [
  'sketched',
  'locked',
  'left out',
  'written after the mark',
  'created later',
  'hidden by a patch',
] as const;
type State = (typeof STATES)[number];

/** The ways a point is hit or snapped to */
const WAYS = [
  'click',
  'ctx.hitTest of a mode',
  'box selection',
  'snapping of the pointer',
  'ctx.snap of a mode',
  'point on the ground',
  'hitTest of a companion',
  'hitTest of a type',
  'boxSelect of a type',
  'snapCandidates of a type',
  'ctx.hitTest of a plugin',
  'ctx.snap of a plugin',
  'ctx.hitTest in onDrag of a handle',
  'ctx.snap in onDrag of a handle',
] as const;
type Way = (typeof WAYS)[number];

/** The ways that read the tests of a type that overrides the built-in one */
const TYPE_WAYS: readonly Way[] = [
  'hitTest of a type',
  'boxSelect of a type',
  'snapCandidates of a type',
];
const SNAP_WAYS: readonly Way[] = [
  'snapping of the pointer',
  'ctx.snap of a mode',
  'snapCandidates of a type',
  'ctx.snap of a plugin',
  'ctx.snap in onDrag of a handle',
];
const BOX_WAYS: readonly Way[] = ['box selection', 'boxSelect of a type'];

/** How far above the feature its companion is, in degrees */
const COMPANION_LIFT = 1;

/** Where the handle of the plugin that belongs to no feature sits, away from every feature */
const GRIP: [number, number] = [3, 2];

/** The kinds that move the feature */
const MOVES: readonly Kind[] = ['translate', 'rotate', 'scale', 'stacked'];

/** A square ring about a center */
function square([x, y]: [number, number], half = 0.1): [number, number][] {
  return [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
    [x - half, y - half],
  ];
}

const HELD: [number, number] = [-0.5, 0];
const ELSEWHERE: [number, number] = [0.5, 0];

/** The type of the feature of a kind and a shape */
function typeOf(kind: Kind, shape: Shape): 'Polygon' | 'LineString' | 'Circle' | 'Point' {
  if (shape === 'point') return 'Point';
  if (kind === 'placeVertices') return 'LineString';
  if (kind === 'patch radius') return 'Circle';
  return 'Polygon';
}

/** The geometry of the feature in the document */
function geometryOf(type: ReturnType<typeof typeOf>): Feature['geometry'] {
  switch (type) {
    case 'Polygon':
      return { type: 'Polygon', coordinates: [square(HELD)] };
    case 'LineString':
      return {
        type: 'LineString',
        coordinates: [
          [HELD[0] - 0.1, HELD[1]],
          [HELD[0] + 0.1, HELD[1]],
        ],
      };
    default:
      return { type: 'Point', coordinates: HELD };
  }
}

/** The edits of the sketches of a kind (the patch first, for the kinds put together) */
function editsOf(kind: Kind, shape: Shape, target: readonly string[] | IdSet): SketchEdit[] {
  const type = typeOf(kind, shape);
  switch (kind) {
    case 'translate':
      return [
        { kind: 'transform', target, operation: { kind: 'translate', from: [0, 0], to: [1, 0] } },
      ];
    case 'rotate':
      return [
        {
          kind: 'transform',
          target,
          operation: { kind: 'rotate', center: [0, 0], counterclockwiseDegrees: 180 },
        },
      ];
    case 'scale':
      return [
        {
          kind: 'transform',
          target,
          operation: {
            kind: 'scale',
            center: [-1, 0],
            eastFactor: 3,
            northFactor: 2,
            sizeFactor: 2.5,
          },
        },
      ];
    case 'placeVertices':
      return [
        {
          kind: 'placeVertices',
          vertices:
            type === 'Point'
              ? [{ featureId: 'f', vertex: { ring: 0, index: 0 }, position: ELSEWHERE }]
              : [
                  { featureId: 'f', vertex: { ring: 0, index: 0 }, position: [0.4, 0] },
                  { featureId: 'f', vertex: { ring: 0, index: 1 }, position: [0.6, 0] },
                ],
        },
      ];
    case 'patch shape':
      return [{ kind: 'update', featureId: 'f', patch: { geometry: shapeElsewhere(type) } }];
    case 'patch radius':
      return [{ kind: 'update', featureId: 'f', patch: { properties: { [RADIUS]: 80_000 } } }];
    case 'stacked':
      return [
        { kind: 'update', featureId: 'f', patch: { geometry: shapeElsewhere(type) } },
        { kind: 'transform', target, operation: { kind: 'translate', from: [0, 0], to: [0, 0.5] } },
      ];
  }
}

/** The geometry a patch gives, elsewhere */
function shapeElsewhere(type: ReturnType<typeof typeOf>): Feature['geometry'] {
  return type === 'Point'
    ? { type: 'Point', coordinates: ELSEWHERE }
    : { type: 'Polygon', coordinates: [square(ELSEWHERE)] };
}

/** The positions of a geometry, flat */
function positionsOf(feature: Pick<Feature, 'geometry'>): [number, number][] {
  const out: [number, number][] = [];
  const visit = (value: unknown): void => {
    if (typeof (value as number[])[0] === 'number')
      out.push([(value as number[])[0], (value as number[])[1]]);
    else for (const child of value as unknown[]) visit(child);
  };
  visit((feature.geometry as { coordinates: unknown }).coordinates);
  return out;
}

/** The box of the positions of a feature */
function boxOf(feature: Pick<Feature, 'geometry'>): [number, number, number, number] {
  const positions = positionsOf(feature);
  const xs = positions.map((p) => p[0]);
  const ys = positions.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Whether a position lies in a feature: in the box of an area, within three pixels of a line or
 * a point, within the radius of a circle
 */
function contains(feature: Feature | undefined, [x, y]: [number, number]): boolean {
  if (!feature || feature.visible === false) return false;
  if (feature.type === 'Circle') {
    const [cx, cy] = positionsOf(feature)[0];
    const radius = feature.properties[RADIUS] as number;
    return Math.hypot(x - cx, y - cy) * METERS_PER_DEGREE <= radius;
  }
  const reach = feature.type === 'Polygon' ? 0 : 3 * PX;
  const [minX, minY, maxX, maxY] = boxOf(feature);
  return x >= minX - reach && x <= maxX + reach && y >= minY - reach && y <= maxY + reach;
}

/** The screen point of a position on the map stub */
function screenOf([lng, lat]: [number, number]) {
  return { x: lng * 100 + 400, y: 300 - lat * 100 };
}

/** The screen point of a position, as the context of a mode takes it */
function pointOf(at: [number, number]): [number, number] {
  const { x, y } = screenOf(at);
  return [x, y];
}

/** The position of a screen point of the map stub */
function lngLatOf(point: { x: number; y: number } | readonly [number, number]): [number, number] {
  const [x, y] = Array.isArray(point)
    ? point
    : [(point as { x: number }).x, (point as { y: number }).y];
  return [(x - 400) / 100, (300 - y) / 100];
}

/** The feature hit or snapped to, as the type that overrides the built-in one tests it */
function overriding(type: ReturnType<typeof typeOf>): FeatureTypeDefinition {
  return {
    type,
    geometry: type === 'Circle' ? 'Point' : type,
    renderer: { onAdd() {}, draw() {}, onRemove() {} },
    hitTest: (feature, ctx) =>
      contains(feature, ctx.lngLat as [number, number])
        ? { kind: 'feature', id: feature.id, distancePx: 0 }
        : null,
    boxSelect: (feature, box) => {
      const [x0, y1] = lngLatOf(box.min);
      const [x1, y0] = lngLatOf(box.max);
      return contains(feature, [(x0 + x1) / 2, (y0 + y1) / 2]);
    },
    listSnapCandidates: (feature) =>
      positionsOf(feature).map((position) => ({ position, kind: 'vertex' as const })),
  };
}

/** A drag of the pointer with Shift held: a box selection in the select mode */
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
  const mouse = (type: 'mousemove' | 'mousedown' | 'mouseup', at: [number, number]) => {
    const point = screenOf(at);
    inputRouter.dispatch({
      type,
      point,
      lngLat: { lng: at[0], lat: at[1] },
      originalEvent: original(type, point),
      modifiers,
      snap: false,
    });
  };
  const drag = (type: 'dragstart' | 'dragmove' | 'dragend', at: [number, number]) => {
    const point = screenOf(at);
    inputRouter.dispatch({
      type,
      point,
      lngLat: { lng: at[0], lat: at[1] },
      originalEvent: original(type, point),
      modifiers,
      dragStartPoint: start.point,
      dragStartLngLat: start.lngLat,
    });
  };
  mouse('mousemove', from);
  mouse('mousedown', from);
  drag('dragstart', from);
  drag('dragmove', to);
  drag('dragend', to);
  mouse('mouseup', to);
}

/** The case of the table */
interface Case {
  kind: Kind;
  shape: Shape;
  adder: Adder;
  state: State;
}

/** Builds the scene of a case: the feature, its sketches in its state, and a mode that probes */
function sceneOf({ kind, shape, adder, state }: Case, withType: boolean) {
  const instance = createCountedInstance({
    snapping: { kinds: { guide: false, intersection: false } },
  });
  instances.push(instance);
  const { draw, engine, store } = instance;
  const document = engine.context.store;
  const type = typeOf(kind, shape);
  if (withType) draw.extensions.featureTypes.override(overriding(type));
  draw.extensions.companionProviders.add({
    name: 'lifted',
    has: (feature) => feature.getProperty('companion') === true,
    draw() {},
    hitTest: (feature, ctx) => {
      const [x, y] = ctx.lngLat as [number, number];
      return contains(feature, [x, y - COMPANION_LIFT])
        ? { kind: 'companion', id: 'lifted', featureId: feature.id, distancePx: 0 }
        : null;
    },
  });
  // A feature far from both places, the one a drag holds when the feature is left out of it
  draw.features.create({
    id: 'other',
    type: 'Point',
    geometry: { type: 'Point', coordinates: [0, -0.8] },
  });
  const create = (): void => {
    draw.features.create({
      id: 'f',
      type,
      geometry: geometryOf(type),
      properties: type === 'Circle' ? { [RADIUS]: 5_000, companion: true } : { companion: true },
    });
  };
  if (state !== 'created later') create();
  const layerId = document.getFeature('other')?.layerId as string;
  // What the sketches move: the rows of the feature for a drag, its ID for an extension
  const target = (): readonly string[] | IdSet => {
    if (state === 'left out') {
      return adder === 'drag'
        ? document.featureSetOf(['other'])
        : ({ layerIds: [layerId], exceptIds: ['f'] } as never);
    }
    if (adder === 'drag')
      return document.featureSetOf(state === 'created later' ? ['other'] : ['f']);
    return ['f'];
  };
  const ids: string[] = [];
  const operations: number[] = [];
  const put = (edit: SketchEdit, name: string): void => {
    const id = `${adder === 'drag' ? 'maplibre-gl-draw:' : ''}${name}`;
    const operationId = store.createOperationId();
    ids.push(id);
    operations.push(operationId);
    if (adder === 'drag') engine.sketches.put({ id, edit, drag: { operationId, rows: null } });
    else draw.sketches.add({ id, edit });
  };
  editsOf(kind, shape, target()).forEach((edit, i) => {
    put(edit, `${edit.kind}-${i}`);
  });
  // A move that leaves the feature out, beside a sketch that names it by its ID
  if (state === 'left out' && !MOVES.includes(kind) && kind !== 'stacked') {
    put(
      {
        kind: 'transform',
        target:
          adder === 'drag'
            ? document.featureSetOf(['other'])
            : ({ layerIds: [layerId], exceptIds: ['f'] } as never),
        operation: { kind: 'translate', from: [0, 0], to: [0, 0.3] },
      },
      'left-out',
    );
  }
  if (state === 'created later') create();
  if (state === 'locked') draw.features.update('f', { locked: true });
  if (state === 'written after the mark') {
    // The last sketch of the kind (the move, of the kinds put together) is marked, and the
    // geometry of the feature is written, as it is, after that: by the operation of the drag (a
    // part of its write), by any for an extension
    engine.sketches.markBeingWritten(ids[ids.length - 1]);
    store.transact(() => document.updateFeature('f', { geometry: geometryOf(type) }), 'remote', {
      operationId: operations[operations.length - 1],
    });
  }
  if (state === 'hidden by a patch')
    put({ kind: 'update', featureId: 'f', patch: { visible: false } }, 'hide');

  // A plugin that keeps its context, and adds a handle that belongs to no feature; the onDrag of
  // the handle asks the context of the plugin (`duringDrag`)
  let plugin: PluginContext | null = null;
  let onDrag: ((ctx: PluginContext) => void) | null = null;
  draw.extensions.plugins.add({
    name: 'asker',
    onAdd(given) {
      plugin = given;
      given.extensions.handleProviders.add({
        name: 'grip',
        listHandles: () => [],
        listGlobalHandles: () => [{ id: 'g', position: GRIP, kind: 'grip' }],
        onDrag: () => {
          onDrag?.(given);
          return null;
        },
      });
    },
  });
  const ofPlugin = (): PluginContext => {
    if (!plugin) throw new Error('the plugin was not added');
    return plugin;
  };
  /** What the context of the plugin answers in the onDrag of its handle, in the select mode */
  const duringDrag = (ask: (ctx: PluginContext) => boolean): boolean => {
    if (draw.getMode() !== 'select') draw.setMode('select');
    let answer: boolean | null = null;
    onDrag = (given) => {
      answer ??= ask(given);
    };
    const drag = createSyntheticDrag(engine);
    drag.start(GRIP);
    drag.move([GRIP[0] + 0.1, GRIP[1] + 0.1]);
    drag.end([GRIP[0] + 0.1, GRIP[1] + 0.1]);
    onDrag = null;
    if (answer === null) throw new Error('the handle was not dragged');
    return answer;
  };

  let ctx: ModeContext | null = null;
  let snapped: SnapResult | null = null;
  draw.extensions.modes.add('probe', (given) => {
    ctx = given;
    return {
      onPointerMove: (event) => {
        snapped = event.snapped;
      },
    };
  });
  const inProbe = (): ModeContext => {
    if (draw.getMode() !== 'probe') draw.setMode('probe');
    if (!ctx) throw new Error('the mode was not entered');
    return ctx;
  };
  const inSelect = (): void => {
    if (draw.getMode() !== 'select') draw.setMode('select');
    draw.selection.clear();
  };
  const selected = (): boolean => draw.selection.get().ids.has('f');
  const isF = (hit: Hit | null): boolean =>
    hit !== null && (hit.id === 'f' || hit.featureId === 'f');
  return {
    instance,
    /** Whether a box selection from one position to another selects the feature */
    selects(from: [number, number], to: [number, number]): boolean {
      inSelect();
      boxDrag(instance, from, to);
      return selected();
    },
    /** Whether the way hits the feature at a position (snaps to it, for a way of snapping) */
    hits(way: Way, at: [number, number]): boolean {
      switch (way) {
        case 'click':
          inSelect();
          instance.input.click(at);
          return selected();
        case 'ctx.hitTest of a mode':
        case 'hitTest of a type':
          return isF(inProbe().hitTest(pointOf(at)));
        case 'point on the ground': {
          const probe = inProbe();
          engine.context.attachAnchorProjector({
            project: (lng, lat) => screenOf([lng, lat]),
          });
          try {
            return isF(probe.hitTest(pointOf(at)));
          } finally {
            engine.context.attachAnchorProjector(null);
          }
        }
        case 'hitTest of a companion': {
          const hit = inProbe().hitTest(pointOf([at[0], at[1] + COMPANION_LIFT]));
          return hit?.kind === 'companion' && hit.featureId === 'f';
        }
        case 'box selection':
        case 'boxSelect of a type':
          inSelect();
          boxDrag(instance, [at[0] - 5 * PX, at[1] - 5 * PX], [at[0] + 5 * PX, at[1] + 5 * PX]);
          return selected();
        case 'snapping of the pointer':
        case 'snapCandidates of a type':
          inProbe();
          snapped = null;
          instance.input.move(at);
          return (snapped as SnapResult | null)?.target?.featureId === 'f';
        case 'ctx.snap of a mode':
          return inProbe().snap(pointOf(at)).target?.featureId === 'f';
        case 'ctx.hitTest of a plugin':
          inSelect();
          return isF(ofPlugin().hitTest(pointOf(at)));
        case 'ctx.snap of a plugin':
          inSelect();
          return ofPlugin().snap(pointOf(at)).target?.featureId === 'f';
        case 'ctx.hitTest in onDrag of a handle':
          return duringDrag((given) => isF(given.hitTest(pointOf(at))));
        case 'ctx.snap in onDrag of a handle':
          return duringDrag((given) => given.snap(pointOf(at)).target?.featureId === 'f');
      }
    },
  };
}

/** The cases of the table */
const CASES: readonly Case[] = KINDS.flatMap((kind) =>
  SHAPES.flatMap((shape) =>
    ADDERS.flatMap((adder) => STATES.map((state) => ({ kind, shape, adder, state }))),
  ),
);

/** The positions probed: where the document holds the feature, and where the sketch draws it */
function probesOf(c: Case): [number, number][] {
  const reference = sceneOf({ ...c, state: 'sketched' }, false);
  const drawn = reference.instance.draw.rendered.get('f') as Feature;
  const [minX, minY, maxX, maxY] = boxOf(drawn);
  const center: [number, number] = [(minX + maxX) / 2, (minY + maxY) / 2];
  // Inside the circle as the radius draws it, outside the one the document holds
  const elsewhere: [number, number] = typeOf(c.kind, c.shape) === 'Circle' ? [0, 0] : center;
  return [HELD, elsewhere];
}

/** The vertices probed: the first of the feature where the document holds it and where it is drawn */
function vertexProbesOf(c: Case): [number, number][] {
  const reference = sceneOf({ ...c, state: 'sketched' }, false);
  const drawn = reference.instance.draw.rendered.get('f') as Feature;
  const held = positionsOf({ geometry: geometryOf(typeOf(c.kind, c.shape)) })[0];
  return [held, positionsOf(drawn)[0]];
}

/** A position near a vertex (`NEAR`), outward from the middle of the feature */
function nearVertex(vertex: [number, number], feature: Feature | undefined): [number, number] {
  const [minX, minY, maxX, maxY] = feature ? boxOf(feature) : [...vertex, ...vertex];
  const dx = Math.sign(vertex[0] - (minX + maxX) / 2) || 1;
  const dy = Math.sign(vertex[1] - (minY + maxY) / 2) || 1;
  return [vertex[0] + dx * NEAR, vertex[1] + dy * NEAR];
}

/**
 * The vertices a feature offers to snap to: those of its geometry (none of a circle, of the
 * built-in types), and those the type that overrides the built-in one gives (`overriding`)
 */
function snapVerticesOf(feature: Feature, way: Way): [number, number][] {
  if (way !== 'snapCandidates of a type' && feature.type === 'Circle') return [];
  return positionsOf(feature);
}

/** Whether the snapping of this client leaves the feature out: the move of its own drag draws it */
function leftOutOfSnapping(c: Case): boolean {
  return c.adder === 'drag' && MOVES.includes(c.kind) && c.state === 'sketched';
}

/**
 * Whether the feature of a case is drawn in another shape than the document's: the states of the
 * table do what they are named for (a sketch of a patch still applies beside a move that leaves
 * the feature out or whose write wrote it; a radius does not reshape a point)
 */
function drawnElsewhere({ kind, shape, adder, state }: Case): boolean {
  if (kind === 'patch radius' && shape === 'point') return false;
  const moveOnly = MOVES.includes(kind) && kind !== 'stacked';
  switch (state) {
    case 'sketched':
      return true;
    case 'locked':
    case 'hidden by a patch':
      return false;
    case 'left out':
      return !moveOnly;
    case 'written after the mark':
      return kind === 'stacked';
    case 'created later':
      return !(moveOnly && adder === 'drag');
  }
}

describe('the hits and the snapping read the features as they are drawn', () => {
  for (const c of CASES) {
    const title = `${c.kind}, ${c.shape}, ${c.adder}, ${c.state}`;
    it(`hit where they are drawn and not elsewhere: ${title}`, () => {
      const probes = probesOf(c);
      const vertices = vertexProbesOf(c);
      for (const withType of [false, true]) {
        const scene = sceneOf(c, withType);
        const drawn = scene.instance.draw.rendered.get('f');
        const shown = drawn?.visible === false ? undefined : drawn;
        const held = positionsOf({ geometry: geometryOf(typeOf(c.kind, c.shape)) });
        const elsewhere =
          shown !== undefined &&
          ((shown.type === 'Circle' && shown.properties[RADIUS] !== 5_000) ||
            JSON.stringify(positionsOf(shown)) !== JSON.stringify(held));
        expect(elsewhere, 'drawn in another shape').toBe(drawnElsewhere(c));
        expect(shown === undefined, 'hidden').toBe(c.state === 'hidden by a patch');
        const locked = shown?.locked === true;
        for (const way of WAYS) {
          if (TYPE_WAYS.includes(way) !== withType) continue;
          if (SNAP_WAYS.includes(way)) {
            for (const vertex of vertices) {
              const at = nearVertex(vertex, shown);
              const expected =
                shown !== undefined &&
                !leftOutOfSnapping(c) &&
                snapVerticesOf(shown, way).some(
                  (p) => Math.hypot(p[0] - at[0], p[1] - at[1]) <= SNAP_REACH,
                );
              expect(scene.hits(way, at), `${way} near ${vertex}`).toBe(expected);
            }
            continue;
          }
          for (const at of probes) {
            const expected = contains(shown, at) && !(locked && BOX_WAYS.includes(way));
            expect(scene.hits(way, at), `${way} at ${at}`).toBe(expected);
          }
        }
      }
    });
  }
});

describe('a box selection reads the features as they are drawn', () => {
  for (const kind of KINDS) {
    for (const shape of SHAPES) {
      for (const adder of ADDERS) {
        for (const state of ['sketched', 'hidden by a patch'] as const) {
          for (const withType of [false, true]) {
            const c: Case = { kind, shape, adder, state };
            const title = `${kind}, ${shape}, ${adder}, ${state}${withType ? ', boxSelect of a type' : ''}`;
            it(`takes a feature whose place in the document is wholly in the box only where it is drawn: ${title}`, () => {
              const reference = sceneOf({ ...c, state: 'sketched' }, false);
              const [minX, minY, maxX, maxY] = boxOf(
                reference.instance.draw.rendered.get('f') as Feature,
              );
              const scene = sceneOf(c, withType);
              const shown = state === 'sketched';
              // The box holds the feature where the document holds it, wholly
              const held = scene.selects(
                [HELD[0] - 0.15, HELD[1] - 0.15],
                [HELD[0] + 0.15, HELD[1] + 0.15],
              );
              // A circle the radius draws larger still meets the box; a point the radius does not
              // reshape is drawn where the document holds it; a feature hidden is taken by none
              expect(held).toBe(shown && (!drawnElsewhere(c) || typeOf(kind, shape) === 'Circle'));
              // The box holds the feature where it is drawn, wholly
              expect(scene.selects([minX - 0.05, minY - 0.05], [maxX + 0.05, maxY + 0.05])).toBe(
                shown,
              );
            });
          }
        }
      }
    }
  }
});

describe('a box selection does not take a row wholly in the box where the document holds it', () => {
  /** A line that goes round the box about `HELD`, its box holding that box */
  const ROUND: [number, number][] = [
    [-1, 0.3],
    [0, 0.3],
    [0, -0.3],
    [-1, -0.3],
  ];
  for (const kind of ['update', 'placeVertices'] as const) {
    for (const adder of ADDERS) {
      it(`when a sketch draws it round the box: ${kind}, ${adder}`, () => {
        const instance = createCountedInstance();
        instances.push(instance);
        const { draw, engine, store } = instance;
        // A line wholly in the box where the document holds it
        const held: [number, number][] = [
          [HELD[0] - 0.1, HELD[1] - 0.1],
          [HELD[0] + 0.1, HELD[1] - 0.1],
          [HELD[0] + 0.1, HELD[1] + 0.1],
          [HELD[0] - 0.1, HELD[1] + 0.1],
        ];
        draw.features.create({
          id: 'f',
          type: 'LineString',
          geometry: { type: 'LineString', coordinates: held },
        });
        const edit: SketchEdit =
          kind === 'update'
            ? {
                kind,
                featureId: 'f',
                patch: { geometry: { type: 'LineString', coordinates: ROUND } },
              }
            : {
                kind,
                vertices: ROUND.map((position, index) => ({
                  featureId: 'f',
                  vertex: { ring: 0, index },
                  position,
                })),
              };
        if (adder === 'drag') {
          engine.sketches.put({
            id: 'maplibre-gl-draw:round',
            edit,
            drag: { operationId: store.createOperationId(), rows: null },
          });
        } else draw.sketches.add({ id: 'round', edit });
        boxDrag(instance, [HELD[0] - 0.15, HELD[1] - 0.15], [HELD[0] + 0.15, HELD[1] + 0.15]);
        expect(draw.selection.get().ids.has('f')).toBe(false);
        boxDrag(instance, [-0.1, -0.1], [0.1, 0.1]);
        expect(draw.selection.get().ids.has('f')).toBe(true);
      });
    }
  }
});

describe('a feature a sketch draws beyond ±180 degrees', () => {
  /** Where the line is drawn, a turn away from where a query within ±180 degrees asks */
  const BEYOND: Record<'east' | 'west', [number, number][]> = {
    east: [
      [180.2, 0],
      [180.6, 0.2],
    ],
    west: [
      [-180.6, 0],
      [-180.2, 0.2],
    ],
  };
  for (const side of ['east', 'west'] as const) {
    for (const kind of ['update', 'placeVertices'] as const) {
      it(`is a candidate of a query a turn away: ${side}, ${kind}`, () => {
        const instance = createCountedInstance();
        instances.push(instance);
        const { draw, engine } = instance;
        draw.features.create({
          id: 'f',
          type: 'LineString',
          geometry: {
            type: 'LineString',
            coordinates: [
              [10, 0],
              [10.4, 0.2],
            ],
          },
        });
        const drawn = BEYOND[side];
        const edit: SketchEdit =
          kind === 'update'
            ? {
                kind,
                featureId: 'f',
                patch: { geometry: { type: 'LineString', coordinates: drawn } },
              }
            : {
                kind,
                vertices: drawn.map((position, index) => ({
                  featureId: 'f',
                  vertex: { ring: 0, index },
                  position,
                })),
              };
        draw.sketches.add({ id: 'beyond', edit });
        // The query a turn away, within ±180 degrees
        const shift = side === 'east' ? -360 : 360;
        const box = {
          minX: drawn[0][0] + shift - 0.01,
          minY: -0.01,
          maxX: drawn[1][0] + shift + 0.01,
          maxY: 0.21,
        };
        expect(engine.context.drawnIndex.findInBounds(box)).toContain('f');
        // Not where the document holds it
        expect(
          engine.context.drawnIndex.findInBounds({ minX: 9.9, minY: -0.1, maxX: 10.5, maxY: 0.3 }),
        ).not.toContain('f');
      });
    }
  }
});

describe('the shortcut of a box selection over an index that does not leave out what sketches draw', () => {
  /**
   * What a box about (0, 0) selects of a point there, wholly inside the box, with an index of the
   * shapes as drawn that gives it as a candidate whatever the sketches do (as the index of the
   * document would), and says what a sketch does to it
   */
  function selected(sketch: { elsewhere: boolean; hides: boolean }): string[] {
    const store = createTestDocument();
    store.createLayer({
      id: 'l1',
      name: 'l1',
      visible: true,
      locked: false,
      opacity: 1,
      styleRule: undefined,
      metadata: undefined,
    });
    store.createFeature({
      groupId: undefined,
      id: 'f',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0, 0] },
      layerId: 'l1',
      properties: {},
      locked: false,
      visible: true,
      style: {},
    });
    const drawnIndex: Pick<
      DrawnIndex,
      'findInBounds' | 'drawsElsewhereRow' | 'hidesRow' | 'feature'
    > = {
      findInBounds: () => ['f'],
      drawsElsewhereRow: () => sketch.elsewhere,
      hidesRow: () => sketch.hides,
      // Drawn far from the box, or hidden
      feature: (id) => {
        const held = store.getFeature(id);
        if (!held || sketch.hides) return undefined;
        return sketch.elsewhere
          ? { ...held, geometry: { type: 'Point', coordinates: [50, 50] } }
          : held;
      },
    };
    const context = {
      store,
      spatialIndex: { findInBounds: () => ['f'] },
      drawnIndex,
      boxSelectionRegistry: {
        get: (type: string) => (type === 'Point' ? new PointBoxSelectionStrategy() : undefined),
      },
    } as unknown as EngineModeContext;
    const box = { startPoint: [-1, -1], endPoint: [1, 1] } as unknown as BoxSelection;
    return queryFeaturesInBox(box, context);
  }

  it('takes the row wholly inside when no sketch draws it otherwise', () => {
    expect(selected({ elsewhere: false, hides: false })).toEqual(['f']);
  });

  it('tests the row a sketch draws elsewhere on its feature as drawn', () => {
    expect(selected({ elsewhere: true, hides: false })).toEqual([]);
  });

  it('does not take the row the patch of a sketch hides', () => {
    expect(selected({ elsewhere: false, hides: true })).toEqual([]);
  });
});

describe('a companion of a feature a sketch draws with other values', () => {
  /**
   * Whether a hit away from the feature hits its companion, whose provider hits only a feature
   * labelled `drawn` with a green stroke where the sketch puts them (`given`), and not as the
   * document holds it (labelled `held`, red); the feature is not drawn elsewhere
   */
  function companionHit(given: 'properties' | 'style' | 'look of the sketch', locked = false) {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw } = instance;
    draw.extensions.companionProviders.add({
      name: 'labelled',
      has: () => true,
      draw() {},
      hitTest: (feature) =>
        feature.properties.label === 'drawn' && feature.style.strokeColor === '#00ff00'
          ? { kind: 'companion', id: 'labelled', featureId: feature.id, distancePx: 0 }
          : null,
    });
    draw.features.create({
      id: 'f',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0, 0] },
      properties: { label: given === 'properties' ? 'held' : 'drawn' },
      style: { strokeColor: given === 'properties' ? '#00ff00' : '#ff0000' },
    });
    if (locked) draw.features.update('f', { locked: true });
    if (given === 'look of the sketch') {
      draw.sketches.add({
        id: 'look',
        edit: { kind: 'update', featureId: 'f', patch: {} },
        style: { strokeColor: '#00ff00' },
      });
    } else {
      const patch =
        given === 'properties'
          ? { properties: { label: 'drawn' } }
          : { style: { strokeColor: '#00ff00' } };
      draw.sketches.add({ id: 'values', edit: { kind: 'update', featureId: 'f', patch } });
    }
    let ctx: ModeContext | null = null;
    draw.extensions.modes.add('probe', (provided) => {
      ctx = provided;
      return {};
    });
    draw.setMode('probe');
    const hit = (ctx as unknown as ModeContext).hitTest(pointOf([1, 1]));
    return hit?.kind === 'companion' && hit.featureId === 'f';
  }

  for (const given of ['properties', 'style', 'look of the sketch'] as const) {
    it(`hits the companion on the values as drawn: ${given}`, () => {
      expect(companionHit(given)).toBe(true);
    });

    it(`hits the companion of a locked feature on the values the document holds: ${given}`, () => {
      expect(companionHit(given, true)).toBe(false);
    });
  }

  /**
   * Where the companion of a point at (0, 0) is hit, with a sketch that moves the point to (1, 0):
   * the provider hits it half a degree above the point it is given, so a hit at (0, 0.5) is on the
   * point where the document holds it and one at (1, 0.5) on the point moved (both away from the
   * point itself)
   */
  function movedCompanionHits(locked: boolean): { held: boolean; moved: boolean } {
    const instance = createCountedInstance();
    instances.push(instance);
    const { draw } = instance;
    draw.extensions.companionProviders.add({
      name: 'above',
      has: () => true,
      draw() {},
      hitTest: (feature, ctx) => {
        if (feature.geometry.type !== 'Point') return null;
        const [x, y] = ctx.lngLat as [number, number];
        const [px, py] = feature.geometry.coordinates;
        return Math.hypot(px - x, py - (y - 0.5)) < 0.05
          ? { kind: 'companion', id: 'above', featureId: feature.id, distancePx: 0 }
          : null;
      },
    });
    draw.features.create({
      id: 'f',
      type: 'Point',
      geometry: { type: 'Point', coordinates: [0, 0] },
    });
    if (locked) draw.features.update('f', { locked: true });
    draw.sketches.add({
      id: 'move',
      edit: {
        kind: 'transform',
        target: ['f'],
        operation: { kind: 'translate', from: [0, 0], to: [1, 0] },
      },
    });
    let ctx: ModeContext | null = null;
    draw.extensions.modes.add('probe', (provided) => {
      ctx = provided;
      return {};
    });
    draw.setMode('probe');
    const hits = (at: [number, number]): boolean => {
      const hit = (ctx as unknown as ModeContext).hitTest(pointOf(at));
      return hit?.kind === 'companion' && hit.featureId === 'f';
    };
    return { held: hits([0, 0.5]), moved: hits([1, 0.5]) };
  }

  it('hits the companion of a moved feature where it is drawn', () => {
    expect(movedCompanionHits(false)).toEqual({ held: false, moved: true });
  });

  it('hits the companion of a locked moved feature where the document holds it', () => {
    expect(movedCompanionHits(true)).toEqual({ held: true, moved: false });
  });
});
