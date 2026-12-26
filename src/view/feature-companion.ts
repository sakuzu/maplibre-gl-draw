// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The extension point for companion rendering and companion hits (feature companion)
 *
 * A hook for the extension implementation to add "things that are not the feature itself,
 * but that accompany the feature, are drawn at the same z position, and are grabbable in
 * that same z order". core knows nothing at all about what a companion means (it only asks
 * where they are with has, lets them draw with draw, asks for hits with hitTest, and hands
 * a click that hit back to the provider).
 *
 * Rendering and hit testing are given to the same provider so that what is visible and
 * what is grabbable agree (they are resolved at the same position in the z scan).
 *
 * Where they are called:
 *   - Rendering: immediately before the feature itself is drawn (= one step lower in the
 *     z order). Among features drawn one at a time, core flushes the batch in progress before
 *     and after the call to keep z consistency; among the rows of a chunk, the draw of the
 *     chunk stops at the row and goes on after the call
 *   - Hits: in the front-to-back scan of a click, immediately after the test of the feature
 *     itself misses and before moving on to the next (one step further back) feature
 *
 * `has` is given a sample of a feature (its type, its style and its attributes read by key), so
 * that the features are not made to be asked of. It is asked of every feature when a provider
 * comes or goes and when the whole document is replaced, and of a feature alone when it is
 * created or changes (`FeatureCompanionRegistry.holdersIn`); the features it is true of are asked
 * of again where they are drawn and hit tested, to know which provider has the companion. A
 * feature it is false of costs the rendering and the hit testing nothing.
 *
 * Unlike the extension points of auxiliary handles and the selection UI, there is one
 * registry per draw instance (createFeatureCompanionRegistry). When several instances
 * (the hidden renderers of printing and thumbnails) hold different Stores that have the
 * same feature ids, the provider has no way to tell "is this a feature of my own Store?"
 * (a replaced Store may return a new object from getFeature every time, so identity
 * cannot be used), so ownership is expressed by separating the registries.
 */

import type { ProjectionData } from 'maplibre-gl';
import type { MouseNormalizedEvent } from '../dispatcher/types.js';
import type { FrameDrawContext } from '../extension/index.js';
import { type FeatureSample, sampleOf } from '../shared/feature-sample.js';
import type { LngLat, ScreenPoint } from '../shared/math/index.js';
import type { Coordinate, Feature, Layer, StoreChange } from '../store/types.js';

/**
 * A hit on a companion, as returned by {@link FeatureCompanionProvider.hitTest}.
 *
 * core does not interpret the contents. The provider puts its own identifier in and
 * receives it back through `onCompanionClick`.
 */
export interface CompanionHit {
  /** The identifier inside the provider */
  id: string;
}

/**
 * The context passed to {@link FeatureCompanionProvider.hitTest}.
 *
 * A minimal structure holding the point being tested (screen px) plus the coordinate
 * transform, the zoom and the click tolerance. The coordinate transform follows the same
 * style as the context of auxiliary handles (AuxiliaryHandleContext)
 * (geographic coordinates [lng, lat] <-> screen px).
 */
export interface CompanionHitContext {
  /** The point being tested (screen px) */
  point: ScreenPoint;
  /** Geographic coordinates -> screen px */
  project(lngLat: Coordinate): ScreenPoint;
  /** Screen px -> geographic coordinates */
  unproject(point: ScreenPoint): LngLat;
  /** The current zoom level */
  zoom: number;
  /** The click tolerance (screen px; the same value as core's hit testing setting) */
  tolerancePx: number;
}

/**
 * Draws something that accompanies a feature (a label, a callout) right below it in the
 * draw order, and makes it clickable in the same order.
 *
 * A `CompanionProvider` of `draw.extensions.companionProviders` is installed as one. What is
 * drawn and what
 * is hit are resolved at the same position of the z order, so what is visible is what can be
 * grabbed. A click on a companion does not change the selection; it is handed to
 * `onCompanionClick`.
 */
export interface FeatureCompanionProvider {
  /** An identifier unique within the registry (re-registering with the same id overwrites) */
  id: string;
  /**
   * Whether this feature has companions.
   *
   * It answers from the sample alone, at once: it is asked of every feature of the document when
   * a provider comes or goes.
   */
  has(sample: FeatureSample): boolean;
  /**
   * Called immediately before the feature itself (= one z step lower).
   *
   * core has drawn what is further back before the call (the batch in progress flushed, or the
   * chunk of rows drawn up to the feature), so what is drawn always comes below this feature
   * and above the feature one step further back.
   */
  draw(
    feature: Feature,
    projectionData: ProjectionData,
    zoom: number,
    context: FrameDrawContext,
  ): void;
  /**
   * Called in the z scan of click resolution, after the feature itself misses and before
   * the next feature. The feature itself is hit on what it draws (the marker of a point
   * included) with the click tolerance, so it always wins over its own companion.
   *
   * If it returns a hit, core consumes that click (it does not change the selection state,
   * nor does it clear the selection as an empty click would) and calls
   * `onCompanionClick`.
   */
  hitTest(feature: Feature, point: ScreenPoint, context: CompanionHitContext): CompanionHit | null;
  /**
   * The notification of a click on the companion.
   *
   * @param featureId The ID of the feature that owns the companion
   * @param hit The hit returned by hitTest
   * @param event The click, when the engine has one to give
   * @returns False to leave the click to the select mode, as a click on the feature that owns
   *   the companion; anything else consumes it
   */
  onCompanionClick(
    featureId: string,
    hit: CompanionHit,
    event?: MouseNormalizedEvent,
  ): boolean | undefined;
}

/**
 * A companion hit resolved in the z scan, with the provider and the feature it belongs to.
 */
export interface FeatureCompanionHitResult {
  /** The id of the provider that returned the hit */
  providerId: string;
  /** The id of the feature that owns the companion */
  featureId: string;
  /** The hit as the provider returned it */
  hit: CompanionHit;
}

/**
 * The registered {@link FeatureCompanionProvider}s of one draw instance.
 *
 * One is held per draw instance. It has the same scope as the renderers of custom type
 * features (customLayer.registerFeatureRenderer), so the providers of other instances
 * (the hidden renderers of printing, thumbnails and previews) do not get mixed in.
 *
 * It must not be made a module-level singleton. A provider closes over its own Store, and
 * feature IDs agree across several instances when the document is the same, so sharing it
 * would draw things twice with the geometry of another instance's Store. The provider
 * cannot tell "is this my own feature?" (depending on the Store implementation, getFeature
 * builds a different object every time, so object identity cannot be used). Ownership is
 * expressed by separating the registries.
 */
export interface FeatureCompanionRegistry {
  /**
   * Registers a provider
   *
   * @returns The function that cancels the registration (calling it after a re-registration
   *   with the same id does not remove the provider that came in later)
   */
  register(provider: FeatureCompanionProvider): () => void;
  /** Gets a registered provider by id */
  get(id: string): FeatureCompanionProvider | undefined;
  /** Enumerates the registered providers (in registration order) */
  list(): FeatureCompanionProvider[];
  /**
   * Whether even one provider is registered
   *
   * An O(1) early exit looked at once at the entrance of a scan. If false, the path is the
   * conventional one.
   */
  any(): boolean;
  /**
   * The generation number (for deciding cache invalidation)
   *
   * It increases on every registration and cancellation. The drawing of the layers from their
   * rows by kind (view/layer/table-retained) caches the classification that "cuts features having
   * companions out into the immediate rendering run", and that classification can change
   * as registrations come and go. Watch the generation number change and discard the cache.
   */
  generation(): number;
  /** Cancels all registrations */
  clear(): void;
  /** Whether there is a provider that has companions for the feature of a sample */
  has(sample: FeatureSample): boolean;
  /**
   * The features of a document that have companions (those `has` is true of), by their IDs:
   * the providers are asked of every feature when the features are first asked for, when a
   * provider comes or goes and when the whole document is replaced, and of a feature alone when
   * it is created or changes. Empty while no provider is registered (the document is then not
   * followed)
   *
   * Only one document is followed at a time: the one of the instance.
   */
  holdersIn(document: CompanionDocument): ReadonlyMap<string, Feature>;
}

/**
 * The reads of a document the features that have companions are followed in
 * (`FeatureCompanionRegistry.holdersIn`)
 */
export interface CompanionDocument {
  /** The features whose sample `matches` answers true of, the only ones made */
  featuresMatchingSample(matches: (sample: FeatureSample) => boolean): Iterable<Feature>;
  /**
   * Calls the listener with each change of the document: the features created, changed and
   * deleted, and whether the whole document was replaced
   *
   * @returns The function that stops
   */
  subscribe(listener: (change: StoreChange) => void): () => void;
}

/** The features that have companions in no document */
const NO_HOLDERS: ReadonlyMap<string, Feature> = new Map();

/**
 * Creates an empty {@link FeatureCompanionRegistry}, for testing a provider in isolation.
 * Each draw instance holds its own; do not share one between instances.
 *
 * @returns A new registry with no provider
 */
export function createFeatureCompanionRegistry(): FeatureCompanionRegistry {
  const providers = new Map<string, FeatureCompanionProvider>();
  let generation = 0;

  const has = (sample: FeatureSample): boolean => {
    if (providers.size === 0) return false;
    for (const provider of providers.values()) {
      if (provider.has(sample)) return true;
    }
    return false;
  };

  /**
   * The document followed, and its features that have companions as the providers of the
   * generation `askedAt` answered (-1: to be asked of every feature again)
   */
  let followed: {
    document: CompanionDocument;
    holders: Map<string, Feature>;
    askedAt: number;
    stop: () => void;
  } | null = null;

  const stopFollowing = (): void => {
    followed?.stop();
    followed = null;
  };

  /** Asks the providers again of the features a change of the document created or changed */
  const follow = (change: StoreChange): void => {
    const now = followed;
    if (!now || now.askedAt !== generation) return;
    if (change.reset) {
      now.askedAt = -1;
      return;
    }
    const features = change.features;
    if (!features) return;
    for (const feature of features.deleted ?? []) now.holders.delete(feature.id);
    for (const feature of features.created ?? []) {
      if (has(sampleOf(feature))) now.holders.set(feature.id, feature);
      else now.holders.delete(feature.id);
    }
    for (const { id, feature } of features.updated ?? []) {
      if (has(sampleOf(feature))) now.holders.set(id, feature);
      else now.holders.delete(id);
    }
  };

  return {
    register(provider: FeatureCompanionProvider): () => void {
      providers.set(provider.id, provider);
      generation++;

      return () => {
        if (providers.get(provider.id) === provider) {
          providers.delete(provider.id);
          generation++;
        }
      };
    },

    get: (id: string) => providers.get(id),
    list: () => [...providers.values()],
    any: () => providers.size > 0,
    generation: () => generation,

    clear(): void {
      stopFollowing();
      if (providers.size === 0) return;
      providers.clear();
      generation++;
    },

    has,

    holdersIn(document: CompanionDocument): ReadonlyMap<string, Feature> {
      if (providers.size === 0) {
        stopFollowing();
        return NO_HOLDERS;
      }
      if (followed?.document !== document) {
        stopFollowing();
        const holders = new Map<string, Feature>();
        followed = { document, holders, askedAt: -1, stop: () => {} };
        followed.stop = document.subscribe(follow);
      }
      const now = followed;
      if (now.askedAt !== generation) {
        now.holders.clear();
        for (const feature of document.featuresMatchingSample(has)) {
          now.holders.set(feature.id, feature);
        }
        now.askedAt = generation;
      }
      return now.holders;
    },
  };
}

/**
 * The batch frame of the render loop (a minimal structure of the same shape as BatchManager)
 *
 * @internal
 */
export interface CompanionBatchFrame {
  beginFrame(projectionData: ProjectionData, zoom: number, layer?: Layer): void;
  endFrame(): void;
}

/**
 * Draws the things accompanying a feature after closing the batch frame (registration order)
 *
 * A batch is not painted until endFrame, so without a flush here the companions would be
 * drawn before the features further back within the same layer (the same reason as the
 * immediate rendering of custom type features). Once drawing is done, the frame is opened
 * again for the features that follow.
 *
 * For features without companions, neither endFrame nor beginFrame is called. As long as
 * has is false, the conventional batching efficiency is not harmed at all.
 *
 * @param restoreBlendState Restores the blend state that an external renderer may have
 *   rewritten (if omitted, nothing is restored)
 * @returns Whether even one thing was drawn
 *
 * @internal
 */
export function drawFeatureCompanionsInFrame(
  registry: FeatureCompanionRegistry,
  feature: Feature,
  batch: CompanionBatchFrame,
  projectionData: ProjectionData,
  zoom: number,
  layer: Layer | undefined,
  context: FrameDrawContext,
  restoreBlendState?: () => void,
): boolean {
  if (!registry.any()) return false;

  let drawn = false;
  const sample = sampleOf(feature);
  for (const provider of registry.list()) {
    if (!provider.has(sample)) continue;
    if (!drawn) {
      batch.endFrame();
      drawn = true;
    }
    provider.draw(feature, projectionData, zoom, context);
  }

  if (drawn) {
    restoreBlendState?.();
    batch.beginFrame(projectionData, zoom, layer);
  }
  return drawn;
}

/**
 * Asks for hits on the things accompanying a feature (registration order; returns the
 * first one that hits)
 *
 * @internal
 */
export function hitTestFeatureCompanions(
  registry: FeatureCompanionRegistry,
  feature: Feature,
  context: CompanionHitContext,
): FeatureCompanionHitResult | null {
  if (!registry.any()) return null;

  const sample = sampleOf(feature);
  for (const provider of registry.list()) {
    if (!provider.has(sample)) continue;
    const hit = provider.hitTest(feature, context.point, context);
    if (hit) return { providerId: provider.id, featureId: feature.id, hit };
  }
  return null;
}

/**
 * Hands a click on a companion to its provider
 *
 * If the provider has already been unregistered, nothing happens (the click stays
 * consumed and the selection state does not change).
 *
 * @returns Whether the click was consumed; false when the provider leaves it to the select
 *   mode
 * @internal
 */
export function notifyFeatureCompanionClick(
  registry: FeatureCompanionRegistry,
  result: FeatureCompanionHitResult,
  event?: MouseNormalizedEvent,
): boolean {
  const provider = registry.get(result.providerId);
  if (!provider) return true;
  const consumed =
    event === undefined
      ? provider.onCompanionClick(result.featureId, result.hit)
      : provider.onCompanionClick(result.featureId, result.hit, event);
  return consumed !== false;
}
