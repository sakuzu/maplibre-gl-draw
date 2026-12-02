// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Drags of a handle that gives a patch: the radius handle of a circle, and the handles a feature
 * type or a handle provider puts on a feature
 *
 * Neither writes while it goes on. At every move of the pointer the patch is asked for the
 * feature as it is drawn (the feature the document holds, with the patch shown last put over it;
 * the edit being written in parts applied to it first, as the drags that wrote in the middle did),
 * and the feature is drawn with it by a sketch (`update`), put over the feature the document
 * holds at every draw, so that a key the patch does not give is drawn as it is now. When it is
 * let go of, the patch is asked once more, for the feature as it is drawn then, and written once,
 * as `features.update` writes it, on the feature the document holds then, as the operation of the
 * drag; a patch of null writes nothing. A feature deleted meanwhile gives the drag up; a feature
 * locked meanwhile is drawn as the document holds it, and its write is refused as
 * `features.update` refuses it.
 */

import type { FeaturePatch, IdSet } from '../../../api/model.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import { haversineDistanceMeters, initialBearingDegrees } from '../../../geometry/distance.js';
import { drawProperties } from '../../../shared/properties.js';
import { coordinatesOf } from '../../../shared/utils/coordinates.js';
import { idSetOf } from '../../../shared/utils/id-set-view.js';
import { isFeatureLocked } from '../../../store/lock.js';
import type { Coordinate, Feature, StoreChange } from '../../../store/types.js';
import type { SketchEdit } from '../../../view/sketch/sketches.js';
import type { AuxiliaryHandleProvider } from '../../../view/ui/auxiliary-handles.js';
import type { EngineModeContext } from '../../handler.js';
import type { DragFollow, DragWriteDeps, SketchDrag } from './operation.js';

/** The patch a handle gives at a frame of its drag, for its feature as it is drawn */
type PatchOf = (feature: Feature, event: DragNormalizedEvent) => FeaturePatch | null;

/** What a drag of a handle reads: the document, the features as they are drawn, the check of a patch */
type HandleDragDeps = Pick<EngineModeContext, 'store' | 'drawn' | 'patches'>;

/** @internal */
export class HandleDrag implements SketchDrag {
  /** The patch shown last (null for none) */
  #patch: FeaturePatch | null = null;
  /** The last event of the pointer it was given */
  #last: DragNormalizedEvent;

  /**
   * @param type - The radius of a circle, or a handle of an extension
   * @param featureId - The feature the handle is on
   * @param patchOf - The patch the handle gives
   * @param deps - What it reads
   * @param start - The event the drag started with
   * @param end - Called once when the drag ends (after its write when it is let go of)
   */
  constructor(
    readonly type: 'radius' | 'auxiliary',
    private readonly featureId: string,
    private readonly patchOf: PatchOf,
    private readonly deps: HandleDragDeps,
    start: DragNormalizedEvent,
    private readonly end?: (event: DragNormalizedEvent) => void,
  ) {
    this.#last = start;
  }

  showAt(event: DragNormalizedEvent): SketchEdit {
    this.#last = event;
    this.#patch = this.#patchAt(event);
    return this.#edit();
  }

  /** Its feature, with no patch before the first move: what is let go of is always written */
  shown(): SketchEdit {
    return this.#edit();
  }

  patchShown(): FeaturePatch | null {
    return this.#patch;
  }

  featureIds(): IdSet {
    const feature = this.deps.store.getFeature(this.featureId);
    const changes = feature !== undefined && !isFeatureLocked(feature, this.deps.store);
    return idSetOf(changes ? [this.featureId] : []);
  }

  /** A change that deletes its feature leaves nothing of it */
  follow(change: StoreChange): DragFollow {
    const deleted = change.features?.deleted?.some((feature) => feature.id === this.featureId);
    return deleted || !this.deps.store.getFeature(this.featureId) ? 'empty' : 'same';
  }

  /**
   * Writes the patch the handle gives where the pointer was let go of, once, as `features.update`
   * writes it, as the operation of the number given (nothing for a patch of null)
   */
  write(
    deps: DragWriteDeps,
    options: { readonly operationId: number },
    event?: DragNormalizedEvent,
  ): Promise<unknown> {
    const at = event ?? this.#last;
    deps.patches.write([this.featureId], (feature) => this.#patchFor(feature, at), options);
    return Promise.resolve();
  }

  finish(event?: DragNormalizedEvent): void {
    this.end?.(event ?? this.#last);
  }

  /** What its sketch shows: the feature with the patch shown last (none for a patch of null) */
  #edit(): SketchEdit {
    return { kind: 'update', featureId: this.featureId, patch: this.#patch ?? {} };
  }

  /**
   * The patch the handle gives at an event, for the feature as it is drawn, checked: the edit
   * being written in parts is applied to the feature first, so that the patch is made from (and
   * written over) the values the edit gives it
   */
  #patchAt(event: DragNormalizedEvent): FeaturePatch | null {
    this.deps.store.applyEditFirst?.(this.featureId);
    const feature = this.deps.store.getFeature(this.featureId);
    if (!feature) return null;
    const patch = this.#patchFor(feature, event);
    if (patch) this.deps.patches.check(feature, patch);
    return patch;
  }

  /** The patch the handle gives at an event, for a feature of the document as it is drawn */
  #patchFor(feature: Feature, event: DragNormalizedEvent): FeaturePatch | null {
    return this.patchOf(this.deps.drawn.over(feature), event);
  }
}

/**
 * The patch of the radius handle of a circle at a position of the pointer: the distance from its
 * center as the radius, and the great-circle bearing from its center as the direction of the
 * handle (the handle is placed with `destinationPoint`, the inverse of this bearing, so it stays
 * under the pointer)
 */
function radiusPatchOf(feature: Feature, event: DragNormalizedEvent): FeaturePatch | null {
  if (feature.type !== 'Circle') return null;
  const center = coordinatesOf(feature) as Coordinate;
  const pointer: Coordinate = [event.lngLat.lng, event.lngLat.lat];
  return {
    properties: drawProperties({
      radiusMeters: haversineDistanceMeters(center, pointer),
      radiusHandleAngle: initialBearingDegrees(center, pointer),
    }) as FeaturePatch['properties'],
  };
}

/**
 * Starts a drag of the radius handle of a circle. Returns null when the feature is not a Circle
 *
 * @internal
 */
export function startRadiusDrag(
  featureId: string,
  event: DragNormalizedEvent,
  deps: HandleDragDeps,
): HandleDrag | null {
  if (deps.store.getFeature(featureId)?.type !== 'Circle') return null;
  return new HandleDrag('radius', featureId, radiusPatchOf, deps, event);
}

/**
 * Starts a drag of a handle a provider put on a feature, which accepted it: the provider gives
 * the patch, and is told once when the drag ends
 *
 * @internal
 */
export function startProvidedHandleDrag(
  provider: AuxiliaryHandleProvider,
  featureId: string,
  event: DragNormalizedEvent,
  deps: HandleDragDeps,
): HandleDrag {
  return new HandleDrag(
    'auxiliary',
    featureId,
    (feature, at) => provider.onHandleDrag(feature, at),
    deps,
    event,
    (at) => provider.onHandleDragEnd(at),
  );
}
