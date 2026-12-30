// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Providers: extensions that add snapping candidates, handles or companions to feature types
 * they do not define, and those that give the contents of files
 *
 * A custom feature type describes its own handles and candidates in its definition; a
 * provider is for the built-in types and the types of other extensions.
 */

import type { Position } from 'geojson';
import type { Feature, FeaturePatch } from '../model.js';
import type { HitTestContext, ScreenContext, SnapContext } from './context.js';
import type { FeatureCandidate, Handle } from './feature-type.js';
import type { DrawPointerEvent } from './mode.js';
import type { RenderContext } from './render.js';

/** What a hit test found. */
export interface Hit {
  /** What was hit */
  kind: 'feature' | 'dataset' | 'companion' | 'handle';
  /** The ID of what was hit */
  id: string;
  /** The ID of the feature it belongs to */
  featureId?: string;
  /** The ID of the dataset, for a row of a dataset */
  datasetId?: string;
  /** The distance from the point, in pixels */
  distancePx: number;
}

/** One snapping candidate. */
export interface SnapCandidate {
  /** The position to snap to */
  position: Position;
  /** The kind of candidate; a provider may use a kind of its own */
  kind: 'vertex' | 'edge' | 'intersection' | 'guide' | (string & {});
  /** The priority among candidates at the same distance; higher wins */
  priority?: number;
  /** Where the candidate came from, for display */
  source?: string;
}

/** An extension that adds snapping candidates. */
export interface SnapProvider {
  /** The name it is registered under */
  readonly name: string;
  /** The candidates near the point of the context. */
  listCandidates(ctx: SnapContext): SnapCandidate[];
}

/** An extension that shows handles of its own on the selected features and receives their drags. */
export interface HandleProvider {
  /** The name it is registered under */
  readonly name: string;
  /**
   * The handles of a selected feature. The engine draws them with the look of the vertex
   * handles, hit tests them at the same size, and gives their drags to `onDrag`.
   */
  listHandles(feature: Feature, ctx: ScreenContext): Handle[];
  /**
   * The handles that belong to no feature, shown whatever is selected; they are hit and
   * dragged like the others, and their drag arrives with `feature` as `null`.
   */
  listGlobalHandles?(ctx: ScreenContext): Handle[];
  /**
   * The change a drag of one of its handles makes. It is called for every move of the drag,
   * and the feature is drawn with its patch, which is not written, as
   * {@link FeatureTypeDefinition.onHandleDrag} says (a sketch `update`, the patch in
   * `drag.changed`); it is called once more when the drag ends, and that patch is the one
   * written.
   *
   * @param feature - The feature the handle is on; `null` for a handle of `listGlobalHandles`
   * @returns The patch to apply to the feature, or `null` to leave the feature drawn with the
   *   patch it gave before (a drag it never gave a patch for writes nothing)
   */
  onDrag(feature: Feature | null, handle: Handle, event: DrawPointerEvent): FeaturePatch | null;
  /**
   * A drag of one of its handles is about to start, before the first `onDrag`.
   *
   * @param feature - The feature the handle is on; `null` for a handle of `listGlobalHandles`
   * @returns False to refuse the drag: the pointer then does what it would do without the
   *   handle, and no `onDrag` nor `onDragEnd` follows
   */
  onDragStart?(feature: Feature | null, handle: Handle, event: DrawPointerEvent): boolean;
  /**
   * A drag of one of its handles ended, after the last `onDrag` and its patch. It is called
   * once for every drag that started, also when the drag is cut short.
   *
   * @param feature - The feature the handle is on as it is now; `null` for a handle of
   *   `listGlobalHandles`, or when the feature is gone
   */
  onDragEnd?(feature: Feature | null, handle: Handle, event: DrawPointerEvent): void;
}

/**
 * An extension that draws a companion one step below a feature, such as a leader line, and
 * hit tests it at the same step.
 */
export interface CompanionProvider {
  /** The name it is registered under */
  readonly name: string;
  /**
   * Whether a feature has a companion. It answers from the type, the style and the attributes of
   * the feature, given without its ID and its geometry, and at once. The instance keeps the
   * answer of a feature, and asks again when a change of the feature is told
   * (`document.changed`), when the whole document is replaced, and when a provider is registered
   * or taken away. A feature that has a companion is asked of where it is drawn or hit too, and
   * one drawn one at a time (an image, a custom type) whenever it is drawn. A change of the base
   * style of the layer alone does not ask again: register the provider anew when an answer
   * follows from it.
   * Inside a transaction that wrote the feature, a hit test still has the answer from before.
   * What it is given is not to be kept after it answers.
   */
  has(feature: FeatureCandidate): boolean;
  /** Draws the companion of a feature, given as it is drawn (see {@link SketchesCollection}). */
  draw(feature: Feature, ctx: RenderContext): void;
  /**
   * Hit tests the companion of a feature.
   *
   * It is asked at the step of the feature in the stacking order: when the point missed the
   * feature itself, and before the feature behind it. At one point, the handles of the
   * selection come first; then, from the front, each feature and then its companions, so a
   * feature (its marker, its line or its area, with the click tolerance) wins over its own
   * companion and a companion wins over the features behind its feature; the rows of a
   * dataset come only after the features and the companions in front of them.
   *
   * @returns What was hit, or `null`
   */
  hitTest(feature: Feature, ctx: HitTestContext): Hit | null;
  /**
   * A companion was clicked.
   *
   * @param hit - What `hitTest` returned
   * @returns True to consume the click, which then changes nothing else; false, or nothing,
   *   to leave it to the select mode as a click on the feature
   */
  onClick?(feature: Feature, hit: Hit, event: DrawPointerEvent): boolean;
}

/**
 * An extension that gives the contents of files the document names but does not hold, such as
 * the image of an Image feature the application keeps outside the document: the document then
 * keeps the ID of the file only. It is the one extension point of the library for such files:
 * the library itself embeds the files of the images it places (`document.load`), and keeping
 * them elsewhere (uploading them, telling of a failure, fetching those in view) is for an
 * extension to do.
 *
 * An Image whose file the document does not hold is a feature as any other: an extension makes
 * one with `features.create`, giving the ID of its file in `maplibre-gl-draw:imageFileId` and the
 * size of the image in pixels (`maplibre-gl-draw:imageWidth` and `imageHeight`), and the document
 * holds the ID only. Its size on the map is decided by `features.create` as for a load (see
 * there).
 *
 * The instance asks for a file when it is to draw a feature on the screen whose file the document
 * does not hold, once at a time per ID, and asks the providers in the order they were added until
 * one gives an image. Until then the image is drawn as its frame: a gray box of its place, its
 * size, its rotation and its opacity. When a provider gives the file, the instance keeps it
 * beside the document (it is not written to the document, no `document.changed` arrives, and
 * `document.toJSON` does not write it), and draws the features of that file again. A file the
 * document takes in meanwhile is drawn from the document.
 *
 * The files kept so are held within limits of their number and of their bytes, 256 files and
 * 128,000,000 bytes (constants of the library), which count the files being asked for: past
 * them, those not on the screen are let go of first, and then those already drawn at the size
 * they need, which stay drawn. One let go of is asked for again when it is to be drawn at another
 * size. A file not drawn yet may be let go of too, for an image to be drawn smaller, and is asked
 * for again. A file larger than the limit is refused.
 *
 * When none gives a file, the frame stays, and `image.failed` arrives with the code `notFound`
 * for each feature drawn from it, once until the file arrives. The file is asked for again after
 * the next `invalidate` of its features (`invalidate({ type: 'Image' })` for all of them), or
 * when a provider is added.
 */
export interface FileProvider {
  /** The name it is registered under */
  readonly name: string;
  /**
   * The content of a file by its ID: a PNG, JPEG, WebP or GIF image, which its bytes tell and
   * not its `type`. Anything else is refused, and the next provider is asked; so is a promise
   * that is rejected.
   *
   * @param id - The ID of the file, as the document names it
   * @returns The file, or `undefined` when this provider does not have it
   */
  getFile(id: string): Promise<Blob | undefined>;
}
