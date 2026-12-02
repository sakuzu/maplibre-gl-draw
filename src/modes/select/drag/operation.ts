// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes shared by the drag operations of select mode
 *
 * SelectModeDragHandler decides which kind a drag is, starts it, and forwards every frame to it.
 * A kind is one of two:
 *
 * - A drag shown with a sketch is a SketchDrag: it follows the pointer, and gives what it shows
 *   now as one value (`DragShown`: what its sketch shows, the values its events carry and the
 *   state of this client it is drawn with), which the handler draws and tells without writing
 *   anything; it writes what it shows once, when it is let go of. A drag that moves, turns or
 *   scales the selection (move, rotate, resize) is a TransformDrag, which gives the operation
 *   `features.translate`, `rotate` and `scale` take and writes it as they do
 *   (`sketchOfTransform` makes the SketchDrag of it); a drag of vertices (vertex, midpoint)
 *   places vertices (drag/vertex.ts); a drag of a handle that gives a patch (the radius of a
 *   circle, a handle of a feature type or of a handle provider) draws its feature with the patch
 *   and writes it as `features.update` does (drag/handle.ts).
 * - A drag of a handle that belongs to no feature is a DragOperation: it hands the moves of the
 *   pointer to the provider of the handle, and writes nothing.
 *
 * A part is given what it reads and writes with when it is made; what it shows is read from it,
 * and the handler keeps no copy of it.
 */

import type { EditCounts } from '../../../api/features.js';
import type { FeaturePatch } from '../../../api/model.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type {
  DragState,
  Selection,
  TransformOperation,
  VertexSelection,
} from '../../../shared/types/model.js';
import type { VertexPlacement } from '../../../shared/utils/vertex-placements.js';
import type { DragOperationType, StoreChange } from '../../../store/types.js';
import type { SelectedTarget, SketchEdit } from '../../../view/sketch/sketches.js';
import type { EngineModeContext } from '../../handler.js';

/** The Store a drag reads */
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
   * Called once when the drag ends or is given up. Only operations that hand the drag to someone
   * else need it
   */
  finish?(event?: DragNormalizedEvent): void;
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
 * What a drag shown with a sketch shows now, as one value: what its sketch shows, the values its
 * events carry, and the state of this client it is drawn with
 *
 * @internal
 */
export interface DragShown {
  /** What its sketch shows (null before it shows anything: it has no sketch then) */
  readonly edit: SketchEdit | null;
  /** The move, the rotation or the scaling shown (null for none, and for the other drags) */
  readonly operation: TransformOperation | null;
  /** The vertices placed (null for the other drags) */
  readonly vertices: readonly VertexPlacement[] | null;
  /** The patch the feature is drawn with (null for none, and for the other drags) */
  readonly patch: FeaturePatch | null;
  /**
   * The drag state of this client: the same object until it changes, so that it is written only
   * when it changed
   */
  readonly state: DragState;
  /**
   * The vertices of the other features that follow a shared vertex, drawn marked (null for none):
   * the same array until it changes
   */
  readonly followed: VertexSelection[] | null;
}

/**
 * A running drag that shows what it does with a sketch and writes it when it is let go of
 *
 * @internal
 */
export interface SketchDrag {
  /**
   * The features it changes when it starts, for a drag of vertices or of a handle (a drag of the
   * selection changes the features of the selection it started with)
   */
  readonly features?: readonly string[];
  /**
   * Follows a move of the pointer
   *
   * @returns Whether what it shows changed
   */
  moveTo(event: DragNormalizedEvent): boolean;
  /**
   * Follows the pointer let go of, before it is written: a drag of a handle asks its patch once
   * more there
   */
  release?(event?: DragNormalizedEvent): void;
  /** What it shows now */
  shown(): DragShown;
  /**
   * Whether a feature it started with is still in it, for a drag that leaves features out itself
   * (a drag of vertices, of the features left without a vertex it can follow); none for the
   * others
   */
  keeps?(featureId: string): boolean;
  /** Follows a change of the document (read-only gives the drag up before) */
  follow?(change: StoreChange): DragFollow;
  /**
   * Writes what it shows, when it is let go of, as the operation of the number given
   *
   * @param event - Where the pointer was let go of
   * @returns Settles once the last change of the write has arrived; null when the write ended at
   *   once (written, refused or nothing to write)
   */
  write(
    options: { readonly operationId: number },
    event?: DragNormalizedEvent,
  ): Promise<unknown> | null;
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
   * The drag state of this client for an operation shown (null before the first): the same
   * object for the same operation
   */
  stateOf(operation: TransformOperation | null): DragState;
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
 * @param transforms - What writes the operation
 * @internal
 */
export function sketchOfTransform(drag: TransformDrag, transforms: TransformStarter): SketchDrag {
  const target: SelectedTarget = { selected: drag.selection };
  let shown: DragShown = {
    edit: null,
    operation: null,
    vertices: null,
    patch: null,
    state: drag.stateOf(null),
    followed: null,
  };
  return {
    moveTo(event) {
      const operation = drag.operationAt(event);
      shown = {
        edit: { kind: 'transform', target, operation },
        operation,
        vertices: null,
        patch: null,
        state: drag.stateOf(operation),
        followed: null,
      };
      return true;
    },
    shown: () => shown,
    write(options) {
      if (!shown.operation) return null;
      return drag.write(transforms, shown.operation, options);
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
