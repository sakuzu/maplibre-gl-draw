// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Auxiliary handle drags: delegated to the extension implementation that provides the handle
 *
 * The provider is asked first whether it takes the drag. A handle on a feature gives a patch, and
 * its drag is shown with a sketch and written when it is let go of (drag/handle.ts). A handle
 * that belongs to no feature (`getGlobalHandles`) is a drag of its own: core forwards the moves of
 * the pointer and the end to the provider, and writes nothing.
 */

import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  AuxiliaryHandleHit,
  AuxiliaryHandleProvider,
  HandleGrip,
} from '../../../view/ui/auxiliary-handles.js';
import type { HandleHitResult } from '../../../view/ui/handle-test.js';
import type { DragOperation, DragScope } from './operation.js';

/**
 * A drag of a handle that belongs to no feature
 *
 * @internal
 */
export class GlobalHandleDrag implements DragOperation {
  readonly type = 'auxiliary' as const;
  private provider: AuxiliaryHandleProvider | null;
  /** The last drag event forwarded (for cleanup on paths where dragend is not delivered) */
  private lastEvent: DragNormalizedEvent;

  /**
   * @param grip - What the provider gave back when it took the drag, given back to it at every
   *   call
   */
  constructor(
    provider: AuxiliaryHandleProvider,
    private readonly grip: HandleGrip,
    event: DragNormalizedEvent,
  ) {
    this.provider = provider;
    this.lastEvent = event;
  }

  update(event: DragNormalizedEvent): void {
    if (!this.provider) return;
    this.lastEvent = event;
    this.provider.onHandleDrag(this.grip, null, event);
  }

  /**
   * Tell the delegate that the drag has ended: it is asked once more where it ended, then told
   * the end
   *
   * On paths where no end event is delivered (when the mode side does not have an event), the
   * last event that was forwarded is used instead. The delegate always receives end exactly once.
   */
  finish(event?: DragNormalizedEvent): void {
    const provider = this.provider;
    if (!provider) return;
    this.provider = null;
    const at = event ?? this.lastEvent;
    try {
      provider.onHandleDrag(this.grip, null, at);
    } finally {
      provider.onHandleDragEnd(this.grip, null, at);
    }
  }
}

/**
 * The provider of an auxiliary handle that takes its drag, with what it gave back when it took
 * it: when no provider is found, or when onHandleDragStart gives back null, null is returned and
 * the caller does not start a drag (it falls through to the normal handling)
 *
 * @internal
 */
export function acceptingProviderOf(
  hitResult: HandleHitResult,
  event: DragNormalizedEvent,
  scope: DragScope,
): {
  readonly provider: AuxiliaryHandleProvider;
  readonly hit: AuxiliaryHandleHit;
  readonly grip: HandleGrip;
} | null {
  const hit = hitResult.auxiliary;
  if (!hit) return null;
  const provider = scope?.auxiliaryHandles.get(hit.providerId);
  if (!provider) return null;
  const grip = provider.onHandleDragStart(hit, event);
  if (grip === null || typeof grip !== 'object') return null;
  return { provider, hit, grip };
}
