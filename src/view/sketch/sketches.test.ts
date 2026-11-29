// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The sketches of an instance: the order they apply in, the mark of a write, and the features
 * their listeners are told
 */

import { describe, expect, it } from 'vitest';
import { makeIdSet } from '../../api/impl/id-set.js';
import type { TransformOperation } from '../../shared/types/model.js';
import { NO_LOCKS } from '../../test-utils.js';
import { Sketches } from './sketches.js';

const move = (x: number): TransformOperation => ({ kind: 'translate', from: [0, 0], to: [x, 0] });

/** The features each change told, in order */
function told(sketches: Sketches): string[][] {
  const out: string[][] = [];
  sketches.subscribe((features) => out.push([...features]));
  return out;
}

describe('the sketches', () => {
  it('draw a feature with the sketch added last that names it', () => {
    const sketches = new Sketches(NO_LOCKS.membersOf);
    sketches.put({ id: 's1', edit: { kind: 'transform', target: ['a', 'b'], operation: move(1) } });
    sketches.put({ id: 's2', edit: { kind: 'transform', target: ['b'], operation: move(2) } });

    expect(sketches.transformOf('a')).toEqual(move(1));
    expect(sketches.transformOf('b')).toEqual(move(2));
    expect(sketches.transformOf('c')).toBeNull();
  });

  it('keep the place of a sketch added again with its ID', () => {
    const sketches = new Sketches(NO_LOCKS.membersOf);
    sketches.put({ id: 's1', edit: { kind: 'transform', target: ['a'], operation: move(1) } });
    sketches.put({ id: 's2', edit: { kind: 'transform', target: ['a'], operation: move(2) } });
    sketches.put({ id: 's1', edit: { kind: 'transform', target: ['a'], operation: move(3) } });

    expect(sketches.list().map((s) => s.id)).toEqual(['s1', 's2']);
    expect(sketches.transformOf('a')).toEqual(move(2));
  });

  it('take a set of IDs as their target', () => {
    const sketches = new Sketches(NO_LOCKS.membersOf);
    const target = makeIdSet(['a', 'b']);
    sketches.put({ id: 's', edit: { kind: 'transform', target, operation: move(1) } });

    expect(sketches.transformOf('b')).toEqual(move(1));
    const edit = sketches.get('s')?.edit;
    expect(edit?.kind === 'transform' ? edit.target : null).toBe(target);
  });

  it('tell the features whose drawing changed, those of the target before included', () => {
    const sketches = new Sketches(NO_LOCKS.membersOf);
    const changes = told(sketches);
    const target = ['a', 'b'];
    sketches.put({ id: 's', edit: { kind: 'transform', target, operation: move(1) } });
    sketches.put({ id: 's', edit: { kind: 'transform', target, operation: move(2) } });
    sketches.put({ id: 's', edit: { kind: 'transform', target: ['b', 'c'], operation: move(3) } });
    sketches.remove('s');

    expect(changes).toEqual([
      ['a', 'b'],
      ['a', 'b'],
      ['a', 'b', 'c'],
      ['b', 'c'],
    ]);
    expect(sketches.empty).toBe(true);
    expect(sketches.remove('s')).toBe(false);
  });

  it('draw a feature a change of the operation that writes them updated as the document holds it, once marked', () => {
    const sketches = new Sketches(NO_LOCKS.membersOf);
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['a', 'b'], operation: move(1) },
      writtenBy: 7,
    });
    // Before the mark, a change is not the write of the sketch
    sketches.noteChange(7, () => ['a']);
    expect(sketches.transformOf('a')).toEqual(move(1));

    sketches.markBeingWritten('s');
    expect(sketches.get('s')?.isBeingWritten).toBe(true);
    const changes = told(sketches);
    // A change of another operation is not its write
    sketches.noteChange(8, () => ['a', 'b']);
    expect(sketches.transformOf('a')).toEqual(move(1));
    sketches.noteChange(7, () => ['a', 'c']);

    expect(sketches.transformOf('a')).toBeNull();
    expect(sketches.transformOf('b')).toEqual(move(1));
    // The write tells what it changed; the features written are drawn as they are already
    expect(changes).toEqual([]);
    sketches.remove('s');
    expect(changes).toEqual([['b']]);
  });

  it('change their revision with every change of what they draw', () => {
    const sketches = new Sketches(NO_LOCKS.membersOf);
    const before = sketches.revision;
    sketches.put({
      id: 's',
      edit: { kind: 'transform', target: ['a'], operation: move(1) },
      writtenBy: 3,
    });
    const put = sketches.revision;
    sketches.markBeingWritten('s');
    sketches.noteChange(3, () => ['a']);
    const written = sketches.revision;

    expect(put).toBeGreaterThan(before);
    expect(written).toBeGreaterThan(put);
  });
});
