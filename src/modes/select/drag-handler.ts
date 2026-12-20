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
 * being written applied first to the feature when it starts, before it reads where the feature is
 * (that write is the edit's). The handler shows each with a sketch of the instance (the features
 * are drawn where the drag puts them, in their place), takes the number of the operation that
 * writes it when it starts, and announces it: drag.started, drag.changed each time what the drag
 * shows changes, then, when it is let go of, drag.ended; it then marks the sketch as being written
 * and writes it once, as the operation it took (a move, a resize and a rotation as
 * `features.translate`, `scale` and `rotate` do, after the bulk edits started before it; the
 * vertices of a drag of vertices on the geometry each feature has then; the patch a handle drew as
 * `features.update` does). The sketch goes once the last change of that operation has arrived (at
 * once when the write ended at once, as soon as it was refused or wrote nothing), and drag.written
 * tells it then; the part is told the drag ended after the write. Given up (Escape, a change of
 * mode, read-only, nothing left of what it moves), the sketch goes, nothing is written, drag.ended
 * says it was cancelled, and no drag.written follows.
 *
 * Features or vertices an extension takes out with their write (`draw.drag.remove` with `write`)
 * are written where the drag shows them, as an operation of their own, and drawn there by a sketch
 * of their own marked as being written until that write has arrived (`SketchDrag.split`); taken
 * out so, all the drag changes ends it as when it is let go of.
 *
 * drag.changed is told for each move of the pointer that changes the drag, once when a drag shows
 * a shape of its own from the start (the vertex a midpoint adds), once where the pointer is let go
 * of when what the drag shows changes there (a handle asks its patch once more), before
 * drag.ended, and once each time the drag changes without the pointer moving (the vertices of a
 * drag of vertices followed, a feature left out, the features it changes read again).
 *
 * A drag of the selection is drawn over the selection read when the drag started (its features,
 * groups or layers, carried as `selection` by its events and not read again when it is let go
 * of), and writes the features it changes (`featureIds`, below), which the locks narrow. They do
 * not start in read-only, under the interaction lock, when every feature selected is locked, nor
 * when the pointer is pressed on a locked feature (`selectionDragOf`). A locked feature of the
 * selection otherwise stays where it is: the shapes as they are drawn draw it as the document
 * holds it, and the write, which does not name it, leaves it as it is (as it does a feature locked
 * or deleted meanwhile).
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
 *
 * The vertices of a feature another sketch gives a geometry to (`DrawnShapes.givesGeometry`: the
 * patch of a sketch other than that of the drag going on) are named on the geometry the document
 * holds, not on the one drawn: no drag of a vertex or of a midpoint starts on it, and a drag of
 * vertices takes out the vertices of such a feature (one of the features that follow a shared
 * vertex, when it starts or when such a sketch is added while it goes on), as it does those of a
 * locked feature.
 */

import type { IdSet } from '../../api/model.js';
import type { DragNormalizedEvent } from '../../dispatcher/types.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { Selection } from '../../shared/types/model.js';
import type { DragSignal, EngineSignals } from '../../shared/utils/event-emitter.js';
import { idSetOfIds } from '../../shared/utils/id-set-view.js';
import { type LayerRun, ROW_FREE, ROW_GONE } from '../../store/document-access.js';
import { isInteractionBlocked } from '../../store/lock.js';
import type { Feature, StoreChange } from '../../store/types.js';
import { memberRunsOf } from '../../view/sketch/selected-members.js';
import type { SketchTarget } from '../../view/sketch/sketches.js';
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
  type DragFollow,
  type DragLeave,
  type DragShown,
  type DragSplit,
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
  /**
   * What was selected when it started, read once: what its sketch is drawn over and what its
   * events carry as `selection` (not what it writes, which is `featureIds`)
   */
  readonly selection: Selection;
  /** The features it started with, the locked ones too, as a set of their rows: never grows */
  readonly start: IdSet;
  /**
   * Whether the set it started with holds the row of a reference, by the reference alone: a row
   * deleted is held no longer, one a restore wrote back with its reference and its ID is held
   * again, and the row of another feature (made afterwards, even with an ID of the set) never is
   */
  readonly holds: (ref: number) => boolean;
  /**
   * The rows it started with that are there, as runs of rows of one layer: a part of what it
   * started with, made by `#runsOf` alone, which no other module holds a copy of
   */
  runs: readonly LayerRun[];
  /** The rows it started with that a change deleted, which writing their values back restores */
  gone: number[];
  /** The features it changes now, as its events name them (a set that does not change) */
  featureIds: IdSet;
  /** The ID of its sketch */
  readonly sketchId: string;
  /** The number of the operation that writes it, taken when it started */
  readonly operationId: number;
  /** The services of the instance it runs in */
  readonly context: EngineModeContext;
  /**
   * What was last written of the state of this client it shows (the values the part gave): the
   * drag state and the vertices that follow it, each written again only when the part gives
   * another (its sketch is read from the sketches)
   */
  written: Pick<DragShown, 'state' | 'followed'> | null;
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

/**
 * The features a drag starts with: a set of their rows, and the runs of rows of one layer it is
 * made of when the reading of the selection gave them (null to read them from the rows)
 */
interface StartRows {
  readonly set: IdSet;
  readonly runs: readonly LayerRun[] | null;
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
 * The rows a drag started with that an earlier change deleted and a change brought back (a restore
 * writes them back with their references and their IDs): read only when the change created
 * features while some rows are kept apart, each by its reference (`RunningDrag.holds`)
 */
function restoredRows(running: RunningDrag, change: StoreChange | null): number[] {
  if (change === null || running.gone.length === 0) return [];
  if ((change.features?.created?.length ?? 0) === 0) return [];
  return running.gone.filter((ref) => running.holds(ref));
}

/**
 * Runs of rows with the rows of one layer in one run, in the order of the first run of each
 * layer: so that a selection that goes from layer to layer reads the locks of one run per layer
 */
function runsByLayer(runs: readonly LayerRun[]): readonly LayerRun[] {
  const byLayer = new Map<string, LayerRun[]>();
  for (const run of runs) {
    const list = byLayer.get(run.layerId);
    if (list) list.push(run);
    else byLayer.set(run.layerId, [run]);
  }
  if (byLayer.size === runs.length) return runs;
  const out: LayerRun[] = [];
  for (const [layerId, list] of byLayer) {
    if (list.length === 1) {
      out.push(list[0]);
      continue;
    }
    const rows = new Int32Array(list.reduce((sum, run) => sum + run.rows.length, 0));
    let at = 0;
    for (const run of list) {
      rows.set(run.rows, at);
      at += run.rows.length;
    }
    out.push({ layerId, rows });
  }
  return out;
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
  /** The parts written apart from the drags they were taken out of (the IDs of their sketches) */
  #split = 0;
  /** Whether an event of a drag is being told to its listeners (`#tell`) */
  #telling = false;
  /**
   * The events of a drag told while another was being told, and the writes that follow them, in
   * the order they were told
   */
  readonly #waiting: (() => void)[] = [];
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
    // The vertices of a feature another sketch gives a geometry to are not those drawn
    const ofVertices = hitResult.type === 'vertex' || hitResult.type === 'midpoint';
    if (ofVertices && context.drawn.givesGeometry(featureId)) return;

    // The bulk edits under way reach the feature grabbed before the drag reads where it is, as
    // writes of those edits (told with their numbers): what the drag shows starts from the feature
    // as it is drawn, and it writes nothing itself until it is let go of
    store.applyEditsFirst?.([featureId]);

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
    // The features that follow a shared vertex another sketch gives a geometry to are left out
    if (ofVertices && this.#leavePatched(part, context) === 'empty') {
      part.finish?.(event);
      return;
    }
    this.#run(
      part,
      kindOf(hitResult.type),
      selection,
      { set: store.featureSetOf(part.features ?? []), runs: null },
      context,
    );
  }

  /**
   * Starts a move, a resize or a rotation of the selection, shown with a sketch: of the
   * selection as it is now (its features, groups or layers), the target of its sketch; its write
   * writes the features it changes (`featureIds`: those of it there, not locked and not left
   * out). Whether it starts is `selectionDragOf`'s (read from the features selected when a few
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
    // The hit test of a feature type may have turned the document read-only, changed the mode, or
    // deleted or locked the feature selected it is pressed on, meanwhile
    if (!this.#mayGoOn(context, drag.pressed)) return;

    // The features it started with, read before its parts are made: the target of its sketch is
    // the set of their rows, or the layers selected (with the rows read once, `#present`)
    const start = this.#rowsOfSelection(store, selection);
    const target: SketchTarget =
      selection.type === 'layer' ? { layerIds: [...selection.ids.iterate()] } : start.set;
    let transform: TransformDrag;
    switch (hitResult.type) {
      case 'move':
        transform = startMoveDrag(event);
        break;
      case 'resize':
        transform = startResizeDrag(event, hitResult.handle!, bbox, context.map, scope);
        break;
      default:
        transform = startRotateDrag(
          event,
          bbox,
          features?.length === 1 ? features[0].id : undefined,
          context.transforms,
        );
        break;
    }
    this.#run(
      sketchOfTransform(transform, context.transforms, target, (set, without) =>
        // The rows the set was made with but those of the features taken out, compared by their
        // references: a row of it deleted now is named again once a restore writes it back
        store.featureSetWithoutRows(set, without),
      ),
      // A move, a rotation and a scaling are drags of features moved by an operation alike
      'feature',
      selection,
      start,
      context,
    );
  }

  /**
   * The features of a selection as a set of their rows: the set of the selection itself when it
   * is one of rows that are all there, a copy of the references of the rows of its groups or
   * layers otherwise, with the runs of one layer that copy is made of
   */
  #rowsOfSelection(store: EngineModeContext['store'], selection: Selection): StartRows {
    if (selection.type === 'group' || selection.type === 'layer') {
      const { refs, runs } = memberRunsOf(store, selection.type, selection.ids);
      return { set: store.featureSetOfRows(refs), runs };
    }
    return {
      set: store.featureSetOf(selection.type === 'feature' ? selection.ids : []),
      runs: null,
    };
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
    start: StartRows,
    context: EngineModeContext,
  ): void {
    const { store } = context;
    // The set it starts with is always a set of rows the document made
    const holds = store.rowMembershipOf(start.set);
    if (!holds) throw new Error('A drag starts with a set of rows the document made');
    const running: RunningDrag = {
      part,
      kind,
      selection,
      start: start.set,
      holds,
      runs: [],
      gone: [],
      featureIds: start.set,
      sketchId: `${DRAW_PROPERTY_PREFIX}drag-${++this.#started}`,
      operationId: context.bulkEdits.takeOperationId(),
      context,
      written: null,
      unwatch: () => undefined,
      announced: false,
    };
    running.featureIds = this.#featuresOf(running, this.#runsOf(running, null, [], start.runs));
    this.#running = running;
    // Read-only while it goes on gives it up, as Escape does; a change of the document is
    // followed by the drag; a drag of vertices follows the sketches, which may give a feature of
    // it a geometry
    const unwatchStore = store.subscribe((change) => this.#follow(running, change));
    const unwatchSketches =
      kind === 'vertex' && part.features
        ? context.sketches.subscribe(() => this.#followSketches(running))
        : null;
    running.unwatch = () => {
      unwatchStore();
      unwatchSketches?.();
    };
    context.map.dragPan.disable();
    if (running.featureIds.count() === 0) {
      this.#stop(running, false);
      return;
    }
    if (!this.#present(running)) return;
    running.announced = true;
    this.#tell(context, 'drag.started', this.#signalOf(running));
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
    running.written = { state, followed };
    // The sketch shown is read from the sketches: one an extension removed is added again
    if (edit && sketches.get(running.sketchId)?.edit !== edit) {
      sketches.put({
        id: running.sketchId,
        edit,
        drag: { operationId: running.operationId, rows: running.start },
      });
    }
    if (!written || written.state !== state || written.followed !== followed) {
      store.setDrag(state, followed);
    }
    return this.#isRunning(running);
  }

  /**
   * Tells an event of a drag to its listeners: one told while another is being told (a listener
   * took features out of the drag, or gave it up) waits until that one has reached every listener,
   * so that every listener gets the events in the order they were told, and the last it gets is
   * the drag as it is now. A write waiting behind them (`#afterTelling`) that throws is logged, as
   * the emitter logs a listener that throws, and does not keep the rest from being told: it was
   * asked for by a listener, and its error is not one of the input being handled
   */
  #tell<K extends 'drag.started' | 'drag.changed' | 'drag.ended' | 'drag.written'>(
    context: Pick<EngineModeContext, 'eventEmitter'>,
    name: K,
    payload: EngineSignals[K],
  ): void {
    const emitter = context.eventEmitter;
    if (!emitter) return;
    if (this.#telling) {
      this.#waiting.push(() => emitter.emit(name, payload));
      return;
    }
    this.#telling = true;
    try {
      emitter.emit(name, payload);
      for (let next = this.#waiting.shift(); next; next = this.#waiting.shift()) {
        try {
          next();
        } catch (error) {
          console.error('Error in a drag ended or taken out from an event listener:', error);
        }
      }
    } finally {
      this.#telling = false;
      this.#waiting.length = 0;
    }
  }

  /**
   * Writes a drag, or a part taken out of it, once the events of the drag told before it have
   * reached every listener: at once, or, while one is being told (a listener took it out), after
   * those waiting, so that its changes arrive after drag.ended or the last drag.changed
   */
  #afterTelling(write: () => void): void {
    if (this.#telling) this.#waiting.push(write);
    else write();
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

  /** Tells drag.written: the write of a drag let go of is over, whatever it did */
  #tellWritten(running: RunningDrag): void {
    this.#tell(running.context, 'drag.written', this.#signalOf(running));
  }

  /** Tells drag.changed, with what the drag shows now */
  #announceChange(running: RunningDrag): void {
    const shown = running.part.shown();
    this.#tell(running.context, 'drag.changed', {
      ...this.#signalOf(running),
      operation: shown.operation,
      vertices: shown.vertices,
      patch: shown.patch,
    });
  }

  /**
   * The runs of the rows a drag started with that are there, made in this one place when it starts
   * and after a change that may move, delete or bring back its rows, and the locks of their rows
   * (`lockedRowsOf`, one read of each run)
   *
   * When it starts, they are the runs the reading of the selection gave, or the runs read from the
   * rows (the layer of the first row of each run read), the rows of one layer in one run. After a
   * change, they are made from the runs before it: a row the change moved to another layer leaves
   * its run (its reference compared alone) and goes to a run of that layer, a row it deleted leaves
   * them (kept apart), and a row kept apart that a restore brought back with its reference and its
   * ID goes back to a run of its layer; only those rows are read, and a row is told one of them by
   * its reference alone (`RunningDrag.holds`), never by its ID. A change that replaces the document
   * leaves none, so that a reference given to another row is never read as one of them.
   *
   * @param back - The rows kept apart the change brought back (`restoredRows`)
   * @param listed - The runs the reading of the selection gave, when it starts
   */
  #runsOf(
    running: RunningDrag,
    change: StoreChange | null,
    back: readonly number[],
    listed: readonly LayerRun[] | null = null,
  ): Uint8Array[] {
    const { store } = running.context;
    let runs: readonly LayerRun[];
    if (change === null) {
      runs = runsByLayer(listed ?? store.layerRunsOf(store.rowsOfFeatureSet(running.start)));
    } else if (change.reset) {
      runs = [];
      running.gone = [];
    } else {
      const tables = store.getTables();
      const moved = new Set<number>();
      const arriving = new Map<string, number[]>();
      const arrive = (layerId: string, ref: number): void => {
        const list = arriving.get(layerId);
        if (list) list.push(ref);
        else arriving.set(layerId, [ref]);
      };
      for (const { feature, previous } of change.features?.updated ?? []) {
        if (feature.layerId === previous.layerId) continue;
        const ref = tables.getRowRef(feature.id);
        if (ref === undefined || !running.holds(ref) || running.gone.includes(ref)) continue;
        moved.add(ref);
        arrive(feature.layerId, ref);
      }
      if (back.length > 0) {
        running.gone = running.gone.filter((ref) => !back.includes(ref));
        for (const run of store.layerRunsOf(Int32Array.from(back))) {
          for (const ref of run.rows) arrive(run.layerId, ref);
        }
      }
      runs = running.runs;
      if (moved.size > 0) {
        runs = runs.map((run) =>
          run.rows.some((ref) => moved.has(ref))
            ? { layerId: run.layerId, rows: run.rows.filter((ref) => !moved.has(ref)) }
            : run,
        );
      }
      for (const [layerId, refs] of arriving)
        runs = [...runs, { layerId, rows: Int32Array.from(refs) }];
    }
    const locks = store.lockedRowsOf(runs);
    // The rows deleted leave the runs, kept apart for a restore
    const kept: LayerRun[] = [];
    const keptLocks: Uint8Array[] = [];
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      const lock = locks[r];
      if (!lock.includes(ROW_GONE)) {
        if (run.rows.length > 0) {
          kept.push(run);
          keptLocks.push(lock);
        }
        continue;
      }
      const rows: number[] = [];
      const states: number[] = [];
      for (let i = 0; i < run.rows.length; i++) {
        if (lock[i] === ROW_GONE) running.gone.push(run.rows[i]);
        else {
          rows.push(run.rows[i]);
          states.push(lock[i]);
        }
      }
      if (rows.length > 0) {
        kept.push({ layerId: run.layerId, rows: Int32Array.from(rows) });
        keptLocks.push(Uint8Array.from(states));
      }
    }
    running.runs = kept;
    return keptLocks;
  }

  /**
   * The features a drag changes now: those of its runs that are not locked and not left out by
   * the drag, as a set of their rows. The set it started with when none is left out; otherwise the
   * set it carries, or the set its sketch names (`SketchDrag.heldSet`, made once when features are
   * taken out), when it holds the same rows (their references told by the set); a new one
   * otherwise (no feature and no array of IDs is made)
   *
   * @param locks - The locks of the rows of its runs, as `#runsOf` gave them
   */
  #featuresOf(running: RunningDrag, locks: readonly Uint8Array[]): IdSet {
    const { store } = running.context;
    const keeps = running.part.keeps?.bind(running.part);
    const leftOut = running.part.leftOut?.() ?? null;
    // The rows of the features taken out of a drag of the selection, by their references (a row
    // taken out, deleted and restored is held still)
    const gone = leftOut ? store.rowMembershipOf(leftOut) : null;
    const tables = store.getTables();
    const { runs } = running;
    const changes = (r: number, i: number): boolean =>
      locks[r][i] === ROW_FREE &&
      !gone?.(runs[r].rows[i]) &&
      (!keeps || keeps(tables.getRowId(runs[r].rows[i]) as string));
    let count = 0;
    for (let r = 0; r < runs.length; r++) {
      for (let i = 0; i < runs[r].rows.length; i++) if (changes(r, i)) count += 1;
    }
    if (count === running.start.count()) return running.start;
    for (const set of [running.featureIds, running.part.heldSet?.() ?? null]) {
      if (!set || set === running.start || set.count() !== count) continue;
      const holds = store.rowMembershipOf(set);
      if (!holds || store.rowsOfFeatureSet(set).length !== count) continue;
      let same = true;
      for (let r = 0; r < runs.length && same; r++) {
        for (let i = 0; i < runs[r].rows.length && same; i++) {
          if (changes(r, i) && !holds(runs[r].rows[i])) same = false;
        }
      }
      if (same) return set;
    }
    const kept = new Int32Array(count);
    let at = 0;
    for (let r = 0; r < runs.length; r++) {
      for (let i = 0; i < runs[r].rows.length; i++) if (changes(r, i)) kept[at++] = runs[r].rows[i];
    }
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
    this.#afterFollow(running, running.part.follow?.(change) ?? 'same', change);
  }

  /**
   * Takes out of a drag of vertices the features of it another sketch gives a geometry to
   * (`DrawnShapes.givesGeometry`), as a lock takes them out
   *
   * @returns What the part says of it (`same` when none is taken out)
   */
  #leavePatched(part: SketchDrag, context: EngineModeContext): DragFollow {
    const patched = (part.features ?? []).filter(
      (id) => (part.keeps?.(id) ?? true) && context.drawn.givesGeometry(id),
    );
    return patched.length > 0 ? part.leave({ ids: idSetOfIds(patched) }) : 'same';
  }

  /**
   * Follows a change of the sketches while a drag of vertices goes on: the features another
   * sketch now gives a geometry to leave it, and the drag goes on as after a change it followed
   */
  #followSketches(running: RunningDrag): void {
    if (!this.#isRunning(running)) return;
    const followed = this.#leavePatched(running.part, running.context);
    if (followed !== 'same') this.#afterFollow(running, followed, null);
  }

  /**
   * Takes features, or vertices of a feature, out of the drag going on (`draw.drag.remove`): its
   * part leaves them out, and the drag goes on as after a change it followed.
   *
   * Written first (`write`), they are written where the drag shows them now, as an operation of
   * their own, and a sketch marked as being written (`DragSplit.edit`) draws them there until that
   * write has arrived. When they are all the drag changes, nothing is taken out: the drag ends as
   * when it is let go of (written as its operation, `drag.ended` not cancelled)
   *
   * @param write - Whether they are written where the drag shows them first
   * @returns False when no drag shown with a sketch goes on, or none of them is in it (none of
   *   the features named is one it changes now: a feature it never had, one locked or deleted, one
   *   taken out before, or one made since with the ID of one of them)
   */
  takeOut(target: DragLeave, write = false): boolean {
    const running = this.#running;
    if (!running || 'operation' in running) return false;
    const leave = 'ids' in target ? this.#namedIn(running, target.ids, write) : target;
    if (!leave) return false;
    const split = write ? this.#splitOf(running, leave) : null;
    if (split === 'whole') {
      this.#stop(running, true);
      return true;
    }
    const followed = running.part.leave(leave);
    if (followed === 'same') return false;
    // The part taken out is drawn apart, the drag shown without it, then the part written
    const writeSplit = split ? this.#showSplit(running, split) : null;
    try {
      this.#afterFollow(running, followed, null);
    } finally {
      if (writeSplit) this.#afterTelling(writeSplit);
    }
    return true;
  }

  /**
   * What a drag shows of features, or vertices of a feature, about to be taken out with their write
   * (`SketchDrag.split`): `whole` when the features named are all it changes, or when its part says
   * nothing else would be left; null when there is nothing of them to write (it shows nothing yet,
   * or its part writes nothing apart)
   */
  #splitOf(running: RunningDrag, leave: DragLeave): DragSplit | 'whole' | null {
    if ('ids' in leave && leave.ids.count() === running.featureIds.count()) return 'whole';
    return running.part.split?.(leave) ?? null;
  }

  /**
   * Shows a part of a drag taken out of it where the drag showed it, as an operation of its own: a
   * sketch marked as being written draws it there from now, with the number of the operation that
   * writes it, taken now
   *
   * @returns Writes it: the sketch goes once the last change of that write has arrived (at once
   *   when the write ended at once or throws)
   */
  #showSplit(running: RunningDrag, split: DragSplit): () => void {
    const { sketches, bulkEdits } = running.context;
    const operationId = bulkEdits.takeOperationId();
    const id = `${running.sketchId}-split-${++this.#split}`;
    sketches.put({ id, edit: split.edit, isBeingWritten: true, drag: { operationId, rows: null } });
    return () => {
      const removeSketch = (): void => {
        sketches.remove(id);
      };
      let writing: Promise<unknown> | null;
      try {
        writing = split.write({ operationId });
      } catch (error) {
        removeSketch();
        throw error;
      }
      if (writing) writing.then(removeSketch, removeSketch);
      else removeSketch();
    };
  }

  /**
   * The features named that a drag changes now (`featureIds`), each told by the reference of its
   * row; null for none of them. For a drag of the selection, they carry the rows of every feature
   * taken out of it, theirs added once now to those taken out before (`DragLeave.rows`): the one
   * value its sketch and the features it changes leave out
   */
  #namedIn(running: RunningDrag, ids: IdSet, write: boolean): DragLeave | null {
    const { store } = running.context;
    const tables = store.getTables();
    const holds = store.rowMembershipOf(running.featureIds);
    const kept: string[] = [];
    const refs: number[] = [];
    for (const id of ids.iterate()) {
      if (typeof id !== 'string') continue;
      const ref = tables.getRowRef(id);
      if (ref === undefined || !holds?.(ref)) continue;
      kept.push(id);
      refs.push(ref);
    }
    if (kept.length === 0) return null;
    if (!running.part.leftOut) return { ids: idSetOfIds(kept) };
    const before = running.part.leftOut();
    const named = Int32Array.from(refs);
    return {
      ids: idSetOfIds(kept),
      rows: store.featureSetWithRows(before, named),
      ...(write ? { taken: store.featureSetOfRows(named) } : {}),
    };
  }

  /**
   * What follows a change the part of a drag followed, or features taken out of it, the one place
   * it is done: a drag left with nothing gives up; the features it changes are made again when
   * the part changed, or when the change may change them (their runs read again from the change,
   * or, with no change, the locks of the runs it has); a drag that changed is shown and told
   */
  #afterFollow(running: RunningDrag, followed: DragFollow, change: StoreChange | null): void {
    if (followed === 'empty') {
      this.#stop(running, false);
      return;
    }
    let changed = followed === 'followed';
    // A change that only created features reads nothing unless it brought rows back
    const back = restoredRows(running, change);
    const reads = change !== null && (mayChangeFeatures(change) || back.length > 0);
    if (changed || reads) {
      const locks =
        change === null || !reads
          ? running.context.store.lockedRowsOf(running.runs)
          : this.#runsOf(running, change, back);
      const featureIds = this.#featuresOf(running, locks);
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
    let changed: boolean;
    try {
      changed = running.part.release?.(event) ?? false;
    } catch (error) {
      // A part that cannot tell what is let go of writes nothing
      if (this.#isRunning(running)) this.#stop(running, false, event);
      throw error;
    }
    if (!this.#isRunning(running) || !this.#present(running)) return;
    if (changed) {
      // What it shows changed where it is let go of: told before drag.ended, and a listener that
      // took the drag apart meanwhile has ended it already
      this.#announceChange(running);
      if (!this.#isRunning(running)) return;
    }
    this.#stop(running, true, event);
  }

  /**
   * Ends a drag shown with a sketch, let go of or given up: what it showed is cleared first (its
   * sketch is marked as being written when it is written, and goes otherwise), drag.ended tells
   * it (when drag.started told it), it is written when it was let go of, and its part is told the
   * end last, whatever throws. Ended from a listener of an event of the drag, it is written (when
   * it writes), and its part told the end, once the events told before have reached every listener
   */
  #stop(running: RunningDrag, released: boolean, event?: DragNormalizedEvent): void {
    this.#running = null;
    running.unwatch();
    const shown = running.part.shown();
    const writes = released && shown.edit !== null;
    let finish = (): void => {
      this.#afterTelling(() => running.part.finish?.(event));
    };
    try {
      this.#clear(running.context, { id: running.sketchId, writes });
      if (running.announced) {
        this.#tell(running.context, 'drag.ended', {
          ...this.#signalOf(running),
          operation: released ? shown.operation : null,
          cancelled: !released,
        });
      }
      if (writes) {
        finish = () => {};
        this.#afterTelling(() => {
          try {
            this.#write(running, event);
          } finally {
            running.part.finish?.(event);
          }
        });
      } else if (released && running.announced) this.#tellWritten(running);
    } finally {
      finish();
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
    // The sketch goes, then drag.written tells the write is over (for a drag drag.started told)
    const removeSketch = (): void => {
      sketches.remove(sketchId);
      if (running.announced) this.#tellWritten(running);
    };
    let writing: Promise<unknown> | null;
    try {
      // The features it changes, read by their rows: a feature deleted since they were given is
      // left out, and a feature made since with its ID is not written for it
      const featureIds = running.context.store.featureSetOf(running.featureIds);
      writing = running.part.write({ operationId: running.operationId, featureIds }, event);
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
