// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { createIdSet } from '../../api/model.js';
import { getSelectedFeatureIds, type SelectionDocument } from './helper.js';

// getSelectedFeatureIds uses only getSelection / getGroup / getLayer / getFeature, the place of a
// feature and the rows of the tables (the references of the rows of a layer and of a group, in
// their order, and the IDs of the rows), so it is verified with a minimal stub that has those.
function makeStore(opts: {
  selection: { type: 'feature' | 'group' | 'layer' | null; ids: string[] };
  groups?: Record<string, { featureIds: string[] }>;
  layers?: Record<string, { items: string[] }>;
  features?: string[];
}): SelectionDocument {
  const membersOf = (id: string) => opts.groups?.[id]?.featureIds ?? [];
  // A group is in the layer that holds it, or in a layer the stub does not list
  const layerOfGroup = (groupId: string) =>
    Object.keys(opts.layers ?? {}).find((layerId) =>
      opts.layers?.[layerId]?.items.includes(groupId),
    ) ?? 'unlisted';
  // A row per feature, its reference its position among every feature of the stub
  const rows = [
    ...new Set([
      ...(opts.features ?? []),
      ...Object.values(opts.groups ?? {}).flatMap((group) => group.featureIds),
    ]),
  ];
  const refsOf = (ids: readonly string[]) => Int32Array.from(ids, (id) => rows.indexOf(id));
  const groupRefs = Object.keys(opts.groups ?? {});
  return {
    getSelection: () => ({ type: opts.selection.type, ids: createIdSet(opts.selection.ids) }),
    getGroup: (id: string) => (opts.groups?.[id] ? { id, layerId: layerOfGroup(id) } : undefined),
    getLayer: (id: string) => (opts.layers?.[id] ? { id } : undefined),
    getFeature: (id: string) => (opts.features?.includes(id) ? { id } : undefined),
    countGroupFeatures: (id: string) => membersOf(id).length,
    getTables: () => ({
      get: (layerId: string) => {
        const items = opts.layers?.[layerId]?.items ?? [];
        const ids = items.flatMap((id) => (opts.groups?.[id] ? membersOf(id) : [id]));
        return {
          rowCount: ids.length,
          listRowRefs: (start: number, count: number) => refsOf(ids.slice(start, start + count)),
          countGroupMembers: (ref: number) => membersOf(groupRefs[ref]).length,
          listGroupMembers: (ref: number, start: number, count: number) =>
            refsOf(membersOf(groupRefs[ref]).slice(start, start + count)),
        };
      },
      findGroup: (id: string) => (opts.groups?.[id] ? groupRefs.indexOf(id) : undefined),
      getRowId: (ref: number) => rows[ref],
    }),
  } as unknown as SelectionDocument;
}

describe('getSelectedFeatureIds', () => {
  it('returns a feature selection as is', () => {
    const store = makeStore({ selection: { type: 'feature', ids: ['f1', 'f2'] } });
    expect(getSelectedFeatureIds(store)).toEqual(['f1', 'f2']);
  });

  it('resolves a group selection into the member featureIds', () => {
    const store = makeStore({
      selection: { type: 'group', ids: ['g1'] },
      groups: { g1: { featureIds: ['f1', 'f2'] } },
    });
    expect(getSelectedFeatureIds(store)).toEqual(['f1', 'f2']);
  });

  it('resolves a layer selection into the features in order + the group members', () => {
    const store = makeStore({
      selection: { type: 'layer', ids: ['L1'] },
      layers: { L1: { items: ['f1', 'g1'] } }, // f1=feature, g1=group
      groups: { g1: { featureIds: ['f2', 'f3'] } },
      features: ['f1', 'f2', 'f3'],
    });
    expect(getSelectedFeatureIds(store)).toEqual(['f1', 'f2', 'f3']);
  });

  it('returns empty for a nonexistent group and for no selection', () => {
    expect(getSelectedFeatureIds(makeStore({ selection: { type: 'group', ids: ['x'] } }))).toEqual(
      [],
    );
    expect(getSelectedFeatureIds(makeStore({ selection: { type: null, ids: [] } }))).toEqual([]);
  });
});
