// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Scales a time limit of a test, of the unit tests and of those that run a browser
 *
 * A CI runner is several times slower than a development machine, most of all at the software
 * WebGL the pages render on. The CI workflow sets `TEST_TIMEOUT_SCALE`; without it the limit is
 * used as written.
 */
export function testTimeout(ms: number): number {
  const scale = Number(process.env.TEST_TIMEOUT_SCALE ?? '1');
  return Number.isFinite(scale) && scale > 0 ? ms * scale : ms;
}
