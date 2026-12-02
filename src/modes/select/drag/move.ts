// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Move drag: moves the selection from where the pointer was pressed to where it is, as
 * `features.translate` from the one to the other
 */

import type { EditCounts } from '../../../api/features.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type { DragState, Selection, TransformOperation } from '../../../shared/types/model.js';
import type { TransformDrag } from './operation.js';
import { dragStartLngLat, writeToSelection } from './operation.js';

/** The drag state of a move */
const MOVE_STATE: DragState = Object.freeze({ operation: 'move' });

/** @internal */
export class MoveDrag implements TransformDrag {
  readonly type = 'move' as const;

  /**
   * @param from - The position the drag started at
   * @param selection - The selection it moves
   */
  constructor(
    private readonly from: readonly [number, number],
    readonly selection: Selection,
  ) {}

  operationAt(event: DragNormalizedEvent): TransformOperation {
    return { kind: 'translate', from: [...this.from], to: [event.lngLat.lng, event.lngLat.lat] };
  }

  stateOf(): DragState {
    return MOVE_STATE;
  }

  write(
    transforms: TransformStarter,
    operation: TransformOperation,
    options: TransformStartOptions,
  ): Promise<EditCounts | null> {
    return writeToSelection(transforms, this.selection, operation, options);
  }
}

/**
 * Start a move drag of the selection given
 */
export function startMoveDrag(event: DragNormalizedEvent, selection: Selection): MoveDrag {
  const { lng, lat } = dragStartLngLat(event);
  return new MoveDrag([lng, lat], selection);
}
