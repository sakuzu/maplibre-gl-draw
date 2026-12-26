// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * ViewportFilter
 *
 * Filters down to only the features inside the viewport.
 * It uses an expanded viewport and the SpatialIndex as a performance optimization. In an instance
 * the index is that of the shapes as they are drawn (`sketch/drawn-hits.ts`), so that a feature a
 * sketch moves from outside the view into it is drawn, and one it moves out of the view is not.
 */

import type { LngLatBounds, Map as MapLibreMap } from 'maplibre-gl';
import { LngLatBounds as LngLatBoundsClass } from 'maplibre-gl';

import type { DrawnRows, RowGroup } from '../store/built-in/drawn-rows.js';
import type { SpatialIndex } from '../store/spatial/spatial-index.js';
import type { BoundingBox, Feature } from '../store/types.js';
import type { DrapeSections } from './layer/drape-sections.js';
import type { RowsBaseCamera } from './renderers/rows/rows-turns.js';

/**
 * The factor by which the render loop widens the viewport for rendering and culling: 2.
 *
 * To prevent flicker while panning and zooming, rendering and culling use the range
 * obtained by widening the real viewport by this factor.
 */
export const DEFAULT_VIEWPORT_EXPANSION_FACTOR = 2.0;

/**
 * Dependencies of ViewportFilter
 */
export interface ViewportFilterDeps {
  map: MapLibreMap;
  /** The index the features in view are found in: in an instance, that of the shapes as drawn */
  spatialIndex: SpatialIndex;
}

/**
 * Expands LngLatBounds by the given factor
 *
 * To prevent flicker while panning and zooming, the viewport is expanded so that
 * off-screen features are included in the render set in advance.
 *
 * Only the latitude is clamped (to -90..90). The longitude keeps the unwrapped values
 * that maplibre returns: a view across the antimeridian has an east edge above 180 (or a
 * west edge below -180), and clamping it would cut the other side of the line off.
 * `splitLongitudeRange` turns the result into ranges of [-180, 180].
 *
 * @param bounds The original bounding box
 * @param factor The expansion factor (2.0 = expand to twice the size)
 * @returns The expanded bounding box
 *
 * @internal
 */
export function expandBounds(bounds: LngLatBounds, factor: number): LngLatBounds {
  const sw = bounds.getSouthWest();
  const ne = bounds.getNorthEast();

  const width = ne.lng - sw.lng;
  const height = ne.lat - sw.lat;

  const widthPadding = (width * (factor - 1)) / 2;
  const heightPadding = (height * (factor - 1)) / 2;

  const clampLat = (lat: number) => Math.max(-90, Math.min(90, lat));

  return new LngLatBoundsClass(
    [sw.lng - widthPadding, clampLat(sw.lat - heightPadding)],
    [ne.lng + widthPadding, clampLat(ne.lat + heightPadding)],
  );
}

// The longitude helpers are pure math, defined in shared/ (dispatcher/ and snapping/ use
// them too); re-exported here for the existing imports
export { nearestLongitude, wrapLongitude } from '../shared/math/longitude.js';

/**
 * One copy of the world that a view covers
 *
 * `lngShift` is how far the stored longitudes are moved to be drawn there (0 for the stored
 * copy, 360 for the copy east of the antimeridian, -360 for the copy west of it), and
 * `minX` / `maxX` is the view seen from that copy, in stored longitudes.
 */
export interface LongitudeCopy {
  readonly lngShift: number;
  readonly minX: number;
  readonly maxX: number;
}

/**
 * Splits an unwrapped longitude range into the copies of the world it covers
 *
 * The features are stored with longitudes in [-180, 180], while the view of the map is a
 * continuous range that can run past the antimeridian (170 to 190, for example). Such a view
 * covers two copies: the stored copy, and the copy moved by 360 degrees, which shows the
 * stored longitudes -190 to -170 (that is, -180 to -170). Each copy is the whole view moved
 * back by its shift, so a longitude falls in the view of at most one copy (the view is less
 * than 360 degrees wide) and nothing is drawn twice; a longitude stored beyond ±180 is still
 * found on the copy that shows it. A range 360 degrees wide or more is the regime of world
 * copies, which are not replicated: it gives the stored copy, whole.
 *
 * @param west The west edge (unwrapped)
 * @param east The east edge (unwrapped, at least west)
 * @returns One or two copies, from the westmost shift
 */
export function splitLongitudeCopies(west: number, east: number): LongitudeCopy[] {
  if (!(east - west < 360)) return [{ lngShift: 0, minX: -180, maxX: 180 }];
  const copies: LongitudeCopy[] = [];
  const first = Math.ceil((west - 180) / 360);
  const last = Math.floor((east + 180) / 360);
  for (let turn = first; turn <= last; turn++) {
    // (+ 0 turns the -0 of Math.ceil into 0)
    const shift = turn * 360 + 0;
    const minX = west - shift;
    const maxX = east - shift;
    // A copy whose view only touches the stored range at its edge adds nothing
    if (Math.min(maxX, 180) > Math.max(minX, -180) || (copies.length === 0 && turn === last)) {
      copies.push({ lngShift: shift, minX, maxX });
    }
  }
  return copies;
}

/**
 * Splits an unwrapped longitude range into the ranges of stored longitudes it shows
 *
 * The ranges of `splitLongitudeCopies`, without the shift: the narrowing down by the
 * spatial index queries each of them.
 *
 * @param west The west edge (unwrapped)
 * @param east The east edge (unwrapped, at least west)
 * @returns One or two ranges `[west, east]` (west <= east)
 */
export function splitLongitudeRange(west: number, east: number): Array<[number, number]> {
  return splitLongitudeCopies(west, east).map((copy) => [copy.minX, copy.maxX]);
}

/**
 * The part of the view on one copy of the world (see `splitLongitudeCopies`)
 */
export interface ViewportCopy {
  /** How far the stored longitudes are moved to be drawn on this copy */
  readonly lngShift: number;
  /** The part of the view on this copy, in stored longitudes */
  readonly bounds: BoundingBox;
}

/**
 * The part of the world a view shows, as one range in degrees
 *
 * The longitudes are not wrapped: a view across the antimeridian runs from 170 to 190, for
 * example (or from -190 to -170).
 */
export interface ViewSpan {
  readonly west: number;
  readonly east: number;
  readonly south: number;
  readonly north: number;
}

/**
 * What one frame shows, the same for every copy of the world drawn in it
 */
export interface ViewRange extends ViewSpan {
  /**
   * The longitude of the center of the camera of the stored copy, rounded to Float32 as the
   * projection has it, on the same turn as `west` and `east`
   */
  readonly center: number;
  /**
   * How the frame draws the world: `copies` on the flat map with a view less than 360 degrees
   * wide and while a globe turns into the flat map, one pass for each copy in view (one or two);
   * `once` when the whole world is in view and on the globe, one pass
   */
  readonly mode: 'copies' | 'once';
  /**
   * The box the drawing is culled with in the mode `once`, in stored longitudes. In the mode
   * `copies` it is the span, and each copy is culled with its own box (`getViewportCopies`)
   */
  readonly box: BoundingBox;
}

/**
 * What a pass over the layers tells their drawing of the frame it belongs to
 */
export interface ViewPassFields {
  /** What the frame shows */
  readonly range?: ViewRange;
  /** How far the stored longitudes are moved on the copy the pass draws (`lngShift`) */
  readonly shift?: number;
  /** The camera of the stored copy, which the rows are projected from on every copy */
  readonly baseCamera?: RowsBaseCamera;
  /**
   * The painting of the analytic drape among the entries of the stack (absent when the drape is
   * painted before all of them)
   */
  readonly sections?: DrapeSections;
}

/** The part of the view one copy of the world draws */
export interface CopyShare {
  /** How far the stored longitudes are moved on the copy (`lngShift`) */
  readonly shift: number;
  /** The west edge of the part, in the longitudes of the view */
  readonly west: number;
  /** The east edge of the part, in the longitudes of the view */
  readonly east: number;
  /**
   * The side of the antimeridian the copy keeps: -1 is west of it, 1 is from it to the east, and
   * 0 is everything (the copy is alone)
   */
  readonly side: -1 | 0 | 1;
}

/**
 * Splits a view into the parts its copies of the world draw, from the westmost
 *
 * The copies are those of `splitLongitudeCopies`. When there are two, the antimeridian between
 * them (the east edge of the western part) parts the view. A copy alone draws the whole view.
 */
export function copyShares(range: ViewSpan): readonly CopyShare[] {
  const { west, east } = range;
  const copies = splitLongitudeCopies(west, east);
  if (copies.length === 1) return [{ shift: copies[0].lngShift, west, east, side: 0 }];
  // (a view less than 360 degrees wide holds one antimeridian at most)
  const antimeridian = copies[0].lngShift + 180;
  return [
    { shift: copies[0].lngShift, west, east: antimeridian, side: -1 },
    { shift: copies[1].lngShift, west: antimeridian, east, side: 1 },
  ];
}

/**
 * The turns `t` for which a box moved by `360 * t` degrees meets a range of longitudes, from the
 * first to the last (null when there is none)
 *
 * @param box The box (west, south, east, north); its latitudes are not read
 * @param west The west edge of the range
 * @param east The east edge of the range
 * @param touch The edges of the range at which a box that only touches it counts: both, the west
 *   edge alone, or none (the box and the range share a width then)
 */
export function turnRange(
  box: ArrayLike<number>,
  west: number,
  east: number,
  touch: 'both' | 'west' | 'none',
): readonly [number, number] | null {
  const first = (west - box[2]) / 360;
  const last = (east - box[0]) / 360;
  // (+ 0 turns the -0 of Math.ceil into 0)
  const from = (touch === 'none' ? Math.floor(first) + 1 : Math.ceil(first)) + 0;
  const to = (touch === 'both' ? Math.floor(last) : Math.ceil(last) - 1) + 0;
  return from <= to ? [from, to] : null;
}

/**
 * How far west of the antimeridian a box may end and still be drawn by the copy east of it, in
 * degrees
 *
 * A position is packed as a Float32 offset, so one just west of the line may be rounded onto it,
 * and the copy west of the line then leaves it to the copy east. The offset and the longitude of
 * the origin from the line are each rounded by 2^-16 degrees at most (they are within 512 degrees).
 */
export const ANTIMERIDIAN_MARGIN = 2 ** -15;

/** How many turns before the one of a copy of the world the copy may draw a chunk on */
const TURNS_BEFORE = 3;
/** How many turns after it */
const TURNS_AFTER = 4;

/**
 * The turns a chunk may be drawn on, the first and the last
 *
 * A copy draws a part packed on the turn `k` (from -4 to 3) at its stored longitudes on the turn
 * of its shift minus `k`, so these 8 turns hold every place a part is stored at. A box many turns
 * wide (coordinates that are not degrees) would meet the view on any number of them.
 *
 * @param range What the frame shows
 * @param shift How far the stored longitudes are moved on the copy (every copy in view when
 *   omitted)
 */
export function turnReach(range: ViewRange, shift?: number): readonly [number, number] {
  if (range.mode === 'once') return [-TURNS_BEFORE, TURNS_AFTER];
  const shares = copyShares(range);
  const first = shift ?? shares[0].shift;
  const last = shift ?? shares[shares.length - 1].shift;
  return [first / 360 - TURNS_BEFORE, last / 360 + TURNS_AFTER];
}

/**
 * The range of a frame drawn once, over one box
 *
 * @param box The box the drawing is culled with
 * @param center The longitude of the center of the camera
 */
export function onceRangeOf(box: BoundingBox, center: number): ViewRange {
  return {
    west: box.minX,
    east: box.maxX,
    south: box.minY,
    north: box.maxY,
    center,
    mode: 'once',
    box,
  };
}

/**
 * The transition above which maplibre draws the globe alone (`interpolateProjection` of its vertex
 * prelude). Below it the flat map is mixed in, which has copies of the world as it has alone.
 */
export const ONLY_GLOBE_TRANSITION = 0.999;

/**
 * The range of a frame
 *
 * @param span What the view shows (`getViewportRange`; null when the drawing is not narrowed down
 *   to the view, and the range is then the whole world)
 * @param center The longitude of the center of the camera, rounded to Float32 as the projection
 *   has it
 * @param transition `projectionTransition` of the projection of the frame (0 = the flat map, and
 *   above {@link ONLY_GLOBE_TRANSITION} the globe alone)
 * @param globeBox The box the drawing is culled with on the globe
 */
export function frameRangeOf(
  span: ViewSpan | null,
  center: number,
  transition: number,
  globeBox: BoundingBox,
): ViewRange {
  if (!span) return onceRangeOf({ minX: -180, minY: -90, maxX: 180, maxY: 90 }, center);
  const { west, east, south, north } = span;
  const view = { west, east, south, north, center };
  if (transition > ONLY_GLOBE_TRANSITION) return { ...view, mode: 'once', box: globeBox };
  return east - west < 360
    ? { ...view, mode: 'copies', box: { minX: west, minY: south, maxX: east, maxY: north } }
    : { ...view, mode: 'once', box: { minX: -180, minY: south, maxX: 180, maxY: north } };
}

/**
 * Computes the copies of the world the current viewport covers, expanded
 *
 * Away from the antimeridian this is the stored copy alone. A view across it gives two:
 * the rendering draws the features of each copy with that copy's shift. When the expanded
 * view is 360 degrees wide or more, the longitudes of the view itself are used; when those are
 * still too wide, it is the regime of world copies and the stored copy is drawn alone.
 *
 * The latitudes keep the expansion in every case. On the globe the whole sphere is often in
 * view, so the longitudes span 360 degrees, and the bounds maplibre reports fall short of the
 * edge of the sphere by a degree or two: without the margin the points between the bounds and
 * the edge were culled and vanished, while a line reaching there was kept by the rest of its
 * box.
 *
 * @param map The MapLibre Map
 * @param expansionFactor The expansion factor
 */
export function getViewportCopies(map: MapLibreMap, expansionFactor: number): ViewportCopy[] {
  const view = map.getBounds();
  const expanded = expandBounds(view, expansionFactor);
  const tooWide = !(expanded.getEast() - expanded.getWest() < 360);
  const west = tooWide ? view.getWest() : expanded.getWest();
  const east = tooWide ? view.getEast() : expanded.getEast();
  const minY = expanded.getSouth();
  const maxY = expanded.getNorth();
  return splitLongitudeCopies(west, east).map((copy) => ({
    lngShift: copy.lngShift,
    bounds: { minX: copy.minX, minY, maxX: copy.maxX, maxY },
  }));
}

/**
 * Computes the current viewport, expanded, before it is split into the copies of the world
 *
 * The span `getViewportCopies` splits: the longitudes of the view itself when the expanded view
 * is 360 degrees wide or more, and the expanded latitudes in every case.
 *
 * @param map The MapLibre Map
 * @param expansionFactor The expansion factor
 */
export function getViewportRange(map: MapLibreMap, expansionFactor: number): ViewSpan {
  const view = map.getBounds();
  const expanded = expandBounds(view, expansionFactor);
  const widest = expanded.getEast() - expanded.getWest() < 360 ? expanded : view;
  return {
    west: widest.getWest(),
    east: widest.getEast(),
    south: expanded.getSouth(),
    north: expanded.getNorth(),
  };
}

/**
 * Computes the ranges of the current viewport, expanded (one, or two across the antimeridian)
 *
 * The narrowing down by the spatial index queries every range, so the features on both sides
 * of the antimeridian are found.
 *
 * @param map The MapLibre Map
 * @param expansionFactor The expansion factor
 */
export function getExpandedViewportRanges(
  map: MapLibreMap,
  expansionFactor: number,
): BoundingBox[] {
  return getViewportCopies(map, expansionFactor).map((copy) => copy.bounds);
}

/**
 * Returns the current viewport of a map widened by a factor, as one range in degrees.
 *
 * This gathers the way the render loop obtains the viewport into one place, so that
 * the narrowing down of features (ViewportFilter) and the culling of
 * datasets look at the same range.
 *
 * A single bbox cannot hold the two ranges of a view across the antimeridian, so it
 * covers every longitude in that case (the thinning keeps everything in the latitude
 * band; nothing on either side of the line is dropped). `getExpandedViewportRanges`
 * gives the exact ranges.
 *
 * @param map The MapLibre Map
 * @param expansionFactor The factor applied to the width and height of the viewport (1 = the
 *   viewport itself)
 * @returns The range in degrees (`minX` / `maxX` longitudes, `minY` / `maxY` latitudes)
 */
export function getExpandedViewportBounds(map: MapLibreMap, expansionFactor: number): BoundingBox {
  return hullOf(getExpandedViewportRanges(map, expansionFactor));
}

/**
 * Whether a row is in one of the ranges of a view: whether the box the spatial index of the Store
 * has of it meets one, as the index finds the features in the range (a box that touches the edge
 * meets it, and a row without a box meets none)
 *
 * @param scratch Four values the box is read into
 */
export function rowInRanges(
  rows: Pick<DrawnRows, 'indexedBox'>,
  group: RowGroup,
  row: number,
  ranges: readonly BoundingBox[],
  scratch: Float64Array,
): boolean {
  if (!rows.indexedBox(group, row, scratch)) return false;
  for (const { minX, minY, maxX, maxY } of ranges) {
    if (maxX < scratch[0] || maxY < scratch[1] || minX > scratch[2] || minY > scratch[3]) continue;
    return true;
  }
  return false;
}

/**
 * Whether the row of a feature is in one of the ranges of a view (`rowInRanges`; false for a
 * feature that is not there)
 *
 * @param scratch Four values the box is read into
 */
export function featureInRanges(
  rows: Pick<DrawnRows, 'indexedBox' | 'refOfId' | 'placeOf'>,
  id: string,
  ranges: readonly BoundingBox[],
  scratch: Float64Array,
): boolean {
  const ref = rows.refOfId(id);
  const place = ref === undefined ? undefined : rows.placeOf(ref);
  return place !== undefined && rowInRanges(rows, place.group, place.row, ranges, scratch);
}

/** The bbox of one or two ranges (two ranges together cover every stored longitude) */
function hullOf(ranges: BoundingBox[]): BoundingBox {
  if (ranges.length === 1) return ranges[0];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const range of ranges) {
    minX = Math.min(minX, range.minX);
    maxX = Math.max(maxX, range.maxX);
  }
  return { minX, minY: ranges[0].minY, maxX, maxY: ranges[0].maxY };
}

/**
 * ViewportFilter
 *
 * The class that filters features down to those inside the viewport.
 *
 * @internal
 */
export class ViewportFilter {
  private map: MapLibreMap;
  private spatialIndex: SpatialIndex;
  private expansionFactor: number;

  /**
   * @param deps The dependencies
   * @param expansionFactor The viewport expansion factor (default: 2.0)
   */
  constructor(deps: ViewportFilterDeps, expansionFactor = DEFAULT_VIEWPORT_EXPANSION_FACTOR) {
    this.map = deps.map;
    this.spatialIndex = deps.spatialIndex;
    this.expansionFactor = expansionFactor;
  }

  /**
   * Gets the Set of feature IDs that exist inside the current viewport
   *
   * Read when the features are drawn one by one from their list, and not when the layers are drawn
   * from their rows (the rows are compared with `getRanges` then).
   *
   * @returns The Set of feature IDs inside the viewport
   */
  getVisibleIds(): Set<string> {
    // Across the antimeridian the view is two ranges, and each is queried
    const ids = new Set<string>();
    for (const range of getExpandedViewportRanges(this.map, this.expansionFactor)) {
      for (const id of this.spatialIndex.findInBounds(range)) ids.add(id);
    }
    return ids;
  }

  /**
   * Gets the copies of the world the current expanded viewport covers
   *
   * One copy (the stored one) away from the antimeridian, two across it
   * (see getViewportCopies).
   */
  getCopies(): ViewportCopy[] {
    return getViewportCopies(this.map, this.expansionFactor);
  }

  /**
   * Gets the current expanded viewport before it is split into the copies of the world
   * (see getViewportRange)
   */
  getRange(): ViewSpan {
    return getViewportRange(this.map, this.expansionFactor);
  }

  /**
   * Gets the ranges of the current expanded viewport (one, or two across the antimeridian)
   */
  getRanges(): BoundingBox[] {
    return getExpandedViewportRanges(this.map, this.expansionFactor);
  }

  /**
   * Gets the Set of feature IDs inside a range of stored longitudes (one copy of the view), read
   * when the features are drawn one by one from their list
   */
  getVisibleIdsIn(bounds: BoundingBox): Set<string> {
    return new Set(this.spatialIndex.findInBounds(bounds));
  }

  /**
   * Gets the bbox of the current expanded viewport
   *
   * Across the antimeridian it covers every longitude (see getExpandedViewportBounds).
   */
  getBounds(): BoundingBox {
    return getExpandedViewportBounds(this.map, this.expansionFactor);
  }

  /**
   * Filters an array of features down to those inside the viewport
   *
   * The filtering preserves the draw order.
   *
   * @param features The array of features to filter
   * @returns The array of features inside the viewport
   */
  filter(features: Feature[]): Feature[] {
    const visibleIds = this.getVisibleIds();
    return features.filter((f) => visibleIds.has(f.id));
  }
}

/**
 * Creates a ViewportFilter
 *
 * @internal
 */
export function createViewportFilter(
  deps: ViewportFilterDeps,
  expansionFactor?: number,
): ViewportFilter {
  return new ViewportFilter(deps, expansionFactor);
}
