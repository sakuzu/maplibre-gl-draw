// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// Writes the style of many features, one bulk edit at a time.
//
// A bulk edit (draw.features.updateAll) takes seconds for many features, and core writes the edits
// one after the other. So that a value changed again meanwhile does not wait for every value before
// it, one edit is given to core at a time: what is changed while it is written waits here, the last
// value of each key only, and is written as one edit after it. The fields show the values on their
// way, until they are written.
//
// When the selection changes, what waits is given to core at once, for the features it was meant
// for: core then keeps the order between it and what is written after it. A change of the selection
// that came with a change of the document waits for that change, which tells whether the whole
// document was replaced; what waits is dropped then.

import type { Draw, FeatureStyle, IdSet } from '@sakuzu/maplibre-gl-draw';
import { createSubscriber } from 'svelte/reactivity';
import type { DrawEventSource } from '../store.js';

/**
 * The most features a style is written into at once, also at each color while one is dragged. More
 * of them go through the writer, where a color is written when it is let go
 */
export const LIVE_LIMIT = 100;

/** The members of a draw instance that the writer needs */
export type StyleWriterDraw = DrawEventSource & {
  readonly features: Pick<Draw['features'], 'updateAll'>;
};

/** The writer of the style of many features */
export interface StyleWriter {
  /** Writes a style into the features selected, after what is being written */
  write(ids: IdSet, style: FeatureStyle): void;
  /**
   * The values on their way to the features selected now, without the keys being removed (what
   * takes their place is known once it is written). Inside a component they are followed
   */
  values(): FeatureStyle;
  /** Gives what waits to core, and stops following the draw instance */
  destroy(): void;
}

/** A style for features: what one bulk edit writes */
interface Change {
  readonly ids: IdSet;
  readonly style: FeatureStyle;
}

/** Makes the writer of a draw instance, which works until `destroy` */
export function styleWriter(draw: StyleWriterDraw): StyleWriter {
  const updates = new Set<() => void>();
  const subscribe = createSubscriber((update) => {
    updates.add(update);
    return () => {
      updates.delete(update);
    };
  });
  const changed = () => {
    for (const update of updates) update();
  };
  /** The edit being written for the features selected now */
  let running: Change | null = null;
  /** What was changed since, for the same features */
  let waiting: Change | null = null;
  /** What waited when the selection changed with an operation, until the change of that arrives */
  let held: { readonly change: Change; readonly operationId: number }[] = [];
  /** The edits given to core that have not ended */
  let given = 0;
  let destroyed = false;

  /** Gives an edit to core; what waits is written once every edit given has ended */
  async function give(change: Change): Promise<void> {
    given++;
    try {
      await draw.features.updateAll(change.ids, { style: change.style });
    } catch (error) {
      console.error(error);
      // The draw instance was destroyed: nothing can be written any more
      if ((error as { code?: unknown } | null)?.code === 'invalidState') drop();
    }
    given--;
    if (running === change) running = null;
    next();
    changed();
  }

  /** Writes what waits, unless an edit given to core has not ended */
  function next(): void {
    if (given > 0 || !waiting) return;
    running = waiting;
    waiting = null;
    void give(running);
  }

  /** Drops what was not given to core */
  function drop(): void {
    waiting = null;
    held = [];
  }

  /** Gives what was held to core, in order */
  function giveHeld(): void {
    const changes = held;
    held = [];
    for (const { change } of changes) void give(change);
  }

  const offs = [
    draw.on('selection.changed', ({ operationId }) => {
      const change = waiting;
      waiting = null;
      running = null;
      // Behind one that is held already, to keep the order
      const after = operationId ?? held.at(-1)?.operationId;
      if (change && after !== undefined) held.push({ change, operationId: after });
      else if (change) void give(change);
      changed();
    }),
    draw.on('document.changed', ({ operationId, reset }) => {
      if (reset) {
        drop();
        changed();
      } else if (held.some((h) => h.operationId === operationId)) giveHeld();
    }),
  ];

  return {
    write(ids, style) {
      if (destroyed) return;
      waiting = { ids, style: { ...waiting?.style, ...style } };
      next();
      changed();
    },
    values() {
      subscribe();
      const style = { ...running?.style, ...waiting?.style };
      return Object.fromEntries(
        Object.entries(style).filter(([, value]) => value !== undefined),
      ) as FeatureStyle;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const off of offs) off();
      giveHeld();
      if (waiting) void give(waiting);
      waiting = null;
    },
  };
}
