// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Move drag: moves the selected features from where the pointer was pressed to where it is, as
 * `features.translate` from the one to the other
 */

import type { EditCounts } from '../../../api/features.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type { TransformOperation } from '../../../shared/types/model.js';
import type { SketchDrag } from './operation.js';
import { dragStartLngLat } from './operation.js';

/** @internal */
export class MoveDrag implements SketchDrag {
  readonly type = 'move' as const;

  /**
   * @param from - The position the drag started at
   * @param featureIds - The features it moves
   */
  constructor(
    private readonly from: readonly [number, number],
    readonly featureIds: readonly string[],
  ) {}

  operationAt(event: DragNormalizedEvent): TransformOperation {
    return { kind: 'translate', from: [...this.from], to: [event.lngLat.lng, event.lngLat.lat] };
  }

  write(
    transforms: TransformStarter,
    operation: TransformOperation,
    options: TransformStartOptions,
  ): Promise<EditCounts | null> {
    return transforms.start(this.featureIds, () => operation, options);
  }
}

/**
 * Start a move drag of the given features
 */
export function startMoveDrag(event: DragNormalizedEvent, featureIds: readonly string[]): MoveDrag {
  const { lng, lat } = dragStartLngLat(event);
  return new MoveDrag([lng, lat], [...featureIds]);
}
