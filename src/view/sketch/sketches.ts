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
 * - The features are named by a set of IDs: no copy per feature is made of them, and a sketch
 *   added again with the same set reads nothing of it.
 *
 * The listeners are told the features whose drawing changed, each time a sketch is added,
 * replaced or removed.
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import type { TransformOperation } from '../../shared/types/model.js';

/**
 * The features a sketch draws: IDs, or a set of IDs
 *
 * @internal
 */
export type SketchTarget = readonly string[] | IdSet;

/**
 * How a sketch draws its features: moved, turned or scaled as the operation says, as
 * `features.translate`, `rotate` and `scale` would write them, with the built-in computation
 *
 * @internal
 */
export interface SketchEdit {
  readonly kind: 'transform';
  readonly target: SketchTarget;
  readonly operation: TransformOperation;
}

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

/** The IDs of a target, read as a set */
type TargetSet = Pick<IdSet, 'has' | 'iterate'>;

/** A sketch with what is read of it */
interface Entry {
  sketch: Sketch;
  /** The target as given (the same target given again is not read again) */
  given: SketchTarget;
  /** The IDs of the target */
  ids: TargetSet;
  /** The number of the operation whose changes write it (none for none) */
  writtenBy: number | undefined;
  /** The features the changes of that operation updated since the sketch was marked */
  readonly written: Set<string>;
}

/**
 * Who is told the features whose drawing changed
 *
 * @internal
 */
export type SketchesListener = (features: Iterable<string>) => void;

/** The IDs of a target as a set: the set given, or a set of the IDs of an array */
function setOf(target: SketchTarget): TargetSet {
  if (!Array.isArray(target)) return target as IdSet;
  const ids = new Set(target as readonly string[]);
  return { has: (id) => ids.has(id), iterate: () => ids.values() };
}

/** The IDs of two sets, each once */
function* bothOf(a: TargetSet, b: TargetSet): IterableIterator<string> {
  yield* a.iterate();
  for (const id of b.iterate()) if (!a.has(id)) yield id;
}

/** The IDs of a set but those of another */
function* exceptOf(ids: TargetSet, except: ReadonlySet<string>): IterableIterator<string> {
  for (const id of ids.iterate()) if (!except.has(id)) yield id;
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
    const sketch: Sketch = { id: input.id, edit: input.edit, isBeingWritten: false };
    const entry = this.#entryOf(input.id);
    if (!entry) {
      const ids = setOf(input.edit.target);
      this.#entries.push({
        sketch,
        given: input.edit.target,
        ids,
        writtenBy: input.writtenBy,
        written: new Set(),
      });
      this.#changed(() => ids.iterate());
      return sketch;
    }
    const before = entry.ids;
    if (entry.given !== input.edit.target) {
      entry.given = input.edit.target;
      entry.ids = setOf(input.edit.target);
    }
    entry.sketch = sketch;
    entry.writtenBy = input.writtenBy;
    entry.written.clear();
    const after = entry.ids;
    this.#changed(() => (before === after ? before.iterate() : bothOf(before, after)));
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
    this.#changed(() => exceptOf(entry.ids, entry.written));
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
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const entry = this.#entries[i];
      if (!entry.ids.has(featureId)) continue;
      return entry.written.has(featureId) ? null : entry.sketch.edit.operation;
    }
    return null;
  }

  /**
   * The features the sketches name, those of each sketch in turn (a feature two name comes twice),
   * read from their sets as they are iterated
   */
  *targets(): IterableIterator<string> {
    for (const entry of this.#entries) yield* entry.ids.iterate();
  }

  /** Tells `listener` the features whose drawing changed */
  subscribe(listener: SketchesListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #entryOf(id: string): Entry | undefined {
    return this.#entries.find((entry) => entry.sketch.id === id);
  }

  /** Tells the listeners the features `features` lists (read anew by each, no copy is made) */
  #changed(features: () => Iterator<string>): void {
    this.#revision++;
    if (this.#listeners.size === 0) return;
    const ids: Iterable<string> = { [Symbol.iterator]: features };
    for (const listener of this.#listeners) listener(ids);
  }
}
