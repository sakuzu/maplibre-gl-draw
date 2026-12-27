// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The clock of the unit tests
 *
 * The library cuts its long work by the time it takes (the parts of a bulk edit, the work of a
 * frame). On a clock that runs, a slow machine cuts it into more parts and frames than a fast one,
 * and a test passes on one and fails on the other. So the clock is stopped before each test file
 * (`stopped-clock.ts`): the work is cut by its amount alone, the same everywhere.
 *
 * A test of the cutting by time moves a clock of its own (`vi.spyOn(performance, 'now')`). One that
 * measures real time reads `machineTime`; a file whose tests all measure it, or wait for it, calls
 * `runClock` at its top.
 */

/** Stops `performance.now` */
export function stopClock(): void {
  performance.now = () => 0;
}

/** Gives `performance.now` back the time of the machine */
export function runClock(): void {
  // The stopped one stands in front of that of the prototype
  Reflect.deleteProperty(performance, 'now');
}

/** The time of the machine (ms), whatever the clock of the tests is at */
export function machineTime(): number {
  return Performance.prototype.now.call(performance);
}
