// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Vertex drags: move vertices, and insert a vertex by dragging a midpoint
 *
 * Neither writes while it goes on. It shows the vertices it moves with a sketch that places them
 * (`placeVertices`): each vertex dragged at the position it has in the document, moved as the
 * pointer moved (the point it is at now less the point the drag started at); for a midpoint, a
 * vertex added just before the vertex after the segment, at the position the pointer was pressed
 * at, moved as the pointer moved. The positions are those of the document: the pointer is not
 * mapped back through the move of another sketch (`transform`) that draws the feature moved, so
 * the vertices are drawn moved by it, at the pointer while it does not move after the drag started
 * and away from it by what it moved since; nothing is computed again when another sketch changes.
 * When another sketch moves the feature as it is drawn, the vertex a midpoint adds starts at the
 * middle of the positions of the two ends of the segment in the document, not at the point pressed
 * (a point where the feature is drawn, which would be drawn moved again). The vertices are placed
 * on the geometry the document holds, so a vertex another edit moves meanwhile is drawn where it
 * goes. The bulk edit being written in parts reaches the features before where their vertices
 * start is read. When it is let go of, it writes once, as `features.update` writes a geometry, as
 * the operation of the drag: the vertices placed on the geometry each feature has then, by the same
 * rules (`shared/utils/vertex-placements.ts`); the features that follow a shared vertex are written
 * in the same transaction. Nothing else of a feature is written.
 *
 * The vertices are held by their indices, and followed every time the geometry of their feature
 * changes, by the rule of `VertexRef` (`vertexFollower`). Where a vertex starts is read again
 * then, from the position the vertex followed has in the new geometry (the vertex a midpoint adds
 * starts moved by the mean of the moves of the two ends of its segment), and the move of the
 * pointer is added to it as before: a move of the whole feature another program wrote meanwhile
 * is kept, and so is the shape the vertices selected have after it. A vertex that cannot be
 * followed leaves the drag, as do the vertices of a feature that is deleted or locked (by itself,
 * its group or its layer) and those of a feature another sketch gives a geometry to (the handler
 * of the drag takes them out); the drag goes on with the others, and is given up when none is
 * left. Which features follow a shared vertex is decided when the drag starts and is not searched
 * again. Vertices taken out with their write (`split`) are placed and written where the drag shows
 * them, apart from the others, as `write` writes them.
 */

import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import { collectSharedVertexMoves } from '../../../operations/shared-vertex.js';
import { startVertexMove, type VertexState } from '../../../operations/vertex.js';
import type { DragState, VertexSelection } from '../../../shared/types/model.js';
import {
  placeVertices,
  type VertexPlacement,
  vertexFollower,
  vertexPositionOf,
} from '../../../shared/utils/vertex-placements.js';
import { hasVertexRef, isSameVertexRef } from '../../../shared/utils/vertex-ref.js';
import { isFeatureLocked } from '../../../store/lock.js';
import type { Feature, StoreChange, VertexRef } from '../../../store/types.js';
import type { EngineModeContext } from '../../handler.js';
import type { DragFollow, DragLeave, DragShown, DragSplit, SketchDrag } from './operation.js';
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

/** Whether two lists of vertices name the same vertices in the same order, from the same starts */
function sameVertices(a: readonly DraggedVertex[], b: readonly DraggedVertex[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (v, i) =>
        isSameVertexRef(v.vertex, b[i].vertex) &&
        v.start[0] === b[i].start[0] &&
        v.start[1] === b[i].start[1],
    )
  );
}

/** The vertex before a vertex in its ring (null for none: the first) */
function vertexBefore(vertex: VertexRef): VertexRef | null {
  return vertex.index > 0 ? { ...vertex, index: vertex.index - 1 } : null;
}

/**
 * Where a vertex dragged starts on a geometry of its feature it was followed onto: the position
 * of the vertex followed in it; for the vertex a midpoint adds, where it started moved by the mean
 * of the moves of the two ends of its segment (the vertex it holds and the one before, each
 * followed itself, so that a vertex written between them is not read as an end). Where it started
 * before when a position is not there
 *
 * @param follow - Follows a vertex of the geometry it was last followed on onto this one
 */
function startOn(
  entry: DraggedFeature,
  dragged: DraggedVertex,
  vertex: VertexRef,
  geometry: Feature['geometry'],
  follow: (vertex: VertexRef) => VertexRef | null,
): readonly [number, number] {
  if (!entry.added) return vertexPositionOf(geometry, vertex) ?? dragged.start;
  const firstVertex = vertexBefore(dragged.vertex);
  const firstNow = firstVertex && follow(firstVertex);
  if (!firstVertex || !firstNow) return dragged.start;
  const firstBefore = vertexPositionOf(entry.geometry, firstVertex);
  const lastBefore = vertexPositionOf(entry.geometry, dragged.vertex);
  const first = vertexPositionOf(geometry, firstNow);
  const last = vertexPositionOf(geometry, vertex);
  if (!firstBefore || !lastBefore || !first || !last) return dragged.start;
  return [
    dragged.start[0] + (first[0] - firstBefore[0] + last[0] - lastBefore[0]) / 2,
    dragged.start[1] + (first[1] - firstBefore[1] + last[1] - lastBefore[1]) / 2,
  ];
}

/**
 * The vertices of a feature of a drag followed onto a geometry of the feature from the one they
 * were last followed on, each once, with where they start read again on it (`startOn`): those it
 * cannot follow are left out
 */
function followedOn(entry: DraggedFeature, geometry: Feature['geometry']): DraggedVertex[] {
  if (geometry === entry.geometry) return entry.vertices;
  const follow = vertexFollower(entry.geometry, geometry);
  const vertices: DraggedVertex[] = [];
  for (const dragged of entry.vertices) {
    const vertex = follow(dragged.vertex, entry.added);
    if (vertex) {
      const start = startOn(entry, dragged, vertex, geometry, (other) => follow(other));
      vertices.push({ ...dragged, vertex, start });
    }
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
 * What a drag of vertices reads and writes with: the document, the patches, and the shapes as they
 * are drawn (whether another sketch moves the feature as it is drawn, when a midpoint starts)
 */
type VertexDragDeps = Pick<EngineModeContext, 'store' | 'patches' | 'drawn' | 'sketches'>;

/**
 * A drag of vertices, or of a midpoint (the vertex it adds)
 *
 * @internal
 */
export class VertexDrag implements SketchDrag {
  readonly features: readonly string[];
  /** The features whose vertices it moves */
  #features: DraggedFeature[];
  /** The move of the pointer shown last, from where the drag started (null before any) */
  #delta: readonly [number, number] | null;
  /** What it shows now */
  #shown: DragShown;

  /**
   * @param type - A drag of vertices, or of a midpoint (it shows its vertex from the start)
   * @param grabbed - The feature whose vertex the pointer grabbed (the others follow it)
   * @param features - The vertices it moves, feature by feature
   * @param from - The position the drag started at
   * @param deps - What the features and the locks are read from, and the vertices written with
   */
  constructor(
    private readonly type: 'vertex' | 'midpoint',
    private readonly grabbed: string,
    features: DraggedFeature[],
    private readonly from: readonly [number, number],
    private readonly deps: VertexDragDeps,
  ) {
    this.features = features.map((entry) => entry.featureId);
    this.#features = features;
    this.#delta = type === 'midpoint' ? [0, 0] : null;
    this.#shown = this.#showing(this.#stateOf(), this.#followedOf());
  }

  moveTo(event: DragNormalizedEvent): boolean {
    this.#delta = [event.lngLat.lng - this.from[0], event.lngLat.lat - this.from[1]];
    this.#shown = this.#showing(this.#shown.state, this.#shown.followed);
    return true;
  }

  shown(): DragShown {
    return this.#shown;
  }

  /** Whether a feature still has a vertex in the drag */
  keeps(featureId: string): boolean {
    return this.#features.some((entry) => entry.featureId === featureId);
  }

  /**
   * Takes features out of it (every vertex of theirs), or vertices of one feature: the other
   * vertices go on, and a feature left without a vertex leaves it
   */
  leave(target: DragLeave): DragFollow {
    let followed = false;
    const kept: DraggedFeature[] = [];
    for (const entry of this.#features) {
      if ('ids' in target) {
        if (target.ids.has(entry.featureId)) {
          followed = true;
          continue;
        }
      } else if (target.featureId === entry.featureId) {
        const vertices = entry.vertices.filter(
          (dragged) => !target.vertices.some((vertex) => isSameVertexRef(vertex, dragged.vertex)),
        );
        if (vertices.length !== entry.vertices.length) {
          entry.vertices = vertices;
          followed = true;
        }
        if (vertices.length === 0) continue;
      }
      kept.push(entry);
    }
    if (!followed) return 'same';
    this.#features = kept;
    if (kept.length === 0) return 'empty';
    this.#shown = this.#showing(this.#stateOf(), this.#followedOf());
    return 'followed';
  }

  /**
   * What it shows now of features (every vertex of theirs), or of vertices of one feature, about to
   * be taken out with their write: placed where it shows them, and written there as `write` writes
   * them; `whole` when nothing else would be left (moved or not), null when none of them is in it
   * or, with something left, before the pointer moved. Nothing of it changes
   */
  split(target: DragLeave): DragSplit | 'whole' | null {
    const taken: DraggedFeature[] = [];
    let left = false;
    for (const entry of this.#features) {
      if ('ids' in target) {
        if (target.ids.has(entry.featureId)) taken.push(entry);
        else left = true;
        continue;
      }
      if (target.featureId !== entry.featureId) {
        left = true;
        continue;
      }
      const named = (dragged: DraggedVertex) =>
        target.vertices.some((vertex) => isSameVertexRef(vertex, dragged.vertex));
      const vertices = entry.vertices.filter(named);
      if (vertices.length < entry.vertices.length) left = true;
      if (vertices.length > 0) taken.push({ ...entry, vertices });
    }
    if (taken.length === 0) return null;
    if (!left) return 'whole';
    const delta = this.#delta;
    if (!delta) return null;
    const places: VertexPlacement[] = [];
    for (const { featureId, vertices, added } of taken) {
      for (const place of placesOf(vertices, added, delta)) places.push({ featureId, ...place });
    }
    return {
      edit: { kind: 'placeVertices', vertices: places },
      write: (options) => {
        this.#writeOf(taken, delta, options);
        return null;
      },
    };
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
  write(options: { readonly operationId: number }): null {
    const delta = this.#delta;
    if (delta) this.#writeOf(this.#features, delta, options);
    return null;
  }

  /**
   * Writes vertices of features placed by a move of the pointer, once, as `features.update` writes
   * a geometry, as the operation of the number given: on the geometry each feature has then, the
   * vertices followed to it
   */
  #writeOf(
    features: readonly DraggedFeature[],
    delta: readonly [number, number],
    options: { readonly operationId: number },
  ): void {
    const entries = new Map(features.map((entry) => [entry.featureId, entry]));
    this.deps.patches.write(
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
  }

  /**
   * Reads the features of the drag again: the vertices of a feature whose geometry changed are
   * followed, and a feature deleted or locked, or left without a vertex it can follow, leaves the
   * drag
   */
  #readAgain(): DragFollow {
    const { store } = this.deps;
    let followed = false;
    const kept: DraggedFeature[] = [];
    for (const entry of this.#features) {
      const feature = store.getFeature(entry.featureId);
      if (!feature || isFeatureLocked(feature, store)) {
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
    this.#shown = this.#showing(this.#stateOf(), this.#followedOf());
    return 'followed';
  }

  /** What it shows, from the vertices it moves now and the move of the pointer shown last */
  #showing(state: DragState, followed: VertexSelection[] | null): DragShown {
    const delta = this.#delta;
    if (!delta)
      return { edit: null, operation: null, vertices: null, patch: null, state, followed };
    const vertices: VertexPlacement[] = [];
    for (const { featureId, vertices: dragged, added } of this.#features) {
      for (const place of placesOf(dragged, added, delta)) vertices.push({ featureId, ...place });
    }
    return {
      edit: { kind: 'placeVertices', vertices },
      operation: null,
      vertices,
      patch: null,
      state,
      followed,
    };
  }

  /** The drag state: the vertex grabbed (none once it left the drag) */
  #stateOf(): DragState {
    const main = this.#features.find((entry) => entry.featureId === this.grabbed);
    const grabbed = main?.vertices.find((dragged) => dragged.grabbed);
    return {
      operation: this.type,
      activeVertex: grabbed?.vertex,
      activeFeatureId: grabbed ? this.grabbed : undefined,
    };
  }

  /** The vertices of the features that follow a shared vertex (none for a midpoint) */
  #followedOf(): VertexSelection[] | null {
    if (this.type === 'midpoint') return null;
    const followers = this.#features
      .filter((entry) => entry.featureId !== this.grabbed)
      .map((entry) => ({
        featureId: entry.featureId,
        vertices: entry.vertices.map((dragged) => dragged.vertex),
      }));
    return followers.length > 0 ? followers : null;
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
 * Start a vertex drag. Returns null when the feature or the vertex is gone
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

  // The bulk edit being written reaches the features that follow before where they are is read
  // (the drag applied it to the feature grabbed)
  for (const followerState of sharedVertexStates) store.applyEditFirst?.(followerState.featureId);
  const followers = sharedVertexStates.flatMap((followerState) => {
    const follower = store.getFeature(followerState.featureId);
    return follower ? [draggedOf(follower, followerState)] : [];
  });
  return new VertexDrag(
    'vertex',
    featureId,
    [draggedOf(feature, state, vertexRef), ...followers],
    [startLngLat.lng, startLngLat.lat],
    context,
  );
}

/**
 * Start a midpoint drag: a vertex added in the segment after `after`, at the position the pointer
 * was pressed at (at the middle of the positions of the ends of the segment in the document when
 * another sketch moves the feature as it is drawn), shown from the start and moved with the
 * pointer. Returns null when the feature is gone, or the segment is not there
 */
export function startMidpointDrag(
  event: DragNormalizedEvent,
  featureId: string,
  after: VertexRef,
  deps: VertexDragDeps,
): VertexDrag | null {
  const { store } = deps;
  const feature = store.getFeature(featureId);
  if (!feature) return null;

  const startLngLat = dragStartLngLat(event);
  const pressed: [number, number] = [startLngLat.lng, startLngLat.lat];
  // The vertex is added just before the vertex after the segment
  const before: VertexRef = { ...after, index: after.index + 1 };
  const first = vertexPositionOf(feature.geometry, after);
  const last = vertexPositionOf(feature.geometry, before);
  if (!first || !last) return null;
  // The point pressed is where the feature is drawn: where another sketch moves it, the vertex
  // starts on the segment as the document holds it, and is drawn moved with it
  const start: [number, number] = deps.sketches.transformOf(featureId)
    ? [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2]
    : pressed;
  const added = placeVertices(feature.geometry, [{ vertex: before, position: start, added: true }]);
  if (added === feature.geometry) return null;
  // The vertices selected of the feature would be drawn on the shape with the vertex added, the
  // vertex after it named by the index before it: the selection ends when the drag starts, as it
  // ended when the vertex was written then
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
    pressed,
    deps,
  );
}
