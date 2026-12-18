// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The shapes shared by the drag operations of select mode
 *
 * SelectModeDragHandler decides which kind a drag is, starts it, and forwards every frame to it.
 * A kind is one of two:
 *
 * - A drag shown with a sketch is a SketchDrag: it follows the pointer, and gives what it shows
 *   now as one value (`DragShown`: what its sketch shows, the values its events carry and the
 *   state of this client it is drawn with), which the handler draws and tells without writing
 *   anything; it writes what it shows once, when it is let go of. A drag that moves, turns or
 *   scales the selection (move, rotate, resize) is a TransformDrag, which gives the operation
 *   `features.translate`, `rotate` and `scale` take and writes it as they do
 *   (`sketchOfTransform` makes the SketchDrag of it); a drag of vertices (vertex, midpoint)
 *   places vertices (drag/vertex.ts); a drag of a handle that gives a patch (the radius of a
 *   circle, a handle of a feature type or of a handle provider) draws its feature with the patch
 *   and writes it as `features.update` does (drag/handle.ts).
 * - A drag of a handle that belongs to no feature is a DragOperation: it hands the moves of the
 *   pointer to the provider of the handle, and writes nothing.
 *
 * A part is given what it reads and writes with when it is made; what it shows is read from it,
 * and the handler keeps no copy of it.
 */

import type { EditCounts } from '../../../api/features.js';
import type { FeaturePatch, IdSet } from '../../../api/model.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type {
  DragState,
  TransformOperation,
  VertexRef,
  VertexSelection,
} from '../../../shared/types/model.js';
import type { VertexPlacement } from '../../../shared/utils/vertex-placements.js';
import type { DragOperationType, StoreChange } from '../../../store/types.js';
import type { SketchEdit, SketchTarget } from '../../../view/sketch/sketches.js';
import type { EngineModeContext } from '../../handler.js';

/** The Store a drag reads */
export type DragStore = EngineModeContext['store'];

/**
 * The selection scope of the draw instance the drag belongs to (the tile size and the boxes of
 * the custom types, and the auxiliary handle providers). Null before a drag starts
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
  update(event: DragNormalizedEvent): void;
  /**
   * Called once when the drag ends or is given up. Only operations that hand the drag to someone
   * else need it
   */
  finish?(event?: DragNormalizedEvent): void;
}

/**
 * How a change of the document leaves a drag shown with a sketch: as it was (`same`), with what
 * it shows changed (`followed`: the vertices it places followed, or some of them left out), or
 * with nothing left of what it moves (`empty`: it is given up)
 *
 * @internal
 */
export type DragFollow = 'same' | 'followed' | 'empty';

/**
 * What a drag shown with a sketch shows now, as one value: what its sketch shows, the values its
 * events carry, and the state of this client it is drawn with
 *
 * @internal
 */
export interface DragShown {
  /** What its sketch shows (null before it shows anything: it has no sketch then) */
  readonly edit: SketchEdit | null;
  /** The move, the rotation or the scaling shown (null for none, and for the other drags) */
  readonly operation: TransformOperation | null;
  /** The vertices placed (null for the other drags) */
  readonly vertices: readonly VertexPlacement[] | null;
  /** The patch the feature is drawn with (null for none, and for the other drags) */
  readonly patch: FeaturePatch | null;
  /**
   * The drag state of this client: the same object until it changes, so that it is written only
   * when it changed
   */
  readonly state: DragState;
  /**
   * The vertices of the other features that follow a shared vertex, drawn marked (null for none):
   * the same array until it changes
   */
  readonly followed: VertexSelection[] | null;
}

/**
 * What a drag is told to take out (`draw.drag.remove`): features, or vertices of one feature. For
 * a drag of the selection, the features carry `rows`: every feature taken out of it so far, these
 * included, as a set of the rows each had when it was taken out (made once per take-out, added to
 * the one before), which holds a row restored afterwards
 *
 * @internal
 */
export type DragLeave =
  | {
      readonly ids: IdSet;
      readonly rows?: IdSet;
      /**
       * The features named alone, as a set of the rows they have now: given when they are written
       * where the drag shows them before they are taken out (`SketchDrag.split`)
       */
      readonly taken?: IdSet;
    }
  | { readonly featureId: string; readonly vertices: readonly VertexRef[] };

/**
 * What a drag shows now of features, or vertices of a feature, about to be taken out of it with
 * their write (`draw.drag.remove` with `write`), apart from the rest of the drag: the edit of a
 * sketch that draws them alone where the drag shows them, and what writes them there
 *
 * @internal
 */
export interface DragSplit {
  /** What a sketch of them alone shows: where the drag shows them now */
  readonly edit: SketchEdit;
  /**
   * Writes them where the drag shows them now, as the operation of the number given (one of
   * their own, not that of the drag), as the drag writes what it shows when it is let go of
   *
   * @returns Settles once the last change of the write has arrived; null when the write ended at
   *   once
   */
  write(options: { readonly operationId: number }): Promise<unknown> | null;
}

/**
 * What a drag of the selection reads the features it moves through: the set of rows of a target
 * without the rows of the features taken out (`DragLeave.rows`), made of the references of their
 * rows (no ID read per row), which holds a row of the target deleted again once a restore writes
 * it back, as the target does
 *
 * @internal
 */
export type SetWithout = (set: IdSet, without: IdSet) => IdSet;

/**
 * What a drag is written with, when it is let go of
 *
 * @internal
 */
export interface DragWriteOptions {
  /** The number of the operation that writes it, taken when it started */
  readonly operationId: number;
  /**
   * The features it changes (those of `drag.ended`): those it started with that are there, not
   * locked and not left out
   */
  readonly featureIds: IdSet;
}

/**
 * A running drag that shows what it does with a sketch and writes it when it is let go of
 *
 * @internal
 */
export interface SketchDrag {
  /**
   * The features it changes when it starts, for a drag of vertices or of a handle (a drag of the
   * selection changes the features of the selection it started with)
   */
  readonly features?: readonly string[];
  /**
   * Follows a move of the pointer
   *
   * @returns Whether what it shows changed
   */
  moveTo(event: DragNormalizedEvent): boolean;
  /**
   * Follows the pointer let go of, before it is written: a drag of a handle asks its patch once
   * more there
   *
   * @returns Whether what it shows changed (a patch other than the one it showed)
   */
  release?(event?: DragNormalizedEvent): boolean;
  /** What it shows now */
  shown(): DragShown;
  /**
   * Whether a feature it started with is still in it, for a drag that leaves features out itself
   * (a drag of vertices, of the features left without a vertex it can follow); none for the
   * others
   */
  keeps?(featureId: string): boolean;
  /** Follows a change of the document (read-only gives the drag up before) */
  follow?(change: StoreChange): DragFollow;
  /**
   * Takes features, or vertices of a feature, out of it (`draw.drag.remove`): what it shows then
   * leaves them out, and its write leaves them as they are
   *
   * @returns `same` when none of them is in it, `followed` when some were taken out, `empty` when
   *   nothing is left
   */
  leave(target: DragLeave): DragFollow;
  /**
   * What it shows now of features, or vertices of a feature, about to be taken out with their
   * write, without changing what it shows (`leave` takes them out afterwards): `whole` when they
   * are all it moves (nothing would be left), null when it shows nothing yet or none of them is in
   * it. A drag without it writes nothing of what is taken out of it but `whole`, which the handler
   * tells from the features it changes. The features a drag of the selection is given carry
   * `taken` (`DragLeave`)
   */
  split?(target: DragLeave): DragSplit | 'whole' | null;
  /**
   * The features it took out of the features it started with, for a drag of the selection: the
   * set of rows the last take-out gave (`DragLeave.rows`), which the handler leaves out of the
   * features it changes by the references of their rows; none for the others, which tell it with
   * `keeps`
   */
  leftOut?(): IdSet | null;
  /**
   * The set its sketch names when it is a set (null otherwise), for a drag of the selection: once
   * features are taken out, the set of the rows but theirs, which the handler gives as the features
   * it changes when it holds the same rows, so that no other set is made of them
   */
  heldSet?(): IdSet | null;
  /**
   * Writes what it shows, when it is let go of, as the operation of the number given
   *
   * @param event - Where the pointer was let go of
   * @returns Settles once the last change of the write has arrived; null when the write ended at
   *   once (written, refused or nothing to write)
   */
  write(options: DragWriteOptions, event?: DragNormalizedEvent): Promise<unknown> | null;
  /** Called once when the drag ends: after its write when it is let go of, or when it is given up */
  finish?(event?: DragNormalizedEvent): void;
}

/**
 * A running drag that moves, turns or scales the selection, written as the bulk edits
 * `features.translate`, `rotate` and `scale` write it
 *
 * @internal
 */
export interface TransformDrag {
  /** The kind of the operation (the value of DragState.operation) */
  readonly type: 'move' | 'resize' | 'rotate';
  /** The operation it shows at a frame of the drag, from where it started */
  operationAt(event: DragNormalizedEvent): TransformOperation;
  /** The drag state of this client while it goes on: the same object at every frame */
  stateOf(): DragState;
  /**
   * Writes the operation when the drag is let go of, as `features.translate`, `rotate` and
   * `scale` write it, to the features it changes
   *
   * @returns What the bulk edit that writes it returns
   */
  write(
    transforms: TransformStarter,
    operation: TransformOperation,
    featureIds: IdSet,
    options: TransformStartOptions,
  ): Promise<EditCounts | null>;
}

/**
 * The drag shown with a sketch of a drag of the selection: its sketch moves the features it
 * started with (the same target every frame; a locked feature of them is drawn as the document
 * holds it), and its write writes the operation shown last to the features it changes. Features
 * taken out of it are left out of its target by the set of their rows the handler gives
 * (`DragLeave.rows`), the one value the features it changes leave out too: for a target of layers,
 * as the features it leaves out (`exceptIds`, no set of the IDs of the layers made); for a set of
 * rows, by a new set of the rows but theirs, made once each time some are taken out. Features taken
 * out with their write (`split`) are moved apart by the operation shown last, as a target of the
 * set of their rows (`DragLeave.taken`), and written so
 *
 * @param transforms - What writes the operation
 * @param target - The features it started with: a set of their rows, or the layers selected
 * @param without - What makes the set of rows of a target without some features
 * @internal
 */
export function sketchOfTransform(
  drag: TransformDrag,
  transforms: TransformStarter,
  target: SketchTarget,
  without: SetWithout,
): SketchDrag {
  let shown: DragShown = {
    edit: null,
    operation: null,
    vertices: null,
    patch: null,
    state: drag.stateOf(),
    followed: null,
  };
  /** The rows of the features taken out of it (null before any) */
  let leftSet: IdSet | null = null;
  let held = target;
  const showing = (operation: TransformOperation): DragShown => ({
    edit: { kind: 'transform', target: held, operation },
    operation,
    vertices: null,
    patch: null,
    state: drag.stateOf(),
    followed: null,
  });
  return {
    moveTo(event) {
      shown = showing(drag.operationAt(event));
      return true;
    },
    shown: () => shown,
    leave(leave) {
      // The vertices of a feature are not what it moves: nothing of it is taken out; the handler
      // gives the features it changes alone, with the rows of every feature taken out
      if (!('ids' in leave) || !leave.rows || leave.rows === leftSet) return 'same';
      if (Array.isArray(target) || leave.ids.count() === 0) return 'same';
      leftSet = leave.rows;
      held = isIdSet(target)
        ? without(target, leftSet)
        : {
            layerIds: (target as { readonly layerIds: readonly string[] }).layerIds,
            exceptIds: leftSet,
          };
      if (shown.operation) shown = showing(shown.operation);
      return 'followed';
    },
    split(leave) {
      // The vertices of a feature are not what it moves; the handler tells when they are all
      const operation = shown.operation;
      if (!operation || !('ids' in leave) || !leave.taken || leave.taken.count() === 0) return null;
      const taken = leave.taken;
      return {
        edit: { kind: 'transform', target: taken, operation },
        // As it writes what it showed when it is let go of
        write: ({ operationId }) =>
          drag.write(transforms, operation, taken, { operationId, rotationCenter: 'operation' }),
      };
    },
    leftOut: () => leftSet,
    heldSet: () => (isIdSet(held) ? held : null),
    write({ operationId, featureIds }) {
      if (!shown.operation) return null;
      // It writes what it showed: a rotation turns about the center it decided when it started
      return drag.write(transforms, shown.operation, featureIds, {
        operationId,
        rotationCenter: 'operation',
      });
    },
  };
}

/** Whether a target is a set of IDs (not an array, nor layers) */
function isIdSet(target: SketchTarget): target is IdSet {
  return typeof (target as Partial<IdSet>).iterate === 'function' && !Array.isArray(target);
}

/**
 * The drag start position (the exact position before the 3-pixel movement)
 */
export function dragStartLngLat(event: DragNormalizedEvent): {
  lng: number;
  lat: number;
} {
  return event.dragStartLngLat ?? event.lngLat;
}
