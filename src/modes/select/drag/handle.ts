// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Drags of a handle that gives a patch: the radius handle of a circle, and the handles a feature
 * type or a handle provider puts on a feature
 *
 * Neither writes while it goes on. At every move of the pointer the patch is asked for the
 * feature as it is drawn (the feature the document holds, with the patch drawn put over it), and
 * the feature is drawn with it by a sketch (`update`), put over the feature the document holds at
 * every draw, so that a key the patch does not give is drawn as it is now. A move the handle gives
 * no patch for (null) leaves the feature drawn with the patch it gave before. When it is let go
 * of, the patch is asked once more, for the feature as it is drawn then, and the patch drawn (the
 * one given there, or the one given before when it gives none) is written once, as
 * `features.update` writes it, as the operation of the drag. A drag the handle never gave a patch
 * for writes nothing. The bulk edit being written reaches the feature when the drag starts (the
 * handler of the drag applies it).
 */

import type { FeaturePatch } from '../../../api/model.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import { haversineDistanceMeters, initialBearingDegrees } from '../../../geometry/distance.js';
import { drawProperties } from '../../../shared/properties.js';
import type { DragState } from '../../../shared/types/model.js';
import { coordinatesOf } from '../../../shared/utils/coordinates.js';
import type { Coordinate, Feature } from '../../../store/types.js';
import type { AuxiliaryHandleProvider, HandleGrip } from '../../../view/ui/auxiliary-handles.js';
import type { EngineModeContext } from '../../handler.js';
import type { DragFollow, DragLeave, DragShown, SketchDrag } from './operation.js';

/** The patch a handle gives at a frame of its drag, for its feature as it is drawn */
type PatchOf = (feature: Feature, event: DragNormalizedEvent) => FeaturePatch | null;

/** What a drag of a handle reads and writes with: the document, the shapes drawn, the patches */
type HandleDragDeps = Pick<EngineModeContext, 'store' | 'drawn' | 'patches'>;

/** The drag states of the drags of a handle */
const STATES: Readonly<Record<'radius' | 'auxiliary', DragState>> = Object.freeze({
  radius: Object.freeze({ operation: 'radius' }),
  auxiliary: Object.freeze({ operation: 'auxiliary' }),
});

/** @internal */
export class HandleDrag implements SketchDrag {
  readonly features: readonly string[];
  /** What it shows: the feature with the patch drawn (nothing before the first patch) */
  #shown: DragShown;
  /** The last event of the pointer it was given */
  #last: DragNormalizedEvent;

  /**
   * @param type - The radius of a circle, or a handle of an extension
   * @param featureId - The feature the handle is on
   * @param patchOf - The patch the handle gives
   * @param deps - What it reads and writes with
   * @param start - The event the drag started with
   * @param end - Called once when the drag ends (after its write when it is let go of), with the
   *   feature as the document holds it then (null when it is gone)
   */
  constructor(
    type: 'radius' | 'auxiliary',
    private readonly featureId: string,
    private readonly patchOf: PatchOf,
    private readonly deps: HandleDragDeps,
    start: DragNormalizedEvent,
    private readonly end?: (feature: Feature | null, event: DragNormalizedEvent) => void,
  ) {
    this.features = [featureId];
    this.#last = start;
    this.#shown = {
      edit: null,
      operation: null,
      vertices: null,
      patch: null,
      state: STATES[type],
      followed: null,
    };
  }

  moveTo(event: DragNormalizedEvent): boolean {
    this.#last = event;
    return this.#show(this.#patchAt(event));
  }

  /**
   * The patch is asked once more where the pointer was let go of: shown when it differs from the
   * one shown, kept as it is otherwise
   */
  release(event?: DragNormalizedEvent): boolean {
    if (event) this.#last = event;
    const patch = this.#patchAt(this.#last);
    if (!patch || isSameValue(patch, this.#shown.patch)) return false;
    return this.#show(patch);
  }

  shown(): DragShown {
    return this.#shown;
  }

  /** Its feature taken out leaves nothing: it ends (vertices are not what it moves) */
  leave(target: DragLeave): DragFollow {
    return 'ids' in target && target.ids.has(this.featureId) ? 'empty' : 'same';
  }

  /**
   * Writes the patch drawn, once, as `features.update` writes it, as the operation of the number
   * given (nothing when the handle never gave one)
   */
  write(options: { readonly operationId: number }): null {
    const { patch } = this.#shown;
    if (patch) this.deps.patches.write([this.featureId], () => patch, options);
    return null;
  }

  finish(event?: DragNormalizedEvent): void {
    this.end?.(this.deps.store.getFeature(this.featureId) ?? null, event ?? this.#last);
  }

  /** Draws the feature with a patch; a patch of null leaves it as it is drawn */
  #show(patch: FeaturePatch | null): boolean {
    if (!patch) return false;
    this.#shown = {
      ...this.#shown,
      edit: { kind: 'update', featureId: this.featureId, patch },
      patch,
    };
    return true;
  }

  /** The patch the handle gives at an event, for the feature as it is drawn, checked */
  #patchAt(event: DragNormalizedEvent): FeaturePatch | null {
    const feature = this.deps.store.getFeature(this.featureId);
    if (!feature) return null;
    const patch = this.patchOf(this.deps.drawn.over(feature), event);
    if (patch) this.deps.patches.check(feature, patch);
    return patch;
  }
}

/** Whether two values of a patch are the same, key by key (the values of a patch are JSON) */
function isSameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((value, i) => isSameValue(value, other[i]));
  }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every(
    (key) =>
      Object.hasOwn(b, key) &&
      isSameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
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
 * Starts a drag of a handle a provider put on a feature, which took it: the provider gives the
 * patch, and is told once when the drag ends, each time with what it gave back when it took it
 *
 * @internal
 */
export function startProvidedHandleDrag(
  provider: AuxiliaryHandleProvider,
  grip: HandleGrip,
  featureId: string,
  event: DragNormalizedEvent,
  deps: HandleDragDeps,
): HandleDrag {
  return new HandleDrag(
    'auxiliary',
    featureId,
    (feature, at) => provider.onHandleDrag(grip, feature, at),
    deps,
    event,
    (feature, at) => provider.onHandleDragEnd(grip, feature, at),
  );
}
