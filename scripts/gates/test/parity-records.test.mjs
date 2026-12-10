// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { anchorOf, check, digestOfValue, marksProblems, rowDigests } from '../parity-records.mjs';
import { cleanUp, tree, write } from './fixture.mjs';

afterEach(cleanUp);

/** The root of the repository */
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The marks of the repository (src/parity/marks.json) */
const realMarks = () => JSON.parse(readFileSync(join(REPO, 'src/parity/marks.json'), 'utf8'));

/** The lines of a record file: a scene and its rows */
const lines = (scene, rows) =>
  `${[
    JSON.stringify({ scene, uses: ['FeaturesCollection.get'] }),
    ...Object.entries(rows).map(([view, value]) =>
      JSON.stringify({ row: `${scene} | ${view}`, value }),
    ),
  ].join('\n')}\n`;

const RECORDED = {
  'features.get pt': { value: { id: 'pt', visible: true }, events: [] },
  'features.get ln': { value: { id: 'ln', visible: true }, events: [['feature.updated']] },
};

const records = (scenes) =>
  Object.entries(scenes)
    .map(([scene, rows]) => lines(scene, rows))
    .join('');

describe('the gate of the records of the table', () => {
  const base = () =>
    tree({
      'scripts/gates/parity-baseline.json': {
        commit: 'abc',
        rows: { reads: Object.fromEntries(rowDigests(records(RECORDED))) },
      },
      'src/parity/marks.json': {
        marks: {
          reads: {
            'features.get ln | value': { changes: [30], after: '30: the value after the change' },
          },
        },
      },
      'src/parity/records/reads.jsonl': records(RECORDED),
    });

  it('passes on the records of the baseline, and on rows added to them', () => {
    const root = base();
    expect(check({ root }).errors).toEqual([]);
    write(root, {
      'src/parity/records/reads.jsonl': records({
        ...RECORDED,
        'features.get pg': { value: { id: 'pg' } },
      }),
    });
    expect(check({ root }).errors).toEqual([]);
  });

  it('reads a value whatever the order of its keys', () => {
    expect(digestOfValue({ a: 1, b: [2, { c: 3, d: 4 }] })).toBe(
      digestOfValue({ b: [2, { d: 4, c: 3 }], a: 1 }),
    );
    expect(digestOfValue([1, 2])).not.toBe(digestOfValue([2, 1]));
  });

  it('fails when the value of a row without a mark changes', () => {
    const root = base();
    write(root, {
      'src/parity/records/reads.jsonl': records({
        ...RECORDED,
        'features.get pt': { value: { id: 'pt', visible: false }, events: [] },
      }),
    });
    expect(check({ root }).errors).toEqual([
      'src/parity/records/reads.jsonl: the value of the row "features.get pt | value" is not the one of scripts/gates/parity-baseline.json, and src/parity/marks.json has no mark for it',
    ]);
  });

  it('fails when a row without a mark is removed', () => {
    const root = base();
    write(root, {
      'src/parity/records/reads.jsonl': records({
        'features.get pt': { value: { id: 'pt', visible: true } },
        'features.get ln': RECORDED['features.get ln'],
      }),
    });
    expect(check({ root }).errors).toEqual([
      'src/parity/records/reads.jsonl no longer records the row "features.get pt | events" of scripts/gates/parity-baseline.json',
    ]);
  });

  it('passes when the value of a row with a mark changes', () => {
    const root = base();
    write(root, {
      'src/parity/records/reads.jsonl': records({
        ...RECORDED,
        'features.get ln': { value: { id: 'ln' }, events: [['feature.updated']] },
      }),
    });
    const r = check({ root });
    expect(r.errors).toEqual([]);
    expect(r.notes).toEqual(['1 marked rows have a value of their change']);
  });

  describe('the shape of the marks', () => {
    /** A tree whose marks.json is the given one, with a doc of two headings */
    const withMarks = (list) => {
      const root = base();
      write(root, {
        'docs/notes.md': '# Notes\n\n## A decided change\n\nText.\n',
        'src/parity/marks.json': list,
      });
      return root;
    };
    const DECISION = { doc: 'docs/notes.md#a-decided-change', summary: 'What it decided.' };

    it('passes on numbers, on names of decisions, and on both, each named in after', () => {
      const root = withMarks({
        decisions: { 'a-change': DECISION },
        marks: {
          reads: {
            'features.get ln | value': { changes: [1, 176], after: '1: one. 176: the last.' },
            'features.get pt | value': { decisions: ['a-change'], after: 'a-change: it.' },
            'features.get pt | events': {
              changes: [30],
              decisions: ['a-change'],
              after: '30: x. a-change: y.',
            },
          },
        },
      });
      expect(check({ root }).errors).toEqual([]);
    });

    it('fails on a mark that names nothing, a number out of the list, or an unknown name', () => {
      const root = withMarks({
        decisions: { 'a-change': DECISION },
        marks: {
          reads: {
            'features.get ln | value': { after: 'nothing' },
            'features.get pt | value': { changes: [177], after: '177: after the list' },
            'features.get pt | events': { decisions: ['other'], after: 'other: x' },
            'features.get ln | events': { changes: [1.5], after: '1.5: x' },
          },
        },
      });
      expect(check({ root }).errors).toEqual([
        'src/parity/marks.json: the mark of "features.get ln | value" names no change and no decision',
        'src/parity/marks.json: the mark of "features.get pt | value" names 177, not a number of the list of the changes (1 to 176)',
        'src/parity/marks.json: the mark of "features.get pt | events" names "other", not a name of decisions',
        'src/parity/marks.json: the mark of "features.get ln | events" names 1.5, not a number of the list of the changes (1 to 176)',
      ]);
    });

    it('fails on a mark whose after does not name each of its changes', () => {
      const root = withMarks({
        decisions: { 'a-change': DECISION },
        marks: {
          reads: {
            'features.get ln | value': { changes: [30, 31], after: '30: only one' },
            'features.get pt | value': { decisions: ['a-change'], after: 'a-change, said so' },
            'features.get pt | events': { changes: [30] },
          },
        },
      });
      expect(check({ root }).errors).toEqual([
        'src/parity/marks.json: the mark of "features.get ln | value" does not say "31: " in after',
        'src/parity/marks.json: the mark of "features.get pt | value" does not say "a-change: " in after',
        'src/parity/marks.json: the mark of "features.get pt | events" says nothing of the value after its changes (after)',
      ]);
    });

    it('fails on a label said only inside a longer label', () => {
      const root = withMarks({
        decisions: { 'a-change': DECISION },
        marks: {
          reads: {
            'features.get ln | value': { changes: [1, 11], after: '11: only eleven' },
            'features.get pt | value': { decisions: ['a-change'], after: 'not-a-change: x' },
          },
        },
      });
      expect(check({ root }).errors).toEqual([
        'src/parity/marks.json: the mark of "features.get ln | value" does not say "1: " in after',
        'src/parity/marks.json: the mark of "features.get pt | value" does not say "a-change: " in after',
      ]);
    });

    it('fails on a mark of a row or an axis that is not recorded', () => {
      const root = withMarks({
        marks: {
          reads: { 'features.get gone | value': { changes: [30], after: '30: x' } },
          nowhere: { 'features.get pt | value': { changes: [30], after: '30: x' } },
        },
      });
      expect(check({ root }).errors).toEqual([
        'src/parity/marks.json: the mark of "features.get gone | value" is on no row of reads.jsonl',
        'src/parity/marks.json: the axis "nowhere" has no records (src/parity/records/)',
      ]);
    });

    it('fails on a decision without a summary or without a heading of a file it names', () => {
      const root = withMarks({
        decisions: {
          'no-summary': { doc: DECISION.doc, summary: '' },
          'no-heading': { doc: 'docs/notes.md#another-change', summary: 'x' },
          'no-file': { doc: 'docs/gone.md#notes', summary: 'x' },
          'no-anchor': { doc: 'docs/notes.md', summary: 'x' },
        },
        marks: {},
      });
      expect(check({ root }).errors).toEqual([
        'src/parity/marks.json: the decision "no-summary" has no summary',
        'src/parity/marks.json: the decision "no-heading" does not name a heading of a file of the repository ("docs/notes.md#another-change")',
        'src/parity/marks.json: the decision "no-file" does not name a heading of a file of the repository ("docs/gone.md#notes")',
        'src/parity/marks.json: the decision "no-anchor" does not name a heading of a file of the repository ("docs/notes.md")',
      ]);
    });

    it('reads a heading as GitHub makes its anchor', () => {
      expect(anchorOf(' Features without a geometry ')).toBe('features-without-a-geometry');
      expect(anchorOf('`version` and 3.x: the rules')).toBe('version-and-3x-the-rules');
    });

    it('checks the marks of the repository', () => {
      expect(marksProblems(REPO, realMarks())).toEqual([]);
    });
  });
});
