// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The public types of the sketches and of the shapes as they are drawn
 */

import type { Position } from 'geojson';
import type { TransformOperation } from '../shared/types/model.js';
import type { DRAW_PROPERTY_PREFIX, Feature, FeaturePatch, FeatureStyle, IdSet } from './model.js';
import type { VertexRef } from './state.js';

/**
 * A vertex put at another position, or a vertex added: the feature, the vertex and the position.
 */
export interface VertexPlacement {
  /** The ID of the feature */
  readonly featureId: string;
  /**
   * The vertex put at the position, by its part, ring and index (not a position); for an entry
   * `added`, the vertex the new vertex goes just
   * before (the vertex after the segment it is added in)
   */
  readonly vertex: VertexRef;
  /**
   * The position of the vertex in the coordinates of the document, as `[longitude, latitude]` in
   * degrees: where it is drawn, unless a sketch `transform` that names the feature moves it from
   * there. The other values of the positions of the feature (the height, the measure) are not
   * given: a vertex put keeps its own, and a vertex added takes the mean of those of the two
   * vertices of the segment it is added in, or those of the one vertex next to it when it is added
   * at an end of a line
   */
  readonly position: Position;
  /**
   * True for a vertex added (a drag of a midpoint handle): a new vertex is put at the position,
   * just before `vertex`, and the vertex named stays where it is. False when it is left out
   */
  readonly added?: boolean;
}

/**
 * The sketches: features of the document drawn moved, turned or scaled, or with some of their
 * vertices moved (the features themselves, not a copy nor a shape drawn beside them),
 * without the document changing. A sketch names features and says how to draw them; the features
 * themselves are drawn so, in their place in the stacking order (no copy of them is drawn beside
 * them), until the sketch is removed. Nothing is written, so a sketch is shown whatever the state
 * of this client, also while the document is read-only.
 *
 * What uses the shapes the sketches give, and what uses the document, is written here only:
 *
 * - What is drawn uses the features as the sketches draw them: the built-in drawing, the renderers
 *   of the feature types (`FeatureRenderer.draw`), the companions (`CompanionProvider.draw`), the
 *   handles of the selection (`FeatureTypeDefinition.handles`), and the frame of the selection of a
 *   feature no `transform` sketch moves.
 * - The frame of the selection of a feature a `transform` sketch moves is made from the box its
 *   type gives (`FeatureTypeDefinition.bounds` or `outline`, which the engine calls with the
 *   feature as the document holds it), its corners moved by the same move: a quad that leans as the
 *   feature turns. Under a move that does not turn (moves and scalings alone), the frame of an area
 *   or a line is the level box around those of its positions that can be extreme after the move,
 *   moved by the same move, as the box written is: for a shape whose box is shorter than 8 degrees
 *   of longitude in the Web Mercator plane, the vertices of the convex hull of its positions toward
 *   which the move leans the axes; for a larger one, as large as a country or a continent, a
 *   simplified outline of its positions (to 2e-4 of its size; a country with hundreds of islands
 *   keeps them), moved whole. It is within a pixel of the box written at the zoom where the shape
 *   fills 1,000 pixels: inside it by some tenths of a pixel at most, but for a shape whose
 *   positions lie just inside a long straight side of its hull, which a move far north or south
 *   bends outward (3.5 pixels for a square of 4 degrees whose middle positions lie 1e-9 degree
 *   inside its top, moved 15 degrees north, at zoom 7), and for a shape as large as a continent
 *   shrunk strongly, which can fall inside by up to hundreds of pixels: by a factor of 0.3 or
 *   less about a corner (4 to 11 pixels for one of Russia's size by 0.3 to 0.15), or narrowed to
 *   0.25 or less by a side handle (17 to 200 pixels for one of Russia's size by 0.25 to 0.1, 5
 *   pixels for one of Antarctica's by 0.1). A move that carries a large shape over a pole, or a
 *   pole into it, moves all of its positions: a move takes one or two positions to the poles, so
 *   that is only the large shapes near them, but for a shape as large as Russia or Canada a drag
 *   north of 5 to 8 degrees or more does so, and for one spread over the world any drag north or
 *   south of 1 to 2 degrees or more. Those positions are not counted below, and cost 0.146
 *   microseconds each a move (14.6 ms for one shape of 100,000 positions). The outlines a sketch
 *   moves are at most 16,384 positions in all, counted from those it moves: past that (many large
 *   shapes selected), they are simplified further together to the least tolerance that fits, and
 *   each frame and the box of them all are within a pixel of the boxes written at the zoom where
 *   the box of them all fills 1,000 pixels. A feature the sketch also patches (`update`) or
 *   places (`places`) is built again at each reading: its outline is moved to its own tolerance,
 *   outside those positions, and its frame can differ slightly from the box of them all. A
 *   feature of one position whose box comes from its fields is framed from the feature moved as
 *   the write moves it, as it is drawn: an image, a circle under a move that does not turn, and a
 *   feature of a type of a `Point` geometry (`bounds` and `outline` are given it so). The box of all the
 *   features selected, which the handles of the selection sit on, is the level box around their
 *   frames, or, when the move turns them all together, the box the document holds them in with its
 *   corners moved (after a scaling, the level box around their frames as the scaling moves them,
 *   its corners moved by the rest of the move, and level when the scaling is the last); while it
 *   leans, only its rotate handle is shown. Once the move is written, the frames are those of the
 *   features written.
 *   `ScreenContext.bounds` and `outline` answer for the feature they are given.
 * - What hits uses them too: the hit test (`ExtensionContext.hitTest`,
 *   `FeatureTypeDefinition.hitTest`, `CompanionProvider.hitTest`), the box selection
 *   (`FeatureTypeDefinition.boxSelect`) and snapping (`ExtensionContext.snap`,
 *   `FeatureTypeDefinition.snapCandidates`), so that a click on a feature drawn moved hits it
 *   where it is drawn.
 * - What writes, and `draw.features`, use the document. `draw.rendered` reads the features as
 *   they are drawn.
 * - The limits of the frames: with more than 1,024 features selected, a feature moved by a sketch
 *   the engine draws by writing its features at every move (a sketch of an extension that names 64
 *   features or fewer with 512 positions or fewer, or one added while the five places the engine
 *   keeps for the sketches of extensions are taken, by such sketches or by a third drag of the
 *   select mode while the two before it are written) is framed, while it turns or is scaled, by the
 *   level box around that quad. With more than 1,024 features selected, the frame of each area or
 *   line under a move that does not turn is the level box around the corners of its box moved: for
 *   a shape whose positions do not reach those corners (a diamond, a triangle, most real shapes) it
 *   is wider than the box written, by about a pixel for shapes of 0.1 degrees scaled at a zoom
 *   where a selection of them fills the screen, and by more seen closer (some 14 pixels at zoom 9
 *   for one scaled about a center 15 degrees away). An image is framed so by its box with the
 *   corners moved, not by the box of the image moved: moved far north or south, its frame is a
 *   little larger or smaller than the box written (by about 16 pixels on each side for a move of
 *   10 degrees at zoom 6), and the box of all of them may miss it by as much. With more than 1,024
 *   features selected spread over a continent or the world, while a drag takes a position near the
 *   selection to a pole (a drag of such a selection 20 to 30 degrees north or south), the box of
 *   them all falls inside the box written by tens to hundreds of pixels at the zoom where it fills
 *   1,000 pixels, until the drag is released: only the features at the outside of the selection are
 *   moved at each move, and a feature deep inside it, which becomes the extreme one near the pole,
 *   is not seen (80 to 154 pixels for nine squares of 2 degrees over the world dragged 21 to 30
 *   degrees south, 68 to 622 pixels for points spread over the world). The frame of each feature,
 *   and a selection of 1,024 features or fewer, are not affected.
 *
 * The select mode shows its own drags so, under an ID that starts with {@link DRAW_PROPERTY_PREFIX}
 * (`maplibre-gl-draw:`): a drag of the selection adds a sketch that moves the features dragged, and
 * a drag of vertices one that places those vertices (`placeVertices`, with an entry for each vertex
 * dragged, those of the other features that follow a shared vertex included, or an entry `added`
 * for the vertex a drag of a midpoint handle adds), and a drag of a handle that gives a patch one
 * that draws the feature with it (`update`). It changes the sketch before every `drag.changed`, and
 * follows the vertices as their features change (see {@link VertexRef}). When the pointer is let go
 * of, it marks the sketch `isBeingWritten`, counting only the changes of the operation of the drag;
 * it removes the sketch once the last change of that operation has arrived, or as soon as the write
 * is refused or writes nothing, and tells `drag.written` then.
 *
 * An extension adds sketches of its own, for instance to show features as another program moves
 * them. They are not removed by themselves: the extension removes them, in its `onRemove` at the
 * latest. An ID that starts with `maplibre-gl-draw:` belongs to the select mode, and an extension
 * cannot give one.
 *
 * Several sketches can be shown at once. When several name the same feature, one of each kind is
 * applied to it: of the sketches of a kind, the one added last (adding a sketch again with its own
 * ID keeps its place in that order), except that vertex placements (`placeVertices`) of different
 * vertices of one feature are all applied, whatever sketches they come from (for one vertex, the
 * one added last), and that a move (`transform`) is stacked on a move being written (below). The
 * kinds are applied in this order, whatever the order they were added in: the
 * patch of `update` over the feature as the document holds it, then the vertex placements, then the
 * move of `transform` over all of it. All of them are in the coordinates of the document, so a
 * feature one program moves while another moves one of its vertices is drawn moved, with that
 * vertex moved along from where the other puts it. Vertex placements are not applied to a feature
 * an `update` gives a geometry to.
 *
 * Once a sketch is marked `isBeingWritten` (the moves it shows are being written), a feature whose
 * geometry is written after that is drawn without that sketch, so that it neither moves twice nor
 * goes back to where it was while the parts of the write arrive: the sketches of the other kinds
 * that name it are still applied, and a sketch of the same kind added before it is not applied in
 * its place. The sketches of the select mode count only the changes of the operation of their drag.
 * A sketch so marked that is left shown does no harm to the features already written.
 *
 * A move (`transform`) added while an earlier move marked `isBeingWritten` has not written a
 * feature yet is stacked on it instead of replacing it: it moves that feature from where the
 * earlier one draws it, its operation over the earlier operation. When the write of the earlier
 * one arrives, the document holds the feature where the earlier operation put it, and the later
 * move moves it from there, so the feature does not jump. This holds for the sketches of the
 * select mode and of extensions alike, whichever added the earlier one: a drag started on features
 * still being written, or a sketch an extension adds over a part written apart from a drag
 * (`DragResource.remove` with `write`), moves them from where they are drawn. Whether a move
 * is stacked is decided when it is first added: added again with its ID, it keeps that, so a
 * move added before the earlier one was marked is removed and added again to be stacked on it.
 *
 * A sketch costs nothing per feature: its features are named by a set of IDs or by layers, and
 * the move by its values, so a sketch of 100,000 features makes no array nor object per feature.
 */
export interface SketchesCollection {
  /**
   * Gets a sketch by ID.
   *
   * @returns The sketch, or `undefined` when there is none with this ID
   */
  get(id: string): Sketch | undefined;
  /** Lists the sketches shown, in the order they were added, those of the select mode included. */
  list(): Sketch[];
  /**
   * Adds a sketch and returns it. A sketch with the ID of one shown takes its place: it is how
   * a sketch follows a move as it goes on (once per frame, say).
   *
   * A key of the look (`style`) that the library does not know is kept and handed to the
   * renderers, as the keys of an extension are.
   *
   * @returns The sketch
   * @throws `DrawError` with the code `invalidInput` when the input has the wrong shape (a
   *   position that is not finite, a factor that is not above 0, a value of the look of the
   *   wrong kind, such as a number that is not finite), or its ID starts with
   *   `maplibre-gl-draw:`
   */
  add(input: SketchInput): Sketch;
  /**
   * Removes a sketch: its features are drawn without it (see
   * {@link SketchesCollection}).
   *
   * @returns False when there is no sketch with this ID
   */
  remove(id: string): boolean;
}

/**
 * How a sketch draws its features:
 *
 * - `transform` moves, turns or scales the features of `target` as `operation` says, as
 *   `features.translate`, `rotate` and `scale` would write them, drawn with the built-in
 *   computation
 * - `placeVertices` puts vertices of features at other positions, or adds vertices to them:
 *   each entry names a feature, one of its vertices and a position. The vertex named is put at
 *   the position, or, for an entry `added`, a new vertex is put at the position just before the
 *   vertex named (positions in the coordinates of the document)
 * - `update` draws one feature with a patch put over it, as `features.update` would write it
 *   (its geometry, its attributes, its look): what a drag of a handle that gives a patch (the
 *   radius handle of a circle, a handle of a feature type or of a handle provider) looks like
 *   while it goes on. The patch is put over the feature as the document holds it at every
 *   draw, so a key the patch does not give is drawn as it is now
 *
 * A feature of the target that is deleted, hidden or not there is left out. The features of
 * `{ layerIds }` are those of the layers when a sketch of this ID was first added: a feature
 * created in them afterwards is not drawn moved, as it is not part of a bulk edit started then.
 *
 * The vertices are placed on the geometry the feature has in the document at every draw, and
 * only the vertices named are put elsewhere or added: a vertex that another edit moves
 * meanwhile is drawn where it goes. An entry whose feature or vertex is not there is left out.
 */
export type SketchEdit =
  | {
      kind: 'transform';
      /**
       * The features: IDs, a set of IDs, or every feature of the layers (those of their groups
       * too) but those of `exceptIds`
       */
      target:
        | readonly string[]
        | IdSet
        | {
            readonly layerIds: readonly string[];
            /**
             * Features of the layers that the sketch leaves out, such as those another drag took
             * over, so that a sketch of whole layers but a few makes no set of the IDs of the
             * layers; none when it is left out
             */
            readonly exceptIds?: readonly string[] | IdSet;
          };
      /** The move, the rotation or the scaling */
      operation: TransformOperation;
    }
  | {
      kind: 'placeVertices';
      /** The vertices, and their positions in the coordinates of the document */
      vertices: readonly VertexPlacement[];
    }
  | {
      kind: 'update';
      /** The feature */
      featureId: string;
      /**
       * The keys it is drawn with, as `features.update` would write them: its geometry too, so that
       * the radius of a circle or the size of a box changes as the handle is dragged
       */
      patch: FeaturePatch;
    };

/**
 * A sketch shown: how features of the document are drawn moved, without the document changing
 * and without a copy of them (see {@link SketchesCollection}).
 */
export interface Sketch {
  /** The ID */
  readonly id: string;
  /** How it draws its features */
  readonly edit: SketchEdit;
  /**
   * The keys of the look put over the look of the features it draws, as `style` of a feature
   * is put over a layer rule (to show features moved by another program in another color, say);
   * none when it is left out
   */
  readonly style?: Readonly<Partial<FeatureStyle>>;
  /**
   * True once the moves it shows are being written: a feature whose geometry is written after
   * it was marked is drawn without it (see {@link SketchesCollection})
   */
  readonly isBeingWritten: boolean;
}

/** What `sketches.add` takes. */
export interface SketchInput {
  /** The ID; one is generated when it is left out. It cannot start with `maplibre-gl-draw:` */
  id?: string;
  /** How it draws its features */
  edit: SketchEdit;
  /**
   * The keys of the look put over the look of the features it draws
   * (`{ strokeColor: '#e11d48', lineStyle: 'dashed' }`, say)
   */
  style?: Partial<FeatureStyle>;
  /**
   * Whether the moves it shows are being written, as another program that let go of its drag
   * writes them (see {@link SketchesCollection}); false when it is left out
   */
  isBeingWritten?: boolean;
}

/**
 * The features as this client draws them, read as features of the document (not the layers the
 * map draws, as `queryRenderedFeatures` reads them): the document with the sketches applied over
 * it (see {@link SketchesCollection}). What is drawn with a feature (a label beside it, a box of
 * HTML over it) reads its shape here, so that it follows the feature as it is drawn while it is
 * dragged and not written yet; what writes reads the document (`draw.features`).
 */
export interface RenderedResource {
  /**
   * A feature as it is drawn: the feature of the document, moved, or with vertices moved, by
   * the sketches applied to it.
   *
   * @returns The feature, or `undefined` when there is none with this ID or it is not drawn
   *   (hidden)
   */
  get(id: string): Feature | undefined;
  /**
   * Features as they are drawn, in the order of the IDs.
   *
   * @returns One entry per ID: the feature, or `undefined` when there is none with that ID
   */
  getMany(ids: readonly string[]): (Feature | undefined)[];
}

/**
 * The drag of the select mode going on in this client (see `drag.started`), to take features out
 * of it: for an extension that hands a feature over to another drag, such as one another program
 * started on it later. Which drag gets a feature is for the extension to decide.
 */
export interface DragResource {
  /**
   * Takes features, or vertices of a feature, out of the drag going on; nothing is deleted, and
   * they stay in the document as they are. A feature taken out is
   * drawn as the document holds it again, or as another sketch draws it, and the write of the
   * drag leaves it as it is; the drag goes on with the others, and its `drag.changed` and
   * `drag.ended` no longer name it. Vertices taken out are left so, and the other vertices of
   * the drag go on. A drag left with nothing ends as cancelled (`drag.ended` with
   * `cancelled: true`).
   *
   * With `write: true`, what is taken out is written first where the drag shows it now, so that
   * the moves made of it so far are kept:
   *
   * - When something of the drag is left, the features and the vertices taken out are written
   *   where the drag shows them, as an operation of their own (a number other than the
   *   `operationId` of the drag). Until that write has arrived, a sketch of the select mode
   *   marked as being written draws them there, and a move (`transform`) added over them
   *   afterwards moves them from there (see {@link SketchesCollection}); a placement of one of the
   *   vertices added afterwards replaces it. The drag goes on with the others, and its write
   *   leaves them as they are.
   * - When nothing of the drag would be left, nothing is taken out: the drag ends as when it is let
   *   go of. All of it is written as the operation of the drag, `drag.ended` says
   *   `cancelled: false`, and `drag.written` follows once the write is over. A drag of a handle is
   *   always ended so: its feature is all it changes.
   *
   * A drag that shows nothing yet (no move of the pointer) has nothing to write of them.
   *
   * Called from a listener of an event of the drag, the write starts, and for all of a drag
   * `drag.ended` is told, once that event has reached every listener: `draw.waitForWrites()`
   * called in the same listener does not wait for it, and `features.get` gives what was there
   * before. Wait for the change of its operation, or for `drag.written`.
   *
   * @param target - The features, as IDs or a set of IDs, or vertices of one feature
   * @param options - `write`: write them where the drag shows them first (false when left out)
   * @returns False when no drag is going on, or none of them is in it
   */
  remove(
    target:
      | readonly string[]
      | IdSet
      | {
          readonly featureId: string;
          readonly vertices: readonly VertexRef[];
        },
    options?: { readonly write?: boolean },
  ): boolean;
}
