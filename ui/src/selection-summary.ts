// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The features selected and their summary, kept in one place.
//
// draw.features.summarize reads every feature selected, so it is called once for all the parts of
// the interface that need it, when one of them reads it after something changed. The value is let
// go of when the selection changed alone, when an operation on the document ended and when the
// options changed (the summary has the default look in it). In the middle of an operation it stays:
// the parts of the interface show what was there before a bulk edit until its last part, then what
// it left. Any operation that ends lets go of it, also one on other features: reading once more is
// cheap, and a rule that tells them apart could leave an old value.

import type { Draw } from '@sakuzu/maplibre-gl-draw';
import { createSubscriber } from 'svelte/reactivity';
import type { InspectorSelection } from './inspector/types.js';
import { type DrawEventSource, endsOperation } from './store.js';

/** The members of a draw instance that the summary needs */
export type SummaryDraw = DrawEventSource & {
  readonly selection: Pick<Draw['selection'], 'get'>;
  readonly features: Pick<Draw['features'], 'summarize'>;
};

/** The features selected, for every part of one interface */
export interface SelectedFeatures {
  /**
   * The features selected and their summary, or null when none is selected (also when groups or
   * layers are). Inside a component it is followed. In the middle of an operation it is what was
   * there before it
   */
  get(): InspectorSelection | null;
  /** The same for the features selected at this moment, also in the middle of an operation */
  now(): InspectorSelection | null;
  /** Stops following the draw instance */
  destroy(): void;
}

/** Follows the features selected, from now until `destroy` */
export function selectedFeatures(draw: SummaryDraw): SelectedFeatures {
  const updates = new Set<() => void>();
  const subscribe = createSubscriber((update) => {
    updates.add(update);
    return () => {
      updates.delete(update);
    };
  });
  /** The value read last; undefined when it is to be read again */
  let kept: InspectorSelection | null | undefined;

  const letGo = () => {
    kept = undefined;
    for (const update of updates) update();
  };
  const offs = (['selection.changed', 'document.changed', 'options.changed'] as const).map(
    (event) =>
      draw.on(event, (payload) => {
        if (endsOperation(event, payload)) letGo();
      }),
  );

  const read = (): InspectorSelection | null => {
    const { type, ids } = draw.selection.get();
    return type === 'feature' ? { ids, summary: draw.features.summarize(ids) } : null;
  };
  const get = () => {
    subscribe();
    if (kept === undefined) kept = read();
    return kept;
  };
  return {
    get,
    now() {
      const value = get();
      const { type, ids } = draw.selection.get();
      // The selection changed with an operation that has not ended
      return (type === 'feature' ? ids : undefined) === value?.ids ? value : read();
    },
    destroy() {
      for (const off of offs) off();
    },
  };
}
