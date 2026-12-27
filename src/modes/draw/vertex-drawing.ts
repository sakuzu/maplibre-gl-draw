// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Drawing a shape vertex by vertex: what the line and the polygon drawing modes share
 *
 * A click places a vertex, and a click snapped to a boundary after one snapped to the same
 * network takes in the vertices between them (tracing). A click on the closing vertex, a
 * double click or Enter creates the shape, Backspace removes the last vertex, Escape drops the
 * drawing (and leaves the mode when nothing is drawn), and the vertices can be undone and
 * redone. A click on the last placed vertex places no second vertex there, so the two clicks of
 * a double click place its position once. Snapping can put that vertex some pixels away from the
 * pointer, so a click where the pointer placed it counts as a click on it, until the pointer
 * leaves that place. It is written to the extension contract, through the `ModeContext` alone.
 */

import type { ModeContext } from '../../api/extension/context.js';
import type { DrawPointerEvent, ModeHandler } from '../../api/extension/mode.js';
import type { FeatureInput } from '../../api/model.js';
import type { SnapPreference } from '../../api/state.js';
import type { Coordinate } from '../../store/types.js';
import type { TraceAnchor } from './trace-support.js';
import { computeTracePath, readTraceAnchor, traceSourceOf } from './trace-support.js';

/** How near a placed vertex a click is a click on it, in pixels */
const VERTEX_CLICK_TOLERANCE = 10;

/**
 * What differs between the shapes drawn vertex by vertex
 *
 * @internal
 */
export interface VertexShape {
  /** The number of vertices the shape needs */
  readonly minVertices: number;
  /** The index of the vertex a click on which finishes the shape */
  closingVertex(vertices: readonly Coordinate[]): number;
  /**
   * The preview of the shape
   *
   * @param pointer - The positions from the last vertex to the pointer (the traced ones, then
   *   the pointer), or null to show the placed vertices only
   * @param closable - Whether a click now would finish the shape
   */
  preview(
    vertices: readonly Coordinate[],
    pointer: readonly Coordinate[] | null,
    closable: boolean,
  ): {
    feature: FeatureInput;
    options?: { confirmedVertices?: number; highlightVertex?: number };
  };
  /** The feature the vertices make */
  feature(vertices: readonly Coordinate[]): FeatureInput;
}

/**
 * Creates the handler of a mode that draws a shape vertex by vertex
 *
 * @internal
 */
export function createVertexDrawing(ctx: ModeContext, shape: VertexShape): ModeHandler {
  const source = traceSourceOf(ctx);
  let vertices: Coordinate[] = [];
  /** The vertices undone, to redo */
  let redo: Coordinate[] = [];
  /** The last position of the pointer, to keep the dashed line on undo and redo */
  let pointer: Coordinate | null = null;
  /** Whether the pointer is on the closing vertex */
  let nearClosing = false;
  /** The snap target of the last placed vertex: where the next trace starts */
  let traceAnchor: TraceAnchor | null = null;
  /** The traced vertices up to the pointer, shown before they are placed */
  let tracePreview: Coordinate[] | null = null;
  /**
   * How far from the last vertex the pointer clicked to place it, in pixels, as snapping may
   * have put the vertex beside the pointer; null once the pointer left that place. It is kept
   * from the vertex, so that zooming does not take the place away from it
   */
  let placedOffset: [x: number, y: number] | null = null;

  const closable = (): boolean => vertices.length >= shape.minVertices && nearClosing;

  /** How far the pointer is from a position, in pixels */
  const offsetFrom = (event: DrawPointerEvent, position: Coordinate): [number, number] => {
    const [x, y] = ctx.screen.project(position);
    return [event.point[0] - x, event.point[1] - y];
  };

  /** Whether the pointer is where it placed the last vertex */
  const onPlaced = (event: DrawPointerEvent): boolean => {
    if (!placedOffset) return false;
    const [x, y] = offsetFrom(event, vertices[vertices.length - 1]);
    return Math.hypot(x - placedOffset[0], y - placedOffset[1]) <= VERTEX_CLICK_TOLERANCE;
  };

  /**
   * Whether the input is on a placed vertex: it lands exactly there, which is all that counts for
   * the input made from code, as it is not a click of a hand. For the pointer, near the vertex
   * counts too, and for the last vertex near where the pointer placed it, unless the pointer now
   * snaps to a vertex of a feature, which is then a vertex to place
   */
  const onVertex = (event: DrawPointerEvent, index: number): boolean => {
    const vertex = vertices[index];
    const [lng, lat] = event.snapped.lngLat;
    if (lng === vertex[0] && lat === vertex[1]) return true;
    if (event.programmatic) return false;
    if (Math.hypot(...offsetFrom(event, vertex)) <= VERTEX_CLICK_TOLERANCE) return true;
    return (
      index === vertices.length - 1 && event.snapped.target?.kind !== 'vertex' && onPlaced(event)
    );
  };

  const show = (withPointer: boolean): void => {
    if (vertices.length === 0) {
      ctx.preview.clear();
      return;
    }
    const tail = withPointer && pointer ? [...(tracePreview ?? []), pointer] : null;
    const { feature, options } = shape.preview(vertices, tail, closable());
    ctx.preview.set(feature, options);
  };

  /** Forgets the click that placed the last vertex: the trace starts over */
  const clearLastClick = (): void => {
    traceAnchor = null;
    tracePreview = null;
    placedOffset = null;
  };

  const reset = (): void => {
    vertices = [];
    redo = [];
    pointer = null;
    nearClosing = false;
    clearLastClick();
    ctx.preview.clear();
  };

  const finish = (): void => {
    if (vertices.length < shape.minVertices) return;
    const input = shape.feature(vertices);
    ctx.draw.transact(() => {
      const feature = ctx.commitFeature(input);
      if (feature) ctx.draw.selection.set('feature', [feature.id]);
    });
    reset();
    ctx.setMode('select');
  };

  const place = (event: DrawPointerEvent): void => {
    // The vertices of the boundary between the last placed vertex and this one come first
    const anchor = readTraceAnchor(source, event);
    const path = computeTracePath(source, traceAnchor, anchor);
    if (path) vertices.push(...path);
    traceAnchor = anchor;
    tracePreview = null;
    const vertex: Coordinate = [event.snapped.lngLat[0], event.snapped.lngLat[1]];
    vertices.push(vertex);
    placedOffset = event.programmatic ? null : offsetFrom(event, vertex);
    redo = [];
    show(false);
  };

  const snapPreference: SnapPreference = {
    // The boundary the trace started along wins a tie between snapping candidates
    get prefer() {
      if (!traceAnchor || !source.isEnabled()) return null;
      return {
        featureId: traceAnchor.featureId,
        ...(traceAnchor.datasetId !== undefined && { datasetId: traceAnchor.datasetId }),
      };
    },
  };

  return {
    writes: true,
    snapPreference,

    onEnter() {
      ctx.cursor.set('crosshair');
      ctx.draw.transact(() => ctx.draw.selection.clear(), { source: 'silent' });
      reset();
    },

    onExit() {
      ctx.cursor.reset();
      reset();
    },

    // What was being drawn is dropped when the state is reset from outside
    onCancel: reset,

    // A double click comes after its two clicks, which placed its position once (or finished
    // the shape on the closing vertex); it finishes the shape and never zooms the map
    onDoubleClick() {
      finish();
      return true;
    },

    onClick(event) {
      // Read from the click itself: no pointer move has to come between two clicks
      nearClosing = vertices.length > 0 && onVertex(event, shape.closingVertex(vertices));
      if (closable()) finish();
      // The second click of a double click lands on the vertex the first one placed
      else if (vertices.length === 0 || !onVertex(event, vertices.length - 1)) place(event);
      return true;
    },

    onPointerMove(event) {
      pointer = [event.snapped.lngLat[0], event.snapped.lngLat[1]];
      if (!onPlaced(event)) placedOffset = null;
      nearClosing = vertices.length > 0 && onVertex(event, shape.closingVertex(vertices));
      tracePreview = computeTracePath(source, traceAnchor, readTraceAnchor(source, event));
      ctx.cursor.set(closable() ? 'pointer' : 'crosshair');
      if (vertices.length > 0) show(true);
      return false;
    },

    onKeyDown(event) {
      switch (event.key) {
        case 'Escape':
          if (vertices.length > 0) reset();
          else ctx.setMode('select');
          return true;
        case 'Enter':
          finish();
          return true;
        case 'Backspace':
        case 'Delete':
          if (vertices.length > 0) {
            vertices.pop();
            // A vertex removed with the keyboard cannot be redone, and the trace starts over
            redo = [];
            clearLastClick();
            show(false);
          }
          return true;
        default:
          return false;
      }
    },

    onUndoVertex() {
      const removed = vertices.pop();
      if (!removed) return false;
      redo.push(removed);
      clearLastClick();
      show(true);
      return true;
    },

    onRedoVertex() {
      const restored = redo.pop();
      if (!restored) return false;
      vertices.push(restored);
      clearLastClick();
      show(true);
      return true;
    },
  };
}
