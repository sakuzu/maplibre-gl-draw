// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * How an instance takes the IDs it did not make: the `acceptsId` option, and the IDs of the layers
 * a change deleted, which `layers.create` takes without asking it
 */

import type { DocumentAccess } from '../../store/document-access.js';
import type { StoreChange } from '../../store/types.js';
import { DrawError } from '../errors.js';
import { invalidInput } from './shared.js';

/**
 * The IDs an instance takes
 *
 * @internal
 */
export interface AcceptedIds {
  /** Whether the instance asks about the IDs at all (the option was given) */
  readonly asks: boolean;
  /**
   * Whether `acceptsId` takes the ID: only when it returns true; every ID without the option, and
   * while {@link withOwnIds} runs
   *
   * @throws What `acceptsId` throws
   */
  accepts(id: string): boolean;
  /**
   * Whether a new layer can have the ID: the ID of a layer of this instance that a change deleted
   * is taken without asking, so that a layer deleted can be created again; any other is asked
   *
   * @throws What `acceptsId` throws
   */
  acceptsLayerId(id: string): boolean;
  /**
   * Whether `acceptsId` takes an ID a load brings, as `accepts` tells
   *
   * @throws `DrawError` with the code `invalidState` when `acceptsId` throws, the error it threw
   *   as the cause
   */
  acceptsLoaded(id: string): boolean;
  /** Follows a change of the document: the layers it deleted, and those it created */
  noteChange(change: StoreChange): void;
  /**
   * Runs `fn` with every ID taken without asking `acceptsId`: the IDs the creations of `fn` are
   * given are those the library made (the one a drawing mode was given for the shape it draws).
   * Nested calls keep it until the outermost one ends.
   */
  withOwnIds<T>(fn: () => T): T;
}

/**
 * Makes how an instance takes the IDs it did not make
 *
 * @param acceptsId - The option; every ID is taken when it is left out
 * @internal
 */
export function createAcceptedIds(acceptsId?: (id: string) => boolean): AcceptedIds {
  /** The layers a change deleted and none created again since */
  const deletedLayers = new Set<string>();
  /** How deep the calls of `withOwnIds` are */
  let ownIdsDepth = 0;
  const accepts = (id: string): boolean =>
    acceptsId === undefined || ownIdsDepth > 0 || acceptsId(id) === true;
  return {
    asks: acceptsId !== undefined,
    accepts,
    acceptsLayerId: (id) => deletedLayers.has(id) || accepts(id),
    acceptsLoaded(id) {
      try {
        return accepts(id);
      } catch (error) {
        throw new DrawError('invalidState', `acceptsId threw for the ID ${JSON.stringify(id)}`, {
          id,
          cause: error,
        });
      }
    },
    noteChange(change) {
      const { layers } = change;
      if (!layers) return;
      for (const layer of layers.deleted ?? []) deletedLayers.add(layer.id);
      for (const layer of layers.created ?? []) deletedLayers.delete(layer.id);
    },
    withOwnIds(fn) {
      ownIdsDepth += 1;
      try {
        return fn();
      } finally {
        ownIdsDepth -= 1;
      }
    },
  };
}

/**
 * Throws unless an ID given to a creation can be used: asked only when the document can be
 * written, before the check that it is not taken
 *
 * @param accepts - What asks about the ID; every ID is taken when it is left out
 * @throws `DrawError` with the code `invalidInput` when it does not take the ID, and what it
 *   throws
 * @internal
 */
export function requireAccepted(
  store: DocumentAccess,
  id: string,
  accepts: ((id: string) => boolean) | undefined,
): void {
  if (accepts === undefined || store.isReadOnly()) return;
  if (!accepts(id)) {
    throw invalidInput(`acceptsId does not take the ID ${JSON.stringify(id)}`, { id });
  }
}
