// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { createIdSet, DrawError, type FeatureStyle, type IdSet } from '@sakuzu/maplibre-gl-draw';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { styleEdits } from '../src/inspector/style-edits.js';
import { fakeDocument } from './fake-draw.js';

const OP = 1_000_000;
const RED = { fillColor: '#ff0000' };
const GREEN = { fillColor: '#00ff00' };
const BLUE = { fillColor: '#0000ff' };

const a = createIdSet(['a']);
const b = createIdSet(['b']);

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errors.mockRestore();
});

/** The edits on a draw instance whose bulk edits end when the test says so */
function setup() {
  const fake = fakeDocument();
  const calls: {
    ids: IdSet;
    style: FeatureStyle;
    end: (result?: unknown) => Promise<void>;
    fail: (error: unknown) => Promise<void>;
  }[] = [];
  /** Until the end of an edit has been taken in */
  const settled = async () => {
    for (let i = 0; i < 5; i++) await tick();
  };
  fake.mocks.features.updateAll.mockImplementation(
    (ids: IdSet, { style }: { style: FeatureStyle }) =>
      new Promise((resolve, reject) => {
        calls.push({
          ids,
          style,
          end: (result = {}) => {
            resolve(result);
            return settled();
          },
          fail: (error) => {
            reject(error);
            return settled();
          },
        });
      }),
  );
  const edits = styleEdits(fake.asDraw);
  /** What was given to core so far */
  const given = () => calls.map(({ ids, style }) => [...ids.iterate(), style]);
  return { fake, calls, edits, given };
}

describe('the style of many features', () => {
  it('writes at once, and shows the value until it is written', async () => {
    const { edits, calls, given } = setup();
    expect(edits.values()).toEqual({});
    edits.write(a, RED);
    expect(given()).toEqual([['a', RED]]);
    expect(calls[0].ids).toBe(a);
    expect(edits.values()).toEqual(RED);
    await calls[0].end();
    expect(edits.values()).toEqual({});
  });

  it('writes the last value of each key only of what changes meanwhile', async () => {
    const { edits, calls, given } = setup();
    edits.write(a, RED);
    edits.write(a, GREEN);
    edits.write(a, { fillOpacity: 0.5 });
    edits.write(a, BLUE);
    expect(given()).toHaveLength(1);
    expect(edits.values()).toEqual({ ...BLUE, fillOpacity: 0.5 });
    await calls[0].end();
    expect(given().slice(1)).toEqual([['a', { ...BLUE, fillOpacity: 0.5 }]]);
    expect(edits.values()).toEqual({ ...BLUE, fillOpacity: 0.5 });
    await calls[1].end();
    expect(given()).toHaveLength(2);
    expect(edits.values()).toEqual({});
  });

  it('shows no value for a key it removes, and the later of two changes of a key wins', async () => {
    const { edits, calls, given } = setup();
    edits.write(a, { ...RED, fillOpacity: 0.5 });
    edits.write(a, { fillColor: undefined });
    expect(edits.values()).toEqual({ fillOpacity: 0.5 });
    await calls[0].end();
    expect(given()[1]).toEqual(['a', { fillColor: undefined }]);
    expect(edits.values()).toEqual({});
    edits.write(a, BLUE);
    expect(edits.values()).toEqual(BLUE);
    await calls[1].end();
    expect(given()[2]).toEqual(['a', BLUE]);
  });

  it('gives what waits to core when the selection changes, for the features it was meant for', async () => {
    const { fake, edits, calls, given } = setup();
    edits.write(a, RED);
    edits.write(a, BLUE);
    fake.selectItems('feature', ['b']);
    expect(given()).toEqual([
      ['a', RED],
      ['a', BLUE],
    ]);
    // The values are those of the other features
    expect(edits.values()).toEqual({});
    // What is changed for the new selection waits until every edit given has ended
    edits.write(b, GREEN);
    expect(edits.values()).toEqual(GREEN);
    await calls[0].end();
    expect(given()).toHaveLength(2);
    expect(edits.values()).toEqual(GREEN);
    await calls[1].end();
    expect(given()[2]).toEqual(['b', GREEN]);
  });

  it('holds what waits until the change a change of the selection came with', () => {
    const { fake, edits, given } = setup();
    edits.write(a, RED);
    edits.write(a, BLUE);
    fake.selectItems('feature', ['b'], OP);
    expect(given()).toHaveLength(1);
    fake.tellChange({ operationId: OP + 1 });
    expect(given()).toHaveLength(1);
    fake.tellChange({ operationId: OP });
    expect(given()[1]).toEqual(['a', BLUE]);
  });

  it('keeps the order when the selection changes again while something is held', () => {
    const { fake, edits, given } = setup();
    edits.write(a, RED);
    edits.write(a, BLUE);
    fake.selectItems('feature', ['b'], OP);
    edits.write(b, GREEN);
    fake.selectItems('feature', ['c']);
    expect(given()).toHaveLength(1);
    fake.tellChange({ operationId: OP });
    expect(given().slice(1)).toEqual([
      ['a', BLUE],
      ['b', GREEN],
    ]);
  });

  it('drops what waits when the whole document is replaced', async () => {
    const { fake, edits, calls, given } = setup();
    edits.write(a, RED);
    edits.write(a, BLUE);
    fake.tellChange({ reset: true });
    expect(edits.values()).toEqual(RED);
    await calls[0].end();
    expect(given()).toHaveLength(1);
    // Also when the selection changed with it
    edits.write(a, RED);
    edits.write(a, BLUE);
    fake.selectItems(null, [], OP);
    fake.tellChange({ operationId: OP, reset: true });
    await calls[1].end();
    expect(given()).toHaveLength(2);
  });

  it('goes back to the values of the document when core refuses, stops or fails', async () => {
    const { edits, calls, given } = setup();
    edits.write(a, RED);
    await calls[0].end(null);
    expect(edits.values()).toEqual({});
    edits.write(a, RED);
    await calls[1].end({ stopped: true });
    expect(edits.values()).toEqual({});
    expect(errors).not.toHaveBeenCalled();
    // What waits is written all the same
    const error = new DrawError('invalidInput', 'no');
    edits.write(a, RED);
    edits.write(a, BLUE);
    await calls[2].fail(error);
    expect(errors).toHaveBeenCalledWith(error);
    expect(given()[3]).toEqual(['a', BLUE]);
    expect(edits.values()).toEqual(BLUE);
  });

  it('drops what waits when the draw instance was destroyed', async () => {
    const { edits, calls, given } = setup();
    edits.write(a, RED);
    edits.write(a, BLUE);
    await calls[0].fail(new DrawError('invalidState', 'destroyed'));
    expect(given()).toHaveLength(1);
    expect(edits.values()).toEqual({});
  });

  it('gives what waits to core when it is destroyed, and follows nothing then', async () => {
    const { fake, edits, calls, given } = setup();
    edits.write(a, RED);
    edits.write(a, BLUE);
    fake.selectItems('feature', ['b'], OP);
    edits.write(b, GREEN);
    edits.destroy();
    edits.destroy();
    expect(given().slice(1)).toEqual([
      ['a', BLUE],
      ['b', GREEN],
    ]);
    expect(fake.listenerCount()).toBe(0);
    for (const edit of calls) await edit.end();
    edits.write(b, RED);
    expect(given()).toHaveLength(3);
  });
});
