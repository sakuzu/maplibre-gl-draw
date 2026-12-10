// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The options of the transactions and of the listeners of the built-in Store (`changes.ts`),
 * checked and read
 *
 * @internal
 */

import type { UpdateSource } from '../../api/extension/store.js';
import { DrawError } from '../../shared/errors.js';
import type { StoreTransactOptions, SubscribeOptions } from './types.js';

/**
 * Throws unless the options of a transaction are options (see `StoreView.transact`)
 *
 * @internal
 */
export function checkTransactOptions(
  options: unknown,
): asserts options is StoreTransactOptions | undefined {
  if (options === undefined) return;
  if (typeof options !== 'object' || options === null) {
    throw new DrawError('invalidInput', 'transact: the options are not an object');
  }
  const { operationId, hasMoreParts, stopped } = options as Record<string, unknown>;
  if (
    operationId !== undefined &&
    (typeof operationId !== 'number' || !Number.isFinite(operationId))
  ) {
    throw new DrawError('invalidInput', 'transact: operationId is not a number of an operation');
  }
  for (const [name, value] of [
    ['hasMoreParts', hasMoreParts],
    ['stopped', stopped],
  ] as const) {
    if (value !== undefined && typeof value !== 'boolean') {
      throw new DrawError('invalidInput', `transact: ${name} is not a boolean`);
    }
  }
}

/** Throws unless the sources given are strings, and gives a set of them */
function sourcesOf(what: string, sources: unknown): Set<UpdateSource> {
  if (!Array.isArray(sources) || sources.some((source) => typeof source !== 'string')) {
    throw new DrawError('invalidInput', `subscribe: ${what} is not an array of sources`);
  }
  return new Set(sources);
}

/**
 * The options of a listener, as it is kept: whether the changes of a source and an operation carry
 * the values before (`previousValues`, null for never), and whether it keeps the rows a change
 * deletes (`keepDeletedRows`)
 *
 * @internal
 */
export interface ListenerOptions {
  readonly previousValues: ((source: UpdateSource, operationId: number) => boolean) | null;
  readonly keepDeletedRows: boolean;
}

/**
 * Checks the options of a listener (see `StoreView.subscribe`), and gives them as they are kept
 *
 * @internal
 */
export function subscribeOptionsOf(options: SubscribeOptions | undefined): ListenerOptions {
  if (options !== undefined && (typeof options !== 'object' || options === null)) {
    throw new DrawError('invalidInput', 'subscribe: the options are not an object');
  }
  const keepDeletedRows = options?.keepDeletedRows ?? false;
  if (typeof keepDeletedRows !== 'boolean') {
    throw new DrawError('invalidInput', 'subscribe: keepDeletedRows is not a boolean');
  }
  return { previousValues: previousValuesOf(options?.previousValues), keepDeletedRows };
}

/**
 * Whether the changes of a source and an operation carry the values before, as a listener asked
 * (`SubscribeOptions.previousValues`): null for never
 */
function previousValuesOf(
  previousValues: SubscribeOptions['previousValues'],
): ListenerOptions['previousValues'] {
  if (previousValues === undefined || previousValues === false) return null;
  if (previousValues === true) return () => true;
  if (typeof previousValues === 'function') {
    return (source, operationId) => previousValues({ source, operationId }) === true;
  }
  if (Array.isArray(previousValues)) {
    const sources = sourcesOf('previousValues', previousValues);
    return (source) => sources.has(source);
  }
  if (typeof previousValues === 'object' && previousValues !== null) {
    const sources = sourcesOf(
      'previousValues.except',
      (previousValues as { except?: unknown }).except,
    );
    return (source) => !sources.has(source);
  }
  throw new DrawError(
    'invalidInput',
    'subscribe: previousValues is neither a boolean, sources, { except } nor a function',
  );
}
