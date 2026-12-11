// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The slices the check of a load is cut into: the work of the check that grows with the number of
 * features (the checks of their shape, the conversion of GeoJSON, the keys of their order) runs
 * in slices of the time of a part of the bulk edits, with a task given back between two of them,
 * read on the same clock and scheduled the same way. An image is a slice of its own. Nothing is
 * written while the check runs, so a check that fails in any slice writes nothing.
 */

import { jsonProblem } from '../../../store/built-in/validate.js';
import { DrawError } from '../../errors.js';

/**
 * The clock and the tasks of the slices: those of the bulk edits of the instance
 *
 * @internal
 */
export interface SliceClock {
  /** Runs a function in a later task */
  readonly schedule: (fn: () => void) => void;
  /** The time of one slice (ms) */
  readonly budgetMs: number;
  /** The clock of the budget (ms) */
  readonly now: () => number;
  /** Whether the instance was destroyed: the check stops then */
  isDestroyed(): boolean;
}

/**
 * The slices of the check of one load
 *
 * @internal
 */
export interface CheckSlices {
  /**
   * Calls `each` with every item, in their order, giving a task back whenever the slice has taken
   * its time
   *
   * @throws What `each` throws, and `DrawError` with the code `invalidState` once the instance is
   *   destroyed
   */
  each<T>(items: readonly T[], each: (item: T, index: number) => void): Promise<void>;
  /**
   * Gives a task back when the slice has taken its time (a step of the check that does not grow
   * with the features, between two that do)
   */
  pass(): Promise<void>;
  /** Gives a task back now, and starts a new slice (after an image) */
  yield(): Promise<void>;
}

/** The error of a load whose instance is destroyed while it is checked */
function destroyedError(): DrawError {
  return new DrawError('invalidState', 'The draw instance was destroyed while the load was read');
}

/**
 * Makes the slices of the check of a load
 *
 * @internal
 */
export function createCheckSlices(clock: SliceClock): CheckSlices {
  let started = clock.now();

  const yieldNow = async (): Promise<void> => {
    await new Promise<void>((resolve) => clock.schedule(resolve));
    if (clock.isDestroyed()) throw destroyedError();
    started = clock.now();
  };

  const spent = (): boolean => clock.now() - started >= clock.budgetMs;

  return {
    async each(items, each) {
      if (clock.isDestroyed()) throw destroyedError();
      for (let i = 0; i < items.length; i++) {
        each(items[i], i);
        if (spent()) await yieldNow();
      }
    },
    async pass() {
      if (clock.isDestroyed()) throw destroyedError();
      if (spent()) await yieldNow();
    },
    yield: yieldNow,
  };
}

/**
 * Slices that never give a task back: for a check run at once (`parseNative`, `parseGeoJSON`)
 *
 * @internal
 */
export function atOnce(): CheckSlices {
  return {
    async each(items, each) {
      for (let i = 0; i < items.length; i++) each(items[i], i);
    },
    async pass() {},
    async yield() {},
  };
}

/**
 * Why the properties or the style of a feature read are not values the Store holds (null when
 * they are), as the Store judges them when the feature is written: each value of them, a key whose
 * value is `undefined` left out, is a value JSON holds (`jsonProblem`), a value of the style nested
 * in the style. A load checks it before it writes anything, so that a part it writes is never
 * refused for it
 *
 * @internal
 */
export function describeValuesProblem(
  properties: Readonly<Record<string, unknown>>,
  style: Readonly<Record<string, unknown>> | undefined,
): string | null {
  const within: unknown[] = [];
  for (const key in properties) {
    const value = properties[key];
    if (value === undefined) continue;
    within.length = 0;
    const problem = jsonProblem(value, within);
    if (problem !== null) return `the property ${JSON.stringify(key)}: ${problem}`;
  }
  for (const key in style ?? {}) {
    const value = (style as Record<string, unknown>)[key];
    if (value === undefined) continue;
    within.length = 0;
    within.push(style);
    const problem = jsonProblem(value, within);
    if (problem !== null) return `the key ${JSON.stringify(key)} of the style: ${problem}`;
  }
  return null;
}
