// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The marks of the rows a decided change of the public API changes (src/parity/marks.json)
 *
 * A mark names the changes by their numbers in the list of the changes of the specification of
 * 3.0 (numbered 1 to 176), and the decided changes made after that list by their names in
 * `decisions`, and says what the row reads after them. A decision names the section of the docs of
 * this repository that states the behaviour it decided. Only a marked row may have its record
 * changed, and only as its mark says; a row without a mark keeps its record.
 */

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { PARITY_AXES, readParityRecords } from '../test-utils.js';

interface Mark {
  changes?: number[];
  decisions?: string[];
  after: string;
}

interface Decision {
  doc: string;
  summary: string;
}

const { decisions, marks } = JSON.parse(
  await readFile(new URL('./marks.json', import.meta.url), 'utf8'),
) as {
  decisions: Record<string, Decision>;
  marks: Record<string, Record<string, Mark>>;
};

/** The root of the repository */
const ROOT = new URL('../../', import.meta.url);

/** The anchor GitHub gives a heading */
function anchorOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
}

/** Whether a link `path#anchor` names a heading of a file of the repository */
async function sectionExists(link: string): Promise<boolean> {
  const [path, anchor] = link.split('#');
  if (!path || !anchor) return false;
  const text = await readFile(new URL(path, ROOT), 'utf8').catch(() => undefined);
  return (text ?? '')
    .split('\n')
    .some((line) => /^#{1,6} /.test(line) && anchorOf(line.replace(/^#+ /, '')) === anchor);
}

/** The numbers of the list of the changes */
const FIRST_CHANGE = 1;
const LAST_CHANGE = 176;

describe('the marks of the rows that decided changes change', () => {
  it('name decisions that name a section of the docs and say what they decided', async () => {
    const wrong: string[] = [];
    for (const [name, decision] of Object.entries(decisions)) {
      if (!decision.summary || !(await sectionExists(decision.doc))) wrong.push(name);
    }
    expect(wrong).toEqual([]);
  });

  it('are on the axes of the table', () => {
    expect(
      Object.keys(marks).filter((axis) => !(PARITY_AXES as readonly string[]).includes(axis)),
    ).toEqual([]);
  });

  for (const axis of PARITY_AXES) {
    const rows = marks[axis] ?? {};
    it(`of ${axis} are on recorded rows`, async () => {
      const recorded = await readParityRecords(axis);
      expect(Object.keys(rows).filter((row) => !recorded.rows.has(row))).toEqual([]);
    });
    it(`of ${axis} carry the numbers or names of the changes and the value after them`, () => {
      const wrong = Object.entries(rows).filter(([, mark]) => {
        const numbers = mark.changes ?? [];
        const names = mark.decisions ?? [];
        return (
          numbers.length + names.length === 0 ||
          numbers.some((n) => !Number.isInteger(n) || n < FIRST_CHANGE || n > LAST_CHANGE) ||
          names.some((name) => !Object.hasOwn(decisions, name)) ||
          typeof mark.after !== 'string' ||
          numbers.some((n) => !mark.after.includes(`${n}: `)) ||
          names.some((name) => !mark.after.includes(`${name}: `))
        );
      });
      expect(wrong.map(([row]) => row)).toEqual([]);
    });
  }
});
