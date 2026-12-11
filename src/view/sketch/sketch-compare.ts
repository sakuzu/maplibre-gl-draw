// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the sketches (`sketches.ts`) compare of the sketches given to them: their targets, their
 * looks, their placements, and whether a sketch given again changes only the operation it moves
 * its features by
 *
 * @internal
 */

import type { FeatureStyle, IdSet } from '../../api/model.js';
import type { Sketch, SketchEdit } from '../../api/sketches.js';
import { idSetOfIds } from '../../shared/utils/id-set-view.js';
import type { VertexPlace } from '../../shared/utils/vertex-placements.js';
import { getVertexPart } from '../../shared/utils/vertex-ref.js';
import { ROW_WRITE_STYLE } from '../../store/built-in/drawn-rows.js';
import type { StyleOverlays } from './drawn-styles.js';
import { type Given, kindOf } from './sketch-kinds.js';

/**
 * The features a sketch that moves them names: IDs, a set of IDs, or the features of layers but
 * some
 *
 * @internal
 */
export type SketchTarget = Extract<SketchEdit, { kind: 'transform' }>['target'];

/** A target of the features of layers */
type LayersTarget = Extract<SketchTarget, { readonly layerIds: readonly string[] }>;

/**
 * No look put over a feature
 *
 * @internal
 */
export const NO_OVERLAYS: StyleOverlays = Object.freeze([]);

/**
 * Whether a sketch may draw shapes of another number of positions: a vertex added, or a geometry
 * a patch gives
 *
 * @internal
 */
export function reshapes(edit: SketchEdit): boolean {
  return kindOf(edit).reshapes(edit);
}

/**
 * Whether two placements name the same vertex in the same way
 *
 * @internal
 */
export function samePlace(a: VertexPlace, b: VertexPlace): boolean {
  return (
    getVertexPart(a.vertex) === getVertexPart(b.vertex) &&
    a.vertex.ring === b.vertex.ring &&
    a.vertex.index === b.vertex.index &&
    (a.added === true) === (b.added === true)
  );
}

/**
 * Whether a target names the features of layers
 *
 * @internal
 */
export function isLayersTarget(given: Given): given is LayersTarget {
  return (
    typeof given === 'object' &&
    !Array.isArray(given) &&
    (given as Partial<LayersTarget>).layerIds !== undefined &&
    typeof (given as Partial<IdSet>).iterate !== 'function'
  );
}

/**
 * Whether two arrays of strings hold the same strings in the same order
 *
 * @internal
 */
export function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * Whether two arrays of layer IDs name the same layers
 *
 * @internal
 */
export function sameLayers(a: readonly string[], b: readonly string[]): boolean {
  const first = new Set(a);
  const second = new Set(b);
  return first.size === second.size && [...first].every((id) => second.has(id));
}

/**
 * Whether two looks hold the same keys with the same values
 *
 * @internal
 */
export function sameStyle(
  a: Readonly<Partial<FeatureStyle>> | undefined,
  b: Readonly<Partial<FeatureStyle>> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const record = (style: object) => style as Record<string, unknown>;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && Object.is(record(a)[key], record(b)[key]))
  );
}

/**
 * The features left out, as a set: the set given, or a set of the IDs of an array
 *
 * @internal
 */
export function exceptOf(target: SketchTarget): IdSet | null {
  if (!isLayersTarget(target) || target.exceptIds === undefined) return null;
  const { exceptIds } = target;
  return Array.isArray(exceptIds)
    ? idSetOfIds(exceptIds as readonly string[])
    : (exceptIds as IdSet);
}

/**
 * The look a patch puts over a feature (undefined for none)
 *
 * @internal
 */
export function patchStyleOf(edit: SketchEdit): Readonly<Partial<FeatureStyle>> | undefined {
  return edit.kind === 'update'
    ? (edit.patch.style as Partial<FeatureStyle> | undefined)
    : undefined;
}

/**
 * The looks a sketch puts over its features, in order: those of its patch, then its own (the
 * list before when they hold the same values)
 *
 * @internal
 */
export function overlaysOf(sketch: Sketch, before: StyleOverlays | null): StyleOverlays {
  const patch = patchStyleOf(sketch.edit);
  const list = [patch, sketch.style].filter((style) => style !== undefined);
  if (list.length === 0) return NO_OVERLAYS;
  const same =
    before !== null &&
    before.length === list.length &&
    before.every((overlay, i) => sameStyle(overlay, list[i]));
  return same ? before : Object.freeze(list);
}

/**
 * What of the rows of a sketch it may draw otherwise: its kind, and its look
 *
 * @internal
 */
export function whatOf(sketch: Sketch): number {
  return kindOf(sketch.edit).what(sketch.edit) | (sketch.style ? ROW_WRITE_STYLE : 0);
}

/**
 * Whether a sketch given again differs from the one before by the values of the operation that
 * moves its features alone: both move them, by an operation of the same kind, and both are marked
 * as being written or neither is (the target, the features left out, the look and the rows written
 * are compared by the caller, which reads them)
 *
 * @internal
 */
export function movesOnly(before: Sketch, after: Sketch): boolean {
  const a = before.edit;
  const b = after.edit;
  return (
    a.kind === 'transform' &&
    b.kind === 'transform' &&
    a.operation.kind === b.operation.kind &&
    before.isBeingWritten === after.isBeingWritten
  );
}
