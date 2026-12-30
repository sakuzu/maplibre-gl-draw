// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows written in place into the chunks of rows that draw them (`TableLayerRenderer.applyWrites`)
 *
 * What a write in place changes of a row (the attributes the packing or the style rule reads, what
 * an extension makes of it), the packing of a row again into its place in the batches of a chunk,
 * and the rows written while a chunk is re-packed (6.6, user decision 14): each is written into
 * the batches drawn, its shape and its byte before the same upload, and kept, to be written again
 * into the batches built before they are swapped in, so that the frame that swaps draws it where
 * it is. The rows kept are bounded: past the bound, the build starts again from the rows as
 * written. The work is that of the rows written.
 */

import type { FeatureTypeRenderer } from '../../extension/renderers.js';
import { ROW_WRITE_STATE, type RowGroup } from '../../store/built-in/drawn-rows.js';
import type { RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import { RowsDraft } from './rows-draft.js';
import type { RowsToDraw } from './rows-to-draw.js';
import {
  collectRow,
  hasFillType,
  isPackedKey,
  ROWS_LAYOUT,
  type RowsPackContext,
  type RowsStyles,
  rowCreatedZoom,
} from './table-collect.js';
import { companionsCutRows } from './table-companions.js';
import type { LayerCache } from './table-group-cache.js';

/**
 * The rows written in place while a chunk of rows is re-packed that are kept, to be written again
 * into the batches built before they are drawn: no more than two slices of the build (512 rows
 * each), written in the step that finishes it. Past it, the build starts again from the rows as
 * written
 */
export const REPACK_WRITES_KEPT = 1_024;

/** A row written in place, waiting for the pass before the main one of the next frame */
export interface PendingWrite {
  what: number;
  sameShape: boolean;
  from: number;
  to: number;
  keys: Set<string> | null;
}

/** What a chunk of rows cut for the surface holds of each row (none on a flat map) */
interface RowCut {
  /** Whether a row of the chunk has fills cut with the step of the surface */
  filled: boolean;
  readonly keys: Int32Array;
  readonly runMeters: Float32Array;
  readonly runMercator: Float32Array;
}

/** A chunk of rows, with the rows written in place since its build started */
interface RepackedChunk {
  readonly range: { readonly from: number };
  written: Set<number> | null;
}

/** Whether an attribute read when a row is packed is among the keys written */
export function packedKeyWritten(keys: ReadonlySet<string> | null): boolean {
  if (!keys) return false;
  for (const key of keys) if (isPackedKey(key)) return true;
  return false;
}

/**
 * The created zoom a row writes with its style (none for a point, whose size is fixed on screen)
 */
export function styleCreatedZoom(
  rows: Pick<RowsToDraw<RowGroup>, 'attributeOf'>,
  group: RowGroup,
  row: number,
  styles: RowsStyles,
  style: number,
): number | undefined {
  const kind = styles.layoutOf(style) & 7;
  return kind === ROWS_LAYOUT.point ? undefined : rowCreatedZoom(rows, group, row);
}

/**
 * Whether an attribute the look of a row follows from is among the keys written: the one the style
 * rule of the layer reads, or the one the picture of a point is picked from
 */
export function ruleKeyWritten(
  cache: Pick<LayerCache, 'layer' | 'pictures'>,
  keys: ReadonlySet<string> | null,
): boolean {
  if (!keys) return false;
  const { property } = cache.pictures;
  if (property !== undefined && keys.has(property)) return true;
  const rule = cache.layer?.styleRule;
  if (!rule || rule.kind === 'single') return false;
  return keys.has(rule.property);
}

/**
 * Whether a write of attributes may change what an extension makes of the row: a renderer of its
 * type that may refuse some of its features, a provider of companions (for a drawing cut at the
 * rows that have them)
 */
export function extensionReads(
  { deps, drawing }: Pick<LayerCache, 'deps' | 'drawing'>,
  write: PendingWrite,
): boolean {
  if ((write.what & ~ROW_WRITE_STATE) === 0) return false;
  if (!deps) return false;
  if (companionsCutRows(drawing) && deps.companions.any()) return true;
  for (const renderer of deps.customRenderers.values()) {
    if ((renderer as Pick<FeatureTypeRenderer, 'appliesTo'>).appliesTo) return true;
  }
  return false;
}

/**
 * Packs a row again into its place in the batches of a chunk of rows
 *
 * @param cut What the chunk holds of its rows cut for the surface (none on a flat map)
 * @param local The row in the chunk
 * @returns `written`; `longer` for a line drawn in the stations of its run that is longer than
 *   its run; `unfit` when it does not fit its place (nothing is written)
 */
export function packRowInPlace(
  rows: RowsRenderer,
  gpu: RowsChunk,
  cut: RowCut | undefined,
  context: RowsPackContext,
  group: RowGroup,
  row: number,
  local: number,
): 'written' | 'longer' | 'unfit' {
  const draft = new RowsDraft(1, row, undefined, gpu.data.palette);
  collectRow(group, row, 0, draft, gpu.data.origin, context);
  if (cut && draft.runKinds[0] === 1) {
    const meters = cut.runMeters[local];
    const mercator = cut.runMercator[local];
    if (draft.runMeters[0] > meters || draft.runMercator[0] > mercator) {
      draft.releaseStyles();
      return 'longer';
    }
    draft.writeRun(0, meters, mercator);
  }
  if (rows.patchRows(gpu, local, draft.finish(gpu.data.origin, gpu.data.palette))) {
    if (cut) {
      cut.keys[local] = draft.keys[0];
      cut.filled ||= hasFillType(context.rows, group, row);
    }
    return 'written';
  }
  draft.releaseStyles();
  return 'unfit';
}

/**
 * Keeps a row written in place while its chunk is re-packed, to be written again into the batches
 * built
 *
 * @returns false past the rows kept (the build is to start again; none is kept)
 */
export function keepWritten(chunk: RepackedChunk, row: number): boolean {
  chunk.written ??= new Set();
  const kept = chunk.written;
  kept.add(row);
  if (kept.size <= REPACK_WRITES_KEPT) return true;
  chunk.written = null;
  return false;
}

/**
 * Writes the rows written in place while a chunk was re-packed into the batches built, before they
 * are swapped in: the batches drawn hold them as written, so the frame that swaps draws them where
 * they are. The work is that of the rows kept
 *
 * @param stats Counts the rows packed
 * @returns false when one does not fit its place in the batches built
 */
export function writeAgain(
  rows: RowsRenderer,
  gpu: RowsChunk,
  cut: RowCut | undefined,
  chunk: RepackedChunk,
  group: RowGroup,
  context: RowsPackContext,
  stats: { rowsPacked: number },
): boolean {
  for (const row of chunk.written ?? []) {
    stats.rowsPacked++;
    const local = row - chunk.range.from;
    if (packRowInPlace(rows, gpu, cut, context, group, row, local) !== 'written') return false;
  }
  return true;
}
