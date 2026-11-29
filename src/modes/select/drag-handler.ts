// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * SelectMode drag handler: the progress of a drag (start, move, let go, give up)
 *
 * Decides which kind of drag a handle hit starts and delegates it. Each kind lives in drag/:
 *   - move                     -> drag/move.ts
 *   - resize / rotate          -> drag/transform.ts
 *   - vertex / midpoint        -> drag/vertex.ts
 *   - radius (Circle)          -> drag/radius.ts
 *   - auxiliary handle         -> drag/auxiliary.ts
 *
 * A move, a resize and a rotation write nothing while they go on: the handler shows them with a
 * sketch of the instance (the features are drawn moved, in their place), takes the number of the
 * operation that writes them when they start, and, when they are let go of, announces
 * drag.ended, marks the sketch as being written and writes the operation as `features.translate`,
 * `scale` and `rotate` do, after the bulk edits started before it; the sketch goes once the last
 * change of that operation has arrived (at once when nothing is written). Given up, the sketch
 * goes and nothing is written. What the sketch draws and what the write writes is the selection
 * read when the drag started (its features, groups or layers), the same value for both: the
 * selection is not read again when it is let go of, and the locks do not narrow it here.
 *
 * They do not start in read-only, under the interaction lock, when every feature selected is
 * locked, nor when the pointer is pressed on a locked feature (`selectionDragOf`). A locked
 * feature of the selection otherwise stays where it is: the shapes as they are drawn draw it as
 * the document holds it, and the write leaves it as it is (as it does a feature locked or
 * deleted meanwhile).
 *
 * A drag of vertices and of a midpoint writes nothing while it goes on either: it is shown with a
 * sketch that places the vertices it moves (drag/vertex.ts), which follows the document as it
 * changes and is given up when nothing of it is left, and it writes once, when it is let go of,
 * as the operation whose number it took when it started, announced by drag.ended before.
 *
 * The other kinds (the radius of a circle, an auxiliary handle) write in the middle: the record of
 * the intermediate writes, for the commit or the abort, is drag/intermediate-writes.ts.
 */

import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { EngineSignals, EventEmitter } from '../../shared/utils/event-emitter.js';
import { isInteractionBlocked } from '../../store/lock.js';
import type { Feature } from '../../store/types.js';
import type { SketchEdit } from '../../view/sketch/sketches.js';
import type { ManySelection } from '../../view/ui/bulk-selection.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import { getSelectedFeatureIds, getSelectedFeatures } from '../../view/ui/helper.js';
import { movingIdsOf, selectionDragOf } from '../../view/ui/selection-drag.js';
import type { BoundingBoxCoords } from '../../view/ui/selection-ui/index.js';
import type { EngineModeContext } from '../handler.js';
import { type AuxiliaryDrag, resolveAuxiliaryDrag } from './drag/auxiliary.js';
import { IntermediateWrites } from './drag/intermediate-writes.js';
import { startMoveDrag } from './drag/move.js';
import {
  type DragOperation,
  type DragScope,
  type SketchDrag,
  sketchOfTransform,
} from './drag/operation.js';
import { startRadiusDrag } from './drag/radius.js';
import { startResizeDrag, startRotateDrag } from './drag/transform.js';
import { startMidpointDrag, startVertexDrag } from './drag/vertex.js';
import { pressedFeatureOf } from './hit-helpers.js';

/** What a drag grabbed: the features, a vertex or a handle of the selection */
type DragKind = EngineSignals['drag.started']['kind'];

/** The kinds of drag shown with a sketch and written when they are let go of */
const SKETCHED_KINDS: ReadonlySet<HandleHitResult['type']> = new Set(['move', 'resize', 'rotate']);

/** A drag shown with a sketch while it goes on */
interface SketchedDrag {
  readonly drag: SketchDrag;
  /** The sketches of the instance the drag is shown with */
  readonly sketches: EngineModeContext['sketches'];
  /** The ID of its sketch */
  readonly sketchId: string;
  /** The number of the operation that writes it, taken when it started */
  readonly operationId: number;
  /** Stops watching the document */
  readonly unwatch: () => void;
}

/**
 * SelectModeDragHandler
 *
 * Responsible for starting, forwarding and ending the drag operations of select mode
 *
 * @internal
 */
export class SelectModeDragHandler {
  /** The running drag operation that writes in the middle */
  private operation: DragOperation | null = null;
  /** The running drag shown with a sketch */
  private sketched: SketchedDrag | null = null;
  /** The drags started so far (the IDs of their sketches) */
  private started = 0;
  /** The intermediate writes of the running drag, committed or aborted when it ends */
  private readonly writes = new IntermediateWrites();
  /**
   * The features announced by drag.started, while drag.ended has not been sent for them
   *
   * drag.ended always follows, with the same IDs, whether the drag is committed or aborted, so
   * a listener that opens a scope on drag.started always closes it. The same array is given to
   * both, and no copy of it is made (it is the one array of the IDs of a selection of many)
   */
  private announcedFeatureIds: string[] | null = null;
  /** What the announced drag grabbed, and the emitter its end is announced on */
  private announcedKind: DragKind | null = null;
  private announcer: EventEmitter | null = null;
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

      const globalDrag = resolveAuxiliaryDrag(hitResult, event, this.scope);
      if (!globalDrag) return;

      context.map.dragPan.disable();
      this.writes.discard(store);
      this.operation = globalDrag;
      store.setDragState({ operation: 'auxiliary' });
      return;
    }

    if (SKETCHED_KINDS.has(hitResult.type)) {
      this.startSketched(hitResult, event, context, bbox);
      return;
    }

    // Group / layer selections are also resolved to their member features (so that a group is
    // edited as one).
    const selectedIds = getSelectedFeatureIds(store);
    // A drag that writes in the middle reads the features it writes when it starts: the edit
    // being written in parts is applied to them first. A drag of vertices writes nothing until
    // it is let go of, and applies it then
    const ofVertices = hitResult.type === 'vertex' || hitResult.type === 'midpoint';
    if (!ofVertices) {
      for (const id of selectedIds) store.applyEditFirst?.(id);
      if (hitResult.featureId !== undefined) store.applyEditFirst?.(hitResult.featureId);
    }
    const selectedFeatures = selectedIds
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

    // Core attaches no meaning to auxiliary handles, so first ask the provider whether it
    // accepts the delegation. If it refuses, core starts nothing (dragPan is not stopped either
    // = the same as not having grabbed anything). Because the gates above have been passed,
    // this point is not reached while readOnly / interaction lock / feature lock is in effect.
    let auxiliaryDrag: AuxiliaryDrag | null = null;
    if (hitResult.type === 'auxiliary') {
      auxiliaryDrag = resolveAuxiliaryDrag(hitResult, event, this.scope);
      if (!auxiliaryDrag) return;
    }

    // Announce that the drag has started. Auxiliary handles are excluded: core writes no
    // intermediate updates to the Store and the provider commits through its own transaction, so
    // putting them on the editing scope of drag.started / drag.ended would
    // have the record of the commit transaction swallowed by that scope.
    if (hitResult.type !== 'auxiliary') {
      this.announce(hitResult.type, [...selectedIds], context.eventEmitter);
    }

    // Disable MapLibre's map dragging
    context.map.dragPan.disable();

    // Make sure no record from the previous drag remains (normally emptied by the reset in
    // endDrag)
    this.writes.discard(store);

    switch (hitResult.type) {
      case 'vertex': {
        const drag = startVertexDrag(event, hitResult.featureId!, hitResult.vertexRef!, context);
        if (drag) this.sketch(drag, context);
        break;
      }

      case 'midpoint': {
        const drag = startMidpointDrag(event, hitResult.featureId!, hitResult.vertexRef!, store);
        if (!drag) break;
        // For midpoint, the vertex added is drawn at afterIndex + 1 in the same part and ring
        store.setDragState({
          operation: 'midpoint',
          activeVertex: {
            ...hitResult.vertexRef!,
            index: hitResult.vertexRef!.index + 1,
          },
          activeFeatureId: hitResult.featureId!,
        });
        this.sketch(drag, context);
        break;
      }

      case 'radius':
        this.begin(startRadiusDrag(hitResult.featureId!, store));
        store.setDragState({ operation: 'radius' });
        break;

      case 'auxiliary':
        // Delegation is already done above (we only get here when it was accepted)
        this.begin(auxiliaryDrag);
        store.setDragState({ operation: 'auxiliary' });
        break;
    }
  }

  /**
   * Starts a move, a resize or a rotation of the selection, shown with a sketch: of the
   * selection as it is now (its features, groups or layers), the target of its sketch and of its
   * write. Whether it starts is `selectionDragOf`'s (read from the features selected when a few
   * are, from the reading of the rows selected when many are, without a feature of them made);
   * the features it says move are those drag.started names (when many are selected, an array of
   * their IDs read from the rows, the one array made of the selection)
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
    const moving = drag.moving ?? [];
    this.announce(
      hitResult.type,
      drag.moving ? moving.map((f) => f.id) : movingIdsOf(store, selection),
      context.eventEmitter,
    );
    context.map.dragPan.disable();
    this.writes.discard(store);

    switch (hitResult.type) {
      case 'move':
        this.sketch(sketchOfTransform(startMoveDrag(event, selection)), context);
        store.setDragState({ operation: 'move' });
        break;

      case 'resize':
        this.sketch(
          sketchOfTransform(
            startResizeDrag(event, hitResult.handle!, bbox, selection, context.map, this.scope),
          ),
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
              moving,
              store,
              context.transforms,
              this.scope,
            ),
          ),
          context,
        );
        break;
    }
  }

  /**
   * Make a drag shown with a sketch the running one, with the number of the operation that will
   * write it, taken now; what it shows from the start is shown at once
   */
  private sketch(drag: SketchDrag, context: EngineModeContext): void {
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
    this.sketched = {
      drag,
      sketches: context.sketches,
      sketchId: `${DRAW_PROPERTY_PREFIX}drag-${++this.started}`,
      operationId: context.bulkEdits.takeOperationId(),
      unwatch,
    };
    const shown = drag.shown();
    if (shown) this.show(this.sketched, shown);
  }

  /** Shows what a drag shown with a sketch shows now */
  private show(sketched: SketchedDrag, edit: SketchEdit): void {
    sketched.sketches.put({ id: sketched.sketchId, edit, writtenBy: sketched.operationId });
  }

  /** Gives up the drag shown with a sketch: it is not written, and drag.ended says so */
  private giveUpSketch(): void {
    const sketched = this.sketched;
    if (!sketched) return;
    this.sketched = null;
    sketched.unwatch();
    sketched.drag.finish?.();
    sketched.sketches.remove(sketched.sketchId);
    this.announceEnd(true);
  }

  /**
   * Make a started operation the running one. An operation that could not start (its feature
   * or vertex is gone) leaves the handler as it was
   */
  private begin(operation: DragOperation | null): void {
    if (operation) this.operation = operation;
  }

  /**
   * Update during a drag
   * Note: re-rendering is triggered automatically by RenderCoordinator subscribing to Store
   * changes
   */
  updateDrag(event: DragNormalizedEvent, context: EngineModeContext): void {
    const { store } = context;
    const sketched = this.sketched;
    if (sketched) {
      // Shown, not written: the sketch takes what the drag shows at this frame
      const edit = sketched.drag.showAt(event);
      this.show(sketched, edit);
      if (edit.kind === 'transform' && edit.operation.kind === 'rotate') {
        this.followRotation(store, edit.operation.counterclockwiseDegrees);
      }
      return;
    }
    // One frame of a drag is one change: the updates of every feature it moves reach the
    // subscribers in a single notification
    store.transact(() => this.operation?.update(event, store, this.writes));
  }

  /**
   * End the drag operation
   *
   * @param event The drag end event (passed to the auxiliary handle's delegate. When omitted,
   *   the last move / start event that was forwarded is used)
   */
  endDrag(context: EngineModeContext, event?: DragNormalizedEvent): void {
    const { store } = context;
    const wasAuxiliary = this.operation?.type === 'auxiliary';
    const sketched = this.sketched;

    // The drag always ends: whatever the delegate, the commit or a plugin throws, map dragging
    // is re-enabled and the drag state is cleared, so that the UI never stays stuck in a drag.
    try {
      if (sketched) {
        // Announced before the move is written; the sketch is the write's from then on
        this.sketched = null;
        sketched.unwatch();
        sketched.drag.finish?.();
        this.announceEnd(false);
        this.writeSketched(sketched, context);
        return;
      }
      // Tell a delegate that the drag has ended (for an auxiliary handle core has written
      // nothing to the Store)
      this.operation?.finish?.(event);

      // Commit the intermediate updates made during the drag in a single transaction before
      // announcing drag.ended (listeners see the state after the commit). If no feature was
      // touched, do nothing.
      this.writes.commit(store);

      // Announce that the drag has ended (paired with drag.started, with the same IDs even
      // when the selection changed during the drag; auxiliary handles are excluded)
      if (!wasAuxiliary) this.announceEnd(false);
    } finally {
      // Re-enable MapLibre's map dragging
      context.map.dragPan.enable();
      // Clear the drag state
      store.setDragState(null);
      this.reset(store);
    }
  }

  /**
   * Writes the operation of a drag shown with a sketch, once it is let go of: the sketch is
   * marked as being written (each feature a change of its operation writes is drawn as the
   * document holds it from then on), and goes once the last change of the write has arrived (at
   * once when the write is refused, writes nothing or fails)
   */
  private writeSketched(sketched: SketchedDrag, context: EngineModeContext): void {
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
          { transforms: context.transforms, store: context.store },
          { operationId: sketched.operationId },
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
   * Gives up the running drag, whatever its kind: nothing more is written (what a drag that
   * writes in the middle wrote is put back), drag.ended says it was cancelled, the drag state is
   * cleared and map dragging is re-enabled. The one way a drag stops without being let go of:
   * Escape, a change of mode, a change from outside and read-only take it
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
   *   well. The cleanup is the same whether the drag was committed or aborted.
   */
  reset(store?: EngineModeContext['store']): void {
    // Even on an abort (mode switch / a change from outside), end is delivered to the delegate
    // exactly once. When coming through endDrag it has already been delivered, so nothing
    // happens here.
    this.operation?.finish?.();

    this.operation = null;
    // A drag shown with a sketch and given up writes nothing: its features are drawn as the
    // document holds them again
    this.giveUpSketch();
    this.writes.discard(store);
    store?.setFollowedVertices?.(null);
    // An aborted drag still closes what drag.started opened (after the features are restored)
    this.announceEnd(true);
  }

  /**
   * Sends the drag.ended that pairs with the drag.started of the current drag, once
   */
  private announceEnd(cancelled: boolean): void {
    const featureIds = this.announcedFeatureIds;
    const kind = this.announcedKind;
    const announcer = this.announcer;
    this.announcedFeatureIds = null;
    this.announcedKind = null;
    this.announcer = null;
    if (!featureIds || !kind) return;
    announcer?.emit('drag.ended', { kind, featureIds, cancelled });
  }

  /**
   * Announces the start of a drag on the emitter of the instance; its end is announced with
   * the same IDs, committed or cancelled
   */
  private announce(
    type: HandleHitResult['type'],
    featureIds: string[],
    emitter: EventEmitter | undefined,
  ): void {
    const kind: DragKind =
      type === 'move' ? 'feature' : type === 'vertex' || type === 'midpoint' ? 'vertex' : 'handle';
    this.announcedFeatureIds = featureIds;
    this.announcedKind = kind;
    this.announcer = emitter ?? null;
    emitter?.emit('drag.started', { kind, featureIds });
  }

  /**
   * Whether a drag operation is active
   */
  isActive(): boolean {
    return this.operation !== null || this.sketched !== null;
  }
}
