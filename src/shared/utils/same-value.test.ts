// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The one comparison of the values of the fields and of the patches of the features */

import { describe, expect, it } from 'vitest';
import { sameValue } from './same-value.js';

describe('sameValue', () => {
  it('takes two heights that are not there (NaN) as the same, and one beside a height as another', () => {
    const patch = (height: number) => ({
      geometry: { type: 'Point', coordinates: [1, 2, height] },
    });
    expect(sameValue(patch(Number.NaN), patch(Number.NaN))).toBe(true);
    expect(sameValue(patch(Number.NaN), patch(0))).toBe(false);
    expect(sameValue(patch(3), patch(3))).toBe(true);
  });
});
