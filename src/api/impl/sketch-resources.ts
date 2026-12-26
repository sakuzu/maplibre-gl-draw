// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.sketches`, `draw.rendered` and `draw.drag`: the sketches of the instance, the features as
 * they are drawn, and the drag of the select mode going on
 *
 * The input of a sketch is checked here and nowhere else, with the functions of the writes it
 * shows: the operation as `features.translate`, `rotate` and `scale` read it
 * (`transform-inputs.ts`), the patch as `features.update` checks it, the vertices as the vertex
 * selection checks them and their positions as the points of a move. A sketch added is kept
 * where all the sketches of the instance are (`view/sketch/sketches.ts`), with those of the select
 * mode; an input refused changes nothing. An ID that starts with the prefix of the library
 * belongs to the select mode, and is refused.
 */

import type { ModeManager } from '../../modes/manager.js';
import type { DragLeave } from '../../modes/select/drag/operation.js';
import { DRAW_PROPERTY_PREFIX } from '../../shared/properties.js';
import { idSetOfIds } from '../../shared/utils/id-set-view.js';
import type { InstanceDocument } from '../../store/document-access.js';
import type { DrawnShapes } from '../../view/sketch/drawn-shapes.js';
import type { Sketches } from '../../view/sketch/sketches.js';
import type { Feature, FeaturePatch, IdSet } from '../model.js';
import type {
  DragResource,
  RenderedResource,
  Sketch,
  SketchEdit,
  SketchesCollection,
  SketchInput,
  VertexPlacement,
} from '../sketches.js';
import { isIdSet } from './bulk-target.js';
import { checkPatch, checkPatchOfNoFeature } from './feature-patches.js';
import { describeStyleProblem } from './import-export/style-validation.js';
import { isVertexRef } from './selection.js';
import {
  invalidInput,
  isRecord,
  isShown,
  onlyKeys,
  optionalBoolean,
  requireIds,
  requireRecord,
} from './shared.js';
import { readTransformOperation, requirePosition } from './transform-inputs.js';

/** What the sketches, the features as drawn and the drag of an instance are read through */
export interface SketchResourceDeps {
  readonly store: InstanceDocument;
  readonly sketches: Sketches;
  readonly drawn: Pick<DrawnShapes, 'over'>;
  /** The mode manager: the drag going on is the current mode's */
  readonly modes: Pick<ModeManager, 'getHandler'>;
  /** Makes the ID of a sketch given none, as the ID of a feature is made */
  readonly generateId: () => string;
}

/** The IDs given, an array of strings each once, or a set given as it is */
function requireIdsOrSet(value: unknown, what: string): readonly string[] | IdSet {
  return isIdSet(value) ? value : requireIds(value, what);
}

/** The features a sketch that moves them names, checked (the target given, not copied) */
function requireTarget(value: unknown): Extract<SketchEdit, { kind: 'transform' }>['target'] {
  if (Array.isArray(value) || isIdSet(value)) return requireIdsOrSet(value, 'The target');
  if (isRecord(value)) {
    onlyKeys(value, ['layerIds', 'exceptIds'], 'The target');
    requireIds(value.layerIds, 'layerIds');
    if (value.exceptIds !== undefined) requireIdsOrSet(value.exceptIds, 'exceptIds');
    return value as { readonly layerIds: readonly string[] };
  }
  throw invalidInput('The target must be an array of IDs, an IdSet or { layerIds, exceptIds }');
}

/** The placements of a sketch of vertices, checked as the vertex selection and a move check them */
function requirePlacements(value: unknown): VertexPlacement[] {
  if (!Array.isArray(value)) throw invalidInput('vertices must be an array');
  return value.map((placement) => {
    requireRecord(placement, 'A placement');
    const record = placement as Record<string, unknown>;
    onlyKeys(record, ['featureId', 'vertex', 'position', 'added'], 'A placement');
    if (typeof record.featureId !== 'string') throw invalidInput('featureId must be a string');
    if (!isVertexRef(record.vertex)) throw invalidInput('A vertex must be { part?, ring, index }');
    optionalBoolean(record, 'added');
    return {
      featureId: record.featureId,
      vertex: record.vertex,
      position: requirePosition(record.position, 'position'),
      ...(record.added === true && { added: true }),
    };
  });
}

/**
 * The edit of a sketch, checked: the operation read as `features.translate`, `rotate` and `scale`
 * read it, the placements, and the patch as `features.update` checks it (its geometry, against the
 * axes of its feature, when the feature is there)
 */
function requireEdit(store: InstanceDocument, value: unknown): SketchEdit {
  requireRecord(value, 'The edit');
  const record = value as Record<string, unknown>;
  switch (record.kind) {
    case 'transform':
      onlyKeys(record, ['kind', 'target', 'operation'], 'The edit');
      return {
        kind: 'transform',
        target: requireTarget(record.target),
        operation: readTransformOperation(record.operation),
      };
    case 'placeVertices':
      onlyKeys(record, ['kind', 'vertices'], 'The edit');
      return { kind: 'placeVertices', vertices: requirePlacements(record.vertices) };
    case 'update': {
      onlyKeys(record, ['kind', 'featureId', 'patch'], 'The edit');
      if (typeof record.featureId !== 'string') throw invalidInput('featureId must be a string');
      const patch = record.patch as FeaturePatch;
      const feature = store.getFeature(record.featureId);
      if (feature) checkPatch(feature, patch);
      else checkPatchOfNoFeature(patch);
      return { kind: 'update', featureId: record.featureId, patch };
    }
    default:
      throw invalidInput("The kind of the edit must be 'transform', 'placeVertices' or 'update'");
  }
}

/** The input of `sketches.add`, checked, with its ID (made when it is left out) */
function requireInput(
  deps: SketchResourceDeps,
  input: unknown,
): Required<Pick<SketchInput, 'id' | 'edit'>> & SketchInput {
  requireRecord(input, 'The input');
  const record = input as Record<string, unknown>;
  onlyKeys(record, ['id', 'edit', 'style', 'isBeingWritten'], 'The input');
  if (record.id !== undefined && typeof record.id !== 'string') {
    throw invalidInput('The ID must be a string');
  }
  const id = (record.id as string | undefined) ?? deps.generateId();
  if (id.startsWith(DRAW_PROPERTY_PREFIX)) {
    throw invalidInput(`The ID of a sketch cannot start with ${DRAW_PROPERTY_PREFIX}`);
  }
  if (record.style !== undefined) {
    // The keys the library does not know are kept for the renderers
    const problem = describeStyleProblem(record.style);
    if (problem) throw invalidInput(`The style has ${problem}`);
  }
  optionalBoolean(record, 'isBeingWritten');
  return {
    id,
    edit: requireEdit(deps.store, record.edit),
    ...(record.style !== undefined && { style: record.style as SketchInput['style'] }),
    isBeingWritten: record.isBeingWritten === true,
  };
}

/**
 * Creates `draw.sketches`
 *
 * @internal
 */
export function createSketchesCollection(deps: SketchResourceDeps): SketchesCollection {
  const { sketches } = deps;
  return {
    get: (id) => sketches.get(id),
    list: () => sketches.list(),
    add(input): Sketch {
      const checked = requireInput(deps, input);
      return sketches.put(checked);
    },
    // A sketch of the select mode is removed too; its drag adds it again at its next move
    remove: (id) => typeof id === 'string' && sketches.remove(id),
  };
}

/**
 * Creates `draw.rendered`: a feature of the document with the sketches applied over it, or
 * undefined when it is not there or not drawn (hidden by itself, by its group, its layer, this
 * client, or a patch drawn over it; a patch does not show a feature the document hides)
 *
 * @internal
 */
export function createRenderedResource(deps: SketchResourceDeps): RenderedResource {
  const { store, drawn } = deps;
  /** A feature of the document as it is drawn, or undefined when it is not drawn */
  const asDrawn = (feature: Feature | undefined): Feature | undefined => {
    if (!feature) return undefined;
    const { id } = feature;
    // Hidden by the document (by itself, its group, its layer or this client), it is drawn by no
    // sketch; a patch drawn over it may hide it, not show it
    if (feature.visible === false || store.isHidden(id)) return undefined;
    const shown = drawn.over(feature);
    if (shown.visible === false) return undefined;
    const placeShown = feature.groupId
      ? isShown(store, 'group', feature.groupId)
      : isShown(store, 'layer', feature.layerId);
    return placeShown ? shown : undefined;
  };
  return {
    get: (id) => (typeof id === 'string' ? asDrawn(store.getFeature(id)) : undefined),
    getMany(ids) {
      if (!Array.isArray(ids)) throw invalidInput('The IDs must be an array');
      return store.getFeatures(ids).map(asDrawn);
    },
  };
}

/**
 * Creates `draw.drag`: the target checked (`invalidInput` for one of the wrong shape), then taken
 * out of the drag of the current mode
 *
 * @internal
 */
export function createDragResource(deps: SketchResourceDeps): DragResource {
  return {
    remove(target, options): boolean {
      let write = false;
      if (options !== undefined) {
        if (!isRecord(options)) throw invalidInput('The options must be an object');
        onlyKeys(options, ['write'], 'The options');
        if (options.write !== undefined && typeof options.write !== 'boolean') {
          throw invalidInput('write must be a boolean');
        }
        write = options.write === true;
      }
      let leave: DragLeave;
      if (Array.isArray(target) || isIdSet(target)) {
        const ids = requireIdsOrSet(target, 'The features');
        leave = { ids: isIdSet(ids) ? ids : idSetOfIds(ids) };
      } else if (isRecord(target)) {
        onlyKeys(target, ['featureId', 'vertices'], 'The target');
        if (typeof target.featureId !== 'string') throw invalidInput('featureId must be a string');
        if (!Array.isArray(target.vertices) || !target.vertices.every(isVertexRef)) {
          throw invalidInput('vertices must be an array of { part?, ring, index }');
        }
        leave = { featureId: target.featureId, vertices: target.vertices };
      } else {
        throw invalidInput(
          'The target must be an array of IDs, an IdSet or { featureId, vertices }',
        );
      }
      return deps.modes.getHandler()?.takeOutOfDrag?.(leave, write) ?? false;
    },
  };
}
