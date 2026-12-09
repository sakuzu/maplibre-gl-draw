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
 *   takes the place of the one before, and keeps its place in that order. When several name the
 *   same feature, one of each kind is applied to it (`DrawnEdit`): of the sketches of a kind, the
 *   one added last that names it. A feature a sketch leaves out (`exceptIds`) is drawn by the one
 *   of its kind before that names it, or as the document holds it. The kinds are applied in one
 *   order, whatever the order they were added in: the patch, then the vertices placed, then the
 *   move (`sketch-kinds.ts` applies them). A feature one sketch alone names reads that sketch
 *   alone, as it would if no other sketch were shown: the work of the kinds put together is that
 *   of the features named by sketches of several kinds.
 * - The features are held as one set (`HeldTarget`): the set given, a set of the IDs of an array
 *   given, or a set of the rows of layers. The rows of `{ layerIds }` are read once, when a sketch
 *   of this ID is first added with those layers (`SketchesDeps.captureLayers`); the drag of the
 *   select mode gives the set of the rows it started with instead (`SketchInput.drag`), and
 *   nothing is read again. A sketch added again reads its target again only when the target given
 *   changed: another set, an array of other IDs (compared with the copy made when it was read),
 *   or other layers.
 * - Whether a sketch names the row of a reference is answered from the references of the rows it
 *   names, without an ID read (`namesRow`), those `exceptIds` leaves out taken away (read from
 *   their set once, and again only when other `exceptIds` are given). The set of rows a drag of
 *   the select mode gives, and the rows of `{ layerIds }`, name their features by their rows
 *   alone, never by their IDs (`SketchesDeps.rowMembership`): a row deleted is named no longer, a
 *   row a restore wrote back with its reference and its ID is named again, and a feature created
 *   afterwards, even with the ID of a feature of the set, is not. Any other target (an array of
 *   IDs, or a set given, a set of rows the document made included) names its features by their
 *   IDs, as its set answers `has`: its rows are read once from its set, and afterwards only the
 *   rows a change of the document created or brought back are read, each by its ID (a reference
 *   taken again by another feature is read so too). Those rows are kept up to `ROWS_KEPT` (see
 *   there for what is read again past it). Nothing else of the document is read here.
 * - Once a sketch is marked as being written, a feature whose shape a change of the document
 *   wrote is drawn without that sketch, so that it neither moves twice nor goes back while the
 *   parts of the write arrive: for a sketch of a drag, the features the changes of its operation
 *   updated; for another, the features any change updated whose geometry or a field its type moves
 *   it wrote (`noteChange`). The sketches of the other kinds that name it are still applied, and a
 *   sketch of its kind added before it is not applied in its place. A sketch added again still
 *   marked keeps what was written; unmarked, it forgets it. A change that replaces the document,
 *   or deletes a feature, takes it out of what was written.
 *
 * - A sketch of vertices places vertices of features (`placeVertices`): its features are those
 *   its placements name. Every placement of the sketches of vertices that name a feature is
 *   applied (for one vertex, the one added last), whatever sketches they come from; a sketch of
 *   vertices whose write wrote the feature places none of its vertices, nor lets one added before
 *   it place them. No vertex is placed on a feature the patch applied to it gives a geometry: the
 *   vertices are named on the geometry the document holds.
 * - A sketch of a patch draws one feature with a patch put over it (`update`), as
 *   `features.update` would write it, on the feature the document holds at every draw.
 * - The looks of the sketches applied to a feature are put over it in the order of their kinds
 *   (the patch, the vertices placed, the move), and in the order they were added within a kind
 *   (`overlaysOf`): one list per set of sketches put together, kept while their looks are kept.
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
import { eitherOf, idSetOfIds, idSetView } from '../../shared/utils/id-set-view.js';
import { setView } from '../../shared/utils/set-view.js';
import type { VertexPlace } from '../../shared/utils/vertex-placements.js';
import { getVertexPart } from '../../shared/utils/vertex-ref.js';
import { ROW_WRITE_STATE, ROW_WRITE_STYLE } from '../../store/built-in/drawn-rows.js';
import type { StyleOverlays } from './drawn-styles.js';
import { NamedRows } from './named-rows.js';
import { type Given, kindOf, type RowSketches } from './sketch-kinds.js';

export type { Sketch, SketchEdit } from '../../api/sketches.js';
export type { RowSketches } from './sketch-kinds.js';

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
  /**
   * Whether the set names its features by their rows, a set of rows the document made (the set a
   * drag of the select mode gives, the rows of `{ layerIds }`, the rows a write wrote): read by the
   * references of its rows then; by its IDs otherwise (false when left out)
   */
  readonly byRows?: boolean;
}

/**
 * How a feature is drawn: one of each kind of sketch that names it, applied in this order (the
 * patch put over the feature the document holds, then the vertices placed, then the move over all
 * of it), a kind that does not apply left out
 *
 * @internal
 */
export interface DrawnEdit {
  /** The patch of the sketch of a patch applied to it */
  readonly update?: FeaturePatch;
  /** The vertices placed by the sketches of vertices applied to it */
  readonly places?: readonly VertexPlace[];
  /** The operation of the sketch that moves it applied to it */
  readonly transform?: TransformOperation;
}

/**
 * The sketches applied to a feature, one of each kind (every sketch of vertices that places a
 * vertex of it), and the sketches of vertices that name it in the order they were added, those
 * whose write wrote it included (they keep the sketches before from placing the vertices they
 * place)
 */
interface Drawing {
  readonly update: Entry | null;
  readonly transform: Entry | null;
  /** The sketches of vertices that name it, in the order they were added (none: empty) */
  readonly placing: readonly { readonly entry: Entry; readonly wrote: boolean }[];
  /**
   * The sketch that alone names it (its write did not write it), read as it was read before
   * sketches of several kinds were put together: nothing is made to read it (null when several
   * name it)
   */
  readonly only: Entry | null;
}

/** The looks of several sketches put together, and the looks of each it was made of */
interface StackedOverlays {
  /** The IDs of the sketches, in the order their looks are put */
  readonly ids: readonly string[];
  /** The looks of each, as they were when the list was made */
  readonly parts: readonly StyleOverlays[];
  readonly list: StyleOverlays;
}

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
 * What the sketches read of the document: the rows of layers, read once when a sketch names
 * them, and the references of the rows of features, which what was written is kept by
 *
 * @internal
 */
export interface SketchesDeps {
  /**
   * The features of layers (those of their groups too), as a set of the references of their
   * rows now: a copy of the references, no array of IDs
   */
  readonly captureLayers: (layerIds: readonly string[]) => IdSet;
  /**
   * The references of the rows of the features of a set (`rowsOfFeatureSet`: a set of rows the
   * document made is read without an ID read)
   */
  readonly rowsOf: (ids: IdSet) => Int32Array;
  /** The features of rows, as a set of their references (`featureSetOfRows`) */
  readonly setOfRows: (refs: Int32Array) => IdSet;
  /** The reference of the row of a feature (undefined for none) */
  readonly rowOf: (id: string) => number | undefined;
  /** The ID of the feature of the row of a reference (undefined for none) */
  readonly idOf: (ref: number) => string | undefined;
  /**
   * For a set of rows the document made, whether it holds the row of a reference, by the reference
   * alone (`rowMembershipOf`); null for any other set. Asked only of the set a drag of the select
   * mode gives and of the rows of `{ layerIds }`; every other set is read by its IDs, and so is
   * every set when left out
   */
  readonly rowMembership?: (ids: IdSet) => ((ref: number) => boolean) | null;
}

/**
 * The rows of one layer a change of the document wrote, as the sketches read them
 *
 * @internal
 */
export interface SketchLayerChange {
  /** The references of the rows it created */
  readonly created: Int32Array;
  /** The references of the rows it updated */
  readonly updated: Int32Array;
  /** The references of the rows it deleted */
  readonly deleted: Int32Array;
  /**
   * Whether it wrote the shape of a row it updated: the geometry, or a field the type of the row
   * moves, written to the layer (the Store tells the fields written by layer, so a field written
   * to another row of the layer counts)
   */
  wroteShape(ref: number): boolean;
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
  /**
   * Whether it may have brought rows back (a restore is told as features created, its rows as
   * updated; folded with the deletion it writes back, as features updated, the change deleting
   * rows too): when left out, it may have
   */
  readonly createsFeatures?: boolean;
  /** The rows it wrote, by layer */
  layers(): Iterable<SketchLayerChange>;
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
  /**
   * Whether the set of the target, a set of rows the document made, holds the row of a reference:
   * a feature is named by its row then, never by its ID (null for a set read by its IDs)
   */
  member: ((ref: number) => boolean) | null;
  /** The features it leaves out (null for none) */
  except: IdSet | null;
  /** That a drag of the select mode added it (null for an extension) */
  drag: SketchDrag | null;
  /**
   * The looks it puts over its features, in order (that of its patch, then its own): the same list
   * while they hold the same values
   */
  overlays: StyleOverlays;
  /** The rows whose shape a change wrote since the sketch was marked, by their references */
  readonly written: Set<number>;
  /** The rows written as a set of features, made when it is asked (null until then) */
  writtenSet: IdSet | null;
  /**
   * The references of the rows it names, read when they are first asked (null until then, and
   * once its target changed or a change replaced the document), with the rows created and deleted
   * since
   */
  named: NamedRows | null;
  /**
   * The references of the rows of its target, read once for the rows it names (`named`), the rows
   * named they go with, and the rows it names that the changes created or updated since
   * (`Sketches.targetRows`; null until they are asked, and once more rows were created or updated
   * than `ROWS_KEPT`)
   */
  rows: TargetRowsOf | null;
  /**
   * How a feature it alone names is drawn, made once (`Sketches.#aloneOf`; null until it is asked,
   * and once the sketch is added again)
   */
  alone: Drawing | null;
  /**
   * How a feature the sketch of a patch or of a move alone names is drawn (`DrawnEdit`), made once
   * for its edit (null until it is asked)
   */
  aloneEdit: { readonly edit: SketchEdit; readonly drawn: DrawnEdit } | null;
}

/**
 * The rows of the target of a sketch, as `Sketches.targetRows` gives them
 *
 * @internal
 */
export interface TargetRows {
  /** The references of the rows of its target, read once (not written) */
  readonly refs: Int32Array;
  /**
   * The rows it names that the changes of the document created or updated since `refs` were read,
   * by their references: a row whose box a write changed, and a row created with an ID of a target
   * given by IDs (at most `ROWS_KEPT`)
   */
  readonly since: ReadonlySet<number>;
}

/** The rows of the target of a sketch, and the rows named they were read for */
interface TargetRowsOf extends TargetRows {
  readonly named: NamedRows;
  readonly since: Set<number>;
}

/**
 * Who is told the targets whose drawing changed: what of them may have changed
 * (`ROW_WRITE_GEOMETRY`, `ROW_WRITE_STYLE`, `ROW_WRITE_STATE`, which the kinds give), and whether
 * their shapes may have changed (the number of their positions: a vertex added drawn, or no
 * longer drawn)
 *
 * @internal
 */
export type SketchesListener = (
  targets: readonly HeldTarget[],
  what: number,
  reshaped: boolean,
) => void;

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

/** Whether two looks hold the same keys with the same values */
function sameStyle(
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

/**
 * The most rows the changes of the document are kept of for the sketches given by IDs, each list
 * apart: the rows to read by their IDs (created, or brought back), the rows said named or not per
 * sketch since its rows were read, and the rows deleted while such a sketch is shown.
 *
 * - Past it, the rows to read, or those said of a sketch, are dropped, and the rows each such
 *   sketch names are read again from the sets of its target when they are next asked (once the
 *   change is told, so a row created or brought back by then is read as it is now).
 * - Past it, the rows deleted are dropped too, and the sketches no longer know which rows a restore
 *   may bring back with their references: from then on, every row a change that creates features
 *   updates (a restore is told so, its rows as updated) is read by its ID, until no sketch given by
 *   IDs is shown or a change replaces the document. So is it from when the rows of such a sketch
 *   are read with an ID of its set that names no row (a row deleted before may come back), and
 *   until then.
 * - A change that replaces the document has the rows of every sketch read again from the sets.
 */
const ROWS_KEPT = 4_096;

/** No look put over a feature */
const NO_OVERLAYS: StyleOverlays = Object.freeze([]);

/** No sketch of vertices that names a feature */
const NO_PLACING: Drawing['placing'] = Object.freeze([]);

/** The bit of each kind, in the kinds of the sketches up to one (`Sketches.#kindsUpTo`) */
const KIND_BITS: Readonly<Record<SketchEdit['kind'], number>> = Object.freeze({
  update: 1,
  placeVertices: 2,
  transform: 4,
});

type TransformEdit = Extract<SketchEdit, { kind: 'transform' }>;
type UpdateEdit = Extract<SketchEdit, { kind: 'update' }>;

/**
 * The looks a sketch puts over its features, in order: those of its patch, then its own (the
 * list before when they hold the same values)
 */
function overlaysOf(sketch: Sketch, before: StyleOverlays | null): StyleOverlays {
  const patch = patchStyleOf(sketch.edit);
  const list = [patch, sketch.style].filter((style) => style !== undefined);
  if (list.length === 0) return NO_OVERLAYS;
  const same =
    before !== null &&
    before.length === list.length &&
    before.every((overlay, i) => sameStyle(overlay, list[i]));
  return same ? before : Object.freeze(list);
}

/** What of the rows of a sketch it may draw otherwise: its kind, and its look */
function whatOf(sketch: Sketch): number {
  return kindOf(sketch.edit).what(sketch.edit) | (sketch.style ? ROW_WRITE_STYLE : 0);
}

/** The look a patch puts over a feature (undefined for none) */
function patchStyleOf(edit: SketchEdit): Readonly<Partial<FeatureStyle>> | undefined {
  return edit.kind === 'update'
    ? (edit.patch.style as Partial<FeatureStyle> | undefined)
    : undefined;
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
  /**
   * The references of the rows the changes of the document created, or brought back, since the
   * rows the sketches given by IDs name were last asked: read by their IDs when they are asked next
   */
  #toRead: number[] = [];
  /**
   * The references of the rows the changes deleted while a sketch given by IDs was shown: a row
   * brought back with its reference (as updated, not created) is read again
   */
  readonly #gone = new Set<number>();
  /**
   * Whether a row deleted may be brought back with no note of it in `#gone` (more were deleted
   * than are kept, or a sketch given by IDs names an ID with no row): every row a change that
   * creates features updates is read by its ID then (`ROWS_KEPT`)
   */
  #goneUnknown = false;
  /** What any sketch shown may draw otherwise (`whatOf` of each), read when they change */
  #whatAny = 0;
  /** Whether any sketch shown may draw shapes of another number of positions */
  #reshapesAny = false;
  /**
   * The kinds of the sketches up to each, from the first (`KIND_BITS`), read when they change: no
   * sketch before one is read once the kinds of those up to it are decided for a feature
   */
  #kindsUpTo = new Uint8Array(0);
  /** The looks of sketches put together over a feature, by the IDs of the sketches */
  readonly #stacked = new Map<string, StackedOverlays>();
  /**
   * The objects made to read a feature as sketches of several kinds draw it (how it is drawn, the
   * sketches applied, their looks put together, and what each kind reads of the row below it,
   * `RowTools.stacking`), counted for the tests: none is made to read a feature one sketch alone
   * names, which is read as it was before the kinds were put together. The work the Store counts
   * (`WorkCounts`) does not hold them
   */
  readonly stackingWork = { objectsMade: 0 };
  /** What `atRow` gives, one object for every call */
  readonly #row: RowSketches = { update: null, transform: null, dragged: false, places: false };

  constructor(deps: SketchesDeps) {
    this.#deps = deps;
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
   * geometry a patch gives): read once each time the sketches change, not per row
   */
  get reshapes(): boolean {
    return this.#reshapesAny;
  }

  /** Whether a sketch puts a look over its features (its own, or that of a patch) */
  get styles(): boolean {
    return (this.#whatAny & ROW_WRITE_STYLE) !== 0;
  }

  /** Whether a sketch puts a visibility or a lock over a feature (that of a patch) */
  get states(): boolean {
    return (this.#whatAny & ROW_WRITE_STATE) !== 0;
  }

  /**
   * The bits of what the sketches put over the rows they draw besides their shapes (their looks,
   * their visibility and their lock): the bits a row that changes the sketch it is drawn with is
   * told with, whichever sketch drew it before and draws it after, so that the drawing reads its
   * look and its state again whatever rule decides which sketch draws it
   */
  #overBits(): number {
    return this.#whatAny & (ROW_WRITE_STYLE | ROW_WRITE_STATE);
  }

  /** Reads again what the sketches shown may draw otherwise, once they changed */
  #readKinds(): void {
    let what = 0;
    let reshaped = false;
    let kinds = 0;
    const entries = this.#entries;
    const upTo = new Uint8Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      what |= whatOf(entry.sketch);
      reshaped ||= reshapes(entry.sketch.edit);
      kinds |= KIND_BITS[entry.sketch.edit.kind];
      upTo[i] = kinds;
    }
    this.#whatAny = what;
    this.#reshapesAny = reshaped;
    this.#kindsUpTo = upTo;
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
   * as being written when the input says so; added again marked, it keeps what was written. A
   * look of the same values as the one before is kept as it was (nothing of the looks is told
   * when the rows it draws are the same). The rows that change the sketch they are drawn with (a
   * sketch added, or added again with other rows) are told with the looks and the states of every
   * sketch (`#overBits`)
   */
  put(input: SketchInput): Sketch {
    const entry = this.#entryOf(input.id);
    const marked = input.isBeingWritten === true;
    const style =
      entry?.sketch.style && sameStyle(entry.sketch.style, input.style)
        ? entry.sketch.style
        : input.style;
    const sketch: Sketch = {
      id: input.id,
      edit: input.edit,
      ...(style !== undefined && { style }),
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
        member: null,
        except: null,
        drag: input.drag ?? null,
        overlays: overlaysOf(sketch, null),
        written: new Set(),
        writtenSet: null,
        named: null,
        rows: null,
        alone: null,
        aloneEdit: null,
      };
      this.#read(added, input);
      this.#entries.push(added);
      this.#readKinds();
      this.#changed([this.#heldOf(added)], whatOf(sketch) | this.#overBits(), reshapes(input.edit));
      return sketch;
    }
    const before = this.#heldOf(entry);
    const reshaped = reshapes(entry.sketch.edit) || reshapes(input.edit);
    const sameOverlays = overlaysOf(sketch, entry.overlays) === entry.overlays;
    const overBefore = this.#overBits();
    let what = whatOf(entry.sketch) | whatOf(sketch);
    entry.overlays = overlaysOf(sketch, entry.overlays);
    const writtenBefore = entry.written.size;
    const exceptBefore = entry.except;
    if (!this.#sameTarget(entry, given)) this.#read(entry, input);
    else if (input.edit.kind === 'transform') entry.except = this.#sameExcept(entry, input.edit);
    if (entry.set !== before.set) entry.named = null;
    else if (entry.except !== exceptBefore) this.#leaveOut(entry);
    entry.given = given;
    entry.drag = input.drag ?? null;
    if (!marked || !entry.sketch.isBeingWritten) this.#forget(entry);
    entry.sketch = sketch;
    entry.alone = null;
    this.#readKinds();
    const after = this.#heldOf(entry);
    // The rows it draws changed (another set, other features left out, the rows written
    // forgotten): they change the sketch they are drawn with, whose looks and states are read
    // again; with the same rows, looks of the same values tell nothing of the looks
    const sameRows =
      before.set === after.set &&
      exceptBefore === entry.except &&
      writtenBefore === entry.written.size;
    if (!sameRows) what |= overBefore | this.#overBits();
    else if (sameOverlays) what &= ~ROW_WRITE_STYLE;
    // Another set, or other features left out: every feature of both is told
    const targets: HeldTarget[] =
      before.set !== after.set
        ? [
            { set: before.set, except: null, byRows: before.byRows },
            { set: after.set, except: null, byRows: after.byRows },
          ]
        : [
            exceptBefore === entry.except
              ? after
              : { set: after.set, except: null, byRows: after.byRows },
          ];
    this.#changed(targets, what, reshaped);
    return sketch;
  }

  /**
   * Removes a sketch: its features are drawn without it
   *
   * @returns False when no sketch has this ID
   */
  remove(id: string): boolean {
    const at = this.#entries.findIndex((entry) => entry.sketch.id === id);
    if (at < 0) return false;
    const [entry] = this.#entries.splice(at, 1);
    if (this.#entries.length === 0) this.#forgetRows();
    const over = this.#overBits();
    this.#readKinds();
    // The features written since the mark are drawn as the document holds them already (they
    // were told when they were written); the others change the sketch they are drawn with
    this.#changed([this.#heldOf(entry)], whatOf(entry.sketch) | over, reshapes(entry.sketch.edit));
    return true;
  }

  /** Marks a sketch as being written (the moves it shows are being written) */
  markBeingWritten(id: string): void {
    const entry = this.#entryOf(id);
    if (!entry || entry.sketch.isBeingWritten) return;
    entry.sketch = { ...entry.sketch, isBeingWritten: true };
  }

  /**
   * Reads a change of the document: the rows whose shape it wrote are drawn as the document holds
   * them from then on, for each sketch marked as being written (for a sketch of a drag, the rows
   * the changes of its operation updated that it names). What was written is kept by the
   * references of the rows: a change that replaces the document forgets it, and the rows a change
   * deletes are taken out of it, so that a reference taken again by another feature is not read
   * as the feature written. For the sketches given by IDs, the rows it creates, and the rows it
   * brings back with their references (told as updated), are read by their IDs when the rows the
   * sketches name are next asked (`namesRow`), and the rows it deletes are named by none; a change
   * that replaces the document has those rows read again from the sets. A sketch of a set of rows
   * reads none of them (its set tells its rows). The change itself tells what it changed in the
   * document, so the listeners are told only the rows written while a sketch puts looks or states
   * over rows: those rows change the sketch they are drawn with, and their looks and states are
   * told (`#overBits`), which the change does not tell
   */
  noteChange(change: SketchChange): void {
    let read = false;
    const over = this.#overBits();
    let written: number[] | null = null;
    const entries = this.#entries;
    if (change.reset) {
      this.#forgetRows();
      for (const entry of entries) {
        if (entry.written.size > 0) read = true;
        this.#forget(entry);
        entry.named = null;
      }
    }
    const marked = entries.filter(
      (entry) =>
        entry.sketch.isBeingWritten &&
        (entry.drag === null || entry.drag.operationId === change.operationId),
    );
    // The rows created or updated, for the rows of the targets read (`targetRows`)
    const touched: Int32Array[] | null =
      !change.reset && entries.some((entry) => entry.rows !== null) ? [] : null;
    for (const layer of change.layers()) {
      touched?.push(layer.created, layer.updated);
      if (!change.reset && entries.length > 0 && this.#noteRows(layer, change)) read = true;
      if (marked.length === 0 || layer.updated.length === 0) continue;
      read = true;
      this.#readCreated();
      for (const entry of marked) {
        const named = this.#namedOf(entry);
        const any = entry.drag !== null;
        for (const ref of layer.updated) {
          if (!named.has(ref) || entry.written.has(ref)) continue;
          if (any || layer.wroteShape(ref)) {
            entry.written.add(ref);
            entry.writtenSet = null;
            if (over !== 0) {
              written ??= [];
              written.push(ref);
            }
          }
        }
      }
    }
    if (touched) this.#noteTouched(touched);
    if (written) {
      // The rows written are drawn as the document holds them, or by the sketch before: the change
      // tells their shapes, and their looks and states are told here
      this.#changed(
        [{ set: this.#deps.setOfRows(Int32Array.from(written)), except: null, byRows: true }],
        over,
        false,
      );
    } else if (read) this.#revision++;
  }

  /**
   * Notes the rows a change created, deleted and brought back in a layer, for the sketches given by
   * IDs (`ROWS_KEPT`): the rows created and brought back are read when the rows named are next
   * asked, and a row deleted is named by none of them; and a row deleted is written by no sketch
   *
   * @returns Whether a row a write wrote was deleted
   */
  #noteRows(layer: SketchLayerChange, change: SketchChange): boolean {
    let read = false;
    const { created, updated, deleted } = layer;
    for (const entry of this.#entries) {
      for (let i = 0; i < deleted.length; i++) {
        if (entry.written.delete(deleted[i])) {
          entry.writtenSet = null;
          read = true;
        }
      }
    }
    const byIds = this.#entries.filter((entry) => entry.member === null);
    if (byIds.length === 0) {
      this.#forgetRows();
      return read;
    }
    const toRead = this.#toRead;
    const gone = this.#gone;
    for (let i = 0; i < created.length; i++) {
      toRead.push(created[i]);
      gone.delete(created[i]);
    }
    if (this.#goneUnknown && change.createsFeatures !== false) {
      // Any row updated may be one brought back
      for (let i = 0; i < updated.length; i++) {
        gone.delete(updated[i]);
        toRead.push(updated[i]);
      }
    } else if (gone.size > 0) {
      for (let i = 0; i < updated.length; i++) if (gone.delete(updated[i])) toRead.push(updated[i]);
    }
    for (let i = 0; i < deleted.length; i++) {
      const ref = deleted[i];
      gone.add(ref);
      for (const entry of byIds) entry.named?.set(ref, false, false);
    }
    // Past the rows kept, a sketch reads its rows again from its sets
    for (const entry of byIds) if ((entry.named?.size ?? 0) > ROWS_KEPT) entry.named = null;
    if (gone.size > ROWS_KEPT) {
      gone.clear();
      this.#goneUnknown = true;
    }
    if (toRead.length > ROWS_KEPT) {
      for (const entry of byIds) entry.named = null;
      this.#toRead = [];
    }
    return read;
  }

  /**
   * Notes the rows a change created or updated that the target of each sketch whose rows were read
   * names (`targetRows`): the work is that of those rows, and the rows created are read by their
   * IDs as `namesRow` reads them. Past `ROWS_KEPT`, the rows of its target are read again when they
   * are next asked
   */
  #noteTouched(touched: readonly Int32Array[]): void {
    const read = this.#entries.filter(({ rows, named }) => rows !== null && rows.named === named);
    if (read.length === 0) return;
    this.#readCreated();
    for (const entry of read) {
      const rows = entry.rows as TargetRowsOf;
      // The rows named were read again (more were kept than `ROWS_KEPT`): so are the rows
      if (rows.named !== entry.named) {
        entry.rows = null;
        continue;
      }
      for (const refs of touched) {
        for (let i = 0; i < refs.length; i++) if (rows.named.has(refs[i])) rows.since.add(refs[i]);
      }
      if (rows.since.size > ROWS_KEPT) entry.rows = null;
    }
  }

  /** Forgets the rows of the changes kept for the sketches given by IDs */
  #forgetRows(): void {
    this.#toRead = [];
    this.#gone.clear();
    this.#goneUnknown = false;
  }

  /**
   * Reads the rows created or brought back since the rows named were last asked, each by its ID
   * once, for the sketches given by IDs whose rows named were read: such a sketch names the row
   * when its set names its feature now (the work is that of those rows; none is read when no such
   * sketch is shown). A sketch that kept more rows than `ROWS_KEPT` reads its rows again from its
   * sets when they are next asked
   */
  #readCreated(): void {
    const toRead = this.#toRead;
    if (toRead.length === 0) return;
    this.#toRead = [];
    const entries = this.#entries.filter((entry) => entry.named !== null && entry.member === null);
    if (entries.length === 0) return;
    for (const ref of toRead) {
      const id = this.#deps.idOf(ref);
      for (const entry of entries) {
        entry.named?.set(
          ref,
          id !== undefined && entry.set.has(id),
          id !== undefined && entry.except?.has(id) === true,
        );
      }
    }
    for (const entry of entries) if ((entry.named?.size ?? 0) > ROWS_KEPT) entry.named = null;
  }

  /**
   * Whether a sketch names the row of a reference, whether its write wrote it or not: answered
   * from the references of the rows each names, without an ID read (a sketch of a set of rows asks
   * its set; for a sketch given by IDs, only the rows created or brought back since it was last
   * asked are read, by their IDs)
   */
  namesRow(ref: number): boolean {
    const entries = this.#entries;
    if (entries.length === 0) return false;
    if (this.#toRead.length > 0) this.#readCreated();
    for (let i = 0; i < entries.length; i++) if (this.#namedOf(entries[i]).has(ref)) return true;
    return false;
  }

  /**
   * The operation a feature is drawn with: that of the sketch that moves it added last that names
   * it, null when none does or when the write of that sketch wrote its shape
   *
   * @param ref - The reference of its row, when the caller has it (read from the ID otherwise)
   */
  transformOf(featureId: string, ref?: number): TransformOperation | null {
    const transform = this.#drawing(featureId, ref)?.transform;
    return transform ? (transform.sketch.edit as TransformEdit).operation : null;
  }

  /**
   * The vertices of a feature placed: those of every sketch of vertices that names it (for one
   * vertex, that of the sketch added last; none of a sketch whose write wrote it, nor of a sketch
   * before it for the vertices it places); null when none is placed, and when the patch applied to
   * it gives a geometry
   */
  placesOf(featureId: string, ref?: number): readonly VertexPlace[] | null {
    const drawing = this.#drawing(featureId, ref);
    return drawing ? this.#placesOf(featureId, drawing) : null;
  }

  /**
   * How a feature is drawn: the patch, the vertices placed (`placesOf`) and the operation
   * (`transformOf`) applied to it, one of each kind; null when none applies
   */
  drawnEditOf(featureId: string, ref?: number): DrawnEdit | null {
    const drawing = this.#drawing(featureId, ref);
    if (!drawing) return null;
    if (drawing.only) return this.#aloneEditOf(drawing.only, featureId);
    const { update, transform } = drawing;
    const places = this.#placesOf(featureId, drawing);
    if (!update && !transform && !places) return null;
    const edit: {
      update?: FeaturePatch;
      places?: readonly VertexPlace[];
      transform?: TransformOperation;
    } = {};
    if (update) edit.update = (update.sketch.edit as UpdateEdit).patch;
    if (places) edit.places = places;
    if (transform) edit.transform = (transform.sketch.edit as TransformEdit).operation;
    this.stackingWork.objectsMade += 1;
    return edit;
  }

  /**
   * How a feature one sketch alone names is drawn: for a sketch of a patch or of a move, one record
   * made once for its edit; for a sketch of vertices, its placements of the feature (one record, as
   * before the kinds were put together)
   */
  #aloneEditOf(entry: Entry, featureId: string): DrawnEdit | null {
    const { edit } = entry.sketch;
    if (edit.kind === 'placeVertices') {
      const places = entry.places?.get(featureId);
      return places ? { places } : null;
    }
    if (entry.aloneEdit?.edit !== edit) {
      const drawn: DrawnEdit =
        edit.kind === 'update' ? { update: edit.patch } : { transform: edit.operation };
      entry.aloneEdit = { edit, drawn: Object.freeze(drawn) };
    }
    return entry.aloneEdit.drawn;
  }

  /**
   * The looks the sketches applied to a feature put over it, in order (`drawnEditOf`): those of
   * the sketch of a patch, of the sketches of vertices in the order they were added, then of the
   * sketch that moves it; the list of a sketch itself when one alone gives looks, one list per set
   * of sketches otherwise, kept while their looks are kept; none when none gives any
   */
  overlaysOf(featureId: string, ref?: number): StyleOverlays {
    const drawing = this.#drawing(featureId, ref);
    if (!drawing) return NO_OVERLAYS;
    if (drawing.only) return drawing.only.overlays;
    const giving = this.#applied(featureId, drawing).filter((entry) => entry.overlays.length > 0);
    // The sketches applied, and those of them that give looks
    this.stackingWork.objectsMade += 2;
    if (giving.length === 0) return NO_OVERLAYS;
    if (giving.length === 1) return giving[0].overlays;
    const ids = giving.map((entry) => entry.sketch.id);
    const key = ids.join('\u0000');
    this.stackingWork.objectsMade += 1;
    const known = this.#stacked.get(key);
    if (known?.parts.every((part, i) => part === giving[i].overlays)) return known.list;
    const parts = giving.map((entry) => entry.overlays);
    const list = Object.freeze(parts.flat());
    this.#stacked.set(key, { ids, parts, list });
    // Its parts, the list and what is kept of it
    this.stackingWork.objectsMade += 3;
    return list;
  }

  /**
   * The looks of their own the sketches applied to a feature put over it (`drawnEditOf`), in the
   * order of `overlaysOf`, merged (a key given as undefined kept): undefined when none gives one,
   * the look of a sketch itself when one alone gives one
   */
  styleOf(featureId: string, ref?: number): Readonly<Partial<FeatureStyle>> | undefined {
    const drawing = this.#drawing(featureId, ref);
    if (!drawing) return undefined;
    if (drawing.only) return drawing.only.sketch.style;
    let style: Readonly<Partial<FeatureStyle>> | undefined;
    // The sketches applied
    this.stackingWork.objectsMade += 1;
    for (const entry of this.#applied(featureId, drawing)) {
      const own = entry.sketch.style;
      if (!own) continue;
      // A key a later look gives as undefined stays, so that it removes the key of the document
      if (style) this.stackingWork.objectsMade += 1;
      style = style ? { ...style, ...own } : own;
    }
    return style;
  }

  /**
   * The looks the sketches put over their features, each list once: those of each sketch, and those
   * of the sketches put together that are kept (a list made of looks no longer shown is let go of)
   */
  *overlays(): IterableIterator<StyleOverlays> {
    for (const entry of this.#entries) if (entry.overlays.length > 0) yield entry.overlays;
    for (const [key, stacked] of this.#stacked) {
      const current = stacked.ids.every(
        (id, i) => this.#entryOf(id)?.overlays === stacked.parts[i],
      );
      if (current) yield stacked.list;
      else this.#stacked.delete(key);
    }
  }

  /**
   * The sketches applied to a feature, in the order of their kinds (the patch, the vertices placed,
   * the move) and within a kind in the order they were added: those of vertices that place a vertex
   * of it (their write did not write it, and no sketch of vertices added after them places every
   * vertex they place), unless the patch gives a geometry
   */
  #applied(featureId: string, drawing: Drawing): Entry[] {
    const out: Entry[] = [];
    if (drawing.update) out.push(drawing.update);
    if (this.#placesOf(featureId, drawing)) {
      const { placing } = drawing;
      for (let at = 0; at < placing.length; at++) {
        if (!placing[at].wrote && this.#placesOne(featureId, placing, at)) {
          out.push(placing[at].entry);
        }
      }
    }
    if (drawing.transform) out.push(drawing.transform);
    return out;
  }

  /**
   * Whether a sketch of vertices that names a feature places one of its vertices: one that none of
   * the sketches of vertices added after it places (whether their write wrote it or not)
   *
   * @param at - The index of the sketch in `placing`
   */
  #placesOne(featureId: string, placing: Drawing['placing'], at: number): boolean {
    const own = placing[at].entry.places?.get(featureId) ?? [];
    return own.some((place) => {
      for (let later = at + 1; later < placing.length; later++) {
        const theirs = placing[later].entry.places?.get(featureId) ?? [];
        if (theirs.some((other) => samePlace(other, place))) return false;
      }
      return true;
    });
  }

  /**
   * The vertices of a feature placed by the sketches of vertices that name it, in the order they
   * were added (for one vertex, that of the sketch added last): a sketch whose write wrote the
   * feature places none, and takes the vertices it places from the sketches before it. The list of
   * the sketch itself when one alone names it; null when none is placed, and when the patch applied
   * to it gives a geometry (the vertices are named on the geometry the document holds)
   */
  #placesOf(featureId: string, drawing: Drawing): readonly VertexPlace[] | null {
    const { placing, update } = drawing;
    if (placing.length === 0) return null;
    if (update && (update.sketch.edit as UpdateEdit).patch.geometry !== undefined) return null;
    if (placing.length === 1) {
      return placing[0].wrote ? null : (placing[0].entry.places?.get(featureId) ?? null);
    }
    const out: VertexPlace[] = [];
    this.stackingWork.objectsMade += 1;
    for (const { entry, wrote } of placing) {
      for (const place of entry.places?.get(featureId) ?? []) {
        const at = out.findIndex((other) => samePlace(other, place));
        if (at >= 0) out.splice(at, 1);
        if (!wrote) out.push(place);
      }
    }
    return out.length > 0 ? out : null;
  }

  /**
   * Whether a sketch draws a feature: a sketch of one kind at least is applied to it (one names it,
   * and the write of the sketch of its kind added last that names it did not write its shape), a
   * sketch of vertices only when a vertex is placed (`placesOf`: not when the sketches after it
   * place all its vertices, nor under a patch that gives a geometry)
   */
  draws(featureId: string, ref?: number): boolean {
    const drawing = this.#drawing(featureId, ref);
    if (!drawing) return false;
    return (
      drawing.update !== null ||
      drawing.transform !== null ||
      this.#placesOf(featureId, drawing) !== null
    );
  }

  /**
   * Whether the patch applied to a feature gives it a geometry, the patch of a sketch other than
   * that of a drag of the select mode that goes on (one not marked as being written): the vertices
   * of the feature are not named on the geometry the document holds then
   */
  patchesGeometry(featureId: string, ref?: number): boolean {
    const update = this.#drawing(featureId, ref)?.update;
    if (!update || (update.sketch.edit as UpdateEdit).patch.geometry === undefined) return false;
    return update.drag === null || update.sketch.isBeingWritten;
  }

  /**
   * The sketches applied to a feature: of each kind, the one added last that names it, none of a
   * kind whose sketch added last that names it wrote it (one added before is not applied in its
   * place); every sketch of vertices that names it. Null when none is applied. The reference of
   * its row is read once, when a sketch asks it
   */
  #drawing(featureId: string, ref: number | undefined): Drawing | null {
    const entries = this.#entries;
    const kindsUpTo = this.#kindsUpTo;
    let row = ref;
    let rowRead = ref !== undefined;
    /** The kinds decided (`KIND_BITS`): the patch and the move, one sketch of each */
    let decided = 0;
    let update: Entry | null = null;
    let transform: Entry | null = null;
    /** The sketch of vertices added last that names it, and whether its write wrote it */
    let placed: Entry | null = null;
    let placedWrote = false;
    /** The sketches of vertices that name it, from the last, once two do (null until then) */
    let placing: { entry: Entry; wrote: boolean }[] | null = null;
    /** The sketch added last that names it, whether its write wrote it, how many name it */
    let last: Entry | null = null;
    let lastWrote = false;
    let named = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      // No sketch up to this one is of a kind still to decide (a sketch of vertices never is)
      if ((kindsUpTo[i] & ~decided) === 0) break;
      const entry = entries[i];
      const { kind } = entry.sketch.edit;
      const bit = KIND_BITS[kind];
      if ((decided & bit) !== 0) continue;
      if (kind === 'placeVertices' && !entry.places?.has(featureId)) continue;
      if (!rowRead && (entry.member || entry.written.size > 0)) {
        row = this.#deps.rowOf(featureId);
        rowRead = true;
      }
      if (!this.#namesAt(entry, featureId, row)) continue;
      const wrote = row !== undefined && entry.written.has(row);
      named += 1;
      if (named === 1) {
        last = entry;
        lastWrote = wrote;
      }
      if (kind === 'update') {
        decided |= bit;
        if (!wrote) update = entry;
      } else if (kind === 'transform') {
        decided |= bit;
        if (!wrote) transform = entry;
      } else if (!placed) {
        placed = entry;
        placedWrote = wrote;
      } else {
        if (!placing) {
          placing = [{ entry: placed, wrote: placedWrote }];
          this.stackingWork.objectsMade += 2;
        }
        placing.push({ entry, wrote });
        this.stackingWork.objectsMade += 1;
      }
    }
    // One sketch alone names it: read as it was before the kinds were put together
    if (named <= 1) return last && !lastWrote ? this.#aloneOf(last) : null;
    if (!placing && placed) {
      placing = [{ entry: placed, wrote: placedWrote }];
      this.stackingWork.objectsMade += 2;
    }
    if (!update && !transform && !placing?.some(({ wrote }) => !wrote)) return null;
    this.stackingWork.objectsMade += 1;
    return {
      update,
      transform,
      placing: placing ? placing.reverse() : NO_PLACING,
      only: null,
    };
  }

  /** How a feature one sketch alone names is drawn, made once for the sketch */
  #aloneOf(entry: Entry): Drawing {
    if (entry.alone) return entry.alone;
    const { kind } = entry.sketch.edit;
    entry.alone = Object.freeze({
      update: kind === 'update' ? entry : null,
      transform: kind === 'transform' ? entry : null,
      placing:
        kind === 'placeVertices'
          ? Object.freeze([Object.freeze({ entry, wrote: false })])
          : NO_PLACING,
      only: entry,
    });
    return entry.alone;
  }

  /**
   * Reads the rows a sketch leaves out again, once other features are left out: its rows read
   * stay, and those created or deleted since are read again by their IDs
   */
  #leaveOut(entry: Entry): void {
    entry.named?.leaveOut(this.#exceptRows(entry));
  }

  /**
   * The rows a sketch leaves out: for a sketch named by its rows (a drag of the select mode),
   * whether the set of rows it leaves out holds a row, by the reference alone (a row taken out,
   * deleted and restored is left out still); the rows of the features it leaves out otherwise,
   * read from their set as they are
   */
  #exceptRows(entry: Entry): Int32Array | ((ref: number) => boolean) | null {
    if (!entry.except) return null;
    const byRows = entry.member ? this.#deps.rowMembership?.(entry.except) : null;
    return byRows ?? this.#deps.rowsOf(entry.except);
  }

  /**
   * Whether a sketch names a feature: by the reference of its row for a set of rows (`member`, the
   * features it leaves out read from their rows), by its ID otherwise (its set holds it, and it
   * does not leave it out)
   *
   * @param ref - The reference of its row, when the caller has it (read from the ID otherwise)
   */
  #names(entry: Entry, featureId: string, ref?: number): boolean {
    return this.#namesAt(
      entry,
      featureId,
      entry.member ? (ref ?? this.#deps.rowOf(featureId)) : ref,
    );
  }

  /** Whether a sketch names a feature, the reference of its row given (undefined for none) */
  #namesAt(entry: Entry, featureId: string, row: number | undefined): boolean {
    if (entry.member) return row !== undefined && this.#namedOf(entry).has(row);
    return entry.set.has(featureId) && !entry.except?.has(featureId);
  }

  /**
   * The references of the rows a sketch names, read once from its sets (`rowsOf`, without an ID
   * read for a set of rows) until its target changes or a change replaces the document
   */
  #namedOf(entry: Entry): NamedRows {
    if (entry.named) return entry.named;
    let rows: Int32Array | ((ref: number) => boolean) | null = entry.member;
    if (!rows) {
      const refs = this.#deps.rowsOf(entry.set);
      // An ID of its set names no row: a row deleted before may be brought back (`ROWS_KEPT`)
      if (refs.length < entry.set.count()) this.#goneUnknown = true;
      rows = refs;
    }
    entry.named = new NamedRows(rows, this.#exceptRows(entry));
    return entry.named;
  }

  /** Forgets what the write of a sketch wrote */
  #forget(entry: Entry): void {
    entry.written.clear();
    entry.writtenSet = null;
  }

  /**
   * The targets of the sketches as they hold them, those the write of each wrote left out: what a
   * change that may change how any of their features is drawn tells
   */
  held(): HeldTarget[] {
    return this.#entries.map((entry) => this.#heldOf(entry));
  }

  /**
   * The target of a sketch as it holds it: its set, but the features left out or written (the
   * rows written as a set of their references, made once until they change)
   */
  #heldOf(entry: Entry): HeldTarget {
    if (entry.written.size > 0) {
      entry.writtenSet ??= this.#deps.setOfRows(Int32Array.from(entry.written));
    }
    return {
      set: entry.set,
      except: eitherOf(entry.except, entry.written.size === 0 ? null : entry.writtenSet),
      byRows: entry.member !== null,
    };
  }

  /**
   * The sketches applied to the row of a reference, read from the references of the rows each
   * sketch names, without an ID read (the rows created since are read as `namesRow` reads them):
   * of the patch and of the move, the sketch added last that names it, none when its write wrote
   * the row (one added before is not applied in its place); whether a sketch of vertices whose
   * write did not write the row names it (none under a patch that gives a geometry). The locks are
   * not read here. The same object is given at each call: read it before the next
   */
  atRow(ref: number): RowSketches {
    const out = this.#row;
    out.update = out.transform = null;
    out.dragged = out.places = false;
    const entries = this.#entries;
    if (this.#toRead.length > 0) this.#readCreated();
    let decided = 0;
    for (let i = entries.length - 1; i >= 0 && (this.#kindsUpTo[i] & ~decided) !== 0; i--) {
      const entry = entries[i];
      const { edit } = entry.sketch;
      const bit = KIND_BITS[edit.kind];
      if ((decided & bit) !== 0 || !this.#namedOf(entry).has(ref)) continue;
      const wrote = entry.written.has(ref);
      if (edit.kind === 'placeVertices' && wrote) continue;
      decided |= bit;
      if (wrote) continue;
      if (edit.kind === 'update') out.update = edit;
      else if (edit.kind === 'placeVertices') out.places = true;
      else {
        out.transform = entry.sketch;
        out.dragged = entry.drag !== null;
      }
    }
    if (out.update?.patch.geometry !== undefined) out.places = false;
    return out;
  }

  /**
   * The features the sketches of the drags of the select mode that move them name, read from their
   * sets as they are asked (each once when they are iterated), those they leave out left out
   */
  dragTransformTargets(): IdSet {
    const drags = this.#entries.filter(
      ({ drag, sketch }) => drag !== null && sketch.edit.kind === 'transform',
    );
    const has = (id: string): boolean => drags.some((entry) => this.#names(entry, id));
    function* list(): Generator<string, undefined> {
      const seen = new Set<string>();
      for (const { set } of drags) {
        for (const id of set.iterate()) if (!seen.has(id) && has(id) && seen.add(id)) yield id;
      }
      return undefined;
    }
    return idSetView(setView(has, list));
  }

  /**
   * The references of the rows of the target of a sketch, without an ID read: those read for the
   * rows it names (`namesRow`) for a target given by IDs, and the rows of its set for a set of rows;
   * and the rows it names that the changes created or updated since (`TargetRows.since`, kept up to
   * `ROWS_KEPT`). The same object while the rows it names are not read again (its target changed,
   * or a change replaced the document) and no more rows than `ROWS_KEPT` were created or updated,
   * however its edit changes; the features it leaves out are not told (null for no sketch of this
   * ID)
   */
  targetRows(id: string): TargetRows | null {
    const entry = this.#entryOf(id);
    if (!entry) return null;
    const named = this.#namedOf(entry);
    if (entry.rows?.named !== named) {
      entry.rows = { named, refs: named.refs ?? this.#deps.rowsOf(entry.set), since: new Set() };
    }
    return entry.rows;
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
      entry.member = this.#deps.rowMembership?.(entry.set) ?? null;
      entry.except = exceptOf(edit.target);
      return;
    }
    const read = kindOf(edit).read(edit);
    entry.set = read.ids;
    // A set given by an extension names its features by their IDs, as its set answers `has`
    entry.member = input.drag ? (this.#deps.rowMembership?.(entry.set) ?? null) : null;
    entry.places = read.places;
    if (edit.kind === 'transform' && Array.isArray(edit.target)) {
      entry.copied = [...(edit.target as readonly string[])];
    }
  }

  /** Tells the listeners the targets whose drawing changed (the sets themselves, not copied) */
  #changed(targets: readonly HeldTarget[], what: number, reshaped: boolean): void {
    this.#revision++;
    for (const listener of this.#listeners) listener(targets, what, reshaped);
  }
}
