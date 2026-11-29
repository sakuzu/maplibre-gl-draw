// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes shared by the drag operations of select mode
 *
 * SelectModeDragHandler decides which kind a drag is, starts it, and forwards every frame to it.
 * A kind is one of two:
 *
 * - A drag shown with a sketch is a SketchDrag: it gives what its sketch shows at each frame, made
 *   from the pointer, which the handler draws without writing anything, and writes what it shows
 *   once, when it is let go of. A drag that moves, turns or scales the selection (move, rotate,
 *   resize) is a TransformDrag, which gives the operation `features.translate`, `rotate` and
 *   `scale` take and writes it as they do (`sketchOfTransform` makes the SketchDrag of it); a drag
 *   of vertices (vertex, midpoint) places vertices (drag/vertex.ts); a drag of a handle that gives
 *   a patch (the radius of a circle, a handle of a feature type or of a handle provider) draws its
 *   feature with the patch and writes it as `features.update` does (drag/handle.ts).
 * - A drag of a handle that belongs to no feature is a DragOperation: it hands the moves of the
 *   pointer to the provider of the handle, and writes nothing.
 */

import type { EditCounts } from '../../../api/features.js';
import type { FeaturePatch, IdSet } from '../../../api/model.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type { Selection, TransformOperation } from '../../../shared/types/model.js';
import type { DragOperationType, StoreChange } from '../../../store/types.js';
import type { SelectedTarget, SketchEdit } from '../../../view/sketch/sketches.js';
import type { EngineModeContext, FeaturePatches } from '../../handler.js';

/** The Store a drag writes to */
export type DragStore = EngineModeContext['store'];

/**
 * The selection scope of the draw instance the drag belongs to (the tile size and the boxes of
 * the custom types, and the auxiliary handle providers). Null before a drag starts
 */
export type DragScope = EngineModeContext['selectionScope'] | null;

/**
 * One running drag operation
 *
 * @internal
 */
export interface DragOperation {
  /** The kind of the operation (the value of DragState.operation) */
  readonly type: NonNullable<DragOperationType>;
  /** Apply one frame of the drag */
  update(event: DragNormalizedEvent): void;
  /**
   * Called when the drag ends or is aborted (possibly more than once). Only operations that
   * hand the drag to someone else need it
   */
  finish?(event?: DragNormalizedEvent): void;
}

/**
 * What the write of a drag shown with a sketch writes with: the bulk edits of the moves, the write
 * of a patch as `features.update` writes it, and the Store
 *
 * @internal
 */
export interface DragWriteDeps {
  readonly transforms: TransformStarter;
  readonly patches: FeaturePatches;
  readonly store: DragStore;
}

/**
 * How a change of the document leaves a drag shown with a sketch: as it was (`same`), with what
 * it shows changed (`followed`: the vertices it places followed, or some of them left out), or
 * with nothing left of what it moves (`empty`: it is given up)
 *
 * @internal
 */
export type DragFollow = 'same' | 'followed' | 'empty';

/**
 * A running drag that shows what it does with a sketch and writes it when it is let go of
 *
 * @internal
 */
export interface SketchDrag {
  /** The kind of the operation (the value of DragState.operation) */
  readonly type: 'move' | 'resize' | 'rotate' | 'vertex' | 'midpoint' | 'radius' | 'auxiliary';
  /** What its sketch shows at a frame of the drag, from where it started: what it shows then */
  showAt(event: DragNormalizedEvent): SketchEdit;
  /**
   * What its sketch shows now: at the last frame, or from the start (a vertex added where the
   * pointer was pressed), as it follows the document; null before it shows anything
   */
  shown(): SketchEdit | null;
  /**
   * The patch a drag of a handle shows now (null for none, and for the other drags): what its
   * `drag.changed` carries
   */
  patchShown?(): FeaturePatch | null;
  /**
   * The features it changes now, read when the set is read, without an array of them made: those
   * of what it moves that are there and not locked (or, for a drag of vertices, the features of
   * the vertices left in it)
   */
  featureIds(): IdSet;
  /** Follows a change of the document (read-only gives the drag up before) */
  follow?(change: StoreChange): DragFollow;
  /**
   * Writes what it shows, when it is let go of, as the operation of the number given
   *
   * @param event - Where the pointer was let go of (a drag of a handle asks its patch once more
   *   there); the last move when it is not known
   * @returns Settles once the last change of the write has arrived
   */
  write(
    deps: DragWriteDeps,
    options: TransformStartOptions,
    event?: DragNormalizedEvent,
  ): Promise<unknown>;
  /** Called once when the drag ends: after its write when it is let go of, or when it is given up */
  finish?(event?: DragNormalizedEvent): void;
}

/**
 * A running drag that moves, turns or scales the selection, written as the bulk edits
 * `features.translate`, `rotate` and `scale` write it
 *
 * @internal
 */
export interface TransformDrag {
  /** The kind of the operation (the value of DragState.operation) */
  readonly type: 'move' | 'resize' | 'rotate';
  /**
   * The selection it moves, read when it started (its features, groups or layers): the target of
   * its sketch and of its write, whatever is selected afterwards. Its locked features are neither
   * drawn moved nor written
   */
  readonly selection: Selection;
  /** The operation it shows at a frame of the drag, from where it started */
  operationAt(event: DragNormalizedEvent): TransformOperation;
  /**
   * Writes the operation when the drag is let go of, as `features.translate`, `rotate` and
   * `scale` write it, to the features of the selection it moves
   *
   * @returns What the bulk edit that writes it returns
   */
  write(
    transforms: TransformStarter,
    operation: TransformOperation,
    options: TransformStartOptions,
  ): Promise<EditCounts | null>;
}

/**
 * The drag shown with a sketch of a drag of the selection: its sketch moves the selection it
 * started with (the same target every frame), and its write writes the operation shown last
 *
 * @param moving - The features of the selection it changes, read when the set is read (those
 *   there and not locked)
 * @internal
 */
export function sketchOfTransform(drag: TransformDrag, moving: IdSet): SketchDrag {
  const target: SelectedTarget = { selected: drag.selection };
  let operation: TransformOperation | null = null;
  return {
    type: drag.type,
    featureIds: () => moving,
    showAt(event) {
      operation = drag.operationAt(event);
      return { kind: 'transform', target, operation };
    },
    shown: () => (operation ? { kind: 'transform', target, operation } : null),
    write(deps, options) {
      if (!operation) return Promise.resolve(null);
      return drag.write(deps.transforms, operation, options);
    },
  };
}

/**
 * Writes the operation of a drag of the selection it moves, as `features.translate`, `rotate`
 * and `scale` write it to `{ selection: true }`, with that selection
 *
 * @internal
 */
export function writeToSelection(
  transforms: TransformStarter,
  selection: Selection,
  operation: TransformOperation,
  options: TransformStartOptions,
): Promise<EditCounts | null> {
  return transforms.start({ selection: true }, () => operation, { ...options, selection });
}

/**
 * The drag start position (the exact position before the 3-pixel movement)
 */
export function dragStartLngLat(event: DragNormalizedEvent): { lng: number; lat: number } {
  return event.dragStartLngLat ?? event.lngLat;
}
