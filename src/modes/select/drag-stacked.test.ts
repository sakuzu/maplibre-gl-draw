// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A drag of this client on a feature another sketch draws: through the handler of the drag of the
 * select mode, over a built-in Store and the sketches and shapes as they are drawn of an instance
 *
 * The expectations come from the design of the sketches put together (change 200, and the user's
 * decision not to map the pointer back through the move of another sketch):
 *
 * - On a feature another sketch moves (`transform`), a vertex dragged is placed at its position in
 *   the document with the move of the pointer added (the point it is at less the point the drag
 *   started at), and is drawn there moved by the move of the other sketch as it is then. Nothing is
 *   computed again when the other sketch changes or goes. The vertex a midpoint adds starts at the
 *   middle of the ends of its segment in the document. Once a write of the other program reaches
 *   the feature, where the vertices start is read again from the document, so that the vertices
 *   selected keep the shape the write gave them. The write of the drag is in the coordinates of
 *   the document. A handle is asked its patch with the feature as it is drawn
 * - On a feature another sketch gives a geometry to (`update`), the select mode shows no vertex
 *   nor midpoint handle and starts no drag of them, and a drag of vertices going on when such a
 *   sketch is added takes the feature out, as a lock does. The patch of the drag going on itself,
 *   or a patch that gives no geometry, does neither
 * - A feature one program moves whole while another drags its vertex, each let go of first, is
 *   written and drawn the same on every client: the move written first, the drag starts again
 *   where it put the vertex; the vertex written first, the move takes it along
 */

import type { CustomRenderMethodInput } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { createBulkEdits } from '../../api/impl/bulk-edits.js';
import { createDocumentAccess } from '../../api/impl/document-access.js';
import { connectSketchWrites } from '../../api/impl/engine.js';
import { createFeaturePatches } from '../../api/impl/feature-patches.js';
import { createTransformStarter } from '../../api/impl/features.js';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import { haversineDistanceMeters } from '../../geometry/distance.js';
import { DEFAULT_TOPOLOGY_CONFIG } from '../../shared/config/topology.js';
import { sampleOf } from '../../shared/feature-sample.js';
import { createFieldsResolver, type FieldsResolver } from '../../shared/transform-fields.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { EventEmitterImpl } from '../../shared/utils/event-emitter.js';
import { getBoundingBox } from '../../shared/utils/feature-bbox.js';
import { placeVertices, type VertexPlacement } from '../../shared/utils/vertex-placements.js';
import { createStore } from '../../store/built-in/create-store.js';
import type { InstanceDocument } from '../../store/document-access.js';
import { isFeatureLocked } from '../../store/lock.js';
import { StoreSpatialIndex } from '../../store/spatial/store-spatial-index.js';
import type { Coordinate, Feature } from '../../store/types.js';
import { builtInFields } from '../../test-utils.js';
import { createDrawnShapes } from '../../view/sketch/drawn-shapes.js';
import { memberRowsOf } from '../../view/sketch/selected-members.js';
import { Sketches } from '../../view/sketch/sketches.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import { computeSelectionBoundingBox, getSelectedFeatures } from '../../view/ui/helper.js';
import { createSelectionScope } from '../../view/ui/selection-scope.js';
import { renderSelectionUI } from '../../view/ui/selection-ui-drawer.js';
import type { EngineModeContext } from '../handler.js';
import { SelectModeDragHandler } from './drag-handler.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };
const RADIUS = 'maplibre-gl-draw:radiusMeters';

/** A square of `size` degrees from a corner */
function square(id: string, minX: number, minY: number, size = 10): Feature {
  return {
    id,
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [minX, minY],
          [minX + size, minY],
          [minX + size, minY + size],
          [minX, minY + size],
          [minX, minY],
        ],
      ],
    },
    layerId: 'l1',
    groupId: undefined,
    properties: {},
    locked: false,
    visible: true,
    style: {},
  };
}

/** A circle of a radius */
function circle(id: string, at: Coordinate, radiusMeters: number): Feature {
  return {
    ...square(id, 0, 0),
    type: 'Circle',
    geometry: { type: 'Point', coordinates: at },
    properties: { [RADIUS]: radiusMeters },
  };
}

function dragEvent(lng: number, lat: number, start?: Coordinate): DragNormalizedEvent {
  return {
    type: 'dragstart',
    point: { x: lng * 10, y: -lat * 10 },
    lngLat: { lng, lat },
    originalEvent: {} as MouseEvent,
    modifiers: { ...NO_MODIFIERS },
    dragStartPoint: start ? { x: start[0] * 10, y: -start[1] * 10 } : { x: lng * 10, y: -lat * 10 },
    dragStartLngLat: start ? { lng: start[0], lat: start[1] } : { lng, lat },
  };
}

/** A map that draws 1 degree as 10 pixels, with dragPan */
function makeMap() {
  const dragPan = {
    enabled: true,
    disable: vi.fn(() => {
      dragPan.enabled = false;
    }),
    enable: vi.fn(() => {
      dragPan.enabled = true;
    }),
    isEnabled: () => dragPan.enabled,
  };
  return {
    dragPan,
    getCanvas: () => ({ style: { cursor: '' } }),
    getZoom: () => 10,
    triggerRepaint: vi.fn(),
    project: (lngLat: { lng: number; lat: number }) => ({
      x: lngLat.lng * 10,
      y: -lngLat.lat * 10,
    }),
    unproject: (p: { x: number; y: number }) => ({ lng: p.x / 10, lat: -p.y / 10 }),
  };
}

/** The fields of the features: those of the built-in types, or a polygon that keeps its shape */
function fieldsOfScene(keepsShape: boolean, store: () => InstanceDocument): FieldsResolver {
  if (!keepsShape) return builtInFields;
  return createFieldsResolver({
    typeOf: (type) =>
      type === 'Polygon'
        ? {
            definition: { type: 'Polygon', transformFields: { isScaledUniformly: true } } as never,
            overrides: true,
          }
        : undefined,
    sampleOf: (id) => {
      const feature = store().getFeature(id);
      return feature && sampleOf(feature);
    },
  });
}

/** What writes a move, as `features.translate`, `rotate` and `scale` write it */
function transformsOf(
  store: InstanceDocument,
  rows: ReturnType<typeof createStore>,
  fieldsOf: FieldsResolver,
) {
  return createTransformStarter({
    edits: createBulkEdits(store, rows),
    extensions: { getTransformProvider: () => undefined },
    counts: undefined,
    fieldsOf,
  });
}

/**
 * A context of the select mode over a Store, with the sketches and the shapes as they are drawn
 * as an instance makes them (the locks of the document read), and the handler of the drag
 */
function scene(keepsShape = false) {
  const rows = createStore();
  const store = createDocumentAccess(rows);
  store.createLayer({
    id: 'l1',
    name: 'l1',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  const fieldsOf = fieldsOfScene(keepsShape, () => store);
  const sketches = new Sketches({
    captureLayers: (layerIds) =>
      store.featureSetOfRows(memberRowsOf(store, 'layer', { iterate: () => layerIds.values() })),
    rowsOf: (ids) => store.rowsOfFeatureSet(ids),
    setOfRows: (refs) => store.featureSetOfRows(refs),
    rowOf: (id) => store.getTables().getRowRef(id),
    idOf: (ref) => store.getTables().getRowId(ref),
    rowMembership: (ids) => store.rowMembershipOf(ids),
  });
  const drawn = createDrawnShapes({
    sketches,
    fieldsOf,
    isRowLocked: (ref) => store.isRowLocked(ref),
    isFeatureLocked: (feature) => isFeatureLocked(feature, store),
    rowOf: (id) => store.getTables().getRowRef(id),
    rowsOf: (ids) => store.rowsOfFeatureSet(ids),
    featureOf: (id) => store.getFeature(id),
    indexedBoxOf: (feature) => getBoundingBox(feature),
  });
  connectSketchWrites(store, sketches, drawn, fieldsOf);
  const emitter = new EventEmitterImpl();
  const transforms = transformsOf(store, rows, fieldsOf);
  const context = {
    store,
    spatialIndex: new StoreSpatialIndex(store),
    map: makeMap(),
    plugins: undefined,
    selectionScope: createSelectionScope(),
    eventEmitter: emitter,
    bulkEdits: createBulkEdits(store, rows),
    transforms,
    patches: createFeaturePatches(store),
    sketches,
    drawn,
  } as unknown as EngineModeContext;
  const handler = new SelectModeDragHandler();
  handler.attach();
  /** The vertices the drag told last (`drag.changed`), and the patch */
  const told: { vertices: readonly VertexPlacement[] | null; patch: unknown } = {
    vertices: null,
    patch: null,
  };
  emitter.on('drag.changed', ({ vertices, patch }) => {
    told.vertices = vertices;
    told.patch = patch;
  });
  const ended: boolean[] = [];
  emitter.on('drag.ended', ({ cancelled }) => ended.push(cancelled));
  /** Starts a drag of a handle hit on a feature, selected */
  const grab = (hit: HandleHitResult, from: Coordinate): void => {
    store.setSelection('feature', [hit.featureId as string]);
    const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
    handler.startDrag(hit, dragEvent(from[0], from[1]), context, bbox);
  };
  return {
    rows,
    store,
    fieldsOf,
    sketches,
    drawn,
    context,
    handler,
    told,
    ended,
    grab,
    transforms,
  };
}

type Scene = ReturnType<typeof scene>;

/** A number to 9 places, so that the same computation reads the same */
const round = (value: number): number => Math.round(value * 1e9) / 1e9 + 0;

/** A value with its numbers to 9 places */
function rounded<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'number' ? round(v) : v)),
  ) as T;
}

/** The positions of the outer ring of a polygon */
function ringOf(geometry: Feature['geometry'] | undefined): number[][] {
  return (geometry as { coordinates: number[][][] }).coordinates[0];
}

/**
 * A geometry moved by an operation as `features.translate`, `rotate` and `scale` write it, on a
 * Store of its own with the fields of the scene
 */
async function movedBy(
  geometry: Feature['geometry'],
  operation: TransformOperation | null,
  keepsShape: boolean,
): Promise<Feature['geometry']> {
  if (!operation) return geometry;
  const rows = createStore();
  const store = createDocumentAccess(rows);
  store.createLayer({
    id: 'l1',
    name: 'l1',
    visible: true,
    locked: false,
    opacity: 1,
    styleRule: undefined,
    metadata: undefined,
  });
  store.createFeature({ ...square('x', 0, 0), geometry });
  const transforms = transformsOf(
    store,
    rows,
    fieldsOfScene(keepsShape, () => store),
  );
  await transforms.start(['x'], () => operation, { rotationCenter: 'operation' });
  return store.getFeature('x')?.geometry as Feature['geometry'];
}

/** The moves of the other sketch: the move it shows, and another it shows after it */
const OPERATIONS: Record<
  string,
  { keepsShape: boolean; first: TransformOperation; next: TransformOperation }
> = {
  'a move': {
    keepsShape: false,
    first: { kind: 'translate', from: [0, 0], to: [3, 1] },
    next: { kind: 'translate', from: [0, 0], to: [-2, 4] },
  },
  'a rotation': {
    keepsShape: false,
    first: { kind: 'rotate', center: [5, 5], counterclockwiseDegrees: 30 },
    next: { kind: 'rotate', center: [5, 5], counterclockwiseDegrees: -50 },
  },
  'a scaling': {
    keepsShape: false,
    first: { kind: 'scale', center: [0, 0], eastFactor: 2, northFactor: 1.5, sizeFactor: 1.7 },
    next: { kind: 'scale', center: [0, 0], eastFactor: 0.5, northFactor: 0.8, sizeFactor: 0.6 },
  },
  'a scaling of a type that keeps its shape': {
    keepsShape: true,
    first: { kind: 'scale', center: [0, 0], eastFactor: 2, northFactor: 1.5, sizeFactor: 1.7 },
    next: { kind: 'scale', center: [0, 0], eastFactor: 0.5, northFactor: 0.8, sizeFactor: 0.6 },
  },
};

/** The vertices the drag grabs */
const SELECTIONS = [
  'one vertex',
  'several vertices',
  'a shared vertex with a feature that follows',
  'a midpoint',
] as const;
type Selection = (typeof SELECTIONS)[number];

/** What happens while the drag goes on, the pointer moved */
const EVENTS = [
  'the other sketch changes while the pointer stays',
  'the other sketch is removed',
  'the write of the other program arrives',
  'the pointer moves to where a vertex of another feature is drawn',
] as const;

/** The move of the pointer from where it was pressed */
const DELTA: Coordinate = [1, 2];

/** Starts the drag of a selection on `p`, pressed where the vertex grabbed is drawn */
function startOn(built: Scene, selection: Selection): Coordinate {
  const { store, drawn, grab, context } = built;
  const ring = ringOf(drawn.over(store.getFeature('p'))?.geometry);
  if (selection === 'a midpoint') {
    // The middle of the segment where it is drawn
    const pressed: Coordinate = [(ring[0][0] + ring[1][0]) / 2, (ring[0][1] + ring[1][1]) / 2];
    grab({ type: 'midpoint', featureId: 'p', vertexRef: { ring: 0, index: 0 } }, pressed);
    return pressed;
  }
  const index = selection === 'one vertex' ? 2 : selection === 'several vertices' ? 0 : 1;
  if (selection === 'several vertices') {
    store.setSelection('feature', ['p']);
    store.setSelectedVertices({
      featureId: 'p',
      vertices: [
        { ring: 0, index: 0 },
        { ring: 0, index: 2 },
      ],
    });
  }
  if (selection === 'a shared vertex with a feature that follows') {
    context.topology = { ...DEFAULT_TOPOLOGY_CONFIG, sharedVertexDrag: true };
  }
  const pressed: Coordinate = [ring[index][0], ring[index][1]];
  if (selection === 'several vertices') {
    const bbox = computeSelectionBoundingBox(getSelectedFeatures(store));
    const hit: HandleHitResult = { type: 'vertex', featureId: 'p', vertexRef: { ring: 0, index } };
    built.handler.startDrag(hit, dragEvent(pressed[0], pressed[1]), context, bbox);
  } else {
    grab({ type: 'vertex', featureId: 'p', vertexRef: { ring: 0, index } }, pressed);
  }
  return pressed;
}

/** The vertices of a feature as the drag places them (its last `drag.changed`) */
function placedOf(built: Scene, featureId: string): VertexPlacement[] {
  return (built.told.vertices ?? []).filter((placement) => placement.featureId === featureId);
}

/**
 * Where the vertices dragged of a feature start in the document: the vertices it names, the
 * vertex a midpoint adds at the middle of the ends of its segment
 */
function startsOf(geometry: Feature['geometry'], placed: readonly VertexPlacement[]): number[][] {
  const ring = ringOf(geometry);
  return placed.map(({ vertex, added }) => {
    if (!added) return ring[vertex.index];
    const a = ring[vertex.index - 1];
    const b = ring[vertex.index];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  });
}

/**
 * Checks that the drag places each vertex at its start in the document with the move of the
 * pointer added, and that each feature is drawn with those vertices placed, moved by the move of
 * the other sketch as it is now
 */
async function expectPlaced(
  built: Scene,
  features: readonly string[],
  starts: ReadonlyMap<string, number[][]>,
  move: Coordinate,
  operation: TransformOperation | null,
  keepsShape: boolean,
  what: string,
): Promise<void> {
  for (const id of features) {
    const placed = placedOf(built, id);
    expect(placed.length, `${what}: ${id} has vertices placed`).toBeGreaterThan(0);
    expect(
      rounded(placed.map((p) => p.position)),
      `${what}: the vertices of ${id} at their start with the move of the pointer`,
    ).toEqual(rounded((starts.get(id) ?? []).map((s) => [s[0] + move[0], s[1] + move[1]])));
    const document = built.store.getFeature(id)?.geometry as Feature['geometry'];
    const expected = await movedBy(placeVertices(document, placed), operation, keepsShape);
    expect(
      rounded(built.drawn.over(built.store.getFeature(id))?.geometry),
      `${what}: ${id} drawn with them, moved`,
    ).toEqual(rounded(expected));
  }
}

describe('a drag of vertices on a feature another sketch moves', () => {
  for (const [operationName, { keepsShape, first, next }] of Object.entries(OPERATIONS)) {
    for (const selection of SELECTIONS) {
      for (const event of EVENTS) {
        it(`places the vertices in the coordinates of the document: ${operationName}, ${selection}, ${event}`, async () => {
          const built = scene(keepsShape);
          const { store, sketches, handler, context } = built;
          store.createFeature(square('p', 0, 0));
          store.createFeature(square('q', 10, 0));
          const other = (operation: TransformOperation, isBeingWritten = false) =>
            sketches.put({
              id: 'other',
              edit: { kind: 'transform', target: ['p', 'q'], operation },
              isBeingWritten,
            });
          other(first);
          const pressed = startOn(built, selection);
          const features =
            selection === 'a shared vertex with a feature that follows' ? ['p', 'q'] : ['p'];
          handler.updateDrag(dragEvent(pressed[0] + DELTA[0], pressed[1] + DELTA[1], pressed));
          const starts = new Map(
            features.map((id) => [
              id,
              startsOf(store.getFeature(id)?.geometry as Feature['geometry'], placedOf(built, id)),
            ]),
          );
          await expectPlaced(built, features, starts, DELTA, first, keepsShape, 'moved');
          let operation: TransformOperation | null = first;
          let move = DELTA;
          switch (event) {
            case 'the other sketch changes while the pointer stays':
              other(next);
              operation = next;
              break;
            case 'the other sketch is removed':
              sketches.remove('other');
              operation = null;
              break;
            case 'the write of the other program arrives': {
              // The other program marks its sketch and writes its move; the vertices start again
              // where the write put them
              const before = new Map(
                features.map((id) => [id, store.getFeature(id)?.geometry as Feature['geometry']]),
              );
              other(first, true);
              await built.transforms.start(['p', 'q'], () => first, {
                rotationCenter: 'operation',
              });
              operation = null;
              for (const id of features) {
                const now = store.getFeature(id)?.geometry as Feature['geometry'];
                const placed = placedOf(built, id);
                if (placed.some((p) => p.added)) {
                  // The vertex a midpoint adds starts moved by the mean of the moves of the ends
                  // of its segment
                  const [start] = starts.get(id) ?? [];
                  const { index } = placed[0].vertex;
                  const was = ringOf(before.get(id));
                  const is = ringOf(now);
                  starts.set(id, [
                    [
                      start[0] +
                        (is[index - 1][0] - was[index - 1][0] + is[index][0] - was[index][0]) / 2,
                      start[1] +
                        (is[index - 1][1] - was[index - 1][1] + is[index][1] - was[index][1]) / 2,
                    ],
                  ]);
                } else {
                  starts.set(id, startsOf(now, placed));
                }
              }
              if (selection === 'several vertices') {
                // The vertices selected keep the shape the write gave them
                const placed = placedOf(built, 'p').map((p) => p.position);
                const ring = ringOf(store.getFeature('p')?.geometry);
                expect(rounded([placed[1][0] - placed[0][0], placed[1][1] - placed[0][1]])).toEqual(
                  rounded([ring[2][0] - ring[0][0], ring[2][1] - ring[0][1]]),
                );
              }
              break;
            }
            case 'the pointer moves to where a vertex of another feature is drawn': {
              const target = ringOf(built.drawn.over(store.getFeature('q'))?.geometry)[2];
              handler.updateDrag(dragEvent(target[0], target[1], pressed));
              move = [target[0] - pressed[0], target[1] - pressed[1]];
              break;
            }
          }
          await expectPlaced(built, features, starts, move, operation, keepsShape, event);
          // Its write is in the coordinates of the document: the vertices where it placed them
          const placed = new Map(features.map((id) => [id, placedOf(built, id)]));
          const documents = new Map(
            features.map((id) => [id, store.getFeature(id)?.geometry as Feature['geometry']]),
          );
          handler.endDrag(context);
          for (const id of features) {
            expect(rounded(store.getFeature(id)?.geometry), `${id} written`).toEqual(
              rounded(
                placeVertices(documents.get(id) as Feature['geometry'], placed.get(id) ?? []),
              ),
            );
          }
        });
      }
    }
  }
});

describe('a drag of the radius of a circle another sketch moves', () => {
  for (const [operationName, { keepsShape, first }] of Object.entries(OPERATIONS)) {
    it(`asks the patch of the circle as it is drawn: ${operationName}`, () => {
      const built = scene(keepsShape);
      const { store, sketches, handler, drawn, told, context } = built;
      store.createFeature(circle('c', [2, 2], 50_000));
      sketches.put({
        id: 'other',
        edit: { kind: 'transform', target: ['c'], operation: first },
      });
      const drawnCircle = drawn.over(store.getFeature('c'))?.geometry;
      if (drawnCircle?.type !== 'Point') throw new Error('the circle is not drawn');
      const center = drawnCircle.coordinates as Coordinate;
      const pressed: Coordinate = [center[0] + 0.4, center[1]];
      built.grab({ type: 'radius', featureId: 'c' }, pressed);
      const pointer: Coordinate = [center[0] + 0.7, center[1] + 0.2];
      handler.updateDrag(dragEvent(pointer[0], pointer[1], pressed));
      const patch = told.patch as { properties: Record<string, number> };
      expect(round(patch.properties[RADIUS])).toBe(round(haversineDistanceMeters(center, pointer)));
      handler.endDrag(context);
      expect(round(store.getFeature('c')?.properties[RADIUS] as number)).toBe(
        round(haversineDistanceMeters(center, pointer)),
      );
      // The circle stays where the document holds it
      expect(store.getFeature('c')?.geometry).toEqual({ type: 'Point', coordinates: [2, 2] });
    });
  }
});

/** Who adds the patch that gives `p` a geometry */
const PATCHERS = [
  'an extension',
  'a drag of this client that goes on',
  'a drag of this client let go of',
] as const;
type Patcher = (typeof PATCHERS)[number];

/** The patches put over `p`: one that gives a geometry, one that gives attributes alone */
const PATCHES = ['a geometry', 'attributes alone'] as const;

/** A geometry of `p` of three vertices */
const TRIANGLE: Feature['geometry'] = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [8, 0],
      [0, 8],
      [0, 0],
    ],
  ],
};

/** Puts a patch over `p`, by who adds it */
function patchP(built: Scene, patcher: Patcher, patch: (typeof PATCHES)[number]): void {
  const edit = {
    kind: 'update' as const,
    featureId: 'p',
    patch: patch === 'a geometry' ? { geometry: TRIANGLE } : { properties: { note: 1 } },
  };
  if (patcher === 'an extension') {
    built.sketches.put({ id: 'other', edit });
    return;
  }
  const id = 'maplibre-gl-draw:drag-patch';
  built.sketches.put({ id, edit, drag: { operationId: 900, rows: null } });
  if (patcher === 'a drag of this client let go of') built.sketches.markBeingWritten(id);
}

/** Whether the vertices of `p` are taken from the select mode */
function taken(patcher: Patcher, patch: (typeof PATCHES)[number]): boolean {
  return patch === 'a geometry' && patcher !== 'a drag of this client that goes on';
}

/**
 * Whether the sketches tell no one when the patch comes, so that a drag going on sees it at the
 * next change of the sketches (the next move of the pointer): the patch of a drag of this client
 * let go of is marked, and the mark tells no listener of the sketches. A sketch of a drag of this
 * client is marked when that drag is let go of, and the select mode runs one drag at a time, so
 * this does not happen while a drag of vertices goes on; it is run as the other cells are
 */
function seenLate(patcher: Patcher): boolean {
  return patcher === 'a drag of this client let go of';
}

/** The handles the selection UI draws for a feature selected, by kind */
function handlesDrawn(built: Scene, featureId: string): { vertex: boolean; midpoint: boolean } {
  const options: { showVertex?: boolean; showMidpoint?: boolean }[] = [];
  const renderer = {
    setTransform: vi.fn(),
    setProjectionData: vi.fn(),
    draw: vi.fn(),
    computeCombinedFeatureBoundingBox: (features: Feature[]) =>
      computeSelectionBoundingBox(features),
    computeFeatureBoundingBox: (feature: Feature) => computeSelectionBoundingBox([feature]),
  };
  const handles = {
    setTransform: vi.fn(),
    setProjectionData: vi.fn(),
    drawAllHandles: (_feature: Feature, _bbox: unknown, shown: (typeof options)[number]) =>
      options.push(shown),
  };
  const feature = built.drawn.over(built.store.getFeature(featureId)) as Feature;
  renderSelectionUI(
    [feature],
    10,
    {} as CustomRenderMethodInput['defaultProjectionData'],
    {
      selectionUIRenderer: renderer as never,
      selectionHandlesRenderer: handles as never,
      pointInstanceRenderer: null,
      map: { ...makeMap(), getBounds: () => null } as never,
      scope: createSelectionScope(),
      anchorProjector: null,
      givesGeometry: (id) => built.drawn.givesGeometry(id),
    },
    null,
  );
  return {
    vertex: options.some((shown) => shown.showVertex === true),
    midpoint: options.some((shown) => shown.showMidpoint === true),
  };
}

describe('a feature another sketch gives a geometry to', () => {
  for (const patcher of PATCHERS) {
    for (const patch of PATCHES) {
      const title = `${patch} patched by ${patcher}`;

      it(`shows no vertex nor midpoint handle: ${title}`, () => {
        const built = scene();
        built.store.createFeature(square('p', 0, 0));
        expect(handlesDrawn(built, 'p')).toEqual({ vertex: true, midpoint: true });
        patchP(built, patcher, patch);
        const shown = !taken(patcher, patch);
        expect(handlesDrawn(built, 'p')).toEqual({ vertex: shown, midpoint: shown });
      });

      for (const kind of ['vertex', 'midpoint'] as const) {
        it(`starts no drag of a ${kind}: ${title}`, () => {
          const built = scene();
          const { store, handler, context, told } = built;
          store.createFeature(square('p', 0, 0));
          patchP(built, patcher, patch);
          const from: Coordinate = kind === 'vertex' ? [10, 0] : [5, 0];
          built.grab(
            {
              type: kind,
              featureId: 'p',
              vertexRef: { ring: 0, index: kind === 'vertex' ? 1 : 0 },
            },
            from,
          );
          expect(handler.isActive(), 'started').toBe(!taken(patcher, patch));
          if (!handler.isActive()) {
            expect(context.map.dragPan.isEnabled()).toBe(true);
            return;
          }
          handler.updateDrag(dragEvent(from[0] + 1, from[1] + 1, from));
          expect(told.vertices?.length).toBeGreaterThan(0);
          handler.endDrag(context);
        });
      }

      it(`is taken out of a drag of vertices going on when it is added: ${title}`, () => {
        const built = scene();
        const { store, handler, context, told, ended } = built;
        store.createFeature(square('p', 0, 0));
        store.createFeature(square('q', 10, 0));
        context.topology = { ...DEFAULT_TOPOLOGY_CONFIG, sharedVertexDrag: true };
        // A drag of the vertex of q at (10, 0), which p follows
        built.grab({ type: 'vertex', featureId: 'q', vertexRef: { ring: 0, index: 0 } }, [10, 0]);
        handler.updateDrag(dragEvent(11, 1, [10, 0]));
        expect(new Set(told.vertices?.map((v) => v.featureId))).toEqual(new Set(['p', 'q']));
        patchP(built, patcher, patch);
        const out = taken(patcher, patch);
        expect(handler.isActive()).toBe(true);
        if (out && seenLate(patcher)) {
          // The mark tells no one: p is still dragged, and leaves at the next move of the pointer
          expect(new Set(told.vertices?.map((v) => v.featureId))).toEqual(new Set(['p', 'q']));
          handler.updateDrag(dragEvent(11, 1, [10, 0]));
          expect(handler.isActive()).toBe(true);
        }
        expect(new Set(told.vertices?.map((v) => v.featureId))).toEqual(
          new Set(out ? ['q'] : ['p', 'q']),
        );
        // Its vertices are not drawn placed, nor written
        const before = store.getFeature('p')?.geometry;
        handler.endDrag(context);
        expect(ended).toEqual([false]);
        if (out) expect(store.getFeature('p')?.geometry).toEqual(before);
        else expect(ringOf(store.getFeature('p')?.geometry)[1]).toEqual([11, 1]);
      });

      it(`gives up a drag of its vertices alone when it is added: ${title}`, () => {
        const built = scene();
        const { store, handler, context, ended } = built;
        store.createFeature(square('p', 0, 0));
        built.grab({ type: 'vertex', featureId: 'p', vertexRef: { ring: 0, index: 1 } }, [10, 0]);
        handler.updateDrag(dragEvent(11, 1, [10, 0]));
        patchP(built, patcher, patch);
        const out = taken(patcher, patch);
        if (out && seenLate(patcher)) {
          // The mark tells no one: the drag goes on, and is given up at the next move of the pointer
          expect(handler.isActive()).toBe(true);
          expect(ended).toEqual([]);
          handler.updateDrag(dragEvent(11, 1, [10, 0]));
        }
        expect(handler.isActive()).toBe(!out);
        expect(ended).toEqual(out ? [true] : []);
        if (!out) handler.endDrag(context);
      });
    }
  }
});

/** Which is let go of first: the move of the whole feature, or the drag of its vertex */
const RELEASES = ['the whole move first', 'the vertex first'] as const;

/** Whose screen is read: the one who drags the vertex, or one who watches both */
const VIEWERS = ['the one who drags the vertex', 'one who watches'] as const;

/**
 * Two programs edit one feature at once, each on its own client: one moves the whole feature, the
 * other drags one of its vertices (on the screen of the one who drags it, the drag of the select
 * mode). Each client shows what the others do as a sketch an extension adds (the move, the
 * vertices the drag places, as `drag.changed` tells them), and a write reaches every client
 * before the next is let go of: the sketch of a program is marked when it is let go of, its write
 * arrives, and the sketch is removed
 */
describe('the writes of a feature moved whole by one program while another drags its vertex', () => {
  for (const [operationName, { keepsShape, first }] of Object.entries(OPERATIONS)) {
    for (const release of RELEASES) {
      for (const viewer of VIEWERS) {
        it(`draws and writes it as the sketches put together say: ${operationName}, ${release}, read by ${viewer}`, async () => {
          const mover = scene(keepsShape);
          const watcher = scene(keepsShape);
          const screens = [mover, watcher];
          const original = square('p', 0, 0);
          for (const { store } of screens) store.createFeature(original);
          const shown = viewer === 'one who watches' ? watcher : mover;
          const drawnOn = (built: Scene) =>
            rounded(built.drawn.over(built.store.getFeature('p'))?.geometry);
          /** The other programs move the feature whole */
          const whole = (built: Scene, isBeingWritten = false) =>
            built.sketches.put({
              id: 'whole',
              edit: { kind: 'transform', target: ['p'], operation: first },
              isBeingWritten,
            });
          /** The one who watches shows the vertex dragged where the drag places it */
          const relayVertex = (isBeingWritten = false) =>
            watcher.sketches.put({
              id: 'vertex',
              edit: { kind: 'placeVertices', vertices: placedOf(mover, 'p') },
              isBeingWritten,
            });
          for (const built of screens) whole(built);
          const pressed = startOn(mover, 'one vertex');
          mover.handler.updateDrag(
            dragEvent(pressed[0] + DELTA[0], pressed[1] + DELTA[1], pressed),
          );
          relayVertex();
          const vertexAt = (geometry: Feature['geometry']): VertexPlacement[] => {
            const at = ringOf(geometry)[2];
            return [
              {
                featureId: 'p',
                vertex: { ring: 0, index: 2 },
                position: [at[0] + DELTA[0], at[1] + DELTA[1]],
              },
            ];
          };
          // Both are drawn: the vertex placed in the document, all of it moved
          expect(drawnOn(shown), 'while both go on').toEqual(
            rounded(
              await movedBy(
                placeVertices(original.geometry, vertexAt(original.geometry)),
                first,
                keepsShape,
              ),
            ),
          );
          /** The move of the whole feature is let go of: written on every client */
          const writeWhole = async () => {
            for (const built of screens) {
              whole(built, true);
              await built.transforms.start(['p'], () => first, { rotationCenter: 'operation' });
              built.sketches.remove('whole');
            }
          };
          /** The drag of the vertex is let go of: written by its client, then reaching the other */
          const writeVertex = () => {
            relayVertex(true);
            mover.handler.endDrag(mover.context);
            watcher.store.updateFeature('p', { geometry: mover.store.getFeature('p')?.geometry });
            watcher.sketches.remove('vertex');
          };
          let expected: Feature['geometry'];
          if (release === 'the whole move first') {
            await writeWhole();
            // The drag starts again where the move put the vertex, and the pointer has not moved
            mover.handler.updateDrag(
              dragEvent(pressed[0] + DELTA[0], pressed[1] + DELTA[1], pressed),
            );
            relayVertex();
            const moved = mover.store.getFeature('p')?.geometry as Feature['geometry'];
            expect(drawnOn(shown), 'the move written').toEqual(
              rounded(placeVertices(moved, vertexAt(moved))),
            );
            writeVertex();
            expected = placeVertices(moved, vertexAt(moved));
          } else {
            writeVertex();
            const placed = placeVertices(original.geometry, vertexAt(original.geometry));
            expect(rounded(shown.store.getFeature('p')?.geometry), 'the vertex written').toEqual(
              rounded(placed),
            );
            // The vertex written goes along with the move of the whole feature
            expect(drawnOn(shown), 'the vertex written').toEqual(
              rounded(await movedBy(placed, first, keepsShape)),
            );
            await writeWhole();
            expected = await movedBy(placed, first, keepsShape);
          }
          // Both let go of, it is drawn as written, the same on every client
          for (const built of screens) {
            expect(rounded(built.store.getFeature('p')?.geometry), 'written').toEqual(
              rounded(expected),
            );
          }
          expect(drawnOn(shown), 'drawn as written').toEqual(rounded(expected));
          expect(mover.handler.isActive()).toBe(false);
        });
      }
    }
  }
});

/**
 * Writes of another program to `p` that reach it while a drag of the midpoint of its first segment
 * goes on: the ring written, and how far the vertex the midpoint adds starts from where it started
 * (by the design: by the mean of the moves of the two ends of its segment, each followed itself,
 * by the rule of `VertexRef`, a vertex written between them being no end of it)
 */
const SEGMENT_WRITES = [
  {
    name: 'a vertex written into its segment',
    ring: [
      [0, 0],
      [3, -4],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
    by: [0, 0],
  },
  {
    // Its first end is in the span the write changed, of a ring whose length changed: it cannot
    // be followed, and the vertex starts where it started, whatever the other end does (a write
    // that changes the length of a ring keeps the position of every vertex it can follow, so the
    // other end, followed, has not moved here)
    name: 'a vertex written into its segment and its first end moved, not followed: start kept',
    ring: [
      [0, 2],
      [3, -4],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 2],
    ],
    by: [0, 0],
  },
  {
    name: 'the ends of its segment written elsewhere',
    ring: [
      [0, 2],
      [10, 4],
      [10, 10],
      [0, 10],
      [0, 2],
    ],
    by: [0, 3],
  },
] as const;

/** Another sketch that moves `p` while the midpoint is dragged, or none */
const SEGMENT_MOVES: Record<string, TransformOperation | null> = {
  'no other sketch': null,
  'another sketch moves it': { kind: 'translate', from: [0, 0], to: [3, 1] },
};

describe('the vertex a midpoint adds, when a write of another program reaches its segment', () => {
  for (const { name, ring, by } of SEGMENT_WRITES) {
    for (const [moveName, operation] of Object.entries(SEGMENT_MOVES)) {
      it(`starts where the ends of its segment say: ${name}, ${moveName}`, async () => {
        const built = scene();
        const { store, rows, sketches, handler, context } = built;
        store.createFeature(square('p', 0, 0));
        if (operation)
          sketches.put({ id: 'other', edit: { kind: 'transform', target: ['p'], operation } });
        const pressed = startOn(built, 'a midpoint');
        const at = (): DragNormalizedEvent =>
          dragEvent(pressed[0] + DELTA[0], pressed[1] + DELTA[1], pressed);
        handler.updateDrag(at());
        // It starts at the middle of the segment in the document
        const start: Coordinate = [5, 0];
        expect(rounded(placedOf(built, 'p').map((p) => p.position))).toEqual([
          [start[0] + DELTA[0], start[1] + DELTA[1]],
        ]);
        rows.transact(
          () =>
            store.updateFeature('p', {
              geometry: { type: 'Polygon', coordinates: [ring.map(([x, y]) => [x, y])] },
            }),
          'remote',
        );
        handler.updateDrag(at());
        const placed = placedOf(built, 'p');
        expect(placed.map(({ vertex, added }) => ({ vertex, added }))).toEqual([
          // Still added just before the vertex that ended its segment
          { vertex: { ring: 0, index: ring.length === 6 ? 2 : 1 }, added: true },
        ]);
        expect(rounded(placed.map((p) => p.position))).toEqual([
          [start[0] + by[0] + DELTA[0], start[1] + by[1] + DELTA[1]],
        ]);
        handler.endDrag(context);
      });
    }
  }
});
