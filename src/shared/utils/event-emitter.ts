// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The signals of the engine
 *
 * The parts of the engine announce what the Store does not record (snapping, clicks, the
 * datasets, the stacking order, failed loads, drags, image requests) on one internal emitter
 * per instance. The events of the draw instance are made from these signals and from the
 * notifications of the Store (see `api/impl/events.ts`); nothing outside the engine
 * subscribes to the signals.
 */

import type { FeaturePatch, IdSet } from '../../api/model.js';
import type {
  DatasetClickEventPayload,
  MapClickEventPayload,
  SnapResult,
  StackSlot,
} from '../types/events.js';
import type { Selection, TransformOperation } from '../types/model.js';
import type { VertexPlacement } from './vertex-placements.js';

/**
 * The signals of the engine by name, with their payloads
 *
 * @internal
 */
export interface EngineSignals {
  /** The image mode asks the host for an image file, to place at the carried position */
  'image.request': { coordinate: [number, number]; zoom: number; layerId: string };
  /**
   * Change of the snapping result
   *
   * Emitted when the snapping target changes (and, when snapping to an edge whose coordinates
   * move, when the coordinates change). When snapping is lost, it is emitted once with no
   * target.
   */
  'snap.change': SnapResult;
  /**
   * Resolution result of the click interception on datasets
   *
   * Emits on one channel whether a click in select mode hit a feature of a dataset
   * (datasetId / feature are carried) or hit nothing (both are null).
   * It is not emitted for a click that hit a feature of the Store.
   */
  'dataset.click': DatasetClickEventPayload;
  /**
   * A dataset was added
   *
   * Emitted once the dataset is listed, so a handler can get it by its id.
   */
  'dataset.add': { datasetId: string };
  /**
   * A dataset was removed
   *
   * Emitted once it is no longer listed. It is not emitted when the draw instance is
   * destroyed. A dataset added again under the same id is a new object, announced by a new
   * `dataset.add`.
   */
  'dataset.remove': { datasetId: string };
  /**
   * The order of the datasets changed
   *
   * Emitted when a move put a dataset elsewhere within its side or on another side. `order`
   * is the ids in display order, from the back to the front. A move that leaves everything
   * where it was emits nothing, and adding or removing a dataset emits `dataset.add` or
   * `dataset.remove` instead.
   */
  'dataset.reorder': { order: string[] };
  /**
   * Map click in select mode
   *
   * Emits the normalized click as is on one channel, regardless of whether anything was hit
   * and of what was hit (the coordinates are before snapping). It is for read-only
   * subscription and does not affect the selection behavior of the modes. It is used by
   * callers that need "a click anywhere on the map".
   */
  'map.click': MapClickEventPayload;
  /**
   * Addition or removal of frames (the CustomLayer per interval) and changes of the intervals
   * of the stacking order
   */
  'layerStack.change': { slots: StackSlot[] };
  /**
   * Failure of an asynchronous load that no call returns
   *
   * `image`: the image of an Image feature could not be decoded (`featureId`). It is emitted
   * once per feature and image, the decode is not retried, and the feature is drawn without
   * its image. The error is the one that was thrown.
   */
  'load.error': LoadErrorPayload;
  /**
   * A drag of the select mode started: what was grabbed (the features themselves, a vertex or a
   * midpoint, or a handle), the operation its write is, what was selected then, and the features
   * it changes, read when the set is read (see `drag.started` of the events of the instance)
   *
   * A drag of a handle that belongs to no feature is not announced (it writes nothing).
   */
  'drag.started': DragSignal;
  /**
   * The drag went on: what it shows changed (for a move of the pointer, at the start of a drag
   * that shows a shape of its own then, where the pointer is let go of, or without the pointer
   * moving), with the move, the vertices placed or the patch it shows now
   */
  'drag.changed': DragSignal & {
    operation: TransformOperation | null;
    vertices: readonly VertexPlacement[] | null;
    patch: FeaturePatch | null;
  };
  /**
   * The drag announced by `drag.started` ended, before its write; `cancelled` is true when it was
   * given up, and nothing is written then
   */
  'drag.ended': DragSignal & {
    operation: TransformOperation | null;
    cancelled: boolean;
  };
  /**
   * The write of a drag let go of is over: after the last change of its operation, at once when it
   * ended at once, or as soon as it was refused or wrote nothing (see `drag.written` of the events
   * of the instance). A drag given up tells none
   */
  'drag.written': DragSignal;
}

/**
 * What every signal of a drag carries
 *
 * @internal
 */
export interface DragSignal {
  kind: 'feature' | 'vertex' | 'handle';
  operationId: number;
  selection: Selection;
  featureIds: IdSet;
}

/**
 * The payload of the load.error signal
 *
 * @internal
 */
export interface LoadErrorPayload {
  /** Where the load was: the image of an Image feature */
  source: 'image';
  /** The Image feature whose image failed */
  featureId: string;
  /** What was thrown */
  error: unknown;
}

/**
 * A listener of one signal
 *
 * @internal
 */
export type SignalListener<K extends keyof EngineSignals> = (data: EngineSignals[K]) => void;

/**
 * The emitter of the signals of one engine
 *
 * @internal
 */
export interface EventEmitter {
  /**
   * Registers an event listener
   */
  on<K extends keyof EngineSignals>(event: K, listener: SignalListener<K>): void;

  /**
   * Unregisters an event listener
   */
  off<K extends keyof EngineSignals>(event: K, listener: SignalListener<K>): void;

  /**
   * Emits an event
   */
  emit<K extends keyof EngineSignals>(event: K, data: EngineSignals[K]): void;
}

/**
 * The emitter of the signals of one engine
 *
 * @internal
 */
export class EventEmitterImpl implements EventEmitter {
  private listeners = new Map<keyof EngineSignals, Set<SignalListener<keyof EngineSignals>>>();

  on<K extends keyof EngineSignals>(event: K, listener: SignalListener<K>): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(listener as SignalListener<keyof EngineSignals>);
  }

  off<K extends keyof EngineSignals>(event: K, listener: SignalListener<K>): void {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(listener as SignalListener<keyof EngineSignals>);
    }
  }

  emit<K extends keyof EngineSignals>(event: K, data: EngineSignals[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;

    // Take a snapshot so that listeners being added or removed during emit has no effect,
    // and isolate each one individually so that an exception from a single listener does not
    // drag in the following listeners or the internal processing of the engine.
    for (const listener of [...set]) {
      try {
        (listener as SignalListener<K>)(data);
      } catch (error) {
        console.error(`Error in event listener for "${String(event)}":`, error);
      }
    }
  }
}
