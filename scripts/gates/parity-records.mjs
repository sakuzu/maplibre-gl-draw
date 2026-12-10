// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The gate of the records of the table of what the instance does (src/parity/records/): a row
// keeps the value it was recorded with on the published version. scripts/gates/parity-baseline.json
// holds the digest of the value of every row of those records, by axis. The gate fails when the
// value of a row is not the one of its digest and the row has no mark of a decided change in
// src/parity/marks.json, and when a row of the baseline is no longer recorded. A row the baseline
// does not have may be added. Only the maintainer changes the baseline.
//
// The gate owns the rule of the shape of the marks too. A mark is on a recorded row of an axis of
// the table, names the changes by their numbers in the list of the changes of the specification
// of 3.0 (1 to 176), the decided changes made after that list by their names in its `decisions`,
// or both, and says what the row reads after them (`after`), naming each (`<number>: `,
// `<name>: `). `decisions` is the one list in this repository of the decided changes made after
// that list: each has a summary of what it decided and names the heading of a file of this
// repository that states it (`<path>#<anchor>`).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readList, result } from './lib/files.mjs';

/** The numbers of the list of the changes of the specification of 3.0 */
export const FIRST_CHANGE = 1;
export const LAST_CHANGE = 176;

export const name = 'parity-records';

/** A value written with the keys of every object in order, so that the order of keys is no change */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The digest of the value of a row */
export function digestOfValue(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

/**
 * The digests of the rows of the text of a record file (a JSON line per row or scene)
 *
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function rowDigests(text) {
  const out = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    if (typeof entry.row === 'string') out.set(entry.row, digestOfValue(entry.value));
  }
  return out;
}

/** The anchor GitHub gives a heading */
export function anchorOf(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
}

/**
 * Whether a link `<path>#<anchor>` names a heading of a file of the repository
 *
 * @param {string} root
 * @param {unknown} link
 */
function sectionExists(root, link) {
  if (typeof link !== 'string') return false;
  const [path, anchor] = link.split('#');
  if (!path || !anchor) return false;
  const file = join(root, path);
  if (!existsSync(file)) return false;
  return readFileSync(file, 'utf8')
    .split('\n')
    .some((line) => /^#{1,6} /.test(line) && anchorOf(line.replace(/^#+ /, '')) === anchor);
}

/**
 * Whether a text says a label (`<label>: `) at its start or after white space: the label of the
 * change 1 is not said by `11: `, nor a name of a decision by a longer name that ends with it
 *
 * @param {string} text
 * @param {string} label
 * @returns {boolean}
 */
function saysLabel(text, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\s)${escaped}: `).test(text);
}

/**
 * The problem of the shape of a mark, or null for none
 *
 * @param {unknown} mark
 * @param {Record<string, unknown>} decisions
 * @returns {string | null}
 */
export function markProblem(mark, decisions) {
  if (mark === null || typeof mark !== 'object') return 'is not an object';
  const {
    changes = [],
    decisions: names = [],
    after,
  } = /** @type {Record<string, unknown>} */ (mark);
  if (!Array.isArray(changes) || !Array.isArray(names)) {
    return 'has changes or decisions that are not lists';
  }
  if (changes.length + names.length === 0) return 'names no change and no decision';
  const wrong = changes.find((n) => !Number.isInteger(n) || n < FIRST_CHANGE || n > LAST_CHANGE);
  if (wrong !== undefined) {
    return `names ${JSON.stringify(wrong)}, not a number of the list of the changes (${FIRST_CHANGE} to ${LAST_CHANGE})`;
  }
  const unknown = names.find((name) => typeof name !== 'string' || !Object.hasOwn(decisions, name));
  if (unknown !== undefined) return `names ${JSON.stringify(unknown)}, not a name of decisions`;
  if (typeof after !== 'string') return 'says nothing of the value after its changes (after)';
  const unsaid = [...changes, ...names].find((what) => !saysLabel(after, String(what)));
  if (unsaid !== undefined) return `does not say "${unsaid}: " in after`;
  return null;
}

/**
 * The problems of the marks and their decisions (see the head of the file)
 *
 * @param {string} root
 * @param {{
 *   decisions?: Record<string, unknown>,
 *   marks?: Record<string, Record<string, unknown>>,
 * }} list
 * @returns {string[]}
 */
export function marksProblems(root, list) {
  const out = [];
  const decisions = list.decisions ?? {};
  for (const [name, decision] of Object.entries(decisions)) {
    const { doc, summary } = /** @type {{ doc?: unknown, summary?: unknown }} */ (decision ?? {});
    if (typeof summary !== 'string' || summary === '') {
      out.push(`src/parity/marks.json: the decision "${name}" has no summary`);
    }
    if (!sectionExists(root, doc)) {
      out.push(
        `src/parity/marks.json: the decision "${name}" does not name a heading of a file of the repository (${JSON.stringify(doc)})`,
      );
    }
  }
  for (const [axis, rows] of Object.entries(list.marks ?? {})) {
    const file = join(root, 'src', 'parity', 'records', `${axis}.jsonl`);
    if (!existsSync(file)) {
      out.push(`src/parity/marks.json: the axis "${axis}" has no records (src/parity/records/)`);
      continue;
    }
    const recorded = rowDigests(readFileSync(file, 'utf8'));
    for (const [row, mark] of Object.entries(rows)) {
      if (!recorded.has(row)) {
        out.push(`src/parity/marks.json: the mark of "${row}" is on no row of ${axis}.jsonl`);
      }
      const problem = markProblem(mark, decisions);
      if (problem) out.push(`src/parity/marks.json: the mark of "${row}" ${problem}`);
    }
  }
  return out;
}

/** @param {{ root: string }} ctx */
export function check(ctx) {
  const { root } = ctx;
  const out = result(name);
  const baseline = readList(root, 'parity-baseline.json').rows ?? {};
  const marksFile = join(root, 'src', 'parity', 'marks.json');
  const list = existsSync(marksFile) ? JSON.parse(readFileSync(marksFile, 'utf8')) : {};
  const marks = list.marks ?? {};
  out.errors.push(...marksProblems(root, list));
  let changed = 0;
  for (const [axis, rows] of Object.entries(baseline)) {
    const file = join(root, 'src', 'parity', 'records', `${axis}.jsonl`);
    const now = existsSync(file) ? rowDigests(readFileSync(file, 'utf8')) : new Map();
    for (const [row, digest] of Object.entries(rows)) {
      const current = now.get(row);
      if (current === undefined) {
        out.errors.push(
          `src/parity/records/${axis}.jsonl no longer records the row "${row}" of scripts/gates/parity-baseline.json`,
        );
      } else if (current !== digest) {
        if (marks[axis]?.[row]) changed += 1;
        else {
          out.errors.push(
            `src/parity/records/${axis}.jsonl: the value of the row "${row}" is not the one of scripts/gates/parity-baseline.json, and src/parity/marks.json has no mark for it`,
          );
        }
      }
    }
  }
  if (changed > 0) out.notes.push(`${changed} marked rows have a value of their change`);
  return out;
}
