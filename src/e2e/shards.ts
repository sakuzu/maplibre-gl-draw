// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How CI divides the end-to-end tests among its machines (`--shard=1/10`)
 *
 * Vitest gives each machine as many files as the others, but a few files take most of the time, so
 * the files are given out by the minutes they take instead. Every file goes to exactly one machine:
 * one that is not listed here is taken for a short one.
 */

import { basename } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/** The minutes of the files that take over two on a machine of CI (December 2026) */
const MINUTES: Readonly<Record<string, number>> = {
  'motion-frames.e2e.test.ts': 23,
  'pictures.e2e.test.ts': 23,
  'rows-writes.e2e.test.ts': 20,
  'terrain-motion.e2e.test.ts': 20,
  'globe-motion.e2e.test.ts': 17,
  'dataset-order.e2e.test.ts': 14,
  'motion-boxes.e2e.test.ts': 12,
  'terrain-order.e2e.test.ts': 10,
  'examples.e2e.test.ts': 7,
  'motion-pictures.e2e.test.ts': 6,
  'motion-extents.e2e.test.ts': 5,
  'rows-drawing.e2e.test.ts': 3,
  'terrain-outline.e2e.test.ts': 3,
  'globe.e2e.test.ts': 2,
};

/** The minutes a file that is not listed is taken to need */
const SHORT = 0.7;

const minutesOf = (file: string): number => MINUTES[basename(file)] ?? SHORT;

/**
 * Divides files among machines: the longest first, each to the machine with the least to do
 *
 * @returns The files of each machine
 */
export function shardsOf(files: readonly string[], count: number): string[][] {
  const shards = Array.from({ length: count }, () => ({ minutes: 0, files: [] as string[] }));
  // Sorted by name as well: every machine must come to the same division
  const longestFirst = [...files].sort(
    (a, b) => minutesOf(b) - minutesOf(a) || (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const file of longestFirst) {
    const least = shards.reduce((a, b) => (b.minutes < a.minutes ? b : a));
    least.files.push(file);
    least.minutes += minutesOf(file);
  }
  return shards.map((shard) => shard.files);
}

/** Gives a machine its files by the time they take */
export class ShardByTime extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (!shard) return files;
    const ids = files.map((file) => file.moduleId);
    const own = new Set(shardsOf(ids, shard.count)[shard.index - 1]);
    return files.filter((file) => own.has(file.moduleId));
  }
}
