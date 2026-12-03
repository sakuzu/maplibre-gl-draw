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
 * The drag that goes on is one value (`RunningDrag`): its part, the features it started with,
 * its sketch, the number of its operation and the selection read when it started. What it shows
 * is read from the part (`DragShown`), and written in one place (`#present`): its sketch, the drag
 * state of this client and the vertices that follow it. The code outside (the listeners of the
 * events and of the document, the callbacks of the extensions and of the feature types) is called
 * once that is written; where something follows such a call, the drag is checked to still go on
 * (`#isRunning`), and nothing is put or told for a drag that ended meanwhile. A drag being started
 * is checked once the code outside was called, in one place (`#mayGoOn`): its mode is still the
 * mode of the instance (`attach`, `detach`), the document is not read-only nor under the
 * interaction lock, and its feature is there and not locked. A drag ends in one
 * place (`#stop`), let go of or given up, which first clears what it showed (`#clear`), then tells
 * it, writes it when it was let go of, and calls the end of the part last, whatever throws.
 *
 * No drag writes while it goes on. A drag of a vertex or of a handle of a feature has the bulk edit
 * being written applied first to the feature when it starts, before it reads where the feature
 * is (that write is the edit's). The handler shows each with a sketch of the instance (the
 * features are drawn where the drag puts them, in their place), takes the number of the operation
 * that writes it when it starts, and announces it: drag.started, drag.changed each time what the
 * drag shows changes, then, when it is let go of, drag.ended; it then marks the sketch as being
 * written and writes it once, as the operation it took (a move, a resize and a rotation as
 * `features.translate`, `scale` and `rotate` do, after the bulk edits started before it; the
 * vertices of a drag of vertices on the geometry each feature has then; the patch a handle drew as
 * `features.update` does). The sketch goes once the last change of that operation has arrived (at
 * once when the write ended at once), and the part is told the drag ended after the write. Given
 * up (Escape, a change of mode, read-only, nothing left of what it moves), the sketch goes,
 * nothing is written, and drag.ended says it was cancelled.
 *
 * drag.changed is told for each move of the pointer that changes the drag, once when a drag shows
 * a shape of its own from the start (the vertex a midpoint adds), and once each time the drag
 * changes without the pointer moving (the vertices of a drag of vertices followed, a feature left
 * out, the features it changes read again).
 *
 * What a drag of the selection draws and writes is the selection read when the drag started (its
 * features, groups or layers), the same value for both and for its events: the selection is not
 * read again when it is let go of, and the locks do not narrow it here. They do not start in
 * read-only, under the interaction lock, when every feature selected is locked, nor when the
 * pointer is pressed on a locked feature (`selectionDragOf`). A locked feature of the selection
 * otherwise stays where it is: the shapes as they are drawn draw it as the document holds it, and
 * the write leaves it as it is (as it does a feature locked or deleted meanwhile).
 *
 * The features a drag started with are held as a set of their rows (the locked ones too), which
 * never grows. The events carry the features it changes (`featureIds`): those it started with that
 * are there, not locked and not left out by the drag, as a set that does not change once given.
 * The set is made when the drag starts, and again only for a change of the document that may
 * change it (a feature deleted, a lock changed) or one the drag followed; the set it started with
 * is carried while none is left out. A drag left with none is given up.
 *
 * A drag of a handle that belongs to no feature has no sketch and no event: its provider is given
 * the moves of the pointer and the end (drag/auxiliary.ts).
 */

import type { IdSet } from '../../api/model.js';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { Selection } from '../../shared/types/model.js';
import type { DragSignal, EngineSignals } from '../../shared/utils/event-emitter.js';
import { isInteractionBlocked } from '../../store/lock.js';
import type { Feature, StoreChange } from '../../store/types.js';
import { memberRowsOf } from '../../view/sketch/selected-members.js';
import type { ManySelection } from '../../view/ui/bulk-selection.js';
import type { HandleHitResult } from '../../view/ui/handle-test.js';
import { getSelectedFeatureIds, getSelectedFeatures } from '../../view/ui/helper.js';
import { selectionDragOf } from '../../view/ui/selection-drag.js';
import type { BoundingBoxCoords } from '../../view/ui/selection-ui/index.js';
import type { EngineModeContext } from '../handler.js';
import { acceptingProviderOf, GlobalHandleDrag } from './drag/auxiliary.js';
import { startProvidedHandleDrag, startRadiusDrag } from './drag/handle.js';
import { startMoveDrag } from './drag/move.js';
import {
  type DragShown,
  type SketchDrag,
  sketchOfTransform,
  type TransformDrag,
} from './drag/operation.js';
import { startResizeDrag, startRotateDrag } from './drag/transform.js';
import { startMidpointDrag, startVertexDrag } from './drag/vertex.js';
import { pressedFeatureOf } from './hit-helpers.js';

/** What a drag grabbed: the features, a vertex or a handle of the selection */
type DragKind = EngineSignals['drag.started']['kind'];

/** The kinds of drag of the selection itself */
const SELECTION_KINDS: ReadonlySet<HandleHitResult['type']> = new Set(['move', 'resize', 'rotate']);

/** A drag shown with a sketch while it goes on: the one value its progress is read from */
interface RunningDrag {
  readonly part: SketchDrag;
  /** What it grabbed, as its events name it */
  readonly kind: DragKind;
  /** What was selected when it started, read once: its target and what its events carry */
  readonly selection: Selection;
  /** The features it started with, the locked ones too, as a set of their rows: never grows */
  readonly start: IdSet;
  /** The features it changes now, as its events name them (a set that does not change) */
  featureIds: IdSet;
  /** The ID of its sketch */
  readonly sketchId: string;
  /** The number of the operation that writes it, taken when it started */
  readonly operationId: number;
  /** The services of the instance it runs in */
  readonly context: EngineModeContext;
  /**
   * What was last written of what it shows (the values the part gave): its sketch, the drag state
   * and the vertices that follow it, each written again only when the part gives another
   */
  written: Pick<DragShown, 'edit' | 'state' | 'followed'> | null;
  /** Stops watching the document */
  unwatch: () => void;
  /** Whether drag.started told it (a drag given up before that tells no drag.ended) */
  announced: boolean;
}

/** A drag of a handle that belongs to no feature, while it goes on */
interface RunningGlobalDrag {
  readonly operation: GlobalHandleDrag;
  readonly context: EngineModeContext;
}

/** What a drag grabbed, by the handle hit */
function kindOf(type: HandleHitResult['type']): DragKind {
  if (type === 'move') return 'feature';
  return type === 'vertex' || type === 'midpoint' ? 'vertex' : 'handle';
}

/**
 * Whether a change of the document may change the features a drag changes: it deleted features,
 * groups or layers, replaced the document, or changed a lock (of a feature, of a group or of a
 * layer) or the place a lock is read from
 */
function mayChangeFeatures(change: StoreChange): boolean {
  if (change.reset) return true;
  const { features, groups, layers } = change;
  if (features?.deleted?.length || groups?.deleted?.length || layers?.deleted?.length) return true;
  if (
    features?.updated?.some(
      ({ feature, previous }) =>
        feature.locked !== previous.locked ||
        feature.groupId !== previous.groupId ||
        feature.layerId !== previous.layerId,
    )
  ) {
    return true;
  }
  if (
    groups?.updated?.some(
      ({ group, previous }) =>
        group.locked !== previous.locked || group.layerId !== previous.layerId,
    )
  ) {
    return true;
  }
  return layers?.updated?.some(({ layer, previous }) => layer.locked !== previous.locked) ?? false;
}

/**
 * SelectModeDragHandler
 *
 * Responsible for starting, forwarding and ending the drag operations of select mode
 *
 * @internal
 */
export class SelectModeDragHandler {
  /** The drag that goes on */
  #running: RunningDrag | RunningGlobalDrag | null = null;
  /** The drags started so far (the IDs of their sketches) */
  #started = 0;
  /**
   * Whether the mode of this handler is the mode of the instance: from its start to its stop.
   * The mode manager makes a new handler each time the mode is entered, so this is the life of
   * the handler, not a copy of the mode the state of this client holds
   */
  #attached = false;

  /** The mode of this handler became the mode of the instance */
  attach(): void {
    this.#attached = true;
  }

  /** The mode of this handler stopped being the mode of the instance: a drag going on is given up */
  detach(context: Pick<EngineModeContext, 'store' | 'map' | 'sketches'>): void {
    this.#attached = false;
    this.cancel(context);
  }

  /**
   * Whether a drag being started may go on once the code outside was called (a provider that
   * took the drag, the listeners of the edit applied first, the hit test of a feature type): the
   * one place this is checked, for every way a drag starts. The mode of this handler is still the
   * mode of the instance, the document is not read-only nor under the interaction lock, and the
   * feature the drag is on, when it has one, is there and not locked
   */
  #mayGoOn(context: EngineModeContext, featureId: string | null): boolean {
    const { store } = context;
    if (!this.#attached || store.isReadOnly() || store.isInteractionLocked()) return false;
    if (featureId === null) return true;
    const feature = store.getFeature(featureId);
    return feature !== undefined && !isInteractionBlocked(feature, store);
  }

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
    const scope = context.selectionScope;

    // Selection-independent auxiliary handles (getGlobalHandles) have no feature they sit on,
    // so they cannot pass the selection-bound gates (existence of a selection / bbox / feature
    // lock). Instead, the decision is made only from the map-wide suppressions (readOnly /
    // interaction lock). As with auxiliary handles on a selection, if delegation is refused
    // nothing is started (dragPan is not stopped either).
    if (hitResult.type === 'auxiliary' && hitResult.auxiliary?.global) {
      if (!this.#mayGoOn(context, null)) return;
      const accepted = acceptingProviderOf(hitResult, event, scope);
      if (!accepted) return;
      const operation = new GlobalHandleDrag(accepted.provider, accepted.grip, event);
      // The provider may have turned the document read-only, or changed the mode, when it took
      // the drag
      if (!this.#mayGoOn(context, null)) {
        operation.finish(event);
        return;
      }
      this.#running = { operation, context };
      context.map.dragPan.disable();
      store.setDrag({ operation: 'auxiliary' }, null);
      return;
    }

    if (SELECTION_KINDS.has(hitResult.type)) {
      this.#startSelection(hitResult, event, context, bbox);
      return;
    }

    const selection = store.getSelection();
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
    // = the same as not having grabbed anything).
    let part: SketchDrag | null = null;
    switch (hitResult.type) {
      case 'vertex':
        part = startVertexDrag(event, featureId, hitResult.vertexRef!, context);
        break;
      case 'midpoint':
        part = startMidpointDrag(event, featureId, hitResult.vertexRef!, context);
        break;
      case 'radius':
        part = startRadiusDrag(featureId, event, context);
        break;
      case 'auxiliary': {
        const accepted = acceptingProviderOf(hitResult, event, scope);
        if (!accepted) return;
        part = startProvidedHandleDrag(accepted.provider, accepted.grip, featureId, event, context);
        break;
      }
    }
    if (!part) return;
    // The listeners of the edit applied and the provider that took the drag may have deleted or
    // locked the feature, turned the document read-only, or changed the mode, meanwhile
    if (!this.#mayGoOn(context, featureId)) {
      part.finish?.(event);
      return;
    }
    this.#run(
      part,
      kindOf(hitResult.type),
      selection,
      store.featureSetOf(part.features ?? []),
      context,
    );
  }

  /**
   * Starts a move, a resize or a rotation of the selection, shown with a sketch: of the
   * selection as it is now (its features, groups or layers), the target of its sketch and of its
   * write. Whether it starts is `selectionDragOf`'s (read from the features selected when a few
   * are, from the reading of the rows selected when many are, without a feature of them made)
   */
  #startSelection(
    hitResult: HandleHitResult,
    event: DragNormalizedEvent,
    context: EngineModeContext,
    bbox: BoundingBoxCoords | null,
  ): void {
    const { store } = context;
    if (!bbox) return;
    const scope = context.selectionScope;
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
    // The hit test of a feature type may have turned the document read-only, or changed the mode,
    // meanwhile
    if (!this.#mayGoOn(context, null)) return;

    let transform: TransformDrag;
    switch (hitResult.type) {
      case 'move':
        transform = startMoveDrag(event, selection);
        break;
      case 'resize':
        transform = startResizeDrag(event, hitResult.handle!, bbox, selection, context.map, scope);
        break;
      default:
        transform = startRotateDrag(
          event,
          bbox,
          selection,
          features?.length === 1 ? features[0].id : undefined,
          drag.moving ?? [],
          context.transforms,
          scope,
        );
        break;
    }
    this.#run(
      sketchOfTransform(transform, context.transforms),
      hitResult.type === 'move' ? 'feature' : 'handle',
      selection,
      this.#rowsOfSelection(store, selection),
      context,
    );
  }

  /**
   * The features of a selection as a set of their rows: the set of the selection itself when it
   * is one of rows that are all there, a copy of the references of the rows of its groups or
   * layers otherwise
   */
  #rowsOfSelection(store: EngineModeContext['store'], selection: Selection): IdSet {
    if (selection.type === 'group' || selection.type === 'layer') {
      return store.featureSetOfRows(memberRowsOf(store, selection.type, selection.ids));
    }
    return store.featureSetOf(selection.type === 'feature' ? selection.ids : []);
  }

  /**
   * Makes a drag shown with a sketch the one that goes on, with the number of the operation that
   * will write it, taken now; shows what it shows from the start, then announces it (and what it
   * shows from the start, for a drag that shows a shape of its own then)
   */
  #run(
    part: SketchDrag,
    kind: DragKind,
    selection: Selection,
    start: IdSet,
    context: EngineModeContext,
  ): void {
    const running: RunningDrag = {
      part,
      kind,
      selection,
      start,
      featureIds: start,
      sketchId: `${DRAW_PROPERTY_PREFIX}drag-${++this.#started}`,
      operationId: context.bulkEdits.takeOperationId(),
      context,
      written: null,
      unwatch: () => undefined,
      announced: false,
    };
    running.featureIds = this.#featuresOf(running);
    this.#running = running;
    // Read-only while it goes on gives it up, as Escape does; a change of the document is
    // followed by the drag
    running.unwatch = context.store.subscribe((change) => this.#follow(running, change));
    context.map.dragPan.disable();
    if (running.featureIds.count() === 0) {
      this.#stop(running, false);
      return;
    }
    if (!this.#present(running)) return;
    running.announced = true;
    context.eventEmitter?.emit('drag.started', this.#signalOf(running));
    if (!this.#isRunning(running)) return;
    if (part.shown().edit) this.#announceChange(running);
  }

  /** Whether a drag is still the one that goes on (a call outside may have ended it) */
  #isRunning(running: RunningDrag | RunningGlobalDrag): boolean {
    return this.#running === running;
  }

  /**
   * Writes what a drag shows now, in the one place it is written: its sketch, then the drag
   * state of this client and the vertices that follow it, each only when the part gives another;
   * the listeners of the state are told last
   *
   * @returns Whether the drag still goes on once they were told
   */
  #present(running: RunningDrag): boolean {
    const { edit, state, followed } = running.part.shown();
    const { store, sketches } = running.context;
    const written = running.written;
    running.written = { edit, state, followed };
    if (edit && edit !== written?.edit) {
      sketches.put({ id: running.sketchId, edit, writtenBy: running.operationId });
    }
    if (!written || written.state !== state || written.followed !== followed) {
      store.setDrag(state, followed);
    }
    return this.#isRunning(running);
  }

  /** What every event of a drag carries */
  #signalOf(running: RunningDrag): DragSignal {
    return {
      kind: running.kind,
      operationId: running.operationId,
      selection: running.selection,
      featureIds: running.featureIds,
    };
  }

  /** Tells drag.changed, with what the drag shows now */
  #announceChange(running: RunningDrag): void {
    const shown = running.part.shown();
    running.context.eventEmitter?.emit('drag.changed', {
      ...this.#signalOf(running),
      operation: shown.operation,
      vertices: shown.vertices,
      patch: shown.patch,
    });
  }

  /**
   * The features a drag changes now: those it started with that are there, not locked and not
   * left out by the drag, as a set of their rows. The set it started with when none is left out,
   * the set it carries when the same are left out, a new one otherwise (no feature and no array
   * of IDs is made)
   */
  #featuresOf(running: RunningDrag): IdSet {
    const { store } = running.context;
    const refs = store.rowsOfFeatureSet(running.start);
    const locked = store.lockedRowsOf(refs);
    const keeps = running.part.keeps?.bind(running.part);
    const tables = store.getTables();
    const changes = (i: number): boolean =>
      locked[i] === 0 && (!keeps || keeps(tables.getRowId(refs[i]) as string));
    let count = 0;
    for (let i = 0; i < refs.length; i++) if (changes(i)) count += 1;
    if (count === running.start.count()) return running.start;
    const now = running.featureIds;
    if (now !== running.start && count === now.count()) {
      let same = true;
      for (let i = 0; i < refs.length && same; i++) {
        if (changes(i) && !now.has(tables.getRowId(refs[i]) as string)) same = false;
      }
      if (same) return now;
    }
    const kept = new Int32Array(count);
    let at = 0;
    for (let i = 0; i < refs.length; i++) if (changes(i)) kept[at++] = refs[i];
    return store.featureSetOfRows(kept);
  }

  /**
   * Follows a change of the document: read-only gives the drag up, as Escape does. The part
   * follows it; a drag left with nothing gives up, and a drag that changed is shown and told
   */
  #follow(running: RunningDrag, change: StoreChange): void {
    if (!this.#isRunning(running)) return;
    if (running.context.store.isReadOnly()) {
      this.#stop(running, false);
      return;
    }
    const followed = running.part.follow?.(change) ?? 'same';
    if (followed === 'empty') {
      this.#stop(running, false);
      return;
    }
    let changed = followed === 'followed';
    if (changed || mayChangeFeatures(change)) {
      const featureIds = this.#featuresOf(running);
      if (featureIds.count() === 0) {
        this.#stop(running, false);
        return;
      }
      if (featureIds !== running.featureIds) {
        running.featureIds = featureIds;
        changed = true;
      }
    }
    if (!changed || !this.#present(running)) return;
    this.#announceChange(running);
  }

  /**
   * Update during a drag: what the drag shows at this frame is shown, and drag.changed tells it,
   * once per move of the pointer that changes the drag
   */
  updateDrag(event: DragNormalizedEvent): void {
    const running = this.#running;
    if (!running) return;
    if ('operation' in running) {
      running.operation.update(event);
      return;
    }
    if (!running.part.moveTo(event)) return;
    if (!this.#isRunning(running) || !this.#present(running)) return;
    this.#announceChange(running);
  }

  /**
   * End the drag operation
   *
   * @param event The drag end event (a drag of a handle asks its patch there. When omitted, the
   *   last move / start event that was forwarded is used)
   */
  endDrag(context: EngineModeContext, event?: DragNormalizedEvent): void {
    const running = this.#running;
    if (!running) {
      this.#clear(context, null);
      return;
    }
    if ('operation' in running) {
      this.#stopGlobal(running, event);
      return;
    }
    try {
      running.part.release?.(event);
    } catch (error) {
      // A part that cannot tell what is let go of writes nothing
      if (this.#isRunning(running)) this.#stop(running, false, event);
      throw error;
    }
    if (!this.#isRunning(running) || !this.#present(running)) return;
    this.#stop(running, true, event);
  }

  /**
   * Ends a drag shown with a sketch, let go of or given up: what it showed is cleared first (its
   * sketch is marked as being written when it is written, and goes otherwise), drag.ended tells
   * it (when drag.started told it), it is written when it was let go of, and its part is told the
   * end last, whatever throws
   */
  #stop(running: RunningDrag, released: boolean, event?: DragNormalizedEvent): void {
    this.#running = null;
    running.unwatch();
    const shown = running.part.shown();
    const writes = released && shown.edit !== null;
    try {
      this.#clear(running.context, { id: running.sketchId, writes });
      if (running.announced) {
        running.context.eventEmitter?.emit('drag.ended', {
          ...this.#signalOf(running),
          operation: released ? shown.operation : null,
          cancelled: !released,
        });
      }
      if (writes) this.#write(running, event);
    } finally {
      running.part.finish?.(event);
    }
  }

  /** Ends a drag of a handle that belongs to no feature: cleared first, then its provider told */
  #stopGlobal(running: RunningGlobalDrag, event?: DragNormalizedEvent): void {
    this.#running = null;
    try {
      this.#clear(running.context, null);
    } finally {
      running.operation.finish(event);
    }
  }

  /**
   * Clears what a drag showed, the one place this is done, the same whether it was let go of or
   * given up: its sketch (marked as being written when it is written, gone otherwise), the drag
   * state and the vertices that follow it, and the drag of the map stopped
   */
  #clear(
    context: Pick<EngineModeContext, 'store' | 'map' | 'sketches'>,
    sketch: { readonly id: string; readonly writes: boolean } | null,
  ): void {
    const { store, map, sketches } = context;
    if (sketch?.writes) sketches.markBeingWritten(sketch.id);
    else if (sketch) sketches.remove(sketch.id);
    if (store.getDragState() !== null || (store.getFollowedVertices?.() ?? null) !== null) {
      store.setDrag(null, null);
    }
    if (!map.dragPan.isEnabled()) map.dragPan.enable();
  }

  /**
   * Writes a drag let go of, with its sketch marked as being written (each feature a change of
   * its operation writes is drawn as the document holds it from then on): the sketch goes once
   * the last change of the write has arrived, at once when the write ended at once or throws
   */
  #write(running: RunningDrag, event: DragNormalizedEvent | undefined): void {
    const { sketches } = running.context;
    const { sketchId } = running;
    const removeSketch = (): void => {
      sketches.remove(sketchId);
    };
    let writing: Promise<unknown> | null;
    try {
      writing = running.part.write({ operationId: running.operationId }, event);
    } catch (error) {
      removeSketch();
      throw error;
    }
    if (writing) writing.then(removeSketch, removeSketch);
    else removeSketch();
  }

  /**
   * Gives up the running drag, whatever its kind: nothing is written, drag.ended says it was
   * cancelled, the drag state is cleared and map dragging is re-enabled. The one way a drag stops
   * without being let go of: Escape, a change of mode, a change from outside and read-only take
   * it. Without a drag, map dragging a press stopped is re-enabled
   */
  cancel(context: Pick<EngineModeContext, 'store' | 'map' | 'sketches'>): void {
    const running = this.#running;
    if (!running) {
      this.#clear(context, null);
      return;
    }
    if ('operation' in running) this.#stopGlobal(running);
    else this.#stop(running, false);
  }

  /**
   * Whether a drag operation is active
   */
  isActive(): boolean {
    return this.#running !== null;
  }
}
