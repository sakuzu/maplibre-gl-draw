// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** The entry of the writes of the layer over the Store to the Store */

/**
 * What a write of the layer throws inside itself when the Store refuses one of its writes (a
 * write of the Store that returns false): the write of the layer stops there, keeps and tells
 * what the Store applied before it, and returns false
 */
export class RefusedWrite extends Error {
  constructor() {
    super('The Store refused a write');
  }
}
