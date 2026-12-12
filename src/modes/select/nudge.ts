// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The arrow keys of the select mode: they move the features selected by a few pixels on the screen
 *
 * A press, and the presses that follow while the key is held (its repeats, or other arrow keys),
 * are drawn with a sketch of the select mode (its ID starts as those of the drags do, so that it
 * takes set 1 or 2 of motion, and the rows move in the shader): each press changes the operation
 * of the sketch alone, and writes nothing. The move shown is written once, as `features.translate`
 * writes it, when an arrow key is let go of or when no arrow key was pressed for
 * {@link NUDGE_IDLE_MS}: a hold is one operation of the document, written back as one. Its sketch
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

/** How long a move of the arrow keys waits for another press before it is written (ms) */
export const NUDGE_IDLE_MS = 300;

/** Screen direction of each arrow key */
const ARROW_DIRECTIONS: Readonly<Record<string, readonly [number, number]>> = deepFreeze({
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
});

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
  /** The position the move is read from, and where it was on the screen at the first press */
  readonly reference: readonly [number, number];
  readonly from: { readonly x: number; readonly y: number };
  /** The pixels moved on the screen so far */
  x: number;
  y: number;
  operation: TransformOperation;
  /** The wait for the next press */
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * The moves of the arrow keys of one select mode
 *
 * @internal
 */
export class Nudges {
  #held: Held | null = null;
  #started = 0;

  /** Whether a move of the arrow keys is shown and not written yet */
  get holding(): boolean {
    return this.#held !== null;
  }

  /**
   * A press of a key: an arrow key moves the selection a few pixels further, shown with the sketch
   * of the hold (started at the first press)
   *
   * @returns Whether the key was used (a selection was moved); otherwise the key is left to the
   *   map (MapLibre pans with it)
   */
  press(context: EngineModeContext, key: string, modifiers: KeyModifiers): boolean {
    const direction = ARROW_DIRECTIONS[key];
    if (!direction || modifiers.ctrl || modifiers.alt || modifiers.meta) return false;
    let held = this.#held;
    if (held && (held.context !== context || !mayMove(context))) {
      this.flush();
      held = null;
    }
    held ??= this.#begin(context);
    if (!held) return false;
    const step = modifiers.shift ? NUDGE_LARGE : NUDGE_SMALL;
    held.x += direction[0] * step;
    held.y += direction[1] * step;
    const to = context.map.unproject([held.from.x + held.x, held.from.y + held.y]);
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
    const waiting = held;
    held.timer = setTimeout(() => {
      if (this.#held === waiting) this.flush();
    }, NUDGE_IDLE_MS);
    return true;
  }

  /** A key let go of: an arrow key writes the move held */
  release(key: string): void {
    if (this.#held && ARROW_DIRECTIONS[key]) this.flush();
  }

  /**
   * Writes the move held now, when there is one (a key let go of, the wait over, a drag or a press
   * started, the mode left): its sketch is marked as being written, and goes once the write has
   * arrived, at once when it writes nothing
   */
  flush(): void {
    const held = this.#held;
    if (!held) return;
    this.#held = null;
    if (held.timer !== null) clearTimeout(held.timer);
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
    const { store, map } = context;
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
    const from = map.project(reference);
    const held: Held = {
      context,
      sketchId: `${DRAW_PROPERTY_PREFIX}nudge-${++this.#started}`,
      operationId: context.bulkEdits.takeOperationId(),
      start,
      target: selection.type === 'layer' ? { layerIds: [...selection.ids.iterate()] } : start,
      reference: [reference[0], reference[1]],
      from: { x: from.x, y: from.y },
      x: 0,
      y: 0,
      operation: { kind: 'translate', from: [0, 0], to: [0, 0] },
      timer: null,
    };
    this.#held = held;
    return held;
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
