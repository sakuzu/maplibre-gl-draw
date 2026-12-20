// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The entry of the writes of the layer over the Store: the one place that writes to the Store
 *
 * Every write of the layer to the Store goes through a method of the entry, which calls the
 * Store, counts the write the Store applied, and stops the write of the layer when the Store
 * refused its write (`RefusedWrite`). The entry holds the transactions of the layer on the Store
 * (how deep they are and their source), the writes refused and the transaction that stops at a
 * refusal, the layers being deleted, what the writes of the layer wrote since the last change of
 * the Store arrived, and what the transaction open marks (the rows whose geometries it writes
 * whole).
 */

import { DrawError } from '../../../shared/errors.js';
import type {
  LayerRowOptions,
  NewRows,
  Store as RowStore,
  RowValues,
  StoreGroup,
  StoreTransactOptions,
} from '../../../store/built-in/types.js';
import type { FileData, Metadata, UpdateSource } from '../../../store/types.js';
import { newRowPlaces, notePlaceBefore, type RowPlaces } from './row-places.js';

/**
 * What a write of the layer throws inside itself when the Store refuses one of its writes (a
 * write of the Store that returns false): the write of the layer stops there, keeps and tells
 * what the Store applied before it, and returns false
 */
export class RefusedWrite extends Error {
  constructor() {
    super('The Store refused a write');
  }
}

/** A layer of the Store, as it is written */
type StoredLayer = Parameters<RowStore['createLayer']>[0];

/**
 * What the layer wrote to rows as columns since the last change of the Store arrived: those rows
 * are read from the change, whatever the layer wrote to them in the words of the features before
 * or after
 */
interface ColumnWrites {
  /** The rows written */
  readonly rows: Set<number>;
  /** Those brought back (a deletion written 0), read as created */
  readonly broughtBack: Set<number>;
  /** Where those whose place was written were before the first write of it */
  readonly places: RowPlaces;
}

/** The entry of the writes of the layer over a Store of rows to it (see the head of the file) */
export class StoreEntry {
  readonly #store: RowStore;

  /** How deep the transactions of the layer on the Store are */
  #depth = 0;
  #source: UpdateSource = 'local';
  /** Whether a transaction of the layer on the Store is being opened */
  #opening = false;
  /** Whether the transaction opened is the outermost one of the Store */
  #openedOutermost = false;
  /** The source of the last outermost transaction of the Store */
  #lastOuterSource: UpdateSource | null = null;
  /**
   * Whether the transaction of the layer open writes whole geometries (see
   * `DocumentOperations.markWholeGeometry`): noted with its change
   */
  #wholeGeometry = false;
  /** The rows the transaction open wrote whole geometries of (see `markWholeGeometry`) */
  readonly #wholeRows: Int32Array[] = [];

  /** How many writes of the Store were refused */
  #refusals = 0;
  /** How many writes of the Store applied */
  #applied = 0;
  /**
   * The transaction that stops at the first write the Store refuses (see `untilRefused`): the
   * number of the refusals when it started
   */
  #stopScope: { readonly mark: number } | null = null;

  /**
   * The layers being deleted (see `setLayersBeingDeleted`), and how deep the writes of their
   * deletion are, which the mark does not refuse
   */
  #layersBeingDeleted: ReadonlySet<string> | null = null;
  #deletionDepth = 0;

  /** Whether the layer wrote to the Store since its last change arrived */
  #wroteRows = false;
  /** What the writes of the layer touched since the last change of the Store arrived */
  #ownRows = new Set<number>();
  /** What the layer wrote to rows as columns since then (null for none) */
  #columnWrites: ColumnWrites | null = null;
  #ownLayers = new Set<string>();
  #ownGroups = new Set<string>();
  #ownFiles = new Set<string>();
  #ownMetadata = false;
  #ownOrder = false;

  constructor(store: RowStore) {
    this.#store = store;
  }

  // ==========================================================================
  // The transactions of the layer on the Store
  // ==========================================================================

  /** How deep the transactions of the layer on the Store are (0 outside them) */
  get depth(): number {
    return this.#depth;
  }

  /** The source of the transaction of the layer on the Store open, or of the last one */
  get source(): UpdateSource {
    return this.#source;
  }

  /** The source of the last outermost transaction of the Store (null before the first) */
  get lastOuterSource(): UpdateSource | null {
    return this.#lastOuterSource;
  }

  /**
   * Runs `fn` in a transaction of the Store, folding into one of the Store already open: inside
   * a transaction of the layer, into that one; inside a transaction of the Store opened from
   * elsewhere, into it under its source
   */
  transact<T>(fn: () => T, source: UpdateSource, options?: StoreTransactOptions): T {
    if (this.#depth > 0) return this.#store.transact(fn, this.#source, options);
    const run = (): T => {
      this.#opening = false;
      this.#depth += 1;
      try {
        return fn();
      } finally {
        this.#depth -= 1;
      }
    };
    this.#opening = true;
    this.#openedOutermost = false;
    this.#source = source;
    try {
      return this.#store.transact(run, source, options);
    } catch (error) {
      const nested =
        this.#opening &&
        error instanceof DrawError &&
        error.code === 'invalidState' &&
        this.#lastOuterSource !== null &&
        this.#lastOuterSource !== source;
      if (!nested) {
        this.#opening = false;
        throw error;
      }
      // Inside a transaction of the Store opened from elsewhere: the writes fold into it
      this.#opening = false;
      this.#source = this.#lastOuterSource as UpdateSource;
      return this.#store.transact(run, this.#source, options);
    } finally {
      this.#opening = false;
      // The change of an outermost transaction has been told: its mark goes with it
      if (this.#openedOutermost) {
        this.#wholeGeometry = false;
        this.#wholeRows.length = 0;
      }
    }
  }

  /** The Store starts an outermost transaction (as it asks for the values before it), of a source */
  outerTransactionStarts(source: UpdateSource): void {
    this.#lastOuterSource = source;
  }

  /**
   * Whether the outermost transaction the Store starts is the one the layer is opening: it is
   * then marked as opened outermost
   */
  openedAsOutermost(): boolean {
    if (!this.#opening) return false;
    this.#openedOutermost = true;
    return true;
  }

  /**
   * Whether the outermost transaction of the layer that ended folded into a transaction of the
   * Store opened from elsewhere, and wrote in it: its change comes when that transaction ends
   */
  wroteInOuterTransaction(): boolean {
    return !this.#openedOutermost && this.#wroteRows;
  }

  /**
   * Whether the transaction of the layer open is the outermost one of the Store: one that folded
   * into a transaction opened from elsewhere is not
   */
  get outermostOpen(): boolean {
    return this.#depth > 0 && this.#openedOutermost;
  }

  /** Marks the transaction open as one that writes whole geometries (see `markWholeGeometry`) */
  markWholeGeometry(rows?: Int32Array): void {
    if (this.#depth === 0) return;
    if (rows === undefined) this.#wholeGeometry = true;
    else if (rows.length > 0) this.#wholeRows.push(rows.slice());
  }

  /** Whether the transaction writes whole geometries, the mark taken off */
  takeWholeGeometry(): boolean {
    const whole = this.#wholeGeometry;
    this.#wholeGeometry = false;
    return whole;
  }

  /** The rows the transaction wrote whole geometries of, taken */
  takeWholeRows(): Int32Array[] {
    return this.#wholeRows.splice(0);
  }

  // ==========================================================================
  // The writes the Store refuses
  // ==========================================================================

  /** How many writes of the Store were refused */
  get refusals(): number {
    return this.#refusals;
  }

  /** How many writes of the Store applied */
  get applied(): number {
    return this.#applied;
  }

  /** Stops the write of the layer under way: the Store refused one of its writes */
  #refuse(): never {
    this.#refusals += 1;
    throw new RefusedWrite();
  }

  /**
   * Runs one write of the layer: false when the Store refused one of its writes (what it applied
   * before is kept and told), or when the transaction that stops at a refusal has stopped
   */
  attempt(run: () => void): boolean {
    if (this.#stopped()) return false;
    const mark = this.#refusals;
    try {
      run();
    } catch (error) {
      if (!(error instanceof RefusedWrite)) throw error;
    }
    return this.#refusals === mark;
  }

  /**
   * Runs `run` as one transaction that stops at the first write the Store refuses: the writes of
   * the layer after it are not written. Null once a write was refused
   */
  untilRefused<T>(run: () => T): T | null {
    if (this.#stopped()) return null;
    const outer = this.#stopScope;
    const scope = { mark: this.#refusals };
    this.#stopScope = scope;
    try {
      const value = run();
      return this.#refusals === scope.mark ? value : null;
    } catch (error) {
      if (error instanceof RefusedWrite) return null;
      throw error;
    } finally {
      this.#stopScope = outer;
    }
  }

  /** Whether the transaction that stops at a refusal has stopped */
  #stopped(): boolean {
    return this.#stopScope !== null && this.#refusals !== this.#stopScope.mark;
  }

  /** A write of the Store: applied, or the write of the layer stops */
  #stored(applied: boolean): void {
    if (!applied) this.#refuse();
    this.#applied += 1;
  }

  // ==========================================================================
  // The layers being deleted
  // ==========================================================================

  /** Sets the layers being deleted (see `DocumentOperations.setLayersBeingDeleted`) */
  setLayersBeingDeleted(ids: ReadonlySet<string> | null): void {
    this.#layersBeingDeleted = ids;
  }

  /** Runs the writes of the deletion of layers, which the mark does not refuse */
  asLayerDeletion<T>(fn: () => T): T {
    this.#deletionDepth += 1;
    try {
      return fn();
    } finally {
      this.#deletionDepth -= 1;
    }
  }

  isLayerBeingDeleted(id: string): boolean {
    return this.#layersBeingDeleted?.has(id) === true;
  }

  /**
   * Stops the write of the layer under way, as a refusal of the Store, when it touches a layer
   * being deleted (outside the writes of the deletion)
   */
  refuseInDeletion(...layerIds: readonly (string | undefined)[]): void {
    if (this.#layersBeingDeleted === null || this.#deletionDepth > 0) return;
    for (const layerId of layerIds) {
      if (layerId !== undefined && this.#layersBeingDeleted.has(layerId)) this.#refuse();
    }
  }

  // ==========================================================================
  // The writes of the Store
  // ==========================================================================

  createRows(rows: NewRows): void {
    this.#stored(this.#store.createRows(rows));
  }

  writeRows(values: RowValues): void {
    this.#stored(this.#store.writeRows(values));
  }

  createLayer(layer: StoredLayer, options?: LayerRowOptions): void {
    this.#stored(this.#store.createLayer(layer, options));
  }

  clear(): void {
    this.#store.clear();
    this.#applied += 1;
  }

  updateLayer(id: string, updates: Partial<StoredLayer>): void {
    this.#stored(this.#store.updateLayer(id, updates));
  }

  deleteLayer(id: string): void {
    this.#stored(this.#store.deleteLayer(id));
  }

  setLayerOrder(order: string[]): void {
    this.#stored(this.#store.setLayerOrder(order));
  }

  createGroup(group: StoreGroup): void {
    this.#stored(this.#store.createGroup(group));
  }

  updateGroup(id: string, updates: Partial<StoreGroup>): void {
    this.#stored(this.#store.updateGroup(id, updates));
  }

  deleteGroup(id: string): void {
    this.#stored(this.#store.deleteGroup(id));
  }

  createFile(file: FileData): void {
    this.#stored(this.#store.createFile(file));
  }

  deleteFile(id: string): void {
    this.#stored(this.#store.deleteFile(id));
  }

  setMetadata(metadata: Partial<Metadata>): void {
    this.#stored(this.#store.setMetadata(metadata));
  }

  // ==========================================================================
  // What the writes of the layer wrote since the last change of the Store arrived
  // ==========================================================================

  /** Whether the layer wrote to the Store since its last change arrived */
  get wroteRows(): boolean {
    return this.#wroteRows;
  }

  /** A write of the layer to the Store */
  markWrote(): void {
    this.#wroteRows = true;
  }

  /** A row the layer wrote in the words of the features */
  markRow(ref: number): void {
    this.#ownRows.add(ref);
  }

  markLayer(id: string): void {
    this.#ownLayers.add(id);
  }

  markGroup(id: string): void {
    this.#ownGroups.add(id);
  }

  markFile(id: string): void {
    this.#ownFiles.add(id);
  }

  markMetadata(): void {
    this.#ownMetadata = true;
  }

  /** The stacking order of the layers, as the layer wrote it (or the Store changed it so) */
  markOrder(): void {
    this.#ownOrder = true;
  }

  /** Rows the layer wrote as columns */
  markColumnRows(rows: Int32Array): void {
    const writes = this.#columnWritesNow();
    for (const ref of rows) writes.rows.add(ref);
  }

  /** Whether the layer wrote a row as columns */
  isColumnRow(ref: number): boolean {
    return this.#columnWrites?.rows.has(ref) === true;
  }

  /** Where a row written as columns was before its place was written (the first write only) */
  markColumnPlace(ref: number, id: string, container: string, key: string): void {
    notePlaceBefore(this.#columnWritesNow().places, ref, id, container, key);
  }

  /** A row written as columns that was brought back (its deletion written 0) */
  markBroughtBack(ref: number): void {
    this.#columnWritesNow().broughtBack.add(ref);
  }

  #columnWritesNow(): ColumnWrites {
    this.#columnWrites ??= { rows: new Set(), broughtBack: new Set(), places: newRowPlaces() };
    return this.#columnWrites;
  }

  /** Whether a row of a change is read from it: not told by the layer as it wrote it */
  readFromChange(ref: number): boolean {
    return !this.#ownRows.has(ref) || this.isColumnRow(ref);
  }

  ownsLayer(id: string): boolean {
    return this.#ownLayers.has(id);
  }

  ownsGroup(id: string): boolean {
    return this.#ownGroups.has(id);
  }

  ownsFile(id: string): boolean {
    return this.#ownFiles.has(id);
  }

  get ownsMetadata(): boolean {
    return this.#ownMetadata;
  }

  get ownsOrder(): boolean {
    return this.#ownOrder;
  }

  /** Whether a row was brought back by a write as columns */
  isBroughtBack(ref: number): boolean {
    return this.#columnWrites?.broughtBack.has(ref) === true;
  }

  /** Whether a write as columns brought a row back */
  get anyBroughtBack(): boolean {
    return (this.#columnWrites?.broughtBack.size ?? 0) > 0;
  }

  /**
   * Where a row written as columns was before its place was first written: its container and
   * its key (undefined for a row whose place was not written so)
   */
  columnPlaceOf(ref: number): { readonly container: string; readonly key: string } | undefined {
    const places = this.#columnWrites?.places;
    const at = places?.at.get(ref);
    if (!places || at === undefined) return undefined;
    return { container: places.containers[at], key: places.keys[at] };
  }

  /** Forgets what the layer wrote: the change of the Store it belongs to has arrived */
  clearMarks(): void {
    this.#wroteRows = false;
    this.#ownRows = new Set();
    this.#columnWrites = null;
    this.#ownLayers = new Set();
    this.#ownGroups = new Set();
    this.#ownFiles = new Set();
    this.#ownMetadata = false;
    this.#ownOrder = false;
  }
}
