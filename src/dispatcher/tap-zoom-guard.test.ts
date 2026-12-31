// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it } from 'vitest';
import { createTapZoomGuard, type TapZoomGuard } from './tap-zoom-guard.js';

describe('createTapZoomGuard', () => {
  let enabled: boolean;
  let guard: TapZoomGuard;

  beforeEach(() => {
    enabled = true;
    const doubleClickZoom = {
      isEnabled: () => enabled,
      enable: () => {
        enabled = true;
      },
      disable: () => {
        enabled = false;
      },
    };
    guard = createTapZoomGuard({ doubleClickZoom } as unknown as Parameters<
      typeof createTapZoomGuard
    >[0]);
  });

  /**
   * A tap of 40 ms released at a time
   *
   * @returns Whether MapLibre, which reads the event next, is kept from zooming on it
   */
  async function tap(
    time: number,
    { mayZoom = false, x = 0, moved = 0, held = 40 } = {},
  ): Promise<boolean> {
    guard.released(
      {
        startPoint: { x, y: 0 },
        startTime: time - held,
        endPoint: { x: x + moved, y: 0 },
        endTime: time,
      },
      mayZoom,
    );
    const isKept = !enabled;
    await Promise.resolve();
    expect(enabled).toBe(true);
    return isKept;
  }

  it('keeps the map from zooming on a second tap, unless it may zoom', async () => {
    expect(await tap(1000)).toBe(false);
    expect(await tap(1200)).toBe(true);

    expect(await tap(3000)).toBe(false);
    expect(await tap(3200, { mayZoom: true })).toBe(false);
  });

  it('covers the taps MapLibre pairs and the normalizer does not', async () => {
    await tap(1000);
    expect(await tap(1450)).toBe(true);
    await tap(3000);
    expect(await tap(3200, { x: 25 })).toBe(true);
  });

  it('leaves alone what MapLibre does not pair, so its count goes on', async () => {
    await tap(1000);
    // Too late, too far, held too long, moved too far
    expect(await tap(1500)).toBe(false);
    expect(await tap(1700, { x: 30 })).toBe(false);
    expect(await tap(2100, { x: 30, held: 501 })).toBe(false);
    expect(await tap(2150, { x: 30, moved: 31 })).toBe(false);
    // The tap at 1700 is still held
    expect(await tap(2190, { x: 30 })).toBe(true);
  });

  it('lets one double tap after another zoom', async () => {
    for (const time of [1000, 1400, 1800]) {
      expect(await tap(time)).toBe(false);
      expect(await tap(time + 150, { mayZoom: true })).toBe(false);
    }
  });

  it('forgets the tap on reset', async () => {
    await tap(1000);
    guard.reset();
    expect(await tap(1200)).toBe(false);
  });

  it('does not turn on a zoom the application turned off', async () => {
    enabled = false;
    const release = { startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 0 } };
    guard.released({ ...release, startTime: 960, endTime: 1000 }, false);
    guard.released({ ...release, startTime: 1160, endTime: 1200 }, false);
    await Promise.resolve();
    expect(enabled).toBe(false);
  });
});
