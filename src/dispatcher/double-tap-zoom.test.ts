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
  const event = () => {
    const originalEvent = {
      defaultPrevented: false,
      preventDefault: vi.fn(() => {
        originalEvent.defaultPrevented = true;
      }),
    };
    return originalEvent as unknown as TouchEvent;
  };
  const doubleTap = () => ({ x: 30, y: 40 });

  beforeEach(() => {
    enabled = true;
    easeTo.mockClear();
  });

  it('turns the zoom of MapLibre off for the event being handled only', async () => {
    createDoubleTapZoom(map).handle(event(), () => {
      expect(enabled).toBe(true);
      return null;
    });
    expect(enabled).toBe(false);
    await Promise.resolve();
    expect(enabled).toBe(true);
    expect(easeTo).not.toHaveBeenCalled();
  });

  it('zooms in about a double tap, in place of MapLibre and after it read the event', async () => {
    const originalEvent = event();
    createDoubleTapZoom(map).handle(originalEvent, doubleTap);
    expect(enabled).toBe(false);
    expect(easeTo).not.toHaveBeenCalled();

    await Promise.resolve();
    expect(enabled).toBe(true);
    expect(originalEvent.preventDefault).toHaveBeenCalled();
    expect(easeTo).toHaveBeenCalledTimes(1);
    expect(easeTo).toHaveBeenCalledWith(
      { duration: 300, zoom: 15, around: { lng: 30, lat: 40 } },
      { originalEvent },
    );
  });

  it('leaves the zoom off when the application turned it off, also on the event', async () => {
    const zoom = createDoubleTapZoom(map);
    const turnOff = () => {
      enabled = false;
    };
    const ways: Array<() => void> = [turnOff, () => queueMicrotask(turnOff)];
    for (const way of ways) {
      enabled = true;
      zoom.handle(event(), () => {
        way();
        return null;
      });
      await Promise.resolve();
      expect(enabled).toBe(false);
    }
    zoom.handle(event(), doubleTap);
    await Promise.resolve();
    expect(enabled).toBe(false);
    expect(easeTo).not.toHaveBeenCalled();
  });

  it('zooms once for two instances on the map, and not when either consumed it', async () => {
    const consume = (originalEvent: TouchEvent) => () => {
      originalEvent.preventDefault();
      return doubleTap();
    };
    const zoomsWith = async (first: boolean, second: boolean): Promise<number> => {
      easeTo.mockClear();
      const originalEvent = event();
      for (const consumes of [first, second]) {
        const deliver = consumes ? consume(originalEvent) : doubleTap;
        createDoubleTapZoom(map).handle(originalEvent, deliver);
      }
      await Promise.resolve();
      expect(enabled).toBe(true);
      return easeTo.mock.calls.length;
    };
    expect(await zoomsWith(false, false)).toBe(1);
    expect(await zoomsWith(true, false)).toBe(0);
    expect(await zoomsWith(false, true)).toBe(0);
  });
});
