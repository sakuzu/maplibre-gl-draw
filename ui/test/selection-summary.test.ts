// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { selectedFeatures } from '../src/selection-summary.js';
import { fakeDocument, feature } from './fake-draw.js';

const OP = 1_000_000;

function setup() {
  const fake = fakeDocument({
    features: [feature('a', 'l1'), feature('b', 'l1', 'Polygon'), feature('c', 'l1')],
    selection: { type: 'feature', ids: ['a', 'b'] },
  });
  const selected = selectedFeatures(fake.asDraw);
  const summarize = fake.mocks.features.summarize;
  return { fake, selected, summarize };
}

describe('the features selected and their summary', () => {
  it('are read once, when first asked for, and are the same value until something changes', () => {
    const { fake, selected, summarize } = setup();
    expect(summarize).not.toHaveBeenCalled();
    const first = selected.get();
    expect(first?.ids).toBe(fake.asDraw.selection.get().ids);
    expect(first?.summary.count).toBe(2);
    expect(selected.get()).toBe(first);
    expect(selected.now()).toBe(first);
    expect(summarize).toHaveBeenCalledOnce();
  });

  it('are null while no feature is selected, also when a layer is', () => {
    const { fake, selected } = setup();
    fake.selectItems('layer', ['l1']);
    expect(selected.get()).toBeNull();
    expect(selected.now()).toBeNull();
    fake.selectItems(null, []);
    expect(selected.get()).toBeNull();
  });

  it('are read again after the selection, the document and the options change', () => {
    const { fake, selected, summarize } = setup();
    selected.get();
    fake.selectItems('feature', ['c']);
    expect(selected.get()?.summary.count).toBe(1);
    fake.change('c', { style: { pointColor: '#ff0000' } });
    expect(selected.get()?.summary.style.pointColor).toBe('#ff0000');
    fake.asDraw.options.update({ tracing: { enabled: false } });
    selected.get();
    expect(summarize).toHaveBeenCalledTimes(4);
  });

  it('stay as they were while an edit writes its parts, and are read once after the last', () => {
    const { fake, selected, summarize } = setup();
    const before = selected.get();
    for (let i = 0; i < 10; i++) {
      fake.tellChange({ operationId: OP, hasMoreParts: true });
      expect(selected.get()).toBe(before);
    }
    fake.tellChange({ operationId: OP });
    expect(selected.get()).not.toBe(before);
    selected.get();
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it('are read again when another operation ends while an edit writes its parts', () => {
    const { fake, selected } = setup();
    const before = selected.get();
    fake.tellChange({ operationId: OP, hasMoreParts: true });
    fake.tellChange({ operationId: OP + 1 });
    expect(selected.get()).not.toBe(before);
  });

  it('wait for the change of the document a change of the selection came with', () => {
    const { fake, selected } = setup();
    const before = selected.get();
    fake.selectItems('feature', ['c'], OP);
    expect(selected.get()).toBe(before);
    // Asked for what is selected at this moment, they are read without waiting
    expect(selected.now()?.ids).toBe(fake.asDraw.selection.get().ids);
    expect(selected.now()?.summary.count).toBe(1);
    expect(selected.get()).toBe(before);
    fake.tellChange({ operationId: OP });
    expect(selected.get()?.ids).toBe(fake.asDraw.selection.get().ids);
  });

  it('follow nothing once destroyed', () => {
    const { fake, selected } = setup();
    expect(fake.listenerCount()).toBe(3);
    selected.destroy();
    expect(fake.listenerCount()).toBe(0);
  });
});
