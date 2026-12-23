// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the turns that bring a longitude nearest to another
 */

import { describe, expect, it } from 'vitest';
import { nearestLongitude, turnOf } from './longitude.js';

describe('turnOf', () => {
  it('does not move a longitude within 180 degrees, 180 degrees itself included', () => {
    expect(turnOf(10, 20)).toBe(0);
    expect(turnOf(180, 0)).toBe(0);
    expect(turnOf(-180, 0)).toBe(0);
    expect(turnOf(-90, 90)).toBe(0);
  });

  it('moves a longitude by the turns that bring it nearest', () => {
    expect(turnOf(-179.7, 180.3)).toBe(1);
    expect(turnOf(-175, 190)).toBe(1);
    expect(turnOf(179.7, -180.3)).toBe(-1);
    expect(turnOf(10, 1450)).toBe(4);
  });

  it('brings a longitude an odd number of half turns away to 180 degrees west', () => {
    expect(turnOf(540, 0)).toBe(-2);
    expect(turnOf(-540, 0)).toBe(1);
  });

  it('is the choice of nearestLongitude', () => {
    for (let lng = -900; lng <= 900; lng += 45) {
      for (const reference of [-200, -180, -90, 0, 45, 180, 190]) {
        expect(lng + 360 * turnOf(lng, reference)).toBe(nearestLongitude(lng, reference));
      }
    }
  });
});
