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
import type { TerrainContext } from '../../terrain/context.js';
import type { RetainedDrawFactors } from '../draw-factors.js';
import { lineStationsOnMercatorPlane } from '../line/line-geometry.js';
import type { RowsChunk } from './rows-renderer.js';

/** A texture of a chunk written to the GPU */
type RowsChunkTexture = NonNullable<RowsChunk['coords']>;

/**
 * The texture units of the program (the state of the rows is on its own unit, 1)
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
}

/**
 * Writes the uniforms of a draw into a variant of the program (those of the frame once per frame,
 * the others when changed, from the values the variant last had)
 *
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
  const values: Array<[WebGLUniformLocation | null, keyof RowsUniformMemo, number]> = [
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
  ];
  for (const [location, key, value] of values) {
    if (location && (stale || memo[key] !== value)) {
      gl.uniform1f(location, value);
      memo[key] = value;
    }
  }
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
  };
}
