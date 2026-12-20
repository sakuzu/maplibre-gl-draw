// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import { editSelected } from '../src/inspector/selected.js';
import type { InspectorDraw } from '../src/inspector/types.js';
import { fakeDocument, makeFeature } from './fake-draw.js';

const stop = makeFeature({
  id: 'a',
  type: 'Point',
  geometry: { type: 'Point', coordinates: [1, 2] },
});

/** An edit of the feature selected that throws, and may delete the feature before it does */
function failing(code: string, deletes: boolean) {
  const fake = fakeDocument({ features: [stop], selection: { type: 'feature', ids: ['a'] } });
  const draw = fake.asDraw as unknown as InspectorDraw;
  const error = Object.assign(new Error(code), { code });
  const edit = vi.fn(() => {
    if (deletes) fake.mocks.features.get.mockReturnValue(undefined);
    throw error;
  });
  return { run: () => editSelected(draw, 'feature', 'a', edit), edit };
}

describe('editSelected', () => {
  it('hides only the error of a feature deleted by the edit', () => {
    const deleted = failing('notFound', true);
    deleted.run();
    expect(deleted.edit).toHaveBeenCalledOnce();
    // Something else the edit names is not there
    expect(failing('notFound', false).run).toThrow('notFound');
    expect(failing('invalidState', true).run).toThrow('invalidState');
  });
});
