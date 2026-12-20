// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// What the inspector shows, read from the draw instance: nothing, one feature, several, a layer,
// a group, or several layers or groups. It is read again after each event the inspector follows,
// so what it shows is always what the draw instance holds. While a bulk edit writes its parts it is
// read once, after the last one (endsOperation in store.ts).
//
// What it shows of the features selected comes from their summary (selection-summary.ts), so no
// feature is made but the one feature selected alone.
//
// The inspector of one feature is laid out from top to bottom as featureLayout gives it: the head
// (the name and the subtitle), the rows under it with no tab (the measurements and the
// description), then the tabs. The Style tab holds the fields of the style, the sections of the
// application and the operations; the Attributes tab the list of the attributes.

import type {
  Feature,
  FeatureType,
  FeatureTypeCount,
  Group,
  IdSet,
  Layer,
} from '@sakuzu/maplibre-gl-draw';
import type { Messages } from '../messages.js';
import type { SelectedFeatures } from '../selection-summary.js';
import { featureDescription } from './attributes.js';
import { type MeasureRow, measure } from './measure.js';
import { applicableOperations } from './operations.js';
import { sharedStyleKeys } from './style.js';
import type {
  InspectorDraw,
  InspectorSelection,
  InspectorSettings,
  InspectorTab,
} from './types.js';

/** The events after which the inspector reads the draw instance again */
export const INSPECTOR_EVENTS = [
  'selection.changed',
  'document.changed',
  'hidden.changed',
  'readOnly.changed',
] as const;

/** One feature, with what its inspector needs */
export interface FeatureView {
  kind: 'feature';
  feature: Feature;
  /** Its ID and its summary, as for several features */
  selection: InspectorSelection;
  /** Its layer */
  layer: Layer | undefined;
  /** Whether it can be edited now (not read-only, no lock on it, its group or its layer) */
  editable: boolean;
  /** Whether the document is read-only */
  readOnly: boolean;
  /** Whether this client hides it */
  hidden: boolean;
}

/** What the inspector shows */
export type InspectorView =
  | { kind: 'empty' }
  | FeatureView
  | {
      kind: 'features';
      selection: InspectorSelection;
      editable: boolean;
      readOnly: boolean;
    }
  | { kind: 'layer'; layer: Layer; onlyLayer: boolean; readOnly: boolean }
  | { kind: 'group'; group: Group; layer: Layer | undefined; readOnly: boolean }
  | { kind: 'items'; type: 'layer' | 'group'; count: number; readOnly: boolean };

/**
 * Reads what the inspector shows
 *
 * @param selected - The features selected, with their summary
 */
export function readView(
  draw: InspectorDraw,
  selected: Pick<SelectedFeatures, 'get'>,
): InspectorView {
  const readOnly = draw.isReadOnly();
  const selection = selected.get();
  if (selection) return readFeatures(draw, selection, readOnly);
  const { type, ids: items } = draw.selection.get();
  if (type === 'feature') return { kind: 'empty' };
  const ids = [...items.iterate()];
  if (type === 'layer') {
    const layers = ids.map((id) => draw.layers.get(id)).filter((l): l is Layer => !!l);
    if (layers.length === 0) return { kind: 'empty' };
    if (layers.length > 1) return { kind: 'items', type, count: layers.length, readOnly };
    return { kind: 'layer', layer: layers[0], onlyLayer: draw.layers.count() <= 1, readOnly };
  }
  if (type === 'group') {
    const groups = ids.map((id) => draw.groups.get(id)).filter((g): g is Group => !!g);
    if (groups.length === 0) return { kind: 'empty' };
    if (groups.length > 1) return { kind: 'items', type, count: groups.length, readOnly };
    const [group] = groups;
    return { kind: 'group', group, layer: draw.layers.get(group.layerId), readOnly };
  }
  return { kind: 'empty' };
}

/** What the inspector shows of the features selected */
function readFeatures(
  draw: InspectorDraw,
  selection: InspectorSelection,
  readOnly: boolean,
): InspectorView {
  const { count, lockedCount } = selection.summary;
  if (count !== 1) {
    if (count === 0) return { kind: 'empty' };
    return { kind: 'features', selection, editable: !readOnly && lockedCount === 0, readOnly };
  }
  const feature = firstFeature(draw, selection.ids);
  if (!feature) return { kind: 'empty' };
  return {
    kind: 'feature',
    feature,
    selection,
    layer: draw.layers.get(feature.layerId),
    editable: draw.features.isEditable(feature.id),
    readOnly,
    hidden: draw.hidden.has(feature.id),
  };
}

/** The first of the IDs that names a feature (the others may name one deleted since) */
function firstFeature(draw: InspectorDraw, ids: IdSet): Feature | undefined {
  for (const id of ids.iterate()) {
    const feature = draw.features.get(id);
    if (feature) return feature;
  }
  return undefined;
}

/** What the inspector of one feature shows under its head and in its tabs */
export interface FeatureLayout {
  /** The measurements under the head, before the tabs; none when the options leave them out */
  measurements: MeasureRow[];
  /**
   * The description under the head, before the tabs: its text, and whether it can be changed
   * (an empty one then shows the action that adds it). Null when it is empty and cannot be
   * changed
   */
  description: { text: string; editable: boolean } | null;
  /** The tabs, in the order of the options; the Style tab only when it has something to show */
  tabs: InspectorTab[];
  /** Whether the Style tab has the fields of the style */
  style: boolean;
  /** Whether the Style tab has the buffer, at its end */
  buffer: boolean;
}

/**
 * Lays out the inspector of one feature
 *
 * @param view - The feature, as readView gives it
 * @param settings - The options of the inspector
 * @param sections - The number of the sections of the application that apply to the feature
 * @param locale - The language tag the numbers of the measurements are written in
 */
export function featureLayout(
  view: Pick<FeatureView, 'feature' | 'editable' | 'selection'>,
  settings: InspectorSettings,
  sections: number,
  locale = 'en',
): FeatureLayout {
  const { feature, editable } = view;
  const { types } = view.selection.summary;
  const text = featureDescription(feature);
  const style = sharedStyleKeys(types).length > 0;
  const buffer = settings.operations && applicableOperations(types).includes('buffer');
  const styleTab = style || sections > 0 || buffer;
  return {
    measurements: settings.measurements ? measure(feature, settings.units, locale) : [],
    description: editable || text !== '' ? { text, editable } : null,
    tabs: settings.tabs.filter((tab) => tab !== 'style' || styleTab),
    style,
    buffer,
  };
}

/** The name of a type: the words of the built-in types, and a custom type as it is named */
export function typeLabel(type: FeatureType, m: Messages): string {
  switch (type) {
    case 'Point':
      return m.point;
    case 'LineString':
      return m.line;
    case 'Polygon':
      return m.polygon;
    case 'Circle':
      return m.circle;
    case 'Freehand':
      return m.freehand;
    case 'Image':
      return m.image;
    case 'MultiPoint':
      return m.multiPoint;
    case 'MultiLineString':
      return m.multiLine;
    case 'MultiPolygon':
      return m.multiPolygon;
    default:
      return type;
  }
}

/** The number of features of each type, by the name of the type, in the order given */
export function kindCounts(
  types: readonly FeatureTypeCount[],
  m: Messages,
): { label: string; count: number }[] {
  return types.map(({ type, count }) => ({ label: typeLabel(type, m), count }));
}
