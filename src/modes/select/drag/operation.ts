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
 *   of vertices (vertex, midpoint) places vertices (drag/vertex.ts).
 * - The other kinds (radius, auxiliary handle) are each one DragOperation: it computes the new
 *   values and writes them through IntermediateWrites, which keeps what a commit or an abort needs.
 */

import type { EditCounts } from '../../../api/features.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type { Selection, TransformOperation } from '../../../shared/types/model.js';
import type { DragOperationType, StoreChange } from '../../../store/types.js';
import type { SelectedTarget, SketchEdit } from '../../../view/sketch/sketches.js';
import type { EngineModeContext } from '../../handler.js';
import type { IntermediateWrites } from './intermediate-writes.js';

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
  update(event: DragNormalizedEvent, store: DragStore, writes: IntermediateWrites): void;
  /**
   * Called when the drag ends or is aborted (possibly more than once). Only operations that
   * hand the drag to someone else need it
   */
  finish?(event?: DragNormalizedEvent): void;
}

/**
 * What the write of a drag shown with a sketch writes with: the bulk edits of the moves, and the
 * Store
 *
 * @internal
 */
export interface DragWriter {
  readonly transforms: TransformStarter;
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
  readonly type: 'move' | 'resize' | 'rotate' | 'vertex' | 'midpoint';
  /** What its sketch shows at a frame of the drag, from where it started: what it shows then */
  showAt(event: DragNormalizedEvent): SketchEdit;
  /**
   * What its sketch shows now: at the last frame, or from the start (a vertex added where the
   * pointer was pressed), as it follows the document; null before it shows anything
   */
  shown(): SketchEdit | null;
  /** Follows a change of the document (read-only gives the drag up before) */
  follow?(change: StoreChange): DragFollow;
  /**
   * Writes what it shows, when it is let go of, as the operation of the number given
   *
   * @returns Settles once the last change of the write has arrived
   */
  write(writer: DragWriter, options: TransformStartOptions): Promise<unknown>;
  /** Called once when the drag ends, let go of or given up */
  finish?(): void;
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
 * @internal
 */
export function sketchOfTransform(drag: TransformDrag): SketchDrag {
  const target: SelectedTarget = { selected: drag.selection };
  let operation: TransformOperation | null = null;
  return {
    type: drag.type,
    showAt(event) {
      operation = drag.operationAt(event);
      return { kind: 'transform', target, operation };
    },
    shown: () => (operation ? { kind: 'transform', target, operation } : null),
    write(writer, options) {
      if (!operation) return Promise.resolve(null);
      return drag.write(writer.transforms, operation, options);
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
