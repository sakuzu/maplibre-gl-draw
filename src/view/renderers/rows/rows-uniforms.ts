// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The uniforms of the program of the rows (`RowsRenderer`) that are not the projection nor the
 * state of the rows: where they are in a variant of the program, and the writing of them for a
 * draw from the values the variant last had
 */

import { RENDERING_DEFAULTS } from '../../../shared/math/index.js';
import { globeGridOf } from '../../globe-subdivision.js';
import { getRenderFrame } from '../../shaders/frame.js';
import type { OffsetUniforms } from '../../shaders/helpers.js';
import type { TerrainContext } from '../../terrain/context.js';
import type { RetainedDrawFactors } from '../draw-factors.js';
import { lineStationsOnMercatorPlane } from '../line/line-geometry.js';
import {
  MOTION_DASHED_SHIFT,
  MOTION_SHAPES_SHIFT,
  type MotionUniformValues,
} from '../row-motion.js';
import { UNIT_PICTURE_ATLAS, UNIT_PICTURES } from './rows-pictures.js';
import type { RowsChunk } from './rows-renderer.js';
import type { RowsPass } from './rows-turns.js';

/** A texture of a chunk written to the GPU */
type RowsChunkTexture = NonNullable<RowsChunk['coords']>;

/**
 * The texture units of the program (the state of the rows is on its own unit, 1, and the pictures
 * of the points are on 4 and 5, `rows-pictures.ts`)
 *
 * @internal
 */
export const UNIT_COORDS = 0;
export const UNIT_ROW_STYLES = 2;
export const UNIT_STYLES = 3;

/**
 * The uniforms of the program that are not the projection
 *
 * @internal
 */
export interface RowsUniformLocations {
  readonly coords: WebGLUniformLocation | null;
  readonly coordMask: WebGLUniformLocation | null;
  readonly coordShift: WebGLUniformLocation | null;
  readonly rowStyles: WebGLUniformLocation | null;
  readonly rowStyleMask: WebGLUniformLocation | null;
  readonly rowStyleShift: WebGLUniformLocation | null;
  readonly rowBase: WebGLUniformLocation | null;
  readonly styles: WebGLUniformLocation | null;
  readonly viewport: WebGLUniformLocation | null;
  readonly zoom: WebGLUniformLocation | null;
  readonly miterLimit: WebGLUniformLocation | null;
  readonly sizeScale: WebGLUniformLocation | null;
  readonly pixelToClip: WebGLUniformLocation | null;
  readonly opacity: WebGLUniformLocation | null;
  readonly stations: WebGLUniformLocation | null;
  readonly stationStep: WebGLUniformLocation | null;
  readonly stationGrid: WebGLUniformLocation | null;
  readonly stationMercator: WebGLUniformLocation | null;
  readonly surface: WebGLUniformLocation | null;
  readonly surfacesFlat: WebGLUniformLocation | null;
  readonly pointsOnly: WebGLUniformLocation | null;
  readonly fillCull: WebGLUniformLocation | null;
  readonly motionSets: WebGLUniformLocation | null;
  readonly motionRows: WebGLUniformLocation | null;
  readonly motionOffsets: WebGLUniformLocation | null;
  readonly motionFrom: WebGLUniformLocation | null;
  readonly motionTo: WebGLUniformLocation | null;
  readonly originShifts: WebGLUniformLocation | null;
  readonly turnPass: WebGLUniformLocation | null;
  readonly turnSide: WebGLUniformLocation | null;
  readonly pictures: WebGLUniformLocation | null;
  readonly pictureAtlas: WebGLUniformLocation | null;
  readonly pictureCount: WebGLUniformLocation | null;
  readonly cameraToCenterW: WebGLUniformLocation | null;
}

/**
 * The values last written to the uniforms of the program
 *
 * @internal
 */
export interface RowsUniformMemo {
  frame: number;
  zoom: number;
  scale: number;
  opacity: number;
  coordShift: number;
  rowBase: number;
  rowStyleShift: number;
  stations: number;
  stationStep: number;
  stationGrid: number;
  stationMercator: number;
  surface: number;
  surfacesFlat: number;
  pointsOnly: number;
  fillCull: number;
  pictureCount: number;
  cameraToCenterW: number;
  motionSets: number;
  /** The values of the motions last written, and their revision then */
  motionValues: MotionUniformValues | null;
  motionRevision: number;
}

/**
 * The motions a draw of rows reads (`row-motion.ts`): the sets of motion the drawing reads the
 * motion of (bit s for set s; only those `values` has a motion of count), those of them a row
 * that keeps its shape reads too, those of them a dashed or dotted row reads too, and the values of
 * the motions. The three are written into `u_motion_sets` (`MOTION_SHAPES_SHIFT`,
 * `MOTION_DASHED_SHIFT`)
 *
 * @internal
 */
export interface RowsMotion {
  readonly sets: number;
  readonly shapes: number;
  readonly dashed: number;
  readonly values: MotionUniformValues | null;
}

/**
 * A draw of rows that reads no motion: every row is drawn where it is
 *
 * @internal
 */
export const NO_ROWS_MOTION: RowsMotion = Object.freeze({
  sets: 0,
  shapes: 0,
  dashed: 0,
  values: null,
});

/**
 * Writes the uniforms of a draw into a variant of the program (those of the frame once per frame,
 * the others when changed, from the values the variant last had)
 *
 * @param origin The origin the draw takes the chunk from (the one it is packed from when omitted)
 * @param pictureCount The pictures the table of the draw has room for (0 for a draw without any)
 * @param camera The offset uniforms about the center of the camera of the draw (null when it is not
 *   known: the pictures then do not get smaller with the distance)
 * @internal
 */
export function writeRowsUniforms(
  gl: WebGL2RenderingContext,
  terrain: TerrainContext,
  program: { readonly locations: RowsUniformLocations; readonly memo: RowsUniformMemo },
  chunk: RowsChunk,
  zoom: number,
  factors: RetainedDrawFactors,
  stations: number,
  pointsOnly: boolean,
  motion: RowsMotion = NO_ROWS_MOTION,
  origin: readonly [number, number] = chunk.data.origin,
  pictureCount = 0,
  camera: OffsetUniforms | null = null,
): void {
  const locations = program.locations;
  const memo = program.memo;
  const frame = getRenderFrame();
  const stale = memo.frame !== frame;
  if (stale) {
    memo.frame = frame;
    if (locations.coords) gl.uniform1i(locations.coords, UNIT_COORDS);
    if (locations.rowStyles) gl.uniform1i(locations.rowStyles, UNIT_ROW_STYLES);
    if (locations.styles) gl.uniform1i(locations.styles, UNIT_STYLES);
    if (locations.pictures) gl.uniform1i(locations.pictures, UNIT_PICTURES);
    if (locations.pictureAtlas) gl.uniform1i(locations.pictureAtlas, UNIT_PICTURE_ATLAS);
    if (locations.viewport) {
      gl.uniform2f(locations.viewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
    if (locations.pixelToClip) {
      gl.uniform2f(locations.pixelToClip, 2 / gl.drawingBufferWidth, 2 / gl.drawingBufferHeight);
    }
    if (locations.miterLimit) gl.uniform1f(locations.miterLimit, RENDERING_DEFAULTS.MITER_LIMIT);
  }
  if (locations.zoom && (stale || memo.zoom !== zoom)) {
    gl.uniform1f(locations.zoom, zoom);
    memo.zoom = zoom;
  }
  if (locations.sizeScale && (stale || memo.scale !== factors.scale)) {
    gl.uniform1f(locations.sizeScale, factors.scale);
    memo.scale = factors.scale;
  }
  if (locations.opacity && (stale || memo.opacity !== factors.opacity)) {
    gl.uniform1f(locations.opacity, factors.opacity);
    memo.opacity = factors.opacity;
  }
  // The mask and the shift of the widths of the textures of the chunk
  const coordShift = (chunk.coords as RowsChunkTexture).shift;
  if (stale || memo.coordShift !== coordShift) {
    if (locations.coordMask) gl.uniform1i(locations.coordMask, (1 << coordShift) - 1);
    if (locations.coordShift) gl.uniform1i(locations.coordShift, coordShift);
    memo.coordShift = coordShift;
  }
  const rowStyleShift = (chunk.rowStyles as RowsChunkTexture).shift;
  if (stale || memo.rowStyleShift !== rowStyleShift) {
    if (locations.rowStyleMask) gl.uniform1i(locations.rowStyleMask, (1 << rowStyleShift) - 1);
    if (locations.rowStyleShift) gl.uniform1i(locations.rowStyleShift, rowStyleShift);
    memo.rowStyleShift = rowStyleShift;
  }
  const rowBase = chunk.data.rowBase;
  if (locations.rowBase && (stale || memo.rowBase !== rowBase)) {
    gl.uniform1i(locations.rowBase, rowBase);
    memo.rowBase = rowBase;
  }
  const surface = chunk.data.lines.surface ? 1 : 0;
  // What the stations of a segment are decided from, as `resolveLineStations` decides them: the
  // step of the terrain while it is drawn with one, else the cell of the globe for the lines
  const state = terrain.renderState;
  const stationStep = state.active && state.stepMeters > 0 ? state.stepMeters : 0;
  const stationGrid = stationStep > 0 ? 0 : Math.max(globeGridOf(terrain, 'line'), 0);
  const values: Array<
    [WebGLUniformLocation | null, Exclude<keyof RowsUniformMemo, 'motionValues'>, number]
  > = [
    [locations.stations, 'stations', stations],
    [locations.stationStep, 'stationStep', stationStep],
    [locations.stationGrid, 'stationGrid', stationGrid],
    [
      locations.stationMercator,
      'stationMercator',
      stations > 1 && lineStationsOnMercatorPlane(terrain) ? 1 : 0,
    ],
    [locations.surface, 'surface', surface],
    [
      locations.surfacesFlat,
      'surfacesFlat',
      terrain.renderState.active && terrain.surfacesFlattened ? 1 : 0,
    ],
    [locations.fillCull, 'fillCull', terrain.renderState.active ? 1 : 0],
    [locations.pointsOnly, 'pointsOnly', pointsOnly ? 1 : 0],
    [locations.pictureCount, 'pictureCount', pictureCount],
  ];
  for (const [location, key, value] of values) {
    if (location && (stale || memo[key] !== value)) {
      gl.uniform1f(location, value);
      memo[key] = value;
    }
  }
  // The distance of the center of the screen, read by the pictures only
  const centerW = camera?.projectionCenter[3] ?? 0;
  if (
    pictureCount > 0 &&
    locations.cameraToCenterW &&
    (stale || memo.cameraToCenterW !== centerW)
  ) {
    gl.uniform1f(locations.cameraToCenterW, centerW);
    memo.cameraToCenterW = centerW;
  }
  writeRowsMotion(gl, program, origin, motion, stale);
}

/**
 * Writes where a draw puts the turns of the parts and the side of the antimeridian it keeps, for
 * every draw: nothing of the pass drawn before is left (without a pass the turns are not taken
 * back, and nothing is dropped)
 *
 * @param originShifts The shift of the origin of each turn (`writeOriginShifts`)
 * @internal
 */
export function writeRowsTurns(
  gl: WebGL2RenderingContext,
  locations: RowsUniformLocations,
  originShifts: Float32Array,
  pass: RowsPass | undefined,
): void {
  if (locations.originShifts) gl.uniform4fv(locations.originShifts, originShifts);
  if (locations.turnPass) {
    const back = pass?.mode === 'once' ? 1 : 0;
    gl.uniform4f(locations.turnPass, pass?.b ?? 0, pass?.kMinusB ?? 0, back, 0);
  }
  if (locations.turnSide) gl.uniform1f(locations.turnSide, pass?.side ?? 0);
}

/**
 * Writes the motions of a draw: the sets read, and when one is, the values of the motions (those
 * that do not depend on the chunk when they changed, the offsets of the origin of the chunk from
 * the reference points for every draw)
 */
function writeRowsMotion(
  gl: WebGL2RenderingContext,
  program: { readonly locations: RowsUniformLocations; readonly memo: RowsUniformMemo },
  origin: readonly [number, number],
  motion: RowsMotion,
  stale: boolean,
): void {
  const { locations, memo } = program;
  const values = motion.values;
  const sets = values ? motion.sets & values.moving : 0;
  const packed =
    sets |
    ((motion.dashed & sets) << MOTION_DASHED_SHIFT) |
    ((motion.shapes & sets) << MOTION_SHAPES_SHIFT);
  if (locations.motionSets && (stale || memo.motionSets !== packed)) {
    gl.uniform1i(locations.motionSets, packed);
    memo.motionSets = packed;
  }
  if (sets === 0 || !values) return;
  if (stale || memo.motionValues !== values || memo.motionRevision !== values.revision) {
    if (locations.motionRows) gl.uniform4fv(locations.motionRows, values.rows);
    if (locations.motionFrom) gl.uniform4fv(locations.motionFrom, values.from);
    if (locations.motionTo) gl.uniform4fv(locations.motionTo, values.to);
    memo.motionValues = values;
    memo.motionRevision = values.revision;
  }
  values.writeOrigin(origin);
  if (locations.motionOffsets) gl.uniform4fv(locations.motionOffsets, values.offsets);
}

/**
 * The values of a program to which nothing was written
 *
 * @internal
 */
export function emptyMemo(): RowsUniformMemo {
  return {
    frame: -1,
    zoom: Number.NaN,
    scale: Number.NaN,
    opacity: Number.NaN,
    coordShift: Number.NaN,
    rowBase: Number.NaN,
    rowStyleShift: Number.NaN,
    stations: Number.NaN,
    stationStep: Number.NaN,
    stationGrid: Number.NaN,
    stationMercator: Number.NaN,
    surface: Number.NaN,
    surfacesFlat: Number.NaN,
    pointsOnly: Number.NaN,
    fillCull: Number.NaN,
    pictureCount: Number.NaN,
    cameraToCenterW: Number.NaN,
    motionSets: Number.NaN,
    motionValues: null,
    motionRevision: Number.NaN,
  };
}

/**
 * The uniforms of the program
 *
 * @internal
 */
export function locationsOf(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
): RowsUniformLocations {
  const at = (name: string) => gl.getUniformLocation(program, name);
  return {
    coords: at('u_coords'),
    coordMask: at('u_coord_mask'),
    coordShift: at('u_coord_shift'),
    rowStyles: at('u_row_styles'),
    rowStyleMask: at('u_row_style_mask'),
    rowStyleShift: at('u_row_style_shift'),
    rowBase: at('u_row_base'),
    styles: at('u_styles'),
    viewport: at('u_viewport'),
    zoom: at('u_zoom'),
    miterLimit: at('u_miter_limit'),
    sizeScale: at('u_size_scale'),
    pixelToClip: at('u_pixel_to_clip'),
    opacity: at('u_opacity'),
    stations: at('u_stations'),
    stationStep: at('u_station_step'),
    stationGrid: at('u_station_grid'),
    stationMercator: at('u_station_mercator'),
    surface: at('u_surface'),
    surfacesFlat: at('u_surfaces_flat'),
    pointsOnly: at('u_points_only'),
    fillCull: at('u_fill_cull'),
    motionSets: at('u_motion_sets'),
    motionRows: at('u_motion_rows'),
    motionOffsets: at('u_motion_offsets'),
    motionFrom: at('u_motion_from'),
    motionTo: at('u_motion_to'),
    originShifts: at('u_origin_shifts'),
    turnPass: at('u_turn_pass'),
    turnSide: at('u_turn_side'),
    pictures: at('u_pictures'),
    pictureAtlas: at('u_picture_atlas'),
    pictureCount: at('u_picture_count'),
    cameraToCenterW: at('u_camera_to_center_w'),
  };
}
