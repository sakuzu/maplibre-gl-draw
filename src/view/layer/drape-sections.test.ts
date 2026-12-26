// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the painting of the drape in sections: what is painted before each entry of the stack,
 * and that everything is painted once, whatever the order of the entries drawn
 */

import { describe, expect, it } from 'vitest';
import type { Feature } from '../../store/types.js';
import {
  type DrapeBreak,
  DrapeBreaks,
  type DrapeCutPlace,
  type DrapeMark,
  placeDrapeCuts,
} from '../terrain/drape/cuts.js';
import type { PendingQuad } from './drape-planner.js';
import {
  createDrapeSections,
  type DrapeCursor,
  type DrapePainter,
  drapeSlotOf,
  newDrapeCursor,
  paintThroughEntry,
  paintUpTo,
  skipTo,
} from './drape-sections.js';

/** What the drape collected of a stack */
interface Pack {
  readonly breaks: readonly DrapeBreak[];
  readonly places: readonly DrapeCutPlace[];
  readonly quads: readonly PendingQuad[];
  readonly starts: ReadonlyMap<string, DrapeMark>;
  readonly end: DrapeMark;
}

/**
 * Collects entries written as their rows: `a` an area, `p` a point, `i` an image
 *
 * @param cuts The most places inside an entry
 */
function packOf(stack: Record<string, string>, cuts = 0): Pack {
  const breaks = new DrapeBreaks();
  const starts = new Map<string, DrapeMark>();
  let elements = 0;
  for (const [entry, rows] of Object.entries(stack)) {
    starts.set(entry, { elements, at: breaks.list.length });
    breaks.beginEntry(entry, elements, null, cuts);
    [...rows].forEach((row, i) => {
      if (row === 'p') breaks.drawn();
      else if (row === 'i') breaks.image(`${entry}${i}`, elements);
      else breaks.element(i, elements++);
    });
    breaks.endEntry();
  }
  const { list } = breaks;
  return {
    breaks: list,
    places: placeDrapeCuts(list, () => ({ draws: false, usable: () => true })),
    quads: list.flatMap((each, order) =>
      each.kind === 'image'
        ? [{ at: each.afterElements, order, feature: { id: each.featureId } as Feature }]
        : [],
    ),
    starts,
    end: { elements, at: list.length },
  };
}

/** Records what is painted: `from-to`, `!` after the section with the highlight, the images */
function recorder(log: string[], hasSelection = false): DrapePainter {
  let open = false;
  return {
    hasSelection,
    begin: () => {
      expect(open).toBe(false);
      open = true;
    },
    elements: (from, to, closes) => {
      expect(open).toBe(true);
      log.push(`${from}-${to}${closes ? '!' : ''}`);
    },
    image: ({ id }) => {
      expect(open).toBe(true);
      log.push(id);
    },
    end: () => {
      expect(open).toBe(true);
      open = false;
    },
  };
}

/** Draws a frame: slots of entries, each drawn after the painting up to it */
function frame(
  pack: Pack,
  slots: ReadonlyArray<{ entries: string[]; from?: string; to?: string }>,
  { hasSelection = false, cursor = newDrapeCursor() as DrapeCursor } = {},
): string[] {
  const log: string[] = [];
  slots.forEach(({ entries, from, to }, i) => {
    const range = {
      from: from === undefined ? { elements: 0, at: 0 } : (pack.starts.get(from) as DrapeMark),
      to: to === undefined ? pack.end : (pack.starts.get(to) as DrapeMark),
    };
    const slot = drapeSlotOf(pack.breaks, pack.places, range, i === slots.length - 1);
    const sections = createDrapeSections(slot, pack.quads, cursor, recorder(log, hasSelection));
    sections.paintThrough({ index: 0 });
    for (const entry of entries) {
      paintUpTo(sections, entry);
      for (const stop of sections.of(entry)?.inside ?? []) {
        log.push(`${entry} before ${stop.before}`);
        sections.paintThrough(stop);
      }
      log.push(entry);
      paintThroughEntry(sections, entry);
    }
    sections.finish();
  });
  return log;
}

/** The numbers of the elements painted, in order */
function elementsOf(log: readonly string[]): number[] {
  return log.flatMap((each) => {
    const [, from, to] = /^(\d+)-(\d+)/.exec(each) ?? [];
    return from === undefined
      ? []
      : Array.from({ length: Number(to) - Number(from) }, (_, i) => Number(from) + i);
  });
}

describe('the sections of a slot', () => {
  it('are painted before the entries they lie under', () => {
    const pack = packOf({ A: 'aap', B: 'a', C: 'p', D: 'aa' });
    expect(frame(pack, [{ entries: ['A', 'B', 'C', 'D'] }])).toEqual([
      '0-2',
      'A',
      '2-3',
      'B',
      'C',
      '3-5!',
      'D',
    ]);
  });

  it('are painted inside an entry, before the rows they stop at', () => {
    const pack = packOf({ A: 'apa', B: 'papia' }, 8);
    expect(frame(pack, [{ entries: ['A', 'B'] }])).toEqual([
      '0-1',
      'A before 2',
      '1-2',
      'A',
      'B before 1',
      '2-3',
      'B before B3',
      'B3',
      '3-4!',
      'B',
    ]);
  });

  it('are painted through an entry whose rows were not drawn', () => {
    const pack = packOf({ A: 'apa', B: 'p' }, 8);
    const log: string[] = [];
    const range = { from: { elements: 0, at: 0 }, to: pack.end };
    const slot = drapeSlotOf(pack.breaks, pack.places, range, true);
    const sections = createDrapeSections(slot, [], newDrapeCursor(), recorder(log));
    sections.paintThrough({ index: 0 });
    paintThroughEntry(sections, 'B');
    expect(log).toEqual(['0-1']);
    paintThroughEntry(sections, 'A');
    expect(log).toEqual(['0-1', '1-2!']);
  });

  it('are one without a point below something painted', () => {
    const pack = packOf({ A: 'aa', B: 'ap' });
    expect(pack.places).toEqual([]);
    expect(frame(pack, [{ entries: ['A', 'B'] }])).toEqual(['0-3!', 'A', 'B']);
  });

  it('paste an image with its entry, though no element parts it from the one before', () => {
    const pack = packOf({ A: 'aip', B: 'ia' });
    expect(frame(pack, [{ entries: ['A', 'B'] }])).toEqual(['0-1', 'A1', 'A', 'B0', '1-2!', 'B']);
  });

  it('paint nothing for an empty one, but the highlight of the selection at the end', () => {
    const pack = packOf({ P: 'p', A: 'a' });
    expect(frame(pack, [{ entries: ['P', 'A'] }])).toEqual(['P', '0-1!', 'A']);
    const points = packOf({ A: 'a', P: 'p' });
    const slots = [
      { entries: ['A'], to: 'P' },
      { entries: ['P'], from: 'P' },
    ];
    expect(frame(points, slots)).toEqual(['0-1', 'A', 'P']);
    expect(frame(points, slots, { hasSelection: true })).toEqual(['0-1', 'A', '1-1!', 'P']);
  });

  it('paint the highlight of the selection once, over everything', () => {
    const pack = packOf({ P: 'p', A: 'a', Q: 'p', B: 'a' });
    const log = frame(pack, [{ entries: ['P', 'A', 'Q', 'B'] }], { hasSelection: true });
    expect(log.filter((each) => each.endsWith('!'))).toEqual(['1-2!']);
  });

  it('go on through the slots, each cut inside its own range', () => {
    const pack = packOf({ A: 'ap', B: 'ai', C: 'ap', D: 'a' });
    const slots = [
      { entries: ['A', 'B'], to: 'C' },
      { entries: ['C', 'D'], from: 'C' },
    ];
    expect(frame(pack, slots)).toEqual(['0-1', 'A', '1-2', 'B1', 'B', '2-3', 'C', '3-4!', 'D']);
  });

  it('are painted once each whatever the order of the entries drawn', () => {
    const pack = packOf({ A: 'ap', B: 'ap', C: 'ap', D: 'aap' });
    const orders = [
      ['A', 'B', 'C', 'D'],
      ['D', 'C', 'B', 'A'],
      ['B', 'D', 'A', 'C'],
      // An entry gone, and one the pack does not have
      ['A', 'new', 'D'],
      [],
    ];
    for (const order of orders) {
      expect(elementsOf(frame(pack, [{ entries: order }]))).toEqual([0, 1, 2, 3, 4]);
    }
  });

  it('are painted once each when the entries changed slots', () => {
    const pack = packOf({ A: 'ap', S: '', B: 'aip', C: 'ap' });
    // B went below the separator, and then A above it
    const down = [
      { entries: ['A', 'B'], to: 'S' },
      { entries: ['C'], from: 'C' },
    ];
    expect(elementsOf(frame(pack, down))).toEqual([0, 1, 2]);
    expect(frame(pack, down)).toContain('B1');
    const up = [
      { entries: ['B'], to: 'C' },
      { entries: ['A', 'C'], from: 'A' },
    ];
    expect(elementsOf(frame(pack, up))).toEqual([0, 1, 2]);
  });

  it('of three slots whose ranges overlap are painted once each', () => {
    const pack = packOf({ A: 'ap', B: 'ap', C: 'ap', D: 'ap' });
    const slots = [
      { entries: ['C'], to: 'D' },
      { entries: ['A'], from: 'A', to: 'B' },
      { entries: ['D', 'B'], from: 'D' },
    ];
    expect(elementsOf(frame(pack, slots))).toEqual([0, 1, 2, 3]);
  });
});

describe('a slot whose slot before was not drawn', () => {
  it('starts at its own range', () => {
    const pack = packOf({ A: 'aip', B: 'ai' });
    const cursor = newDrapeCursor();
    skipTo(cursor, pack.starts.get('B') as DrapeMark, pack.quads);
    expect(frame(pack, [{ entries: ['B'], from: 'B' }], { cursor })).toEqual(['1-2', 'B1', 'B']);
  });
});
