// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import type { DrawnRows } from '../../store/built-in/drawn-rows.js';
import type { Sketches } from './sketches.js';

/**
 * At most this many features the sketches name are looked up as rows; past it, every row is
 * looked up by its ID, as when the rows of the targets are not kept
 */
export const TARGET_ROWS_KEPT = 4096;

/**
 * The rows of the features the sketches name, so that a row no sketch names is told apart by its
 * reference without its ID being read: the drawing asks of every row it draws whether a sketch
 * draws it, and reading the ID of each row of a large set on every frame of a drag is most of the
 * work of the frame
 *
 * @internal
 */
export interface TargetRows {
  /**
   * Whether a sketch may name the row of `ref`: false only when none does. Read again when the
   * sketches or the rows changed since it was last read
   */
  mayName(reader: DrawnRows, ref: number): boolean;
  /** The times the rows of the targets were read (for the tests) */
  readonly readings: number;
}

/** @internal */
export function createTargetRows(sketches: Sketches): TargetRows {
  let readFrom: DrawnRows | null = null;
  let sketchRevision = -1;
  let rowRevision = -1;
  /** The rows of the targets, null when there are too many of them to keep */
  let refs: Set<number> | null = null;
  let readings = 0;

  const read = (reader: DrawnRows): void => {
    readFrom = reader;
    sketchRevision = sketches.revision;
    rowRevision = reader.revision;
    readings++;
    const out = new Set<number>();
    for (const id of sketches.targets()) {
      if (out.size >= TARGET_ROWS_KEPT) {
        refs = null;
        return;
      }
      const ref = reader.refOfId(id);
      if (ref !== undefined) out.add(ref);
    }
    refs = out;
  };

  return {
    mayName(reader, ref) {
      if (
        reader !== readFrom ||
        sketches.revision !== sketchRevision ||
        reader.revision !== rowRevision
      ) {
        read(reader);
      }
      return refs === null || refs.has(ref);
    },
    get readings() {
      return readings;
    },
  };
}
