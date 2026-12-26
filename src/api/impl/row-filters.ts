// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.rowFilters`: the rows of the layers this client shows, by a function per layer
 */

import type { RowFilter, RowFilterCollection } from '../row-filters.js';
import type { ResourceDeps } from './shared.js';
import { invalidInput, notFound } from './shared.js';

/** Throws unless a value is a filter */
function requireFilter(filter: unknown): RowFilter {
  const given = filter as Partial<RowFilter> | null | undefined;
  if (typeof given !== 'object' || given === null) {
    throw invalidInput('The filter of the rows must be an object');
  }
  const keys: unknown = given.propertyKeys;
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string')) {
    throw invalidInput('propertyKeys of the filter must be an array of strings');
  }
  if (typeof given.isShown !== 'function') {
    throw invalidInput('isShown of the filter must be a function');
  }
  return given as RowFilter;
}

/**
 * Creates `draw.rowFilters`
 *
 * @internal
 */
export function createRowFilters(deps: Pick<ResourceDeps, 'store'>): RowFilterCollection {
  const { store } = deps;
  return {
    set(layerId, filter) {
      const given = requireFilter(filter);
      if (!store.getLayer(layerId)) throw notFound('layer', layerId);
      store.setRowFilter(layerId, given);
    },
    get: (layerId) => store.getRowFilter(layerId),
    isHidden: (featureId) => store.isFilteredOut(featureId),
    listShown: (refs) => store.listUnfilteredRows(refs),
    remove(layerId) {
      if (!store.getRowFilter(layerId)) return false;
      store.setRowFilter(layerId, null);
      return true;
    },
  };
}
