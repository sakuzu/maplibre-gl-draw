// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { createIdSet, DrawError, type FeatureStyle, type IdSet } from '@sakuzu/maplibre-gl-draw';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { styleWriter } from '../src/inspector/style-writer.js';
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

/** A writer over a draw instance whose bulk edits end when the test says so */
function setup() {
  const fake = fakeDocument();
  const edits: {
    ids: IdSet;
    style: FeatureStyle;
    end: (result?: unknown) => Promise<void>;
    fail: (error: unknown) => Promise<void>;
  }[] = [];
  /** Until the writer has taken the end of an edit in */
  const settled = async () => {
    for (let i = 0; i < 5; i++) await tick();
  };
  fake.mocks.features.updateAll.mockImplementation(
    (ids: IdSet, { style }: { style: FeatureStyle }) =>
      new Promise((resolve, reject) => {
        edits.push({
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
  const writer = styleWriter(fake.asDraw);
  /** What was given to core so far */
  const given = () => edits.map(({ ids, style }) => [...ids.iterate(), style]);
  return { fake, edits, writer, given };
}

describe('the writer of the style of many features', () => {
  it('writes at once, and shows the value until it is written', async () => {
    const { writer, edits, given } = setup();
    expect(writer.values()).toEqual({});
    writer.write(a, RED);
    expect(given()).toEqual([['a', RED]]);
    expect(edits[0].ids).toBe(a);
    expect(writer.values()).toEqual(RED);
    await edits[0].end();
    expect(writer.values()).toEqual({});
  });

  it('writes the last value of each key only of what changes meanwhile', async () => {
    const { writer, edits, given } = setup();
    writer.write(a, RED);
    writer.write(a, GREEN);
    writer.write(a, { fillOpacity: 0.5 });
    writer.write(a, BLUE);
    expect(given()).toHaveLength(1);
    expect(writer.values()).toEqual({ ...BLUE, fillOpacity: 0.5 });
    await edits[0].end();
    expect(given().slice(1)).toEqual([['a', { ...BLUE, fillOpacity: 0.5 }]]);
    expect(writer.values()).toEqual({ ...BLUE, fillOpacity: 0.5 });
    await edits[1].end();
    expect(given()).toHaveLength(2);
    expect(writer.values()).toEqual({});
  });

  it('shows no value for a key it removes, and the later of two changes of a key wins', async () => {
    const { writer, edits, given } = setup();
    writer.write(a, { ...RED, fillOpacity: 0.5 });
    writer.write(a, { fillColor: undefined });
    expect(writer.values()).toEqual({ fillOpacity: 0.5 });
    await edits[0].end();
    expect(given()[1]).toEqual(['a', { fillColor: undefined }]);
    expect(writer.values()).toEqual({});
    writer.write(a, BLUE);
    expect(writer.values()).toEqual(BLUE);
    await edits[1].end();
    expect(given()[2]).toEqual(['a', BLUE]);
  });

  it('gives what waits to core when the selection changes, for the features it was meant for', async () => {
    const { fake, writer, edits, given } = setup();
    writer.write(a, RED);
    writer.write(a, BLUE);
    fake.selectItems('feature', ['b']);
    expect(given()).toEqual([
      ['a', RED],
      ['a', BLUE],
    ]);
    // The values are those of the other features
    expect(writer.values()).toEqual({});
    // What is changed for the new selection waits until every edit given has ended
    writer.write(b, GREEN);
    expect(writer.values()).toEqual(GREEN);
    await edits[0].end();
    expect(given()).toHaveLength(2);
    expect(writer.values()).toEqual(GREEN);
    await edits[1].end();
    expect(given()[2]).toEqual(['b', GREEN]);
  });

  it('holds what waits until the change a change of the selection came with', () => {
    const { fake, writer, given } = setup();
    writer.write(a, RED);
    writer.write(a, BLUE);
    fake.selectItems('feature', ['b'], OP);
    expect(given()).toHaveLength(1);
    fake.tellChange({ operationId: OP + 1 });
    expect(given()).toHaveLength(1);
    fake.tellChange({ operationId: OP });
    expect(given()[1]).toEqual(['a', BLUE]);
  });

  it('keeps the order when the selection changes again while something is held', () => {
    const { fake, writer, given } = setup();
    writer.write(a, RED);
    writer.write(a, BLUE);
    fake.selectItems('feature', ['b'], OP);
    writer.write(b, GREEN);
    fake.selectItems('feature', ['c']);
    expect(given()).toHaveLength(1);
    fake.tellChange({ operationId: OP });
    expect(given().slice(1)).toEqual([
      ['a', BLUE],
      ['b', GREEN],
    ]);
  });

  it('drops what waits when the whole document is replaced', async () => {
    const { fake, writer, edits, given } = setup();
    writer.write(a, RED);
    writer.write(a, BLUE);
    fake.tellChange({ reset: true });
    expect(writer.values()).toEqual(RED);
    await edits[0].end();
    expect(given()).toHaveLength(1);
    // Also when the selection changed with it
    writer.write(a, RED);
    writer.write(a, BLUE);
    fake.selectItems(null, [], OP);
    fake.tellChange({ operationId: OP, reset: true });
    await edits[1].end();
    expect(given()).toHaveLength(2);
  });

  it('goes back to the values of the document when core refuses, stops or fails', async () => {
    const { writer, edits, given } = setup();
    writer.write(a, RED);
    await edits[0].end(null);
    expect(writer.values()).toEqual({});
    writer.write(a, RED);
    await edits[1].end({ stopped: true });
    expect(writer.values()).toEqual({});
    expect(errors).not.toHaveBeenCalled();
    // What waits is written all the same
    const error = new DrawError('invalidInput', 'no');
    writer.write(a, RED);
    writer.write(a, BLUE);
    await edits[2].fail(error);
    expect(errors).toHaveBeenCalledWith(error);
    expect(given()[3]).toEqual(['a', BLUE]);
    expect(writer.values()).toEqual(BLUE);
  });

  it('drops what waits when the draw instance was destroyed', async () => {
    const { writer, edits, given } = setup();
    writer.write(a, RED);
    writer.write(a, BLUE);
    await edits[0].fail(new DrawError('invalidState', 'destroyed'));
    expect(given()).toHaveLength(1);
    expect(writer.values()).toEqual({});
  });

  it('gives what waits to core when it is destroyed, and follows nothing then', async () => {
    const { fake, writer, edits, given } = setup();
    writer.write(a, RED);
    writer.write(a, BLUE);
    fake.selectItems('feature', ['b'], OP);
    writer.write(b, GREEN);
    writer.destroy();
    writer.destroy();
    expect(given().slice(1)).toEqual([
      ['a', BLUE],
      ['b', GREEN],
    ]);
    expect(fake.listenerCount()).toBe(0);
    for (const edit of edits) await edit.end();
    writer.write(b, RED);
    expect(given()).toHaveLength(3);
  });
});
