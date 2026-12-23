// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The tag of an instance of the rows: the kind, the row and the turn it holds are read back from
 * its bits, as the shaders take them out of it, and the shaders mask the kind they shift down (the
 * turn is above it)
 */

import { describe, expect, it } from 'vitest';
import { EXTENT_PASS_VERTEX_SOURCE } from '../../motion-extents/extent-pass.js';
import {
  ROWS_INSTANCE_FLOATS,
  ROWS_KIND,
  ROWS_ROW_MASK,
  type RowsKind,
  readRowsInstance,
  turnOfTag,
  writeCollapsedInstance,
  writeRowsInstance,
} from './rows-format.js';
import { buildRowsVertexSource } from './rows-shader.js';

const KINDS = Object.values(ROWS_KIND) as RowsKind[];
/** Rows whose lowest bit is set, up to the last one a tag holds, and the first row */
const ROWS = [0, 1, 3, 1_023, 262_145, ROWS_ROW_MASK];
const TURNS = [0, 1, -1, -4, 3];

/** What the shaders take out of the bits of the tag of an instance */
function partsOf(instances: Float32Array, at: number) {
  const tag = new Uint32Array(instances.buffer)[at * ROWS_INSTANCE_FLOATS] as number;
  const turn = (tag >> 24) & 7;
  return { kind: (tag >> 21) & 7, row: tag & 0x1fffff, k: turn >= 4 ? turn - 8 : turn };
}

/** Every kind, row and turn, with the instance each is written at */
const CASES = KINDS.flatMap((kind) =>
  ROWS.flatMap((row) => TURNS.map((k) => ({ kind, row, k }))),
).map((parts, at) => ({ ...parts, at }));

describe('the tag of an instance', () => {
  it('holds the kind, the row and the turn it is written with, bit for bit', () => {
    const instances = new Float32Array(CASES.length * ROWS_INSTANCE_FLOATS);
    for (const { at, kind, row, k } of CASES) {
      writeRowsInstance(instances, at, kind, row, k, 4, 5, 6, 7, 8, 9, 10);
    }
    for (const { at, kind, row, k } of CASES) {
      expect(partsOf(instances, at)).toEqual({ kind, row, k });
      expect(turnOfTag(instances[at * ROWS_INSTANCE_FLOATS] as number)).toBe(k);
      expect(readRowsInstance(instances, at)).toEqual({
        kind,
        row,
        k,
        indices: [4, 5, 6, 7],
        extra: 8,
        t0: 9,
        t1: 10,
      });
    }
  });

  it('keeps its bits when it is copied through a number', () => {
    const instances = new Float32Array(ROWS_INSTANCE_FLOATS);
    const copy = new Float32Array(1);
    for (const { kind, row, k } of CASES) {
      writeRowsInstance(instances, 0, kind, row, k, 0, 0, 0, 0);
      copy[0] = instances[0] as number;
      expect(partsOf(copy, 0)).toEqual({ kind, row, k });
    }
  });

  it('is the kind and the row alone on the turn 0', () => {
    const instances = new Float32Array(ROWS_INSTANCE_FLOATS);
    for (const kind of KINDS) {
      for (const row of ROWS) {
        writeRowsInstance(instances, 0, kind, row, 0, 0, 0, 0, 0);
        expect(new Uint32Array(instances.buffer)[0]).toBe(kind * 2 ** 21 + row);
      }
    }
  });

  it('holds the turn given in an instance that draws nothing', () => {
    const instances = new Float32Array(2 * ROWS_INSTANCE_FLOATS);
    for (const row of ROWS) {
      for (const k of TURNS) {
        writeCollapsedInstance(instances, 1, row, 12, k);
        expect(partsOf(instances, 1)).toEqual({ kind: ROWS_KIND.fill, row, k });
        expect(readRowsInstance(instances, 1).indices).toEqual([12, 12, 12, 12]);
      }
    }
  });
});

describe('the shaders that read the tag of an instance', () => {
  for (const [name, source] of Object.entries({
    'the rows, with the dashes': buildRowsVertexSource('', ''),
    'the rows, without the dashes': buildRowsVertexSource('', '', false),
    'the edge pass of the extents': EXTENT_PASS_VERTEX_SOURCE,
  })) {
    it(`mask the kind wherever they shift it down: ${name}`, () => {
      const code = source.replace(/\/\/.*$/gm, '');
      const shifted = code.match(/a_tag\s*>>\s*21u?\b/g) ?? [];
      const masked = code.match(/\(\s*a_tag\s*>>\s*21u\s*\)\s*&\s*7u\b/g) ?? [];
      expect(shifted.length).toBeGreaterThan(0);
      expect(masked).toHaveLength(shifted.length);
    });
  }
});
