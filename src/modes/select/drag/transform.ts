// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Transform drags: resize and rotate the selection with the handles of its box
 *
 * Each makes, from the pointer, the operation `features.scale` or `features.rotate` takes: the
 * factors and the angle are read on the plane the map is drawn in (Web Mercator, see
 * mercator-plane.ts), so that a handle follows the pointer on the screen.
 *
 * - A resize scales about the point the handle leaves where it is (the opposite corner, or the
 *   middle of the opposite side). The factor of the size (`sizeFactor`) is the distance from that
 *   point to the pointer over the distance it started at, whether the handle is a corner or a side;
 *   the factors along the east and the north are those of the box along its axes, and an axis of
 *   the box thinner than one pixel on the screen is not stretched. No factor is below 0.1.
 * - A rotation turns about the center of the box by the angle the pointer turned about it; a
 *   selection of a single feature of a `Point` geometry with a field of rotation turns about its
 *   position (a selection with a locked feature has more than one, and turns about the center of
 *   the box, which holds the locked ones too). The frame of the selection is drawn from the box it
 *   started with, turned by that angle.
 */

import type { EditCounts } from '../../../api/features.js';
import type { DragNormalizedEvent } from '../../../dispatcher/types.js';
import type {
  TransformStarter,
  TransformStartOptions,
} from '../../../operations/bulk-transform.js';
import type { HandleType } from '../../../shared/config/constants.js';
import { toPlane } from '../../../shared/math/mercator-plane.js';
import type {
  Coordinate,
  DragState,
  RotateInfo,
  Selection,
  TransformOperation,
} from '../../../shared/types/model.js';
import type { Feature } from '../../../store/types.js';
import type { BoundingBoxCoords } from '../../../view/ui/selection-ui/index.js';
import { computeBoundingBox } from '../../../view/ui/selection-ui/index.js';
import type { EngineModeContext } from '../../handler.js';
import type { DragScope, TransformDrag } from './operation.js';
import { dragStartLngLat, writeToSelection } from './operation.js';

/** The smallest factor a drag scales by */
const MIN_FACTOR = 0.1;

/** A position given by the pointer */
type LngLat = { readonly lng: number; readonly lat: number };

// === Resize ===

/**
 * The point a handle leaves where it is, and the directions the box grows along when the handle
 * moves (0: the box does not grow along that axis)
 */
function anchorOf(
  handle: HandleType,
  bbox: BoundingBoxCoords,
): { anchor: Coordinate; east: number; north: number } {
  switch (handle) {
    case 'resize-nw':
      return { anchor: bbox.bottomRight, east: -1, north: 1 };
    case 'resize-n':
      return {
        anchor: [(bbox.bottomLeft[0] + bbox.bottomRight[0]) / 2, bbox.bottomLeft[1]],
        east: 0,
        north: 1,
      };
    case 'resize-ne':
      return { anchor: bbox.bottomLeft, east: 1, north: 1 };
    case 'resize-e':
      return {
        anchor: [
          (bbox.topLeft[0] + bbox.bottomLeft[0]) / 2,
          (bbox.topLeft[1] + bbox.bottomLeft[1]) / 2,
        ],
        east: 1,
        north: 0,
      };
    case 'resize-se':
      return { anchor: bbox.topLeft, east: 1, north: -1 };
    case 'resize-s':
      return {
        anchor: [(bbox.topLeft[0] + bbox.topRight[0]) / 2, bbox.topLeft[1]],
        east: 0,
        north: -1,
      };
    case 'resize-sw':
      return { anchor: bbox.topRight, east: -1, north: -1 };
    case 'resize-w':
      return {
        anchor: [
          (bbox.topRight[0] + bbox.bottomRight[0]) / 2,
          (bbox.topRight[1] + bbox.bottomRight[1]) / 2,
        ],
        east: -1,
        north: 0,
      };
    default:
      return { anchor: bbox.center, east: 1, north: 1 };
  }
}

/** The drag state of a resize */
const RESIZE_STATE: DragState = Object.freeze({ operation: 'resize' });

/** @internal */
export class ResizeDrag implements TransformDrag {
  readonly type = 'resize' as const;
  /** The point the handle leaves where it is, in degrees and on the plane */
  readonly #anchor: Coordinate;
  readonly #anchorPlane: [number, number];
  /** The directions the box grows along */
  readonly #east: number;
  readonly #north: number;
  /** Where the pointer started, on the plane */
  readonly #start: [number, number];
  /** The width and the height of the box on the plane */
  readonly #width: number;
  readonly #height: number;

  /**
   * @param minAxisExtent - The extent of the box on the plane (1 = the width of the world) below
   *   which it is not stretched along that axis
   * @param selection - The selection it scales
   */
  constructor(
    handle: HandleType,
    start: LngLat,
    bbox: BoundingBoxCoords,
    private readonly minAxisExtent: number,
    readonly selection: Selection,
  ) {
    const { anchor, east, north } = anchorOf(handle, bbox);
    this.#anchor = [anchor[0], anchor[1]];
    this.#anchorPlane = toPlane(anchor);
    this.#east = east;
    this.#north = north;
    this.#start = toPlane([start.lng, start.lat]);
    const topLeft = toPlane(bbox.topLeft);
    this.#width = Math.abs(toPlane(bbox.topRight)[0] - topLeft[0]);
    this.#height = Math.abs(topLeft[1] - toPlane(bbox.bottomLeft)[1]);
  }

  operationAt(event: DragNormalizedEvent): TransformOperation {
    const anchor = this.#anchorPlane;
    const start = this.#start;
    const current = toPlane([event.lngLat.lng, event.lngLat.lat]);
    // The factor of the size: the distance to the point left where it is, over the one it started
    // at (a distance of exactly zero is left alone, a small feature has a very small one)
    const startDistance = Math.hypot(start[0] - anchor[0], start[1] - anchor[1]);
    const currentDistance = Math.hypot(current[0] - anchor[0], current[1] - anchor[1]);
    const sizeFactor = Math.max(
      startDistance > 0 ? currentDistance / startDistance : 1,
      MIN_FACTOR,
    );
    // The factors along the axes of the box: a box thinner than the minimum extent is not
    // stretched along that axis, because the division would turn a pixel of pointer movement into
    // a huge factor
    const minExtent = Math.max(0, this.minAxisExtent);
    let east = 1;
    let north = 1;
    if (this.#east !== 0 && this.#width > minExtent) {
      east = 1 + (this.#east * (current[0] - start[0])) / this.#width;
    }
    if (this.#north !== 0 && this.#height > minExtent) {
      north = 1 + (this.#north * (current[1] - start[1])) / this.#height;
    }
    return {
      kind: 'scale',
      center: [...this.#anchor],
      eastFactor: Math.max(east, MIN_FACTOR),
      northFactor: Math.max(north, MIN_FACTOR),
      sizeFactor,
    };
  }

  stateOf(): DragState {
    return RESIZE_STATE;
  }

  write(
    transforms: TransformStarter,
    operation: TransformOperation,
    options: TransformStartOptions,
  ): Promise<EditCounts | null> {
    return writeToSelection(transforms, this.selection, operation, options);
  }
}

/**
 * Start a resize drag of the selection given from a handle of its box
 */
export function startResizeDrag(
  event: DragNormalizedEvent,
  handle: HandleType,
  bbox: BoundingBoxCoords,
  selection: Selection,
  map: EngineModeContext['map'],
  scope: DragScope,
): ResizeDrag {
  // A box thinner than 1 pixel on screen is not stretched along that axis (converted into
  // Web Mercator world units at the current zoom)
  const zoom = map.getZoom?.();
  const tileSize = scope?.extensions.getTileSize() ?? 512;
  const minAxisExtent = Number.isFinite(zoom) ? 1 / (tileSize * 2 ** (zoom as number)) : 0;
  return new ResizeDrag(handle, dragStartLngLat(event), bbox, minAxisExtent, selection);
}

// === Rotate ===

/** The angle of a point about a center on the plane, in radians counterclockwise from the east */
function angleOf(center: [number, number], point: LngLat): number {
  const [px, py] = toPlane([point.lng, point.lat]);
  return Math.atan2(py - center[1], px - center[0]);
}

/** @internal */
export class RotateDrag implements TransformDrag {
  readonly type = 'rotate' as const;
  /** The center on the plane */
  readonly #plane: [number, number];
  /** The angle the pointer started at about the center */
  readonly #startAngle: number;

  /**
   * @param center - The center it turns about
   * @param selection - The selection it turns
   * @param frame - The boxes its frame is drawn from, turned by the angle shown
   */
  constructor(
    private readonly center: Coordinate,
    start: LngLat,
    readonly selection: Selection,
    private readonly frame: RotateInfo,
  ) {
    this.#plane = toPlane(center);
    this.#startAngle = angleOf(this.#plane, start);
  }

  /** The angle the pointer turned about the center, in radians counterclockwise */
  #angleAt(event: DragNormalizedEvent): number {
    return angleOf(this.#plane, event.lngLat) - this.#startAngle;
  }

  operationAt(event: DragNormalizedEvent): TransformOperation {
    return {
      kind: 'rotate',
      center: [this.center[0], this.center[1]],
      counterclockwiseDegrees: (this.#angleAt(event) * 180) / Math.PI,
    };
  }

  /**
   * The frame of the selection is drawn from the box it started with, turned by the angle of the
   * rotation shown (the drag state holds it in radians)
   */
  stateOf(operation: TransformOperation | null): DragState {
    const degrees = operation?.kind === 'rotate' ? operation.counterclockwiseDegrees : 0;
    return {
      operation: 'rotate',
      rotateInfo: { ...this.frame, currentAngle: (degrees * Math.PI) / 180 },
    };
  }

  write(
    transforms: TransformStarter,
    operation: TransformOperation,
    options: TransformStartOptions,
  ): Promise<EditCounts | null> {
    return writeToSelection(transforms, this.selection, operation, options);
  }
}

/**
 * Start a rotate drag of the selection given from the rotation handle, with the boxes its frame
 * is drawn from
 *
 * @param onlyId - The feature of the selection, when it has one feature only
 * @param features - The features of the selection it moves (their frames turn while it goes on)
 * @param transforms - What tells the center a single feature turns about
 */
export function startRotateDrag(
  event: DragNormalizedEvent,
  bbox: BoundingBoxCoords,
  selection: Selection,
  onlyId: string | undefined,
  features: readonly Feature[],
  transforms: TransformStarter,
  scope: DragScope,
): RotateDrag {
  const center = (onlyId !== undefined && transforms.rotationCenterOf(onlyId)) || bbox.center;

  // On a multiple selection, also save the initialBbox of each feature
  let initialFeatureBboxes: Map<string, BoundingBoxCoords> | undefined;
  if (features.length > 1) {
    initialFeatureBboxes = new Map();
    for (const feature of features) {
      const featureBbox = computeBoundingBox(feature, scope?.extensions);
      if (featureBbox) {
        initialFeatureBboxes.set(feature.id, featureBbox);
      }
    }
  }

  // The bbox at the start of the rotation (for drawing the bbox during the rotation)
  return new RotateDrag([center[0], center[1]], dragStartLngLat(event), selection, {
    initialBbox: {
      topLeft: bbox.topLeft,
      topRight: bbox.topRight,
      bottomRight: bbox.bottomRight,
      bottomLeft: bbox.bottomLeft,
      center: bbox.center,
    },
    initialFeatureBboxes,
    currentAngle: 0,
  });
}
