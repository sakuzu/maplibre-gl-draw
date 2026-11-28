// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The boxes of the features: the boxes the Store reads from the features made from its rows, and
 * the features whose box meets a box, read from the spatial index of the Store
 */

import { setRowBoxes } from '../../../store/built-in/row-boxes.js';
import type { FeatureTables } from '../../../store/built-in/types.js';
import type { FeatureBoxes } from '../../../store/document-access.js';
import type { BoundingBox } from '../../../store/types.js';
import type { FeatureCache } from './feature-cache.js';

/** The boxes of the features (see the head of the file) */
export function createFeatureBoxes(tables: FeatureTables, features: FeatureCache) {
  const { makeFeatures } = features;

  /** Takes back the boxes set on the Store (null while none is set) */
  let takeBoxesBack: (() => void) | null = null;

  const setFeatureBoxes = (boxes: FeatureBoxes | null): void => {
    if (boxes === null) {
      const back = takeBoxesBack;
      takeBoxesBack = null;
      back?.();
      return;
    }
    takeBoxesBack = setRowBoxes(tables, {
      gives: (type) => boxes.gives(type),
      boxOf: (ref, out) => {
        const id = tables.getRowId(ref);
        if (id === undefined) return false;
        // Made from the row as it is when the Store reads its box (the feature kept made may be
        // that of before a write the layer has not followed yet)
        const [feature] = makeFeatures(Int32Array.of(ref), [id]);
        const box = boxes.boxOf(feature);
        out[0] = box.minX;
        out[1] = box.minY;
        out[2] = box.maxX;
        out[3] = box.maxY;
        return true;
      },
    });
  };

  /** The IDs of the features whose box meets a box, read from the spatial index of the Store */
  const findFeatureIdsInBox = (bounds: BoundingBox): string[] => {
    const cursor = tables.scan({ bbox: [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY] });
    const ids: string[] = [];
    for (let batch = cursor.next(); batch !== null; batch = cursor.next()) {
      for (let i = 0; i < batch.length; i++) {
        const id = tables.getRowId(batch[i]);
        if (id !== undefined) ids.push(id);
      }
    }
    return ids;
  };

  return { setFeatureBoxes, findFeatureIdsInBox };
}

/** The boxes of the features (see `createFeatureBoxes`) */
export type FeatureBoxReads = ReturnType<typeof createFeatureBoxes>;
