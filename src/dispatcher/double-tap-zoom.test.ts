// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDoubleTapZoom } from './double-tap-zoom.js';

describe('createDoubleTapZoom', () => {
  let enabled: boolean;
  const easeTo = vi.fn();
  const map = {
    doubleClickZoom: {
      isEnabled: () => enabled,
      enable: () => {
        enabled = true;
      },
      disable: () => {
        enabled = false;
      },
    },
    easeTo,
    getZoom: () => 14,
    unproject: ([x, y]: [number, number]) => ({ lng: x, lat: y }),
  } as unknown as Parameters<typeof createDoubleTapZoom>[0];
  const event = () => ({ preventDefault: vi.fn() }) as unknown as TouchEvent;

  beforeEach(() => {
    enabled = true;
    easeTo.mockClear();
  });

  it('turns the zoom of MapLibre off for the event being handled only', async () => {
    createDoubleTapZoom(map).skip();
    expect(enabled).toBe(false);
    await Promise.resolve();
    expect(enabled).toBe(true);
    expect(easeTo).not.toHaveBeenCalled();
  });

  it('zooms in about the point, in place of MapLibre and after it read the event', async () => {
    const originalEvent = event();
    createDoubleTapZoom(map).zoomIn({ x: 30, y: 40 }, originalEvent);
    expect(enabled).toBe(false);
    expect(originalEvent.preventDefault).toHaveBeenCalled();
    expect(easeTo).not.toHaveBeenCalled();

    await Promise.resolve();
    expect(enabled).toBe(true);
    expect(easeTo).toHaveBeenCalledTimes(1);
    expect(easeTo).toHaveBeenCalledWith(
      { duration: 300, zoom: 15, around: { lng: 30, lat: 40 } },
      { originalEvent },
    );
  });

  it('does neither when the application turned the zoom off, and leaves it off', async () => {
    enabled = false;
    const originalEvent = event();
    const zoom = createDoubleTapZoom(map);
    expect(zoom.skip()).toBe(false);
    zoom.zoomIn({ x: 30, y: 40 }, originalEvent);
    await Promise.resolve();
    expect(enabled).toBe(false);
    expect(originalEvent.preventDefault).not.toHaveBeenCalled();
    expect(easeTo).not.toHaveBeenCalled();
  });
});
