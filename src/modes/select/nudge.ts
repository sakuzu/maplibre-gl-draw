// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The arrow keys of the select mode: they move the features selected by a few pixels on the screen
 *
 * A press, and the presses that follow while the key is held (its repeats, or other arrow keys),
 * are drawn with a sketch of the select mode (its ID starts as those of the drags do, so that it
 * takes set 1 or 2 of motion, and the rows move in the shader): each press changes the operation
 * of the sketch alone, and writes nothing. Each press moves the features by its step on the screen
 * from where the presses before moved them, read with the camera of the press (a camera that moved
 * between two presses moves nothing). The move shown is written once, as `features.translate`
 * writes it, when no arrow key is down any more (each one pressed was let go of) or the key pressed
 * last is let go of, when the map or the window loses the focus or the window is hidden, when the
 * selection changes, and when the select mode writes it (a
 * mouse press, a drag started, the mode left): a hold is one operation of the document, written
 * back as one. For a key let go of and a window hidden, it is written in the same task, so that a
 * page closed right after keeps the move (what the first part writes of it). Nothing is written while a key is down: the wait of the system before its first
 * repeat (about 500 ms on Windows) writes nothing. Only once a repeat has come, a hold without a
 * press for {@link NUDGE_IDLE_MS} is written too, for a key let go of whose release was lost. A
 * whole document replaced (a change of the store with `reset`) drops the hold without a write. Its sketch
 * is marked as being written then, as that of a drag let go of, and goes once the write has
 * arrived; a press after it starts another sketch, its move stacked over the write that has not
 * arrived (`Sketches.atRow`).
 *
 * The features moved are those selected at the first press (the locked ones are left where they
 * are by the write). What the first press reads of them is the reading of the rows selected when
 * many are (`getManySelection`), without a feature of them made; the features themselves when a
 * few are.
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import { deepFreeze } from '../../shared/utils/deep-freeze.js';
import type { Coordinate, FeatureCoordinates, Selection } from '../../store/types.js';
import { memberRunsOf } from '../../view/sketch/selected-members.js';
import type { SketchTarget } from '../../view/sketch/sketches.js';
import type { ManySelection } from '../../view/ui/bulk-selection.js';
import { getSelectedFeatures } from '../../view/ui/helper.js';
import { selectionDragOf } from '../../view/ui/selection-drag.js';
import type { EngineModeContext } from '../handler.js';

/** The distance an arrow key moves the selection (pixels; with Shift, NUDGE_LARGE) */
const NUDGE_SMALL = 1;
const NUDGE_LARGE = 10;

/**
 * How long a move of the arrow keys waits for another press before it is written, once a repeat of
 * the key has come (ms): for a release that was lost
 */
export const NUDGE_IDLE_MS = 300;

/** Screen direction of each arrow key */
const ARROW_DIRECTIONS: Readonly<Record<string, readonly [number, number]>> = deepFreeze({
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
});

/**
 * Whether a key is one of the arrow keys
 *
 * @internal
 */
export function isArrowKey(key: string): boolean {
  return ARROW_DIRECTIONS[key] !== undefined;
}

/** The modifiers of a key */
interface KeyModifiers {
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** A move of the arrow keys held, not written yet */
interface Held {
  readonly context: EngineModeContext;
  readonly sketchId: string;
  /** The number of the operation that writes it, taken at the first press */
  readonly operationId: number;
  /** The rows of the features selected at the first press */
  readonly start: IdSet;
  readonly target: SketchTarget;
  /** The position the move is read from */
  readonly reference: readonly [number, number];
  /** Where the presses so far moved it */
  to: readonly [number, number];
  operation: TransformOperation;
  /** The wait for the next press, once a repeat has come */
  timer: ReturnType<typeof setTimeout> | null;
  /** Stops the listening to the selection and to the window */
  readonly stop: () => void;
}

/**
 * The moves of the arrow keys of one select mode
 *
 * @internal
 */
export class Nudges {
  #held: Held | null = null;
  #started = 0;
  /** The arrow keys pressed for the hold and not let go of yet */
  readonly #down = new Set<string>();
  /** The arrow key pressed last for the hold (the one the system repeats) */
  #last: string | null = null;

  /** Whether a move of the arrow keys is shown and not written yet */
  get holding(): boolean {
    return this.#held !== null;
  }

  /**
   * A press of a key: an arrow key moves the selection a few pixels further, shown with the sketch
   * of the hold (started at the first press)
   *
   * @param repeat - Whether the press is a repeat of the key held (`KeyboardEvent.repeat`)
   * @returns Whether the key was used (a selection was moved); otherwise the key is left to the
   *   map (MapLibre pans with it)
   */
  press(context: EngineModeContext, key: string, modifiers: KeyModifiers, repeat = false): boolean {
    const direction = ARROW_DIRECTIONS[key];
    if (!direction || modifiers.ctrl || modifiers.alt || modifiers.meta) return false;
    let held = this.#held;
    if (held && (held.context !== context || !mayMove(context))) {
      this.flush();
      held = null;
    }
    held ??= this.#begin(context);
    if (!held) return false;
    this.#down.add(key);
    this.#last = key;
    // The step from where the presses so far moved the reference, on the screen as it is now
    const step = modifiers.shift ? NUDGE_LARGE : NUDGE_SMALL;
    const at = context.map.project([held.to[0], held.to[1]]);
    const to = context.map.unproject([at.x + direction[0] * step, at.y + direction[1] * step]);
    held.to = [to.lng, to.lat];
    held.operation = {
      kind: 'translate',
      from: [held.reference[0], held.reference[1]],
      to: [to.lng, to.lat],
    };
    context.sketches.put({
      id: held.sketchId,
      edit: { kind: 'transform', target: held.target, operation: held.operation },
      drag: { operationId: held.operationId, rows: held.start },
    });
    if (held.timer !== null) clearTimeout(held.timer);
    held.timer = null;
    // The first press waits for its release however long the system waits before its repeats
    if (repeat) {
      const waiting = held;
      held.timer = setTimeout(() => {
        if (this.#held === waiting) this.flush();
      }, NUDGE_IDLE_MS);
    }
    return true;
  }

  /**
   * A key let go of: the move held is written once no arrow key pressed for it is down, or when the
   * key pressed last is let go of (the system repeats no key pressed before it, and a key whose
   * release was lost does not hold the move unwritten)
   */
  release(key: string): void {
    if (!ARROW_DIRECTIONS[key]) return;
    this.#down.delete(key);
    if (this.#held && (this.#down.size === 0 || key === this.#last)) this.flush(true);
  }

  /**
   * Drops the move held without a write (the whole document replaced): its sketch goes, and the
   * features are drawn as the document holds them
   */
  drop(): void {
    const held = this.#end();
    if (held) held.context.sketches.remove(held.sketchId);
  }

  /** Ends the hold: no move held any more, nothing listened to (the hold ended, null for none) */
  #end(): Held | null {
    const held = this.#held;
    this.#down.clear();
    this.#last = null;
    if (!held) return null;
    this.#held = null;
    if (held.timer !== null) clearTimeout(held.timer);
    held.stop();
    return held;
  }

  /**
   * Writes the move held now, when there is one (a key let go of, the wait over, a drag or a press
   * started, the mode left): its sketch is marked as being written, and goes once the write has
   * arrived, at once when it writes nothing
   *
   * @param atOnce - Whether it is written before this returns (`BulkStartOptions.atOnce`), for a
   *   key let go of and a window hidden: a page closed right after, or a long frame before the next
   *   task, does not lose the move. Not from a listener of the Store
   */
  flush(atOnce = false): void {
    const held = this.#end();
    if (!held) return;
    const { sketches, store, transforms } = held.context;
    sketches.markBeingWritten(held.sketchId);
    const remove = (): void => {
      sketches.remove(held.sketchId);
    };
    let writing: Promise<unknown>;
    try {
      const featureIds = store.featureSetOf(held.start);
      const operation = held.operation;
      writing = transforms.start(featureIds, () => operation, {
        operationId: held.operationId,
        rotationCenter: 'atWrite',
        atOnce,
      });
    } catch {
      remove();
      return;
    }
    writing.then(remove, remove);
  }

  /**
   * Starts a hold at a first press: what the selection moves, as a drag of it would, read from the
   * reading of the rows selected when many are
   */
  #begin(context: EngineModeContext): Held | null {
    const { store } = context;
    const many = context.getManySelection?.() ?? null;
    const features = many ? null : getSelectedFeatures(store);
    const drag = selectionDragOf(store, features ? { features } : { many: many as ManySelection });
    if (!drag.starts) return null;
    let reference: Coordinate | null = null;
    if (features) {
      const first = drag.moving?.[0];
      reference = first ? firstCoordinate(coordinatesOf(first)) : null;
    } else {
      const center = (many?.areaBbox ?? many?.bbox)?.center;
      reference = center ? [center[0], center[1]] : null;
    }
    if (!reference) return null;
    const selection = store.getSelection();
    const start = rowsOfSelection(context, selection);
    if (start.count() === 0) return null;
    const held: Held = {
      context,
      sketchId: `${DRAW_PROPERTY_PREFIX}nudge-${++this.#started}`,
      operationId: context.bulkEdits.takeOperationId(),
      start,
      target: selection.type === 'layer' ? { layerIds: [...selection.ids.iterate()] } : start,
      reference: [reference[0], reference[1]],
      to: [reference[0], reference[1]],
      operation: { kind: 'translate', from: [0, 0], to: [0, 0] },
      timer: null,
      stop: this.#listen(
        context,
        (atOnce) => this.#held === held && this.flush(atOnce),
        () => this.#held === held && this.drop(),
      ),
    };
    this.#held = held;
    return held;
  }

  /**
   * Listens, while a move is held, to what writes it: a change of the selection, the map or the
   * window losing the focus, the window hidden (a key let go of there is not told); and to what
   * drops it: the whole document replaced through the store (before the selection it changes)
   */
  #listen(
    context: EngineModeContext,
    write: (atOnce: boolean) => void,
    drop: () => void,
  ): () => void {
    const stopStore = context.store.subscribe((change) => {
      if (change.reset) drop();
      else if (change.selection) write(false);
    });
    const canvas = context.map.getCanvas?.();
    const document = canvas?.ownerDocument;
    const view = document?.defaultView;
    const hidden = (): void => {
      if (document?.visibilityState === 'hidden') write(true);
    };
    // Not at once: a script may take the focus away while the Store tells a change or is in a
    // transaction, where the move cannot be written as an edit of its own
    const blurred = (): void => write(false);
    canvas?.addEventListener?.('blur', blurred);
    view?.addEventListener('blur', blurred);
    document?.addEventListener('visibilitychange', hidden);
    return () => {
      stopStore();
      canvas?.removeEventListener?.('blur', blurred);
      view?.removeEventListener('blur', blurred);
      document?.removeEventListener('visibilitychange', hidden);
    };
  }
}

/** Whether the selection may be moved now (not read-only, not under the interaction lock) */
function mayMove(context: EngineModeContext): boolean {
  return !context.store.isReadOnly() && !context.store.isInteractionLocked();
}

/**
 * The features of a selection as a set of their rows: the set of the selection itself for a
 * selection of features, a set of the rows of its groups or layers otherwise (as a drag reads it)
 */
function rowsOfSelection(context: EngineModeContext, selection: Selection): IdSet {
  const { store } = context;
  if (selection.type === 'group' || selection.type === 'layer') {
    return store.featureSetOfRows(memberRunsOf(store, selection.type, selection.ids).refs);
  }
  return store.featureSetOf(selection.type === 'feature' ? selection.ids : []);
}

function firstCoordinate(coordinates: FeatureCoordinates): Coordinate | null {
  let value: unknown = coordinates;
  while (Array.isArray(value) && Array.isArray(value[0])) value = value[0];
  return Array.isArray(value) && typeof value[0] === 'number' ? (value as Coordinate) : null;
}
