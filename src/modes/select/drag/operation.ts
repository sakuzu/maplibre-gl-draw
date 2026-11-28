// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes shared by the drag operations of select mode
 *
 * SelectModeDragHandler decides which kind a drag is, starts it, and forwards every frame to it.
 * A kind is one of two:
 *
 * - A drag that moves, turns or scales the selection (move, rotate, resize) is a SketchDrag: it
 *   gives the operation it shows at each frame, made from the pointer, which the handler draws
 *   with a sketch without writing anything, and writes that operation once, when it is let go of,
 *   as the bulk edits `features.translate`, `rotate` and `scale` do.
 * - The other kinds (vertex, midpoint, radius, auxiliary handle) are each one DragOperation: it
 *   computes the new values and writes them through IntermediateWrites, which keeps what a commit
 *   or an abort needs.
 */

import type { EditCounts } from '../../../api/features.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type { Selection, TransformOperation } from '../../../shared/types/model.js';
import type { DragOperationType } from '../../../store/types.js';
import type { EngineModeContext } from '../../handler.js';
import type { IntermediateWrites } from './intermediate-writes.js';

/** The Store a drag writes to */
export type DragStore = EngineModeContext['store'];

/**
 * The selection scope of the draw instance the drag belongs to (the resize and rotate
 * strategies of custom types, and the auxiliary handle providers). Null before a drag starts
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
 * A running drag that shows its move with a sketch and writes it when it is let go of
 *
 * @internal
 */
export interface SketchDrag {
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
