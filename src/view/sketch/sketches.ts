// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sketches of an instance: features of the document drawn moved, without the document
 * changing
 *
 * A sketch names its features and says how they are drawn; the features themselves are drawn so,
 * in their place in the stacking order, until the sketch is removed. Nothing here writes to the
 * Store: what is drawn reads the shapes the sketches give through the shapes as they are drawn
 * (`drawn-shapes.ts`), and what writes reads the document. All the sketches of an instance are
 * kept here: those the select mode adds for its drags (`drag`) and those the extensions add
 * through `draw.sketches` alike, in one order.
 *
 * - The sketches are kept in the order they were added. A sketch added again with its own ID
 *   takes the place of the one before, and keeps its place in that order. When two name the same
 *   feature, the one added last is applied to it. A feature a sketch leaves out (`exceptIds`) is
 *   drawn by the one before that names it, or as the document holds it.
 * - The features are held as one set (`HeldTarget`): the set given, a set of the IDs of an array
 *   given, or a set of the rows of layers. The rows of `{ layerIds }` are read once, when a sketch
 *   of this ID is first added with those layers (`SketchesDeps.captureLayers`); the drag of the
 *   select mode gives the set of the rows it started with instead (`SketchInput.drag`), and
 *   nothing is read again. A sketch added again reads its target again only when the target given
 *   changed: another set, an array of other IDs (compared with the copy made when it was read),
 *   or other layers. Nothing else of the document is read here.
 * - Once a sketch is marked as being written, a feature whose shape a change of the document
 *   wrote is drawn as the document holds it, so that it neither moves twice nor goes back while
 *   the parts of the write arrive: for a sketch of a drag, the features the changes of its
 *   operation updated; for another, the features any change updated whose geometry or a field its
 *   type moves it wrote (`noteChange`). A sketch added again still marked keeps what was written;
 *   unmarked, it forgets it. A change that replaces the document, or deletes a feature, takes it
 *   out of what was written.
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

import type { FeaturePatch, FeatureStyle, IdSet } from '../../api/model.js';
import type { Sketch, SketchEdit } from '../../api/sketches.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { idSetOfIds, idSetView } from '../../shared/utils/id-set-view.js';
import type { VertexPlace } from '../../shared/utils/vertex-placements.js';
import { getVertexPart } from '../../shared/utils/vertex-ref.js';
import { type Given, kindOf } from './sketch-kinds.js';

export type { Sketch, SketchEdit } from '../../api/sketches.js';

/**
 * The features a sketch that moves them names: IDs, a set of IDs, or the features of layers but
 * some
 *
 * @internal
 */
export type SketchTarget = Extract<SketchEdit, { kind: 'transform' }>['target'];

/** A target of the features of layers */
type LayersTarget = Extract<SketchTarget, { readonly layerIds: readonly string[] }>;

/**
 * Features whose drawing changed, as a sketch holds them: the set of its target, but those of
 * `except`
 *
 * @internal
 */
export interface HeldTarget {
  readonly set: IdSet;
  /** The features of the set left out (null for none) */
  readonly except: IdSet | null;
}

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
 * That a drag of the select mode added a sketch: the number of the operation that writes it, and,
 * for a target of layers, the set of the rows the drag started with (read instead of the rows of
 * the layers, null for another target)
 *
 * @internal
 */
export interface SketchDrag {
  readonly operationId: number;
  readonly rows: IdSet | null;
}

/**
 * What `Sketches.put` takes: what `draw.sketches.add` takes, checked, with its ID, and whether a
 * drag of the select mode added it
 *
 * @internal
 */
export interface SketchInput {
  readonly id: string;
  readonly edit: SketchEdit;
  readonly style?: Readonly<Partial<FeatureStyle>>;
  /** Whether the moves it shows are being written; false when it is left out */
  readonly isBeingWritten?: boolean;
  /** That a drag of the select mode added it (none for an extension) */
  readonly drag?: SketchDrag;
}

/**
 * What the sketches read of the document: the rows of layers, read once when a sketch names them
 *
 * @internal
 */
export interface SketchesDeps {
  /**
   * The features of layers (those of their groups too), as a set of the references of their
   * rows now: a copy of the references, no array of IDs
   */
  readonly captureLayers: (layerIds: readonly string[]) => IdSet;
}

/**
 * A change of the document, as the sketches read it
 *
 * @internal
 */
export interface SketchChange {
  /** The operation it is a part of */
  readonly operationId: number;
  /** Whether it replaced the whole document */
  readonly reset: boolean;
  /** The features it updated, read when a sketch is marked as being written */
  updated(): Iterable<string>;
  /** The features it deleted */
  deleted(): Iterable<string>;
  /**
   * Whether it wrote the shape of a feature it updated: its geometry, or a field its type moves
   * (the Store tells the fields written by layer, so a field written to another row of the layer
   * counts)
   */
  wroteShape(id: string): boolean;
}

/** A sketch with what is read of it */
interface Entry {
  sketch: Sketch;
  /** The target as given (the same target given again is not read again) */
  given: Given;
  /** A copy of the IDs of an array given, compared when it is given again (null for another) */
  copied: readonly string[] | null;
  /** The placements of a sketch of vertices, by their features (null for another sketch) */
  places: ReadonlyMap<string, readonly VertexPlace[]> | null;
  /** The features of the target */
  set: IdSet;
  /** The features it leaves out (null for none) */
  except: IdSet | null;
  /** That a drag of the select mode added it (null for an extension) */
  drag: SketchDrag | null;
  /** The features whose shape a change wrote since the sketch was marked */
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

/** Whether a target names the features of layers */
function isLayersTarget(given: Given): given is LayersTarget {
  return (
    typeof given === 'object' &&
    !Array.isArray(given) &&
    (given as Partial<LayersTarget>).layerIds !== undefined &&
    typeof (given as Partial<IdSet>).iterate !== 'function'
  );
}

/** Whether two arrays of strings hold the same strings in the same order */
function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Whether two arrays of layer IDs name the same layers */
function sameLayers(a: readonly string[], b: readonly string[]): boolean {
  const first = new Set(a);
  const second = new Set(b);
  return first.size === second.size && [...first].every((id) => second.has(id));
}

/**
 * Whether two looks hold the same keys with the same values
 *
 * @internal
 */
export function sameStyle(
  a: Readonly<Partial<FeatureStyle>> | undefined,
  b: Readonly<Partial<FeatureStyle>> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const record = (style: object) => style as Record<string, unknown>;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && Object.is(record(a)[key], record(b)[key]))
  );
}

/** The features left out, as a set: the set given, or a set of the IDs of an array */
function exceptOf(target: SketchTarget): IdSet | null {
  if (!isLayersTarget(target) || target.exceptIds === undefined) return null;
  const { exceptIds } = target;
  return Array.isArray(exceptIds)
    ? idSetOfIds(exceptIds as readonly string[])
    : (exceptIds as IdSet);
}

/** The features of two sets left out, read through them (either one when the other is none) */
function eitherOf(a: IdSet | null, b: IdSet | null): IdSet | null {
  if (!a || !b) return a ?? b;
  function* both(): IterableIterator<string> {
    yield* (a as IdSet).iterate();
    for (const id of (b as IdSet).iterate()) if (!(a as IdSet).has(id)) yield id;
  }
  return {
    count: () => {
      let count = 0;
      for (const _ of both()) count += 1;
      return count;
    },
    has: (id) => a.has(id) || b.has(id),
    iterate: both,
    toArray: () => [...both()],
  };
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
  readonly #deps: SketchesDeps;
  #revision = 0;

  /** @param deps - What reads the rows of layers (none: a target of layers names no feature) */
  constructor(deps?: SketchesDeps) {
    this.#deps = deps ?? { captureLayers: () => idSetOfIds([]) };
  }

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
   * Shows a sketch: a sketch with the ID of one shown takes its place in the order. It is marked
   * as being written when the input says so; added again marked, it keeps what was written
   */
  put(input: SketchInput): Sketch {
    const entry = this.#entryOf(input.id);
    const marked = input.isBeingWritten === true;
    const sketch: Sketch = {
      id: input.id,
      edit: input.edit,
      ...(input.style !== undefined && { style: input.style }),
      isBeingWritten: marked,
    };
    const given = kindOf(input.edit).given(input.edit);
    if (!entry) {
      const added: Entry = {
        sketch,
        given,
        copied: null,
        places: null,
        set: idSetOfIds([]),
        except: null,
        drag: input.drag ?? null,
        written: new Set(),
      };
      this.#read(added, input);
      this.#entries.push(added);
      this.#changed([this.#heldOf(added)], reshapes(input.edit));
      return sketch;
    }
    const before = this.#heldOf(entry);
    const reshaped = reshapes(entry.sketch.edit) || reshapes(input.edit);
    const exceptBefore = entry.except;
    if (!this.#sameTarget(entry, given)) this.#read(entry, input);
    else if (input.edit.kind === 'transform') entry.except = this.#sameExcept(entry, input.edit);
    entry.given = given;
    entry.drag = input.drag ?? null;
    if (!marked || !entry.sketch.isBeingWritten) entry.written.clear();
    entry.sketch = sketch;
    const after = this.#heldOf(entry);
    // Another set, or other features left out: every feature of both is told
    const targets: HeldTarget[] =
      before.set !== after.set
        ? [
            { set: before.set, except: null },
            { set: after.set, except: null },
          ]
        : [exceptBefore === entry.except ? after : { set: after.set, except: null }];
    this.#changed(targets, reshaped);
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
    this.#changed([this.#heldOf(entry)], reshapes(entry.sketch.edit));
    return true;
  }

  /** Marks a sketch as being written (the moves it shows are being written) */
  markBeingWritten(id: string): void {
    const entry = this.#entryOf(id);
    if (!entry || entry.sketch.isBeingWritten) return;
    entry.sketch = { ...entry.sketch, isBeingWritten: true };
  }

  /**
   * Reads a change of the document: the features whose shape it wrote are drawn as the document
   * holds them from then on, for each sketch marked as being written (for a sketch of a drag, the
   * features the changes of its operation updated). A change that replaces the document forgets
   * what was written, and one that deletes features forgets them. The change itself tells what it
   * changed in the document, so the listeners are not told
   */
  noteChange(change: SketchChange): void {
    let read = false;
    if (change.reset) {
      for (const entry of this.#entries) {
        if (entry.written.size > 0) read = true;
        entry.written.clear();
      }
    } else if (this.#entries.some((entry) => entry.written.size > 0)) {
      for (const id of change.deleted()) {
        for (const entry of this.#entries) if (entry.written.delete(id)) read = true;
      }
    }
    const marked = this.#entries.filter(
      (entry) =>
        entry.sketch.isBeingWritten &&
        (entry.drag === null || entry.drag.operationId === change.operationId),
    );
    if (marked.length > 0) {
      read = true;
      for (const id of change.updated()) {
        for (const entry of marked) {
          if (!Sketches.#names(entry, id)) continue;
          if (entry.drag !== null || change.wroteShape(id)) entry.written.add(id);
        }
      }
    }
    if (read) this.#revision++;
  }

  /**
   * The operation a feature is drawn with: that of the sketch added last that names it, null when
   * none does or when the write of that sketch wrote its shape
   */
  transformOf(featureId: string): TransformOperation | null {
    const edit = this.#editOf(featureId);
    return edit?.kind === 'transform' ? edit.operation : null;
  }

  /**
   * The vertices of a feature placed: those of every sketch of vertices that names it (for one
   * vertex, that of the sketch added last), when the sketch added last that names it is a sketch
   * of vertices; null when it is not, when none names it, or when the write of that sketch wrote
   * its shape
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
   * names it did not write its shape
   */
  draws(featureId: string): boolean {
    return this.#editOf(featureId) !== null;
  }

  /** Whether the sketch a feature is drawn with is one a drag of the select mode added */
  drawnByDrag(featureId: string): boolean {
    const entry = this.#lastNaming(featureId);
    return entry !== null && entry.drag !== null && !entry.written.has(featureId);
  }

  /** The sketch added last that names a feature (null for none) */
  #lastNaming(featureId: string): Entry | null {
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const entry = this.#entries[i];
      if (Sketches.#names(entry, featureId)) return entry;
    }
    return null;
  }

  /** The edit a feature is drawn with: that of the sketch added last that names it, if any */
  #editOf(featureId: string): SketchEdit | null {
    const entry = this.#lastNaming(featureId);
    return entry === null || entry.written.has(featureId) ? null : entry.sketch.edit;
  }

  /** Whether a sketch names a feature: its set holds it, and it does not leave it out */
  static #names(entry: Entry, featureId: string): boolean {
    return entry.set.has(featureId) && !entry.except?.has(featureId);
  }

  /**
   * The targets of the sketches as they hold them, those the write of each wrote left out: what a
   * change that may change how any of their features is drawn tells
   */
  held(): HeldTarget[] {
    return this.#entries.map((entry) => this.#heldOf(entry));
  }

  /** The target of a sketch as it holds it: its set, but the features left out or written */
  #heldOf(entry: Entry): HeldTarget {
    return {
      set: entry.set,
      except: eitherOf(entry.except, entry.written.size === 0 ? null : idSetView(entry.written)),
    };
  }

  /**
   * The features the sketches name, each once (with the last sketch that names it), read from
   * their sets as they are iterated
   */
  *targets(): IterableIterator<string> {
    const entries = this.#entries;
    for (let i = 0; i < entries.length; i++) {
      for (const id of entries[i].set.iterate()) {
        if (entries[i].except?.has(id)) continue;
        let later = false;
        for (let j = i + 1; j < entries.length && !later; j++) {
          later = Sketches.#names(entries[j], id);
        }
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

  /**
   * Whether a target given again is the target an entry read: the same set, an array of the same
   * IDs as the copy made of it, the same layers, the same placements, the same feature
   */
  #sameTarget(entry: Entry, given: Given): boolean {
    const before = entry.given;
    if (Array.isArray(given) && entry.copied) {
      return sameStrings(entry.copied, given as readonly string[]);
    }
    if (isLayersTarget(given) && isLayersTarget(before)) {
      return sameLayers(before.layerIds, given.layerIds);
    }
    return before === given;
  }

  /**
   * The features a target given again leaves out: those the entry read when the same are given
   * (the same set, or an array of the same IDs), read again otherwise
   */
  #sameExcept(entry: Entry, edit: Extract<SketchEdit, { kind: 'transform' }>): IdSet | null {
    const before = isLayersTarget(entry.given) ? entry.given.exceptIds : undefined;
    const now = isLayersTarget(edit.target) ? edit.target.exceptIds : undefined;
    if (before === now) return entry.except;
    if (Array.isArray(before) && Array.isArray(now) && sameStrings(before, now)) {
      return entry.except;
    }
    return exceptOf(edit.target);
  }

  /** Reads the target of an input into an entry: its set, what it leaves out, its placements */
  #read(entry: Entry, input: SketchInput): void {
    const { edit } = input;
    entry.places = null;
    entry.copied = null;
    entry.except = null;
    if (edit.kind === 'transform' && isLayersTarget(edit.target)) {
      // The rows of the layers, read once (the drag gives the rows it started with)
      entry.set = input.drag?.rows ?? this.#deps.captureLayers(edit.target.layerIds);
      entry.except = exceptOf(edit.target);
      return;
    }
    const read = kindOf(edit).read(edit);
    entry.set = read.ids;
    entry.places = read.places;
    if (edit.kind === 'transform' && Array.isArray(edit.target)) {
      entry.copied = [...(edit.target as readonly string[])];
    }
  }

  /** Tells the listeners the targets whose drawing changed (the sets themselves, not copied) */
  #changed(targets: readonly HeldTarget[], reshaped: boolean): void {
    this.#revision++;
    for (const listener of this.#listeners) listener(targets, reshaped);
  }
}
