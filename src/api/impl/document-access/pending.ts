// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the reads of the layer over the Store ask of the writes being written: the places of rows
 * taken by a write of many places and not written to the Store yet, and the rows of features
 * being created. The reads take them as written, and write the places first where they read the
 * order or the values of rows.
 */

import type { FeatureRowField } from '../../../store/built-in/types.js';

/** What the reads ask of the writes under way (see the head of the file) */
export interface PendingWrites {
  /** Writes the places taken to the Store: every read of the order or of values calls it first */
  flush(): void;
  /** Whether places are taken and not written yet */
  hasPlaces(): boolean;
  /** A field of the place taken for a row (`parent` or `orderKey`), undefined when none is */
  fieldOf(ref: number, field: FeatureRowField): unknown;
  /** The container and the key of a feature being created and not written yet */
  rowBeingCreated(id: string): { readonly container: string; readonly key: string } | undefined;
}
