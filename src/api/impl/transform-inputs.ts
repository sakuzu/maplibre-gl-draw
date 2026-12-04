// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The inputs of the moves, rotations and scalings, read in one place: what `features.translate`,
 * `rotate` and `scale` write and what a sketch that moves its features (`sketches.add`) draws are
 * checked by the same functions, so that an input one takes the other takes too. A wrong input
 * throws `invalidInput`.
 */

import type { Position } from 'geojson';
import type { TransformOperation } from '../../shared/types/model.js';
import { invalidInput, isRecord, requireRecord } from './shared.js';

/**
 * A point of a move, a rotation or a scaling, copied (the edit reads it while it writes): a
 * longitude and a latitude, finite, the latitude from -90 to 90 (what follows them is copied)
 *
 * @internal
 */
export function requirePosition(value: unknown, name: string): Position {
  if (
    !Array.isArray(value) ||
    value.length < 2 ||
    typeof value[0] !== 'number' ||
    !Number.isFinite(value[0]) ||
    typeof value[1] !== 'number' ||
    !Number.isFinite(value[1])
  ) {
    throw invalidInput(`${name} must be [longitude, latitude] in degrees, finite numbers`);
  }
  const latitude = value[1];
  if (latitude < -90 || latitude > 90) {
    throw invalidInput(`The latitude of ${name} must be from -90 to 90`);
  }
  return [...(value as number[])];
}

/**
 * A factor of a scaling: a finite number above 0
 *
 * @internal
 */
export function requireFactor(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) {
    throw invalidInput(`${name} must be a finite number above 0`);
  }
  return value;
}

/**
 * The move `features.translate` takes, read and copied
 *
 * @internal
 */
export function readTranslation(translation: unknown): TransformOperation {
  requireRecord(translation, 'The translation');
  const { from, to } = translation as Record<string, unknown>;
  return { kind: 'translate', from: requirePosition(from, 'from'), to: requirePosition(to, 'to') };
}

/**
 * The rotation `features.rotate` takes, read and copied
 *
 * @internal
 */
export function readRotation(rotation: unknown): TransformOperation {
  requireRecord(rotation, 'The rotation');
  const record = rotation as Record<string, unknown>;
  const center = requirePosition(record.center, 'center');
  const { counterclockwiseDegrees } = record;
  if (typeof counterclockwiseDegrees !== 'number' || !Number.isFinite(counterclockwiseDegrees)) {
    throw invalidInput('counterclockwiseDegrees must be a finite number');
  }
  return { kind: 'rotate', center, counterclockwiseDegrees };
}

/**
 * The scaling `features.scale` takes, read and copied
 *
 * @internal
 */
export function readScaling(scaling: unknown): TransformOperation {
  requireRecord(scaling, 'The scaling');
  const record = scaling as Record<string, unknown>;
  return {
    kind: 'scale',
    center: requirePosition(record.center, 'center'),
    eastFactor: requireFactor(record.eastFactor, 'eastFactor'),
    northFactor: requireFactor(record.northFactor, 'northFactor'),
    sizeFactor: requireFactor(record.sizeFactor, 'sizeFactor'),
  };
}

/**
 * An operation of any of the three kinds, by its `kind`, read as the edit of its kind reads it
 *
 * @internal
 */
export function readTransformOperation(operation: unknown): TransformOperation {
  const kind = isRecord(operation) ? operation.kind : undefined;
  if (kind === 'translate') return readTranslation(operation);
  if (kind === 'rotate') return readRotation(operation);
  if (kind === 'scale') return readScaling(operation);
  throw invalidInput("The operation must have the kind 'translate', 'rotate' or 'scale'");
}
