// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Whether a drag of the selection starts, and which of the features selected it moves: the one
 * place this is decided, which the start of a drag of the select mode, its cursor, whether the
 * handles of the selection are drawn and the arrow keys read
 *
 * - It does not start in read-only, under the interaction lock, for a selection of no feature,
 *   when every feature selected is locked (by itself, by its group or by its layer), nor when it
 *   is pressed on a feature selected that is locked.
 * - It moves the features selected that are not locked; a locked one stays where it is.
 *
 * The features selected are given as they are read: the features themselves when a few are
 * selected, the reading of the rows selected (`ManySelection`) when many are. The feature the
 * pointer is pressed on is asked only when a feature selected is locked. The features it moves are
 * given when a few are selected; when many are, `movingIdsOf` reads their IDs from the rows.
 *
 * What it moves is for the frames of the features while a rotation goes on, the IDs drag.started
 * names and the position the arrow keys move from: what a drag draws moved and writes is the
 * selection itself, whose locked features the shapes as they are drawn and the write leave as
 * they are.
 *
 * @internal
 */

import type { InstanceDocument } from '../../store/document-access.js';
import { type InteractionGateStore, isFeatureLocked } from '../../store/lock.js';
import type { Feature, Selection } from '../../store/types.js';
import { type MembersDocument, membersOf } from '../sketch/selected-members.js';
import type { ManySelection } from './bulk-selection.js';
import { getSelectedFeatureIdSet, type SelectionDocument } from './helper.js';

/**
 * The features selected, as they are read: the features when a few are selected, or the reading
 * of the rows selected when many are
 *
 * @internal
 */
export type SelectedForDrag =
  | { readonly features: readonly Feature[] }
  | { readonly many: Pick<ManySelection, 'allLocked' | 'anyLocked' | 'count'> };

/**
 * What a drag of the selection does
 *
 * @internal
 */
export interface SelectionDrag {
  /** Whether it starts */
  readonly starts: boolean;
  /**
   * The features selected it moves (those not locked), when the features selected were given;
   * null for the reading of the rows selected
   */
  readonly moving: readonly Feature[] | null;
}

/** A drag that does not start */
const STOPPED: SelectionDrag = Object.freeze({ starts: false, moving: Object.freeze([]) });

/**
 * Where a drag of the selection is pressed: the feature of the Store the pointer is pressed on
 * (undefined for none), and the document the selection and that feature are read from
 *
 * @internal
 */
export interface DragPress {
  readonly featureId: () => string | undefined;
  readonly document: SelectionDocument;
}

/**
 * Whether a drag of the selection starts, and which features it moves
 *
 * @param press - Where it is pressed, for a drag pressed on the features rather than on a handle;
 *   the feature is asked only when a feature selected is locked
 * @internal
 */
export function selectionDragOf(
  store: InteractionGateStore,
  selected: SelectedForDrag,
  press?: DragPress,
): SelectionDrag {
  if (store.isReadOnly() || store.isInteractionLocked()) return STOPPED;
  if ('many' in selected) {
    const { many } = selected;
    if (many.count === 0 || many.allLocked) return STOPPED;
    if (many.anyLocked && press) {
      const { document } = press;
      const id = press.featureId();
      const feature = id === undefined ? undefined : document.getFeature(id);
      if (feature && getSelectedFeatureIdSet(document).has(feature.id)) {
        if (isFeatureLocked(feature, store)) return STOPPED;
      }
    }
    return { starts: true, moving: null };
  }
  const { features } = selected;
  const moving = features.filter((feature) => !isFeatureLocked(feature, store));
  if (moving.length === 0) return STOPPED;
  if (moving.length < features.length && press) {
    const id = press.featureId();
    if (features.some((feature) => feature.id === id && !moving.includes(feature))) return STOPPED;
  }
  return { starts: true, moving };
}

/**
 * The IDs of the features of a selection that are not locked (by themselves, by their groups or
 * by their layers), read from the rows without a feature made (those of a selection of features
 * in its order, the members of groups or layers in the order of the rows):
 * the features a drag of a selection of many moves, as drag.started names them
 *
 * @internal
 */
export function movingIdsOf(
  document: MembersDocument & Pick<InstanceDocument, 'isRowLocked'>,
  selection: Selection,
): string[] {
  const ids: string[] = [];
  if (selection.type === null) return ids;
  // In the order of the selection for a selection of features, of the rows otherwise
  const listed =
    selection.type === 'feature'
      ? selection.ids.iterate()
      : membersOf(document, selection.type, selection.ids).iterateRows();
  const tables = document.getTables();
  for (const id of listed) {
    const ref = tables.getRowRef(id);
    if (ref !== undefined && !document.isRowLocked(ref)) ids.push(id);
  }
  return ids;
}
