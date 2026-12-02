// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Vertex drags: move vertices, and insert a vertex by dragging a midpoint
 *
 * Neither writes while it goes on. It shows the vertices it moves with a sketch that places them
 * (`placeVertices`): each vertex dragged at the position it had when the drag started, moved as
 * the pointer moved; for a midpoint, a vertex added just before the vertex after the segment, at
 * the position the pointer was pressed at, moved as the pointer moved. The vertices are placed on
 * the geometry the document holds, so a vertex another edit moves meanwhile is drawn where it
 * goes. When it is let go of, it writes once, as the operation of the drag: the vertices placed
 * on the geometry each feature has then, by the same rules (`shared/utils/vertex-placements.ts`),
 * after the bulk edit being written in parts is applied first to the feature; the features that
 * follow a shared vertex are written in the same transaction. Nothing else of a feature is
 * written.
 *
 * The vertices are held by their indices, and followed every time the geometry of their feature
 * changes, by the rule of `VertexRef` (`vertexFollower`). A vertex that cannot be followed leaves
 * the drag, as do the vertices of a feature that is deleted or locked (by itself, its group or its
 * layer); the drag goes on with the others, and is given up when none is left. Which features
 * follow a shared vertex is decided when the drag starts and is not searched again.
 */

import type { IdSet } from '../../../api/model.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import { collectSharedVertexMoves } from '../../../operations/shared-vertex.js';
import { startVertexMove, type VertexState } from '../../../operations/vertex.js';
import { idSetOf } from '../../../shared/utils/id-set-view.js';
import {
  placeVertices,
  type VertexPlacement,
  vertexFollower,
  vertexPositionOf,
} from '../../../shared/utils/vertex-placements.js';
import { hasVertexRef, isSameVertexRef } from '../../../shared/utils/vertex-ref.js';
import { isFeatureLocked } from '../../../store/lock.js';
import type { Feature, StoreChange, VertexRef } from '../../../store/types.js';
import type { SketchEdit } from '../../../view/sketch/sketches.js';
import type { EngineModeContext } from '../../handler.js';
import type { DragFollow, DragStore, DragWriteDeps, SketchDrag } from './operation.js';
import { dragStartLngLat } from './operation.js';

/**
 * Whether the modifier key that temporarily disables shared-vertex following is held down
 *
 * The temporary-disable key is shared with snapping (`snapping.disableKey` of the options, 'alt' by default).
 * Holding it down when starting a drag escapes to a solitary move for that one drag only.
 *
 * The decision looks only at the normalized modifier keys of the drag start event (core does not
 * deal with raw DOM events). Pressing or releasing the key mid-drag does not change the set.
 * When disableKey is 'none', no modifier-key-based temporary disabling is performed.
 */
function isSharedVertexDragSuppressed(
  event: DragNormalizedEvent,
  context: EngineModeContext,
): boolean {
  const disableKey = context.snapOptions?.disableKey ?? 'alt';
  if (disableKey === 'none') return false;
  return event.modifiers?.[disableKey] === true;
}

/** A vertex a drag moves: where it is now, and where it was when the drag started */
interface DraggedVertex {
  readonly vertex: VertexRef;
  readonly start: readonly [number, number];
  /** Whether it is the vertex the pointer grabbed (the drag state names it) */
  readonly grabbed?: boolean;
}

/** The vertices a drag moves of one feature, and the geometry they were last followed on */
interface DraggedFeature {
  readonly featureId: string;
  /** The geometry of the feature the vertices were last followed on */
  geometry: Feature['geometry'];
  /** The vertices moved; for a midpoint, the vertex after the segment the vertex is added in */
  vertices: DraggedVertex[];
  /** Whether the vertex is added just before the vertex it holds (a midpoint) */
  readonly added: boolean;
}

/** The vertices of a feature dragged, each once (a vertex followed onto another is one) */
function distinctVertices(vertices: DraggedVertex[]): DraggedVertex[] {
  const out: DraggedVertex[] = [];
  for (const entry of vertices) {
    const at = out.findIndex((other) => isSameVertexRef(other.vertex, entry.vertex));
    if (at < 0) out.push(entry);
    else if (entry.grabbed) out[at] = { ...out[at], grabbed: true };
  }
  return out;
}

/** Whether two lists of vertices name the same vertices in the same order */
function sameVertices(a: readonly DraggedVertex[], b: readonly DraggedVertex[]): boolean {
  return a.length === b.length && a.every((v, i) => isSameVertexRef(v.vertex, b[i].vertex));
}

/**
 * The vertices of a feature of a drag followed onto a geometry of the feature from the one they
 * were last followed on, each once: those it cannot follow are left out
 */
function followedOn(entry: DraggedFeature, geometry: Feature['geometry']): DraggedVertex[] {
  if (geometry === entry.geometry) return entry.vertices;
  const follow = vertexFollower(entry.geometry, geometry);
  const vertices: DraggedVertex[] = [];
  for (const dragged of entry.vertices) {
    const vertex = follow(dragged.vertex, entry.added);
    if (vertex) vertices.push({ ...dragged, vertex });
  }
  return distinctVertices(vertices);
}

/** Where vertices dragged are placed for a move of the pointer (added before the ones held) */
function placesOf(
  vertices: readonly DraggedVertex[],
  added: boolean,
  delta: readonly [number, number],
): Omit<VertexPlacement, 'featureId'>[] {
  return vertices.map(({ vertex, start }) =>
    added
      ? { vertex, position: [start[0] + delta[0], start[1] + delta[1]], added: true }
      : { vertex, position: [start[0] + delta[0], start[1] + delta[1]] },
  );
}

/**
 * A drag of vertices, or of a midpoint (the vertex it adds)
 *
 * @internal
 */
export class VertexDrag implements SketchDrag {
  /** The features whose vertices it moves */
  #features: DraggedFeature[];
  /** The move of the pointer shown last, from where the drag started (null before any) */
  #delta: readonly [number, number] | null;

  /**
   * @param type - A drag of vertices, or of a midpoint (it shows its vertex from the start)
   * @param grabbed - The feature whose vertex the pointer grabbed (the others follow it)
   * @param features - The vertices it moves, feature by feature
   * @param from - The position the drag started at
   * @param store - What the features and the locks are read from, and the state of the drag is
   *   written to
   */
  constructor(
    readonly type: 'vertex' | 'midpoint',
    private readonly grabbed: string,
    features: DraggedFeature[],
    private readonly from: readonly [number, number],
    private readonly store: DragStore,
  ) {
    this.#features = features;
    this.#delta = type === 'midpoint' ? [0, 0] : null;
  }

  showAt(event: DragNormalizedEvent): SketchEdit {
    this.#delta = [event.lngLat.lng - this.from[0], event.lngLat.lat - this.from[1]];
    return this.#edit(this.#delta);
  }

  shown(): SketchEdit | null {
    return this.#delta ? this.#edit(this.#delta) : null;
  }

  /** The features of the vertices left in the drag */
  featureIds(): IdSet {
    return idSetOf(this.#features.map((entry) => entry.featureId));
  }

  /**
   * Follows a change of the document: when it changed a feature of the drag, or a group or a
   * layer (whose lock may lock one), the features of the drag are read again
   */
  follow(change: StoreChange): DragFollow {
    if (change.groups?.updated || change.layers?.updated) return this.#readAgain();
    const ids = new Set(this.#features.map((entry) => entry.featureId));
    const named = (entries: readonly { id: string }[] | undefined): boolean =>
      entries?.some((entry) => ids.has(entry.id)) ?? false;
    if (named(change.features?.updated) || named(change.features?.deleted)) {
      return this.#readAgain();
    }
    return 'same';
  }

  /**
   * Writes the vertices it shows, once, as `features.update` writes a geometry, as the operation of
   * the number given: on the geometry each feature has then (the bulk edit being written applied
   * to it first), the vertices followed to it
   */
  write(deps: DragWriteDeps, options: { readonly operationId: number }): Promise<unknown> {
    const delta = this.#delta;
    if (!delta) return Promise.resolve();
    const entries = new Map(this.#features.map((entry) => [entry.featureId, entry]));
    deps.patches.write(
      entries.keys(),
      (feature) => {
        const entry = entries.get(feature.id) as DraggedFeature;
        const vertices = followedOn(entry, feature.geometry);
        if (vertices.length === 0) return null;
        const geometry = placeVertices(feature.geometry, placesOf(vertices, entry.added, delta));
        return geometry === feature.geometry ? null : { geometry };
      },
      options,
    );
    return Promise.resolve();
  }

  /** The followed vertices are no longer drawn once the drag ends */
  finish(): void {
    this.store.setFollowedVertices?.(null);
  }

  /**
   * Reads the features of the drag again: the vertices of a feature whose geometry changed are
   * followed, and a feature deleted or locked, or left without a vertex it can follow, leaves the
   * drag
   */
  #readAgain(): DragFollow {
    let followed = false;
    const kept: DraggedFeature[] = [];
    for (const entry of this.#features) {
      const feature = this.store.getFeature(entry.featureId);
      if (!feature || isFeatureLocked(feature, this.store)) {
        followed = true;
        continue;
      }
      if (feature.geometry !== entry.geometry) {
        const vertices = followedOn(entry, feature.geometry);
        entry.geometry = feature.geometry;
        if (!sameVertices(vertices, entry.vertices)) {
          entry.vertices = vertices;
          followed = true;
        }
      }
      if (entry.vertices.length > 0) kept.push(entry);
      else followed = true;
    }
    if (!followed) return 'same';
    this.#features = kept;
    if (kept.length === 0) return 'empty';
    this.#showState();
    return 'followed';
  }

  /** What its sketch shows for a move of the pointer */
  #edit(delta: readonly [number, number]): SketchEdit {
    const vertices: VertexPlacement[] = [];
    for (const { featureId, places } of this.#featuresPlaced(delta)) {
      for (const place of places) vertices.push({ featureId, ...place });
    }
    return { kind: 'placeVertices', vertices };
  }

  /** The vertices placed of each feature for a move of the pointer */
  #featuresPlaced(
    delta: readonly [number, number],
  ): { featureId: string; places: Omit<VertexPlacement, 'featureId'>[] }[] {
    return this.#features.map(({ featureId, vertices, added }) => ({
      featureId,
      places: placesOf(vertices, added, delta),
    }));
  }

  /**
   * The state of this client the drag is drawn with, as its vertices are followed: the vertex
   * grabbed (none once it left the drag), and the vertices of the features that follow a shared
   * vertex
   */
  #showState(): void {
    const main = this.#features.find((entry) => entry.featureId === this.grabbed);
    const grabbed = main?.vertices.find((dragged) => dragged.grabbed);
    this.store.setDragState({
      operation: this.type,
      activeVertex: grabbed?.vertex,
      activeFeatureId: grabbed ? this.grabbed : undefined,
    });
    if (this.type === 'midpoint') return;
    this.store.setFollowedVertices?.(
      this.#features
        .filter((entry) => entry.featureId !== this.grabbed)
        .map((entry) => ({
          featureId: entry.featureId,
          vertices: entry.vertices.map((dragged) => dragged.vertex),
        })),
    );
  }
}

/** The vertices of a feature a drag moves, with their positions when it started */
function draggedOf(feature: Feature, state: VertexState, grabbed?: VertexRef): DraggedFeature {
  const vertices: DraggedVertex[] = [];
  for (const vertex of state.vertices) {
    const start = vertexPositionOf(feature.geometry, vertex);
    if (!start) continue;
    vertices.push(
      grabbed && isSameVertexRef(vertex, grabbed)
        ? { vertex, start, grabbed: true }
        : { vertex, start },
    );
  }
  return { featureId: feature.id, geometry: feature.geometry, vertices, added: false };
}

/**
 * Start a vertex drag, and set the DragState and the followed vertices it draws from. Returns
 * null when the feature or the vertex is gone
 */
export function startVertexDrag(
  event: DragNormalizedEvent,
  featureId: string,
  vertexRef: VertexRef,
  context: EngineModeContext,
): VertexDrag | null {
  const { store, spatialIndex } = context;
  const feature = store.getFeature(featureId);
  if (!feature) return null;

  const startLngLat = dragStartLngLat(event);

  // Check the currently selected vertices
  const selectedVertices = store.getVertexSelection();
  let vertexRefsToMove: readonly VertexRef[];

  if (
    selectedVertices &&
    selectedVertices.featureId === featureId &&
    hasVertexRef(selectedVertices.vertices, vertexRef)
  ) {
    // If the vertex being dragged is one of the selected vertices, move every selected vertex
    // (a multiple selection spanning rings and parts can be moved as-is too)
    vertexRefsToMove = selectedVertices.vertices;
  } else {
    // Otherwise move only the vertex being dragged
    vertexRefsToMove = [vertexRef];
  }

  // Simultaneous movement of shared vertices (options.topology.sharedVertexDrag).
  // The following set is determined at the start and is not re-searched afterwards.
  // If the temporary-disable modifier key (the same key as for snapping) is held down, no set
  // is built.
  let sharedVertexStates: VertexState[] = [];
  if (context.topology?.sharedVertexDrag && !isSharedVertexDragSuppressed(event, context)) {
    const shared = collectSharedVertexMoves({
      store,
      spatialIndex,
      feature,
      vertexRefs: vertexRefsToMove,
    });
    vertexRefsToMove = shared.mainRefs;
    sharedVertexStates = shared.followers;
  }

  const state = startVertexMove(feature, vertexRefsToMove);
  if (!state) return null;

  // Write the following vertices into the UI state so they are drawn in a style distinct from
  // the selected vertices. They are set back to null when the drag ends.
  store.setFollowedVertices?.(
    sharedVertexStates.map((followerState) => ({
      featureId: followerState.featureId,
      vertices: followerState.vertices,
    })),
  );

  // Set the DragState (activeVertex is the vertex the drag started from)
  store.setDragState({
    operation: 'vertex',
    activeVertex: vertexRef,
    activeFeatureId: featureId,
  });

  const followers = sharedVertexStates.flatMap((followerState) => {
    const follower = store.getFeature(followerState.featureId);
    return follower ? [draggedOf(follower, followerState)] : [];
  });
  return new VertexDrag(
    'vertex',
    featureId,
    [draggedOf(feature, state, vertexRef), ...followers],
    [startLngLat.lng, startLngLat.lat],
    store,
  );
}

/**
 * Start a midpoint drag: a vertex added in the segment after `after`, at the position the pointer
 * was pressed at, shown from the start and moved with the pointer. Returns null when the feature
 * is gone, or the segment is not there
 */
export function startMidpointDrag(
  event: DragNormalizedEvent,
  featureId: string,
  after: VertexRef,
  store: DragStore,
): VertexDrag | null {
  const feature = store.getFeature(featureId);
  if (!feature) return null;

  const startLngLat = dragStartLngLat(event);
  const start: [number, number] = [startLngLat.lng, startLngLat.lat];
  // The vertex is added just before the vertex after the segment
  const before: VertexRef = { ...after, index: after.index + 1 };
  if (!vertexPositionOf(feature.geometry, after) || !vertexPositionOf(feature.geometry, before)) {
    return null;
  }
  const added = placeVertices(feature.geometry, [{ vertex: before, position: start, added: true }]);
  if (added === feature.geometry) return null;
  // The vertices selected of the feature are not followed across the vertex added: the selection
  // ends when the drag starts, as it ended when the vertex was written then
  if (store.getVertexSelection()?.featureId === featureId) store.setSelectedVertices(null);

  return new VertexDrag(
    'midpoint',
    featureId,
    [
      {
        featureId,
        geometry: feature.geometry,
        vertices: [{ vertex: before, start, grabbed: true }],
        added: true,
      },
    ],
    start,
    store,
  );
}
