// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows the changes of the document created, brought back and deleted, kept for the sketches
 * given by IDs (`sketches.ts`): a sketch given by IDs reads its rows once from its set, and
 * afterwards only the rows a change created or brought back, each by its ID, when the rows it
 * names are next asked
 *
 * @internal
 */

import type { IdSet } from '../../api/model.js';
import type { NamedRows } from './named-rows.js';
import type { SketchChange, SketchLayerChange } from './sketches.js';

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
 *
 * @internal
 */
export const ROWS_KEPT = 4_096;

/**
 * What the rows kept read and write of a sketch
 *
 * @internal
 */
export interface KeptEntry {
  /** The rows whose shape a change wrote since the sketch was marked, by their references */
  readonly written: Set<number>;
  /** The rows written as a set of features (null until it is asked) */
  writtenSet: IdSet | null;
  /** The references of the rows it names (null until they are first asked) */
  named: NamedRows | null;
  /** For a set of rows the document made, whether it holds a row (null for a set read by IDs) */
  readonly member: ((ref: number) => boolean) | null;
  /** The features of its target */
  readonly set: IdSet;
  /** The features it leaves out (null for none) */
  readonly except: IdSet | null;
}

/**
 * The rows the changes of the document created, brought back and deleted, kept for the sketches
 * given by IDs
 *
 * @internal
 */
export class KeptRows {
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

  /** Whether rows created or brought back wait to be read */
  get waiting(): boolean {
    return this.#toRead.length > 0;
  }

  /** A row deleted may be brought back with no note of it (`#goneUnknown`) */
  goneUnknown(): void {
    this.#goneUnknown = true;
  }

  /**
   * Notes the rows a change created, deleted and brought back in a layer, for the sketches given by
   * IDs (`ROWS_KEPT`): the rows created and brought back are read when the rows named are next
   * asked, and a row deleted is named by none of them; and a row deleted is written by no sketch
   *
   * @returns Whether a row a write wrote was deleted
   */
  noteRows(entries: readonly KeptEntry[], layer: SketchLayerChange, change: SketchChange): boolean {
    let read = false;
    const { created, updated, deleted } = layer;
    for (const entry of entries) {
      for (let i = 0; i < deleted.length; i++) {
        if (entry.written.delete(deleted[i])) {
          entry.writtenSet = null;
          read = true;
        }
      }
    }
    const byIds = entries.filter((entry) => entry.member === null);
    if (byIds.length === 0) {
      this.forget();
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

  /** Forgets the rows of the changes kept for the sketches given by IDs */
  forget(): void {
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
  readCreated(entries: readonly KeptEntry[], idOf: (ref: number) => string | undefined): void {
    const toRead = this.#toRead;
    if (toRead.length === 0) return;
    this.#toRead = [];
    const reading = entries.filter((entry) => entry.named !== null && entry.member === null);
    if (reading.length === 0) return;
    for (const ref of toRead) {
      const id = idOf(ref);
      for (const entry of reading) {
        entry.named?.set(
          ref,
          id !== undefined && entry.set.has(id),
          id !== undefined && entry.except?.has(id) === true,
        );
      }
    }
    for (const entry of reading) if ((entry.named?.size ?? 0) > ROWS_KEPT) entry.named = null;
  }
}
