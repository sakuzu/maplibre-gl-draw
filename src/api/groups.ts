// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.groups`: the groups of the document
 */

import type {
  ContainerPosition,
  Group,
  GroupFilter,
  GroupInput,
  GroupPatch,
  IndexRange,
  ItemFilter,
  MoveTarget,
} from './model.js';

/**
 * The groups of the document, with the standard methods of a collection and the verbs that
 * move them.
 *
 * A wrong argument (an ID that does not exist, an input of the wrong shape) throws a
 * `DrawError` and changes nothing. A refusal because of the state (read-only, a lock) returns
 * `null` or `false` and changes nothing. A method whose name ends in `Many` runs in one
 * transaction: all of it happens or none of it does.
 */
export interface GroupsCollection {
  /**
   * Gets a group by ID.
   *
   * @returns The group, or `undefined` when there is none with this ID
   */
  get(id: string): Group | undefined;
  /**
   * Gets groups by ID, in the order of the IDs.
   *
   * @returns One entry per ID: the group, or `undefined` when there is none with that ID
   */
  getMany(ids: readonly string[]): (Group | undefined)[];
  /**
   * Lists the groups in stacking order, from the back.
   *
   * @param filter - Keeps only the groups that match every key given
   * @throws `DrawError` with the code `tooManyItems` when more than 10,000 groups match; the
   *   list is never cut short. {@link GroupsCollection.iterate} reads any number of them
   */
  list(filter?: GroupFilter): Group[];
  /**
   * Reads the groups in stacking order, from the back, one at a time, for any number of them.
   *
   * It reads the groups that match when it starts, as {@link FeaturesCollection.iterate} reads
   * the features: a group deleted before the iterator reaches it is skipped, and a group
   * created after it started is not read.
   *
   * @param filter - Keeps only the groups that match every key given
   * @returns An iterator of the groups
   */
  iterate(filter?: GroupFilter): IterableIterator<Group>;
  /**
   * Counts the groups.
   *
   * @param filter - Counts only the groups that match every key given
   */
  count(filter?: GroupFilter): number;
  /** Whether a group with this ID exists. */
  has(id: string): boolean;
  /**
   * Counts the features of a group.
   *
   * @param filter - Counts only the features it keeps: `{ visible: true }` leaves out the hidden
   *   features, and every feature of a hidden group
   * @throws `DrawError` with the code `notFound` when there is no group with this ID, or
   *   `invalidInput` when the filter has the wrong shape
   */
  countFeatures(id: string, filter?: ItemFilter): number;
  /**
   * The IDs of the features of a group at a range of positions, from the back. A range that
   * goes past the front ends there. As with `layers.listItemIds`, a write between two calls
   * shifts the positions.
   *
   * @param range - The positions, 0 at the back: from `start`, up to `end` and without it
   * @param filter - Reads only the features it keeps, the positions counted among them:
   *   `{ visible: true }` leaves out the hidden features, and every feature of a hidden group
   * @returns The IDs, from the back
   * @throws `DrawError` with the code `notFound` when there is no group with this ID,
   *   `invalidInput` when the range is not two integers from 0 with `start <= end` or the filter
   *   has the wrong shape, or `tooManyItems` when it spans more than 10,000 positions
   */
  listFeatureIds(id: string, range: IndexRange, filter?: ItemFilter): string[];
  /**
   * Where a group is: its layer, and its position among the items of the layer
   * (`layers.listItemIds`), 0 at the back. It is found without the other items of the layer
   * being read. The position is that of the moment it is called: a write afterwards may shift it.
   *
   * @param filter - Counts the position among the items it keeps: `{ visible: true }` leaves out
   *   the hidden features and groups
   * @returns The layer and the position, or `null` when there is no group with this ID, when
   *   the group holds no feature (it is no item of its layer then), or when the filter leaves it
   *   out
   * @throws `DrawError` with the code `invalidInput` when the filter has the wrong shape
   */
  getPosition(id: string, filter?: ItemFilter): ContainerPosition | null;
  /**
   * Creates a group of features and returns it as it was stored.
   *
   * @returns The new group, or `null` when the document is read-only
   * @throws `DrawError` with the code `notFound` when one of the features does not exist,
   *   `invalidInput` when the features are not in the same layer, or `alreadyExists` when
   *   its ID is taken
   */
  create(input: GroupInput): Group | null;
  /**
   * Creates several groups in one transaction: all of them or none.
   *
   * @returns The new groups in the order of the inputs, or `null` when the document is
   *   read-only
   * @throws `DrawError` as {@link GroupsCollection.create} does, for any of the inputs;
   *   nothing is created then
   */
  createMany(inputs: readonly GroupInput[]): Group[] | null;
  /**
   * Changes the keys given in the patch and returns the group after the change.
   *
   * @returns The changed group, or `null` when the change is refused (read-only, a lock)
   * @throws `DrawError` with the code `notFound` when there is no group with this ID, or
   *   `invalidInput` when the patch has the wrong shape
   */
  update(id: string, patch: GroupPatch): Group | null;
  /**
   * Changes several groups in one transaction: all of them or none.
   *
   * @returns The changed groups in the order of the patches, or `null` when the change is
   *   refused
   * @throws `DrawError` as {@link GroupsCollection.update} does, for any of the patches;
   *   nothing changes then
   */
  updateMany(patches: readonly { id: string; patch: GroupPatch }[]): Group[] | null;
  /**
   * Deletes a group; its features stay in the layer.
   *
   * @returns True when it was deleted, false when the deletion is refused (read-only, a lock)
   * @throws `DrawError` with the code `notFound` when there is no group with this ID
   */
  delete(id: string): boolean;
  /**
   * Deletes several groups in one transaction: all of them or none. Their features stay in
   * their layers.
   *
   * @returns True when they were deleted, false when the deletion is refused
   * @throws `DrawError` with the code `notFound` when one of the IDs does not exist; nothing
   *   is deleted then
   */
  deleteMany(ids: readonly string[]): boolean;
  /**
   * Moves a group to another layer, or to another position in its layer. Its features take to
   * another layer what they take with `features.move`.
   *
   * @returns True when it moved, false when the move is refused (read-only, a lock)
   * @throws `DrawError` with the code `notFound` when the group or the target does not
   *   exist, or `invalidInput` when the target is a group
   */
  move(id: string, to: MoveTarget): boolean;
  /**
   * Moves several groups in one transaction: all of them or none.
   *
   * @returns True when they moved, false when the move is refused
   * @throws `DrawError` as {@link GroupsCollection.move} does, for any of the groups; nothing
   *   moves then
   */
  moveMany(ids: readonly string[], to: MoveTarget): boolean;
}
