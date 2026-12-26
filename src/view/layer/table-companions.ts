// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The drawing of the companions of the rows drawn from the chunks (`TableCompanions`)
 *
 * A feature that has companions is in a chunk as any other is. Its companions are drawn right
 * before its row: the draw of the chunk stops at the row, the providers draw, and the draw goes on
 * from the row, as it does for the rows of the delta drawn among the rows of a group. They are
 * drawn only where the chunk draws the row: not for a row hidden, out of the view, or of a chunk
 * that is not on the GPU yet. Whether a row is in the view is told from where it is stored, as for
 * the rows drawn at once, so a feature stored past the antimeridian may be in the view on another
 * turn without its companion (the chunks are drawn on every turn, the providers on the copies).
 *
 * The rows of the features that have companions are found from their IDs once per frame, and none
 * of it is kept for the next one: the features are those the registry follows, so a feature
 * changed is drawn with its new values in the next frame, and a row moved to another group or to
 * the delta is found where it is. The work of a frame is that of the features that have
 * companions, not that of the rows.
 *
 * The rows drawn at once draw their companions themselves (`drawFeatureCompanionsInFrame`). The
 * chunks of the drawing by kind cannot be stopped at a row, so there the rows of the features that
 * have companions are drawn at once (`companionsCutRows`).
 */

import { sampleOf } from '../../shared/feature-sample.js';
import type { DrawnRows, RowGroup } from '../../store/built-in/drawn-rows.js';
import type { Feature } from '../../store/types.js';
import type { CompanionDocument, FeatureCompanionRegistry } from '../feature-companion.js';
import type { RowChunks } from './row-chunks.js';
import type { RowsDrawing } from './row-sets.js';
import type { TableDrawDeps, TableLayerFrame } from './table-draw-types.js';
import type { GroupCache, TableChunk } from './table-group-cache.js';

/**
 * Whether a drawing cuts its chunks at the rows of the features that have companions, which are
 * drawn at once: the drawing by kind, whose chunks are drawn whole
 *
 * @internal
 */
export function companionsCutRows(drawing: RowsDrawing): boolean {
  return drawing === 'by-kind';
}

/**
 * What the drawing of the companions reads of the drawing of the rows
 *
 * @internal
 */
export interface TableCompanionsHost {
  readonly reader: Pick<DrawnRows, 'refOfId' | 'placeOf' | 'hasGeometry' | 'typeOf'>;
  readonly chunks: Pick<RowChunks<RowGroup, GroupCache>, 'drawRange' | 'rowsDrawn'>;
  /** A feature of the document as it is drawn, with the shape a sketch gives it */
  over(feature: Feature): Feature | undefined;
  /** Whether a row is left out of what is drawn now */
  hidden(set: GroupCache, row: number): boolean;
  /** Whether a row meets the ranges of the frame */
  inView(set: GroupCache, row: number): boolean;
}

/** A row of a feature that has companions */
interface HolderRow {
  readonly row: number;
  readonly feature: Feature;
}

/**
 * The drawing of the companions of the rows drawn from the chunks
 *
 * @internal
 */
export class TableCompanions {
  /** The rows of the features that have companions, by group, in the order of the rows */
  private readonly rows = new Map<RowGroup, HolderRow[]>();
  /** The frame the rows were found in */
  private foundAt = -1;

  constructor(private readonly host: TableCompanionsHost) {}

  /**
   * Finds the rows of the features that have companions, once per frame (called before each layer
   * is drawn)
   */
  begin(registry: FeatureCompanionRegistry, document: CompanionDocument, frameCount: number): void {
    if (this.foundAt === frameCount) return;
    this.foundAt = frameCount;
    this.rows.clear();
    if (!registry.any()) return;
    const { reader } = this.host;
    for (const [id, feature] of registry.holdersIn(document)) {
      const ref = reader.refOfId(id);
      const place = ref === undefined ? undefined : reader.placeOf(ref);
      if (!place) continue;
      const held = this.rows.get(place.group);
      if (held) held.push({ row: place.row, feature });
      else this.rows.set(place.group, [{ row: place.row, feature }]);
    }
    for (const held of this.rows.values()) held.sort((a, b) => a.row - b.row);
  }

  /** Draws the rows `[from, to)` of a chunk, the companions of each right before it */
  drawRange(
    set: GroupCache,
    chunk: TableChunk,
    from: number,
    to: number,
    frame: TableLayerFrame,
    deps: TableDrawDeps,
  ): void {
    const { chunks } = this.host;
    const held = chunk.type === 'rows' ? this.rows.get(set.group) : undefined;
    let next = held ? firstFrom(held, from) : 0;
    let at = from;
    if (held && next < held.length && held[next].row < to) {
      const drawn = chunks.rowsDrawn(set, chunk);
      for (; next < held.length && held[next].row < to; next++) {
        const { row, feature } = held[next];
        if (!drawn.some((rows) => row >= rows.from && row < rows.to)) continue;
        if (!this.drawsRow(set, chunk, row)) continue;
        const shown = this.host.over(feature);
        if (!shown) continue;
        const sample = sampleOf(shown);
        const providers = deps.companions.list().filter((provider) => provider.has(sample));
        if (providers.length === 0) continue;
        chunks.drawRange(set, chunk, at, row);
        at = row;
        for (const provider of providers) {
          provider.draw(shown, frame.projectionData, frame.zoom, deps.customRendererContext);
        }
        deps.restoreBlendState?.();
      }
    }
    chunks.drawRange(set, chunk, at, to);
  }

  /** Whether a chunk that draws its rows draws this one (in a frame the drape paints, a point) */
  private drawsRow(set: GroupCache, chunk: TableChunk, row: number): boolean {
    const { host } = this;
    const { group } = set;
    if (chunk.type === 'rows' && chunk.draped) {
      const type = host.reader.typeOf(group, row);
      if (type !== 'Point' && type !== 'MultiPoint') return false;
    }
    return !host.hidden(set, row) && host.reader.hasGeometry(group, row) && host.inView(set, row);
  }
}

/** The place of the first row from `from` on (the length when there is none) */
function firstFrom(held: readonly HolderRow[], from: number): number {
  let low = 0;
  let high = held.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (held[middle].row < from) low = middle + 1;
    else high = middle;
  }
  return low;
}
