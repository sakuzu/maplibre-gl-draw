// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The two ways the components follow a value that lives outside them.
//
// - follow(): a value of the draw instance, read again whenever one of its events fires. The
//   draw instance stays the only source of truth; nothing is copied
// - Box: a setting of the interface itself (the tools shown, the words), which the functions of
//   the API change and the components read

import type { DocumentChange, Draw, DrawEvents } from '@sakuzu/maplibre-gl-draw';
import { createSubscriber } from 'svelte/reactivity';

/** The members of a draw instance that subscribing needs */
export type DrawEventSource = Pick<Draw, 'on'>;

/**
 * Whether an event comes at the end of an operation, and not in the middle of one: a part of a
 * bulk edit that is not its last one, or a change of the selection that came with a change of the
 * document, whose `document.changed` (with the same `operationId`) is still to come, is in the
 * middle. What is read of many features is read again at the end only, once per operation.
 */
export function endsOperation<K extends keyof DrawEvents>(
  event: K,
  payload: DrawEvents[K],
): boolean {
  if (event === 'document.changed') return !(payload as DocumentChange).hasMoreParts;
  if (event === 'selection.changed') {
    return (payload as DrawEvents['selection.changed']).operationId === null;
  }
  return true;
}

/**
 * A value of the draw instance that the components follow. Read inside a component (or an
 * effect), it is read again after each of the events; elsewhere it is a plain read.
 *
 * `refresh` reads it again without an event, for a value that core changes without one.
 *
 * @param uses - Whether an event reads it again; each of them does when left out
 */
export function follow<T>(
  draw: DrawEventSource,
  events: readonly (keyof DrawEvents)[],
  read: () => T,
  uses: <K extends keyof DrawEvents>(event: K, payload: DrawEvents[K]) => boolean = () => true,
): { get(): T; refresh(): void } {
  const updates = new Set<() => void>();
  const subscribe = createSubscriber((update) => {
    updates.add(update);
    const offs = events.map((event) =>
      draw.on(event, (payload) => {
        if (uses(event, payload)) update();
      }),
    );
    return () => {
      updates.delete(update);
      for (const off of offs) off();
    };
  });
  return {
    get() {
      subscribe();
      return read();
    },
    refresh() {
      for (const update of updates) update();
    },
  };
}

/** A setting of the interface that the components follow */
export class Box<T> {
  #value: T;
  readonly #updates = new Set<() => void>();
  readonly #subscribe = createSubscriber((update) => {
    this.#updates.add(update);
    return () => {
      this.#updates.delete(update);
    };
  });

  constructor(value: T) {
    this.#value = value;
  }

  /** The value; inside a component it is followed */
  get(): T {
    this.#subscribe();
    return this.#value;
  }

  set(value: T): void {
    this.#value = value;
    for (const update of this.#updates) update();
  }
}
