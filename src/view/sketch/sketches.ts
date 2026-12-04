// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sketches of an instance: features of the document drawn moved, without the document
 * changing
 *
 * A sketch names its features and says how they are drawn; the features themselves are drawn so,
 * in their place in the stacking order, until the sketch is removed. Nothing here writes to the
 * Store: what is drawn reads the shapes the sketches give through the shapes as they are drawn
 * (`drawn-shapes.ts`), and what writes reads the document.
 *
 * - The sketches are kept in the order they were added. A sketch added again with its own ID
 *   takes the place of the one before, and keeps its place in that order. When two name the same
 *   feature, the one added last is applied to it.
 * - Once a sketch is marked as being written, a feature a change of the document of the
 *   operation that writes it updated is drawn as the document holds it, so that it neither moves
 *   twice nor goes back while the parts of the write arrive. What was written is read from the
 *   changes of the document (`noteChange`), and nothing else.
 * - The features are named by a set of IDs, or by an array of IDs: a set is kept as it is given
 *   (the select mode gives the set of the rows its drag started with), and a sketch added again
 *   with the same target reads nothing of it. Nothing of the document is read here.
 *
 * - A sketch of vertices places vertices of features (`placeVertices`): its features are those
 *   its placements name. When the sketch added last that names a feature places vertices, every
 *   placement of the sketches of vertices that name it is applied (for one vertex, the one added
 *   last), whatever sketches they come from.
 * - A sketch of a patch draws one feature with a patch put over it (`update`), as
 *   `features.update` would write it, on the feature the document holds at every draw.
 *
 * The listeners are told the targets whose drawing changed (`HeldTarget`: the sets themselves, so
 * that a listener reads the rows of a set of rows without an ID read), each time a sketch is
 * added, replaced or removed, and whether their shapes may have changed (a vertex added drawn, or
 * no longer drawn, or a geometry a patch gives).
 *
 * @internal
 */

import type { FeaturePatch, IdSet } from '../../api/model.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { idSetView } from '../../shared/utils/id-set-view.js';
import type { VertexPlace, VertexPlacement } from '../../shared/utils/vertex-placements.js';
import { getVertexPart } from '../../shared/utils/vertex-ref.js';
import { type Given, kindOf, type ReadSketch } from './sketch-kinds.js';

/**
 * The features a sketch draws: IDs, or a set of IDs
 *
 * @internal
 */
export type SketchTarget = readonly string[] | IdSet;

/**
 * Features whose drawing changed, as a sketch holds them: the set of its target (the set given,
 * or the set read of an array of IDs), but those of `except`
 *
 * @internal
 */
export interface HeldTarget {
  readonly set: IdSet;
  /** The features of the set left out (null for none) */
  readonly except: IdSet | null;
}

/**
 * How a sketch draws its features: moved, turned or scaled as the operation says, as
 * `features.translate`, `rotate` and `scale` would write them, with the built-in computation
 * (`transform`); or with vertices put at other positions, or added (`placeVertices`), on the
 * geometry the document holds at every draw (`shared/utils/vertex-placements.ts`); or one feature
 * with a patch put over it, as `features.update` would write it (`update`), on the feature the
 * document holds at every draw (`shared/utils/feature-patch.ts`)
 *
 * @internal
 */
export type SketchEdit =
  | {
      readonly kind: 'transform';
      readonly target: SketchTarget;
      readonly operation: TransformOperation;
    }
  | {
      readonly kind: 'placeVertices';
      readonly vertices: readonly VertexPlacement[];
    }
  | {
      readonly kind: 'update';
      readonly featureId: string;
      readonly patch: FeaturePatch;
    };

/**
 * How a feature is drawn: moved by the operation of a sketch, with vertices placed by the
 * sketches of vertices, or with the patch of a sketch put over it
 *
 * @internal
 */
export type DrawnEdit =
  | { readonly kind: 'transform'; readonly operation: TransformOperation }
  | { readonly kind: 'placeVertices'; readonly places: readonly VertexPlace[] }
  | { readonly kind: 'update'; readonly patch: FeaturePatch };

/**
 * A sketch shown
 *
 * @internal
 */
export interface Sketch {
  readonly id: string;
  readonly edit: SketchEdit;
  /**
   * True once the moves it shows are being written: a feature whose geometry its write wrote is
   * drawn as the document holds it
   */
  readonly isBeingWritten: boolean;
}

/**
 * What `Sketches.put` takes
 *
 * @internal
 */
export interface SketchInput {
  readonly id: string;
  readonly edit: SketchEdit;
  /**
   * The number of the operation whose changes write the moves it shows, once it is marked as
   * being written (the drag of the select mode counts the changes of its own operation only);
   * no change writes it when it is left out
   */
  readonly writtenBy?: number;
}

/** A sketch with what is read of it */
interface Entry {
  sketch: Sketch;
  /** The target as given (the same target given again is not read again) */
  given: Given;
  /** The placements of a sketch of vertices, by their features (null for another sketch) */
  places: ReadonlyMap<string, readonly VertexPlace[]> | null;
  /** The IDs of the target */
  ids: IdSet;
  /** The number of the operation whose changes write it (none for none) */
  writtenBy: number | undefined;
  /** The features the changes of that operation updated since the sketch was marked */
  readonly written: Set<string>;
}

/**
 * Who is told the targets whose drawing changed, and whether their shapes may have changed (the
 * number of their positions: a vertex added drawn, or no longer drawn)
 *
 * @internal
 */
export type SketchesListener = (targets: readonly HeldTarget[], reshaped: boolean) => void;

/**
 * Whether a sketch may draw shapes of another number of positions: a vertex added, or a geometry
 * a patch gives
 */
function reshapes(edit: SketchEdit): boolean {
  return kindOf(edit).reshapes(edit);
}

/** Whether two placements name the same vertex in the same way */
function samePlace(a: VertexPlace, b: VertexPlace): boolean {
  return (
    getVertexPart(a.vertex) === getVertexPart(b.vertex) &&
    a.vertex.ring === b.vertex.ring &&
    a.vertex.index === b.vertex.index &&
    (a.added === true) === (b.added === true)
  );
}

/**
 * The sketches of one instance
 *
 * @internal
 */
export class Sketches {
  /** The sketches, in the order they were added */
  readonly #entries: Entry[] = [];
  readonly #listeners = new Set<SketchesListener>();
  #revision = 0;

  /** Changes with every change of what the sketches draw */
  get revision(): number {
    return this.#revision;
  }

  /** Whether no sketch is shown */
  get empty(): boolean {
    return this.#entries.length === 0;
  }

  /**
   * Whether a sketch may draw shapes of another number of positions (a vertex added, or a
   * geometry a patch gives)
   */
  get reshapes(): boolean {
    return this.#entries.some((entry) => reshapes(entry.sketch.edit));
  }

  /** A sketch by its ID (undefined for none) */
  get(id: string): Sketch | undefined {
    return this.#entryOf(id)?.sketch;
  }

  /** The sketches, in the order they were added */
  list(): Sketch[] {
    return this.#entries.map((entry) => entry.sketch);
  }

  /**
   * Shows a sketch: a sketch with the ID of one shown takes its place in the order, and is not
   * marked as being written
   */
  put(input: SketchInput): Sketch {
    const sketch: Sketch = {
      id: input.id,
      edit: input.edit,
      isBeingWritten: false,
    };
    const kind = kindOf(input.edit);
    const given = kind.given(input.edit);
    const entry = this.#entryOf(input.id);
    if (!entry) {
      const read = this.#read(input.edit);
      this.#entries.push({
        sketch,
        given,
        ...read,
        writtenBy: input.writtenBy,
        written: new Set(),
      });
      this.#changed([{ set: read.ids, except: null }], reshapes(input.edit));
      return sketch;
    }
    const before = entry.ids;
    const reshaped = reshapes(entry.sketch.edit) || reshapes(input.edit);
    if (entry.given !== given) {
      const read = this.#read(input.edit);
      entry.given = given;
      entry.ids = read.ids;
      entry.places = read.places;
    }
    entry.sketch = sketch;
    entry.writtenBy = input.writtenBy;
    entry.written.clear();
    const after = entry.ids;
    this.#changed(
      before === after
        ? [{ set: after, except: null }]
        : [
            { set: before, except: null },
            { set: after, except: null },
          ],
      reshaped,
    );
    return sketch;
  }

  /**
   * Removes a sketch: its features are drawn as the document holds them again
   *
   * @returns False when no sketch has this ID
   */
  remove(id: string): boolean {
    const at = this.#entries.findIndex((entry) => entry.sketch.id === id);
    if (at < 0) return false;
    const [entry] = this.#entries.splice(at, 1);
    // The features written since the mark are drawn as the document holds them already
    this.#changed([Sketches.#heldOf(entry)], reshapes(entry.sketch.edit));
    return true;
  }

  /** Marks a sketch as being written (the moves it shows are being written) */
  markBeingWritten(id: string): void {
    const entry = this.#entryOf(id);
    if (!entry || entry.sketch.isBeingWritten) return;
    entry.sketch = { ...entry.sketch, isBeingWritten: true };
  }

  /**
   * Reads a change of the document: the features it updated are drawn as the document holds
   * them from then on, for each sketch marked as being written that the operation of the change
   * writes. The change itself tells what it changed in the document, so the listeners are not
   * told
   *
   * @param updated - The features the change updated (read only when a sketch is written by it)
   */
  noteChange(operationId: number, updated: () => Iterable<string>): void {
    let read = false;
    for (const entry of this.#entries) {
      if (!entry.sketch.isBeingWritten || entry.writtenBy !== operationId) continue;
      read = true;
      for (const id of updated()) if (entry.ids.has(id)) entry.written.add(id);
    }
    if (read) this.#revision++;
  }

  /**
   * The operation a feature is drawn with: that of the sketch added last that names it, null when
   * none does or when the write of that sketch wrote its geometry
   */
  transformOf(featureId: string): TransformOperation | null {
    const edit = this.#editOf(featureId);
    return edit?.kind === 'transform' ? edit.operation : null;
  }

  /**
   * The vertices of a feature placed: those of every sketch of vertices that names it (for one
   * vertex, that of the sketch added last), when the sketch added last that names it is a sketch
   * of vertices; null when it is not, when none names it, or when the write of that sketch wrote
   * its geometry
   */
  placesOf(featureId: string): readonly VertexPlace[] | null {
    const edit = this.#editOf(featureId);
    return edit?.kind === 'placeVertices' ? this.#placesOf(featureId) : null;
  }

  /**
   * How a feature is drawn: the operation of the sketch added last that names it (`transformOf`),
   * the vertices placed (`placesOf`), or the patch of that sketch; null when none names it, or
   * when the write of that sketch wrote it
   */
  drawnEditOf(featureId: string): DrawnEdit | null {
    const edit = this.#editOf(featureId);
    return edit && kindOf(edit).drawnEdit(edit, () => this.#placesOf(featureId));
  }

  /** The vertices of a feature placed by every sketch of vertices that names it */
  #placesOf(featureId: string): readonly VertexPlace[] {
    let out: VertexPlace[] | null = null;
    let only: readonly VertexPlace[] | null = null;
    for (const entry of this.#entries) {
      const places = entry.places?.get(featureId);
      if (!places || entry.written.has(featureId)) continue;
      if (!only) {
        only = places;
        continue;
      }
      out ??= only.slice();
      for (const place of places) {
        const at = out.findIndex((other) => samePlace(other, place));
        if (at >= 0) out.splice(at, 1);
        out.push(place);
      }
    }
    return out ?? only ?? [];
  }

  /**
   * Whether a sketch draws a feature: one names it, and the write of the sketch added last that
   * names it did not write its geometry
   */
  draws(featureId: string): boolean {
    return this.#editOf(featureId) !== null;
  }

  /** The edit a feature is drawn with: that of the sketch added last that names it, if any */
  #editOf(featureId: string): SketchEdit | null {
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const entry = this.#entries[i];
      if (!entry.ids.has(featureId)) continue;
      return entry.written.has(featureId) ? null : entry.sketch.edit;
    }
    return null;
  }

  /**
   * The targets of the sketches as they hold them, those the write of each wrote left out: what a
   * change that may change how any of their features is drawn tells
   */
  held(): HeldTarget[] {
    return this.#entries.map((entry) => Sketches.#heldOf(entry));
  }

  /** The target of a sketch as it holds it: its set, but the features its write wrote */
  static #heldOf({ ids, written }: Entry): HeldTarget {
    return { set: ids, except: written.size === 0 ? null : idSetView(written) };
  }

  /**
   * The features the sketches name, each once (with the last sketch that names it), read from
   * their sets as they are iterated
   */
  *targets(): IterableIterator<string> {
    const entries = this.#entries;
    for (let i = 0; i < entries.length; i++) {
      for (const id of entries[i].ids.iterate()) {
        let later = false;
        for (let j = i + 1; j < entries.length && !later; j++) later = entries[j].ids.has(id);
        if (!later) yield id;
      }
    }
  }

  /**
   * The features the sketches of vertices name whose vertices are placed (`placesOf`), each once,
   * read from their placements as they are iterated
   */
  *placedTargets(): IterableIterator<string> {
    const seen = new Set<string>();
    for (const entry of this.#entries) {
      for (const id of entry.places?.keys() ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (this.placesOf(id)) yield id;
      }
    }
  }

  /** Tells `listener` the features whose drawing changed */
  subscribe(listener: SketchesListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #entryOf(id: string): Entry | undefined {
    return this.#entries.find((entry) => entry.sketch.id === id);
  }

  /** The IDs of the features an edit draws, and its placements by their features */
  #read(edit: SketchEdit): ReadSketch {
    return kindOf(edit).read(edit);
  }

  /** Tells the listeners the targets whose drawing changed (the sets themselves, not copied) */
  #changed(targets: readonly HeldTarget[], reshaped: boolean): void {
    this.#revision++;
    for (const listener of this.#listeners) listener(targets, reshaped);
  }
}
