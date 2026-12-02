// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * SelectMode drag handler: the progress of a drag (start, move, let go, give up)
 *
 * Decides which kind of drag a handle hit starts and delegates it. Each kind lives in drag/:
 *   - move                     -> drag/move.ts
 *   - resize / rotate          -> drag/transform.ts
 *   - vertex / midpoint        -> drag/vertex.ts
 *   - radius (Circle)          -> drag/handle.ts
 *   - auxiliary handle         -> drag/handle.ts (on a feature), drag/auxiliary.ts (on none)
 *
 * No drag writes while it goes on. A drag of a vertex or of a handle of a feature has the bulk edit
 * being written applied first to the feature when it starts, before it reads where the feature
 * is (that write is the edit's). The handler shows each with a sketch of the instance (the
 * features are drawn where the drag puts them, in their place), takes the number of the operation
 * that writes it when it starts, and announces it: drag.started, then drag.changed once the sketch
 * was changed for each move of the pointer, then, when it is let go of, drag.ended; it then marks
 * the sketch as being written and writes it once, as the operation it took (a move, a resize and a
 * rotation as `features.translate`, `scale` and `rotate` do, after the bulk edits started before
 * it; the vertices of a drag of vertices on the geometry each feature has then; the patch a handle
 * gives as `features.update` does). The sketch goes once the last change of that operation has
 * arrived (at once when nothing is written), and the kind is told the drag ended after the write.
 * Given up (Escape, a change of mode, read-only, nothing left of what it moves), the sketch goes,
 * nothing is written, and drag.ended says it was cancelled.
 *
 * What a drag of the selection draws and writes is the selection read when the drag started (its
 * features, groups or layers), the same value for both: the selection is not read again when it is
 * let go of, and the locks do not narrow it here. They do not start in read-only, under the
 * interaction lock, when every feature selected is locked, nor when the pointer is pressed on a
 * locked feature (`selectionDragOf`). A locked feature of the selection otherwise stays where it
 * is: the shapes as they are drawn draw it as the document holds it, and the write leaves it as it
 * is (as it does a feature locked or deleted meanwhile).
 *
 * The events carry the features a drag changes as a set read when it is read (`featureIds`), so
 * that no array of the features selected is made for them.
 *
 * A drag of a handle that belongs to no feature has no sketch and no event: its provider is given
 * the moves of the pointer and the end (drag/auxiliary.ts).
 */

import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { Selection, TransformOperation } from '../../shared/types/model.js';
import type { DragSignal, EngineSignals, EventEmitter } from '../../shared/utils/event-emitter.js';
import { isInteractionBlocked } from '../../store/lock.js';
import type { Feature } from '../../store/types.js';
import type { SketchEdit } from '../../view/sketch/sketches.js';
import type { ManySelection } from '../../view/ui/bulk-selection.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import { getSelectedFeatureIds, getSelectedFeatures } from '../../view/ui/helper.js';
import { movingIdSetOf, selectionDragOf } from '../../view/ui/selection-drag.js';
import type { BoundingBoxCoords } from '../../view/ui/selection-ui/index.js';
import type { EngineModeContext } from '../handler.js';
import { acceptingProviderOf, GlobalHandleDrag } from './drag/auxiliary.js';
import { startProvidedHandleDrag, startRadiusDrag } from './drag/handle.js';
import { startMoveDrag } from './drag/move.js';
import {
  type DragOperation,
  type DragScope,
  type SketchDrag,
  sketchOfTransform,
} from './drag/operation.js';
import { startResizeDrag, startRotateDrag } from './drag/transform.js';
import { startMidpointDrag, startVertexDrag } from './drag/vertex.js';
import { pressedFeatureOf } from './hit-helpers.js';

/** What a drag grabbed: the features, a vertex or a handle of the selection */
type DragKind = EngineSignals['drag.started']['kind'];

/** The kinds of drag of the selection itself */
const SELECTION_KINDS: ReadonlySet<HandleHitResult['type']> = new Set(['move', 'resize', 'rotate']);

/** A drag shown with a sketch while it goes on */
interface SketchedDrag {
  readonly drag: SketchDrag;
  /** What it grabbed, as its events name it */
  readonly kind: DragKind;
  /** What was selected when it started */
  readonly selection: Selection;
  /** The sketches of the instance the drag is shown with */
  readonly sketches: EngineModeContext['sketches'];
  /** The ID of its sketch */
  readonly sketchId: string;
  /** The number of the operation that writes it, taken when it started */
  readonly operationId: number;
  /** The emitter its events are announced on */
  readonly announcer: EventEmitter | undefined;
  /** Stops watching the document */
  readonly unwatch: () => void;
  /** The move, rotation or scaling shown last (null for none, and for the other drags) */
  operation: TransformOperation | null;
}

/** What a drag grabbed, by the handle hit */
function kindOf(type: HandleHitResult['type']): DragKind {
  if (type === 'move') return 'feature';
  return type === 'vertex' || type === 'midpoint' ? 'vertex' : 'handle';
}

/**
 * SelectModeDragHandler
 *
 * Responsible for starting, forwarding and ending the drag operations of select mode
 *
 * @internal
 */
export class SelectModeDragHandler {
  /** The running drag of a handle that belongs to no feature */
  private operation: DragOperation | null = null;
  /** The running drag shown with a sketch */
  private sketched: SketchedDrag | null = null;
  /** The drags started so far (the IDs of their sketches) */
  private started = 0;
  /**
   * The selection scope of the draw instance the current drag belongs to (the tile size and the
   * boxes of the custom types, and the auxiliary handle providers). Set by startDrag
   */
  private scope: DragScope = null;

  /**
   * Start a drag operation
   */
  startDrag(
    hitResult: HandleHitResult,
    event: DragNormalizedEvent,
    context: EngineModeContext,
    bbox: BoundingBoxCoords | null,
  ): void {
    const { store } = context;
    this.scope = context.selectionScope;

    // Selection-independent auxiliary handles (getGlobalHandles) have no feature they sit on,
    // so they cannot pass the selection-bound gates (existence of a selection / bbox / feature
    // lock). Instead, the decision is made only from the map-wide suppressions (readOnly /
    // interaction lock). As with auxiliary handles on a selection, if delegation is refused
    // nothing is started (dragPan is not stopped either).
    if (hitResult.type === 'auxiliary' && hitResult.auxiliary?.global) {
      if (store.isReadOnly() || store.isInteractionLocked()) return;

      const accepted = acceptingProviderOf(hitResult, event, this.scope);
      if (!accepted) return;

      context.map.dragPan.disable();
      this.operation = new GlobalHandleDrag(accepted.provider, event);
      store.setDragState({ operation: 'auxiliary' });
      return;
    }

    if (SELECTION_KINDS.has(hitResult.type)) {
      this.startSketched(hitResult, event, context, bbox);
      return;
    }

    // Group / layer selections are also resolved to their member features (so that a group is
    // edited as one).
    const selectedFeatures = getSelectedFeatureIds(store)
      .map((id) => store.getFeature(id))
      .filter((f): f is Feature => f !== undefined);

    if (selectedFeatures.length === 0 || !bbox) {
      return;
    }

    // Do not start a drag operation while editing interaction is suppressed
    // (selection is allowed, only operations are forbidden). There are 3 suppression conditions:
    //   - readOnly: writes are no-ops, so a vertex drag is not started
    //   - interaction lock: the all-feature operation suppression the application applies, for
    //     example in a read-only state
    //   - feature locked: the individual lock on that feature (itself / its group / its layer)
    if (selectedFeatures.some((f) => isInteractionBlocked(f, store))) return;

    const featureId = hitResult.featureId;
    if (featureId === undefined) return;

    // The bulk edit being written reaches the feature grabbed before the drag reads where it is,
    // as a write of that edit (told with its number): what the drag shows starts from the feature
    // as it is drawn, and it writes nothing itself until it is let go of
    store.applyEditFirst?.(featureId);

    // Core attaches no meaning to auxiliary handles, so first ask the provider whether it
    // accepts the delegation. If it refuses, core starts nothing (dragPan is not stopped either
    // = the same as not having grabbed anything). Because the gates above have been passed,
    // this point is not reached while readOnly / interaction lock / feature lock is in effect.
    let drag: SketchDrag | null = null;
    switch (hitResult.type) {
      case 'vertex':
        drag = startVertexDrag(event, featureId, hitResult.vertexRef!, context);
        break;
      case 'midpoint':
        drag = startMidpointDrag(event, featureId, hitResult.vertexRef!, store);
        break;
      case 'radius':
        drag = startRadiusDrag(featureId, event, context);
        break;
      case 'auxiliary': {
        const accepted = acceptingProviderOf(hitResult, event, this.scope);
        if (!accepted) return;
        drag = startProvidedHandleDrag(accepted.provider, featureId, event, context);
        break;
      }
    }
    if (!drag) return;

    // Disable MapLibre's map dragging
    context.map.dragPan.disable();
    this.sketch(drag, kindOf(hitResult.type), context);
    if (hitResult.type === 'radius' || hitResult.type === 'auxiliary') {
      store.setDragState({ operation: hitResult.type });
    }
  }

  /**
   * Starts a move, a resize or a rotation of the selection, shown with a sketch: of the
   * selection as it is now (its features, groups or layers), the target of its sketch and of its
   * write. Whether it starts is `selectionDragOf`'s (read from the features selected when a few
   * are, from the reading of the rows selected when many are, without a feature of them made);
   * the features its events name are read from the rows of the selection when they are read
   */
  private startSketched(
    hitResult: HandleHitResult,
    event: DragNormalizedEvent,
    context: EngineModeContext,
    bbox: BoundingBoxCoords | null,
  ): void {
    const { store } = context;
    if (!bbox) return;
    const selection = store.getSelection();
    const many = context.getManySelection?.() ?? null;
    const features = many ? null : getSelectedFeatures(store);
    if (features?.length === 0) return;
    const point = event.dragStartPoint ?? event.point;
    const drag = selectionDragOf(
      store,
      features ? { features } : { many: many as ManySelection },
      hitResult.type === 'move'
        ? { featureId: () => pressedFeatureOf(context, point), document: store }
        : undefined,
    );
    if (!drag.starts) return;
    const moving = movingIdSetOf(store, selection);
    context.map.dragPan.disable();

    switch (hitResult.type) {
      case 'move':
        this.sketch(sketchOfTransform(startMoveDrag(event, selection), moving), 'feature', context);
        store.setDragState({ operation: 'move' });
        break;

      case 'resize':
        this.sketch(
          sketchOfTransform(
            startResizeDrag(event, hitResult.handle!, bbox, selection, context.map, this.scope),
            moving,
          ),
          'handle',
          context,
        );
        store.setDragState({ operation: 'resize' });
        break;

      default:
        this.sketch(
          sketchOfTransform(
            startRotateDrag(
              event,
              bbox,
              selection,
              features?.length === 1 ? features[0].id : undefined,
              drag.moving ?? [],
              store,
              context.transforms,
              this.scope,
            ),
            moving,
          ),
          'handle',
          context,
        );
        break;
    }
  }

  /**
   * Make a drag shown with a sketch the running one, with the number of the operation that will
   * write it, taken now, and announce it; what it shows from the start is shown at once
   */
  private sketch(drag: SketchDrag, kind: DragKind, context: EngineModeContext): void {
    const { store } = context;
    // Read-only while it goes on gives it up, as Escape does: nothing is written, and its
    // features are drawn as the document holds them at once. A change of the document is
    // followed by the drag; one that leaves nothing of what it moves gives it up as well
    const unwatch = store.subscribe((change) => {
      const sketched = this.sketched;
      if (sketched?.drag !== drag) return;
      const followed = store.isReadOnly() ? 'empty' : (drag.follow?.(change) ?? 'same');
      if (followed === 'empty') {
        this.cancel(context);
        return;
      }
      const shown = followed === 'followed' ? drag.shown() : null;
      if (shown) this.show(sketched, shown);
    });
    const sketched: SketchedDrag = {
      drag,
      kind,
      selection: store.getSelection(),
      sketches: context.sketches,
      sketchId: `${DRAW_PROPERTY_PREFIX}drag-${++this.started}`,
      operationId: context.bulkEdits.takeOperationId(),
      announcer: context.eventEmitter,
      unwatch,
      operation: null,
    };
    this.sketched = sketched;
    sketched.announcer?.emit('drag.started', this.signalOf(sketched));
    const shown = drag.shown();
    if (shown) this.show(sketched, shown);
  }

  /** What every event of a drag carries: the features it changes, read when they are read */
  private signalOf(sketched: SketchedDrag): DragSignal {
    return {
      kind: sketched.kind,
      operationId: sketched.operationId,
      selection: sketched.selection,
      featureIds: sketched.drag.featureIds(),
    };
  }

  /**
   * Shows what a drag shown with a sketch shows now: only while it is the running drag (a listener
   * called meanwhile may have ended it)
   */
  private show(sketched: SketchedDrag, edit: SketchEdit): void {
    if (this.sketched !== sketched) return;
    sketched.sketches.put({ id: sketched.sketchId, edit, writtenBy: sketched.operationId });
  }

  /** Gives up the drag shown with a sketch: it is not written, and drag.ended says so */
  private giveUpSketch(): void {
    const sketched = this.sketched;
    if (!sketched) return;
    this.sketched = null;
    sketched.unwatch();
    try {
      sketched.drag.finish?.();
    } finally {
      sketched.sketches.remove(sketched.sketchId);
      this.announceEnd(sketched, true);
    }
  }

  /**
   * Update during a drag: the sketch takes what the drag shows at this frame, and drag.changed
   * tells it, once per move of the pointer
   */
  updateDrag(event: DragNormalizedEvent, context: EngineModeContext): void {
    const sketched = this.sketched;
    if (!sketched) {
      this.operation?.update(event);
      return;
    }
    const edit = sketched.drag.showAt(event);
    this.show(sketched, edit);
    sketched.operation = edit.kind === 'transform' ? edit.operation : null;
    if (sketched.operation?.kind === 'rotate') {
      this.followRotation(context.store, sketched.operation.counterclockwiseDegrees);
    }
    sketched.announcer?.emit('drag.changed', {
      ...this.signalOf(sketched),
      operation: sketched.operation,
      vertices: edit.kind === 'placeVertices' ? edit.vertices : null,
      patch: sketched.drag.patchShown?.() ?? null,
    });
  }

  /**
   * End the drag operation
   *
   * @param event The drag end event (a drag of a handle asks its patch there. When omitted, the
   *   last move / start event that was forwarded is used)
   */
  endDrag(context: EngineModeContext, event?: DragNormalizedEvent): void {
    const { store } = context;
    const sketched = this.sketched;

    // The drag always ends: whatever the write, the kind or a plugin throws, map dragging is
    // re-enabled and the drag state is cleared, so that the UI never stays stuck in a drag.
    try {
      if (sketched) {
        // Announced before it is written; the sketch is the write's from then on, and the kind
        // is told the drag ended once it is written
        this.sketched = null;
        sketched.unwatch();
        this.announceEnd(sketched, false);
        try {
          this.writeSketched(sketched, context, event);
        } finally {
          sketched.drag.finish?.(event);
        }
        return;
      }
      // Tell the provider of a handle of no feature that the drag has ended
      this.operation?.finish?.(event);
    } finally {
      // Re-enable MapLibre's map dragging
      context.map.dragPan.enable();
      // Clear the drag state
      store.setDragState(null);
      this.reset(store);
    }
  }

  /**
   * Writes a drag shown with a sketch, once it is let go of: the sketch is marked as being written
   * (each feature a change of its operation writes is drawn as the document holds it from then
   * on), and goes once the last change of the write has arrived (at once when the write is
   * refused, writes nothing or fails)
   */
  private writeSketched(
    sketched: SketchedDrag,
    context: EngineModeContext,
    event: DragNormalizedEvent | undefined,
  ): void {
    const { sketches, sketchId } = sketched;
    if (!sketched.drag.shown()) {
      sketches.remove(sketchId);
      return;
    }
    sketches.markBeingWritten(sketchId);
    const removeSketch = (): void => {
      sketches.remove(sketchId);
    };
    try {
      sketched.drag
        .write(
          { transforms: context.transforms, patches: context.patches },
          { operationId: sketched.operationId },
          event,
        )
        .then(removeSketch, removeSketch);
    } catch (error) {
      removeSketch();
      throw error;
    }
  }

  /**
   * The frame of the selection is drawn from the box it started with, turned by the angle of the
   * rotation shown (the drag state holds it in radians)
   */
  private followRotation(store: EngineModeContext['store'], degrees: number): void {
    const state = store.getDragState();
    if (!state?.rotateInfo) return;
    store.setDragState({
      ...state,
      rotateInfo: { ...state.rotateInfo, currentAngle: (degrees * Math.PI) / 180 },
    });
  }

  /**
   * Gives up the running drag, whatever its kind: nothing is written, drag.ended says it was
   * cancelled, the drag state is cleared and map dragging is re-enabled. The one way a drag stops
   * without being let go of: Escape, a change of mode, a change from outside and read-only take it
   */
  cancel(context: Pick<EngineModeContext, 'store' | 'map'>): void {
    const { store, map } = context;
    this.reset(store);
    if (store.getDragState()) store.setDragState(null);
    if (!map.dragPan.isEnabled()) map.dragPan.enable();
  }

  /**
   * Reset the state
   *
   * @param store When passed, the highlight of the following vertices (UI state) is cleared as
   *   well: the one place it is cleared, the same whether the drag was let go of or given up.
   */
  reset(store?: EngineModeContext['store']): void {
    // Even on an abort (mode switch / a change from outside), end is delivered to the delegate
    // exactly once. When coming through endDrag it has already been delivered, so nothing
    // happens here.
    this.operation?.finish?.();
    this.operation = null;
    // A drag shown with a sketch and given up writes nothing: its features are drawn as the
    // document holds them again, and drag.ended says it was cancelled
    this.giveUpSketch();
    store?.setFollowedVertices?.(null);
  }

  /**
   * Sends the drag.ended of a drag: with the move written (none when it was given up), before its
   * write
   */
  private announceEnd(sketched: SketchedDrag, cancelled: boolean): void {
    sketched.announcer?.emit('drag.ended', {
      ...this.signalOf(sketched),
      operation: cancelled ? null : sketched.operation,
      cancelled,
    });
  }

  /**
   * Whether a drag operation is active
   */
  isActive(): boolean {
    return this.operation !== null || this.sketched !== null;
  }
}
