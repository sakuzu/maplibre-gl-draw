// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The largest radius and outline of a marker the points name (see `largestPointMarker`): read
 * from the rows the Store holds, raised by the rows written afterwards, never lowered
 */

import { countWork, type WorkCounts } from '../../../shared/work-counts.js';
import { tableReadsOf } from '../../../store/built-in/feature-tables.js';
import type {
  FeatureRowField,
  FeatureTables,
  StoreChange as RowChange,
  Store as RowStore,
} from '../../../store/built-in/types.js';
import type { PointMarkerExtent } from '../../../store/document-access.js';
import type { PlaceReads } from './place-reads.js';
import { SCREEN_POINT_TYPES } from './shown-rows.js';

/** The fields of a row the size of the marker of a point is read from (`largestPointMarker`) */
const MARKER_FIELDS: readonly FeatureRowField[] = [
  'type',
  'style:pointRadius',
  'style:pointStrokeWidth',
];

/** The largest marker of the points (see the head of the file) */
export function createPointMarkers(
  store: RowStore,
  tables: FeatureTables,
  counts: WorkCounts | undefined,
  places: PlaceReads,
) {
  const { rowsOfLayer } = places;
  const reads = tableReadsOf(tables);

  /**
   * The largest radius and outline of a marker the points name (see `largestPointMarker`): read
   * from the rows the Store holds when the layer is made, raised by the rows written afterwards,
   * never lowered, and read again when it is first asked for after a replacement of the whole
   * document (null until then)
   */
  let markerExtent: { radius: number; strokeWidth: number } | null = null;

  /**
   * Raises the largest marker by what the styles of rows name: rows of one layer, with the deleted
   * ones a change moved with their group or wrote before it deleted them, whose group may be gone
   */
  const raiseMarker = (refs: Int32Array): void => {
    const extent = markerExtent;
    if (!extent || refs.length === 0) return;
    const { fields } = (reads?.readAnyLayer ?? tables.readValues)(refs, MARKER_FIELDS);
    countWork(counts, 'objectsCreated');
    const types = fields.get('type') ?? [];
    const radii = fields.get('style:pointRadius') ?? [];
    const strokes = fields.get('style:pointStrokeWidth') ?? [];
    for (let i = 0; i < refs.length; i++) {
      if (!SCREEN_POINT_TYPES.has(types[i] as string)) continue;
      const radius = radii[i];
      if (typeof radius === 'number' && Number.isFinite(radius) && radius > extent.radius) {
        extent.radius = radius;
      }
      const stroke = strokes[i];
      if (typeof stroke === 'number' && Number.isFinite(stroke) && stroke > extent.strokeWidth) {
        extent.strokeWidth = stroke;
      }
    }
  };

  /**
   * Raises the largest marker by the rows a change of the Store created, and by those whose type
   * or style it wrote; a replacement of the whole document has it read again when it is next asked
   * for. A row brought back was read when it was made or last written, and the largest marker
   * is never lowered
   */
  const followMarkers = (change: RowChange): void => {
    if (change.reset) {
      markerExtent = null;
      return;
    }
    if (!markerExtent) return;
    for (const rows of change.rows?.layers.values() ?? []) {
      raiseMarker(rows.created);
      if (rows.updated.length === 0) continue;
      const fields = rows.fields;
      if (
        fields.has('type') ||
        fields.has('style') ||
        fields.has('style:pointRadius') ||
        fields.has('style:pointStrokeWidth')
      ) {
        raiseMarker(rows.updated);
      }
    }
  };

  const largestPointMarker = (): PointMarkerExtent => {
    if (!markerExtent) {
      markerExtent = { radius: 0, strokeWidth: 0 };
      for (const layer of store.listLayers()) raiseMarker(rowsOfLayer(layer.id));
    }
    return markerExtent;
  };

  return { followMarkers, largestPointMarker };
}

/** The largest marker of the points (see `createPointMarkers`) */
export type PointMarkers = ReturnType<typeof createPointMarkers>;
