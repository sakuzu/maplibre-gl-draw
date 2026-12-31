// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Packing the rows of a layer into the arrays of the chunks drawn in one draw (`RowsRenderer`)
 *
 * A row is packed from its columns as it is, with the values the feature of the row would get:
 * its style is resolved once per number of style, type of feature and color of the style rule of
 * its layer (`RowStyleSlots`), through the same resolver the features use, with a probe feature
 * that carries the style of the row and the color of the rule. The decisions are those the
 * features are drawn with (`renderers/batch-manager.ts` and the retained batches): a line is
 * drawn per part of two coordinates or more; a polygon per polygon, its fill then its outline,
 * with the rings `buildEarcutInput` keeps and the triangles earcut makes of them; a polygon with
 * neither a fill nor an outline draws nothing; a width without a created zoom is fixed on screen
 * (negative).
 *
 * The rows are read through one interface (`RowsToDraw`), whatever holds them, and their geometries
 * through one function (`rowGeometryOf`), so that the shapes drawn are read in one place.
 *
 * On the terrain and on the globe a chunk is packed for the surface (`RowsSurface`), with the
 * formulas the renderers of the features use there: a fill is cut with the step of the surface,
 * coarsened for the chunk as for a batch of polygons (`surfaceFillStep`, `tessellateSurfaceFill`),
 * and its outline on the step its fill was cut with (`tessellateRings`); a point carries the
 * elevation of the ground under it, the one the hit testing projects it with
 * (`anchorElevationMeters`); the longest segment of the lines is kept, which the stations of the
 * segments are decided from when they are drawn. Each row keeps the fingerprint of what it was cut
 * with (`RowsDraft.keys`), so that a new surface packs again only the rows it cuts otherwise.
 */

import earcut from 'earcut';
import { generateCirclePolygon } from '../../shared/math/index.js';
import { drawPropertyKey } from '../../shared/properties.js';
import type { PixelRatioInput } from '../../shared/utils/pixel-ratio.js';
import { resolveContentPixelRatio, resolvePixelRatio } from '../../shared/utils/pixel-ratio.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { Coordinate } from '../../store/types.js';
import { tessellateSurfaceFill } from '../globe-subdivision.js';
import {
  screenPixelDistanceXY,
  segmentMetersXY,
  WORLD_TILE_SIZE,
} from '../renderers/line/line-geometry.js';
import type { PointShape } from '../renderers/point/point-instance.js';
import { POINT_SHAPE_CODE } from '../renderers/point/point-sdf.js';
import { buildEarcutInput } from '../renderers/polygon/earcut-input.js';
import type { PolygonTriangulator } from '../renderers/polygon/triangulator.js';
import {
  noteDashedRow,
  ROWS_DASH,
  ROWS_KIND,
  ROWS_ROW_STYLE_FLOATS,
  ROWS_STYLE_FLOATS,
  type RowsPalette,
} from '../renderers/rows/rows-format.js';
import { anchorElevationMeters } from '../terrain/anchor.js';
import type { TerrainContext } from '../terrain/context.js';
import { TERRAIN_MAX_TILED_COARSEN } from '../terrain/metrics.js';
import {
  batchTessellationFactor,
  fillSignature,
  polygonTessellationStep,
  ringBoundingCells,
  tessellateRings,
} from '../terrain/polygon.js';
import { reportTerrainCoarsening } from '../terrain/state.js';
import type { TessellationStep } from '../terrain/tessellation.js';
import { ByTypeAndColor, RowStyleSlots, styleDecisionOf } from './row-style-slots.js';
import type { RowsDraft } from './rows-draft.js';
import type { DrawnGeometry, RowsToDraw } from './rows-to-draw.js';
import { dashSegmentLength, packCircleCenter, writeRowStyle } from './table-collect-circle.js';
import { coordsBox, ringBox, rowPartBox, startPart } from './table-collect-turns.js';

export { RowStyleSlots, styleDecisionOf };

/** The key of the created zoom in the attributes of a row */
const CREATED_ZOOM_KEY = drawPropertyKey('createdZoom');
/** The key of the radius of a Circle in the attributes of a row */
const RADIUS_KEY = drawPropertyKey('radiusMeters');

/**
 * Whether a key is that of an attribute read when a row is packed (besides the one the style rule
 * of its layer reads): the row is packed again when it is written
 *
 * @internal
 */
export function isPackedKey(key: string): boolean {
  return key === CREATED_ZOOM_KEY || key === RADIUS_KEY;
}

/**
 * The layout of the instances of a row a resolved style gives: what the instances of a row
 * depend on besides its geometry (a row whose resolved style changes keeps its instances when
 * the layout of the new one is the same, and only its style is written)
 *
 * @internal
 */
export const ROWS_LAYOUT = {
  point: 1,
  line: 2,
  polygon: 3,
  /** A line or an outline drawn dashed (its segments carry the length before them) */
  dashed: 8,
  /** A polygon whose fill is seen */
  fill: 16,
  /** A polygon with an outline */
  stroke: 32,
} as const;

/** What a resolved style draws */
type ResolvedKind = 'point' | 'marker' | 'line' | 'polygon';

/** The numbers of the styles resolved from one number of style */
interface ResolvedNumbers extends Readonly<Record<ResolvedKind, ByTypeAndColor<number>>> {
  /** The epoch of the number they were resolved for */
  readonly epoch: number;
}

/** What a resolved style was made from, to make its values again */
interface ResolvedEntry {
  readonly style: number;
  readonly epoch: number;
  readonly kind: ResolvedKind;
  readonly type: string;
  readonly ruleColor: string | null;
  readonly layout: number;
  readonly compute: () => void;
}

/**
 * The resolved styles of the rows of a layer as the values of a palette: each style, type of
 * feature and rule color is resolved once and gets a number, its values written once. The widths
 * and sizes are in device pixels of the pixel ratio given (`setPixelRatio` writes every value
 * again with the same numbers). A number no row uses is taken back and given to the next style
 * resolved.
 *
 * @internal
 */
export class RowsStyles<G extends object = RowGroup> {
  private readonly byStyle = new Map<number, ResolvedNumbers>();
  private readonly entries: Array<ResolvedEntry | null> = [];
  private readonly values = new Float32Array(ROWS_STYLE_FLOATS);
  /** Device pixels per CSS px of the sizes fixed on screen */
  screenRatio: number;
  /** Device pixels per CSS px of the widths that follow the zoom */
  contentRatio: number;

  constructor(
    public slots: RowStyleSlots<G>,
    readonly palette: RowsPalette,
    pixelRatio: PixelRatioInput | undefined,
    private readonly rows: Pick<RowsToDraw<G>, 'styleEpochOf'>,
  ) {
    this.screenRatio = resolvePixelRatio(pixelRatio);
    this.contentRatio = resolveContentPixelRatio(pixelRatio);
    palette.onFree = (number) => this.forget(number);
  }

  /** The number of resolved styles held */
  get size(): number {
    return this.palette.size;
  }

  /** The layout of the instances a resolved style gives ({@link ROWS_LAYOUT}; 0 for none) */
  layoutOf(number: number): number {
    return this.entries[number]?.layout ?? 0;
  }

  /**
   * Writes every value again for another pixel ratio, with the same numbers
   *
   * @returns Whether the ratios changed
   */
  setPixelRatio(pixelRatio: PixelRatioInput | undefined): boolean {
    const screen = resolvePixelRatio(pixelRatio);
    const content = resolveContentPixelRatio(pixelRatio);
    if (screen === this.screenRatio && content === this.contentRatio) return false;
    this.screenRatio = screen;
    this.contentRatio = content;
    this.entries.forEach((entry, number) => {
      if (!entry) return;
      this.values.fill(0);
      entry.compute();
      this.palette.write(number, this.values);
    });
    return true;
  }

  /**
   * The number of the style of a point: its fill, its stroke, then its radius, its stroke width
   * (device px) and the code of its shape (null for a shape that is not instanced)
   */
  point(style: number, type: string, ruleColor: string | null): number | null {
    const known = this.known(style, 'point', type, ruleColor);
    if (known !== undefined) return known;
    const { shape } = this.slots.point(style, type, ruleColor);
    return shape ? this.addPoint(style, 'point', type, ruleColor, shape) : null;
  }

  /**
   * The number of the style of a point drawn with a picture, which it shows while the picture is not
   * there: that of the point, or a circle for a shape that is not instanced
   */
  marker(style: number, type: string, ruleColor: string | null): number {
    const point = this.point(style, type, ruleColor);
    if (point !== null) return point;
    const known = this.known(style, 'marker', type, ruleColor);
    return known ?? this.addPoint(style, 'marker', type, ruleColor, 'circle');
  }

  private addPoint(
    style: number,
    kind: 'point' | 'marker',
    type: string,
    ruleColor: string | null,
    shape: PointShape,
  ): number {
    const slot = this.slots.point(style, type, ruleColor);
    return this.add(style, kind, type, ruleColor, ROWS_LAYOUT.point, () => {
      const v = this.values;
      const packed = slot.packed;
      for (let i = 0; i < 8; i++) v[i] = packed[i];
      v[8] = packed[8] * this.screenRatio;
      v[9] = packed[9] * this.screenRatio;
      v[10] = POINT_SHAPE_CODE[shape];
    });
  }

  /**
   * The number of the style of a line: its color, then its width that follows the zoom, its
   * width fixed on screen (negative), its width in CSS px and its pattern
   */
  line(style: number, type: string, ruleColor: string | null): number {
    const known = this.known(style, 'line', type, ruleColor);
    if (known !== undefined) return known;
    const slot = this.slots.line(style, type, ruleColor);
    const dashed = slot.stroke.lineStyle !== 'solid';
    return this.add(
      style,
      'line',
      type,
      ruleColor,
      ROWS_LAYOUT.line | (dashed ? ROWS_LAYOUT.dashed : 0),
      () => {
        const v = this.values;
        for (let i = 0; i < 4; i++) v[i] = slot.color[i];
        this.widths(v, 4, slot.stroke.width, slot.stroke.lineStyle);
      },
    );
  }

  /**
   * The number of the style of a polygon: its fill, the color of its outline, the widths of its
   * outline (as a line's) and the color of a dashed outline
   */
  polygon(style: number, type: string, ruleColor: string | null): number {
    const known = this.known(style, 'polygon', type, ruleColor);
    if (known !== undefined) return known;
    const slot = this.slots.polygon(style, type, ruleColor);
    const layout =
      ROWS_LAYOUT.polygon |
      (slot.fillColor[3] > 0 ? ROWS_LAYOUT.fill : 0) |
      (slot.hasStroke ? ROWS_LAYOUT.stroke : 0) |
      (slot.hasStroke && slot.dashedStroke ? ROWS_LAYOUT.dashed : 0);
    return this.add(style, 'polygon', type, ruleColor, layout, () => {
      const v = this.values;
      for (let i = 0; i < 4; i++) {
        v[i] = slot.fillColor[i];
        v[4 + i] = slot.strokeColor[i];
        v[12 + i] = slot.dashedColor[i];
      }
      this.widths(v, 8, slot.strokeWidth, slot.dashedStroke ? slot.lineStyle : 'solid');
    });
  }

  /** Writes the widths of a line or an outline from `at` */
  private widths(
    v: Float32Array,
    at: number,
    width: number,
    lineStyle: 'solid' | 'dashed' | 'dotted',
  ): void {
    // The width that follows the zoom, and the one fixed on screen (the negative convention):
    // the row picks one by whether it has a created zoom
    v[at] = width * this.contentRatio;
    v[at + 1] = -width * this.screenRatio;
    v[at + 2] = width;
    v[at + 3] = ROWS_DASH[lineStyle];
  }

  private known(
    style: number,
    kind: ResolvedKind,
    type: string,
    ruleColor: string | null,
  ): number | undefined {
    const held = this.byStyle.get(style);
    if (!held || held.epoch !== this.rows.styleEpochOf(style)) return undefined;
    return held[kind].get(type, ruleColor);
  }

  private add(
    style: number,
    kind: ResolvedKind,
    type: string,
    ruleColor: string | null,
    layout: number,
    compute: () => void,
  ): number {
    this.values.fill(0);
    compute();
    const number = this.palette.add(this.values);
    const epoch = this.rows.styleEpochOf(style);
    let held = this.byStyle.get(style);
    if (!held || held.epoch !== epoch) {
      held = {
        epoch,
        point: new ByTypeAndColor(),
        marker: new ByTypeAndColor(),
        line: new ByTypeAndColor(),
        polygon: new ByTypeAndColor(),
      };
      this.byStyle.set(style, held);
    }
    held[kind].set(type, ruleColor, number);
    this.entries[number] = { style, epoch, kind, type, ruleColor, layout, compute };
    return number;
  }

  /** Forgets a number the palette took back (no row uses it any more) */
  private forget(number: number): void {
    const entry = this.entries[number];
    if (!entry) return;
    this.entries[number] = null;
    const held = this.byStyle.get(entry.style);
    if (held?.epoch !== entry.epoch) return;
    const { kind, type, ruleColor } = entry;
    if (held[kind].get(type, ruleColor) !== number) return;
    held[kind].delete(type, ruleColor);
    if (held.point.empty && held.marker.empty && held.line.empty && held.polygon.empty) {
      this.byStyle.delete(entry.style);
    }
  }
}

/**
 * What packing the rows of a layer needs
 *
 * @internal
 */
export interface RowsPackContext<G extends object = RowGroup> {
  readonly rows: RowsToDraw<G>;
  readonly slots: RowStyleSlots<G>;
  /** The styles of the layer as the values of a palette */
  readonly rowsStyles: RowsStyles<G>;
  /** The surface the rows are packed for (none on a flat map) */
  readonly surface?: RowsSurface | null;
  /**
   * Triangulates the fills (on the spot when omitted): a polygon whose triangles are not there yet
   * is packed with its outline only, and its chunk is built again when they are
   */
  readonly triangulator?: PolygonTriangulator;
}

/**
 * The surface the rows of a chunk are packed for: the terrain, or the globe
 *
 * @internal
 */
export interface RowsSurface {
  /** The terrain state of the instance (the elevations, the fills cut so far) */
  readonly terrain: TerrainContext;
  /**
   * The step the fills and the outlines are cut with: the step of the surface coarsened for the
   * chunk (`surfaceFillStep`), null when the surface cuts none
   */
  readonly fill: TessellationStep | null;
}

/**
 * The step the fills of a chunk are cut with: the step of the surface coarsened for the cells of
 * the fills of the chunk, as the polygons of a batch are coarsened together (so the fills next to
 * each other lie on one grid), the coarsening reported for the bias of the depth
 *
 * @param base The step of the surface (`getSurfaceTessellationStep` for the fills)
 * @param cells The cells of the fills of the chunk (`rowFillCells` of its rows)
 * @internal
 */
export function surfaceFillStep(
  terrain: TerrainContext,
  base: TessellationStep,
  cells: number,
): TessellationStep {
  const factor = batchTessellationFactor(cells);
  reportTerrainCoarsening(terrain, factor);
  if (factor <= 1) return base;
  if (base.tiling) return { ...base, coarsen: Math.min(factor, TERRAIN_MAX_TILED_COARSEN) };
  return { grid: base.grid * factor, maxPoints: base.maxPoints, region: base.region };
}

/**
 * Whether a row has a geometry of a type with fills, cut with the step of the surface
 *
 * @internal
 */
export function hasFillType<G extends object>(rows: RowsToDraw<G>, group: G, row: number): boolean {
  if (!rows.hasGeometry(group, row)) return false;
  const type = rows.typeOf(group, row);
  return type === 'Polygon' || type === 'MultiPolygon' || type === 'Circle';
}

/**
 * The cells of the step of the surface the fills of a row cover (the outer ring of each of its
 * polygons drawn), which the coarsening of its chunk is decided from
 *
 * @internal
 */
export function rowFillCells<G extends object>(
  group: G,
  row: number,
  context: Pick<RowsPackContext<G>, 'rows' | 'slots'>,
  base: TessellationStep,
): number {
  const { rows } = context;
  if (!hasFillType(rows, group, row)) return 0;
  const type = rows.typeOf(group, row);
  const slot = context.slots.polygon(
    rows.styleNumberOf(group, row),
    type,
    context.slots.ruleColorOf(group, row),
  );
  if (!slot.hasStroke && slot.fillColor[3] <= 0) return 0;
  let cells = 0;
  for (const polygon of rowPolygonsOf(rows, group, row, type)) {
    const outer = polygon[0];
    if (outer) cells += ringBoundingCells(outer, base.grid, base.region);
  }
  return cells;
}

/**
 * The fingerprint of what a row is cut with on a surface (0 for a row the surface does not cut):
 * for a polygon, the conditions that decide the cut of each of its polygons (`fillSignature`),
 * for a point, the elevations of its points
 *
 * @internal
 */
export function rowSurfaceKey<G extends object>(
  group: G,
  row: number,
  context: RowsPackContext<G>,
): number {
  const surface = context.surface;
  const { rows } = context;
  if (!surface || !rows.hasGeometry(group, row)) return 0;
  const type = rows.typeOf(group, row);
  if (type === 'Point' || type === 'MultiPoint') {
    const geometry = rowGeometryOf(rows, group, row);
    if (!geometry) return 0;
    const { reader, at } = geometry;
    const first = reader.vertexStart(at);
    const end = reader.depth === 0 ? first + 1 : reader.vertexStart(at + 1);
    const heights: number[] = [];
    for (let v = first; v < end; v++) {
      heights.push(
        Math.fround(
          anchorElevationMeters(
            surface.terrain,
            reader.coords[v * reader.stride],
            reader.coords[v * reader.stride + 1],
          ),
        ),
      );
    }
    return keyOfText(heights.join(','));
  }
  if (type !== 'Polygon' && type !== 'MultiPolygon' && type !== 'Circle') return 0;
  const step = surface.fill;
  if (!step) return 0;
  const signatures: string[] = [];
  for (const polygon of rowPolygonsOf(rows, group, row, type)) {
    signatures.push(fillSignature(step, buildEarcutInput(polygon).flatCoords));
  }
  return keyOfText(signatures.join('|'));
}

/** A number of a text (32 bits, never 0: 0 names no fingerprint) */
function keyOfText(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash === 0 ? 1 : hash;
}

/**
 * The geometry of a row as it is drawn (its reader and its row there, with the sketches applied
 * when `rows` is the reader of the rows as drawn), or undefined for a row without one: the one
 * place the drawing of the rows reads the shapes it draws
 *
 * @internal
 */
export function rowGeometryOf<G extends object>(
  rows: Pick<RowsToDraw<G>, 'geometryOf'>,
  group: G,
  row: number,
): DrawnGeometry | undefined {
  return rows.geometryOf(group, row);
}

/**
 * The zoom the width of the row of a line or an area is measured at: its created zoom, or that of
 * its layer (undefined when its width is fixed on screen; see `resolveCreatedZoom`)
 *
 * @internal
 */
export function rowCreatedZoom<G extends object>(
  rows: Pick<RowsToDraw<G>, 'attributeOf' | 'layerZoom'>,
  group: G,
  row: number,
): number | undefined {
  const value = rows.attributeOf(group, row, CREATED_ZOOM_KEY);
  return typeof value === 'number' ? value : rows.layerZoom;
}

/**
 * The radius of the row of a Circle as it is drawn, in meters (undefined for none)
 *
 * @internal
 */
export function rowRadius<G extends object>(
  rows: Pick<RowsToDraw<G>, 'numberOf'>,
  group: G,
  row: number,
): number | undefined {
  return rows.numberOf(group, row, RADIUS_KEY);
}

/** Whether a type of feature is drawn as a line */
function isLineType(type: string): boolean {
  return type === 'LineString' || type === 'Freehand' || type === 'MultiLineString';
}

/**
 * The polygons of a row as the features of the row are drawn: each polygon as its rings, the
 * Circle as the ring of its radius (none for a row that is not a polygon, or a Circle without a
 * radius)
 *
 * @internal
 */
export function rowPolygonsOf<G extends object>(
  rows: Pick<RowsToDraw<G>, 'geometryOf' | 'numberOf'>,
  group: G,
  row: number,
  type: string,
): Coordinate[][][] {
  const geometry = rowGeometryOf(rows, group, row);
  if (!geometry) return [];
  const { reader, at } = geometry;
  if (type === 'Circle' && reader.type === 'Point') {
    const radius = rowRadius(rows, group, row);
    if (!radius || radius <= 0) return [];
    const center = reader.position(reader.vertexStart(at));
    return [[generateCirclePolygon([center[0], center[1]], radius)]];
  }
  if (reader.type === 'Polygon') return [reader.coordinatesOf(at) as Coordinate[][]];
  if (reader.type === 'MultiPolygon') return reader.coordinatesOf(at) as Coordinate[][][];
  return [];
}

/**
 * The resolved style a row is packed with (-1 for a row packed without one: no geometry, a
 * polygon with neither a fill nor an outline, a point not instanced), as `collectRow` resolves
 * it: what tells whether a change of the style of a row only changes its style
 *
 * @internal
 */
export function resolveRowStyle<G extends object>(
  group: G,
  row: number,
  context: RowsPackContext<G>,
): number {
  const { rows } = context;
  if (!rows.hasGeometry(group, row)) return -1;
  const type = rows.typeOf(group, row);
  const style = rows.styleNumberOf(group, row);
  const ruleColor = context.slots.ruleColorOf(group, row);
  switch (type) {
    case 'LineString':
    case 'Freehand':
    case 'MultiLineString':
      return context.rowsStyles.line(style, type, ruleColor);
    case 'Polygon':
    case 'MultiPolygon':
    case 'Circle': {
      const slot = context.slots.polygon(style, type, ruleColor);
      if (!slot.hasStroke && slot.fillColor[3] <= 0) return -1;
      return context.rowsStyles.polygon(style, type, ruleColor);
    }
    case 'Point':
    case 'MultiPoint':
      return rows.pictureNumberOf(group, row) > 0
        ? context.rowsStyles.marker(style, type, ruleColor)
        : (context.rowsStyles.point(style, type, ruleColor) ?? -1);
    default:
      return -1;
  }
}

/**
 * Packs a row into a chunk drawn in one draw: its style, then its instances in the order they
 * are drawn, and its coordinates
 *
 * - a point: one instance per point, with the number of its picture (0 for none)
 * - a line: one instance per segment of each part, the parts in order; a dashed line carries the
 *   length of its part before each segment
 * - a polygon: for each polygon of the row in order, the triangles of its fill (when its fill is
 *   seen), then the edges of its rings, the outer ring first (when it has an outline; a dashed
 *   outline is drawn as lines, each ring from its first coordinate back to it); a Circle has its
 *   center packed first, as a coordinate whose number its style holds (`packCircleCenter`)
 *
 * @param i The row in the chunk (`row - draft.rowBase`)
 * @param origin The origin the coordinates are offsets from, each part on the turn that brings it
 *   nearest (`startPart`)
 * @internal
 */
export function collectRow<G extends object>(
  group: G,
  row: number,
  i: number,
  draft: RowsDraft,
  origin: readonly [number, number],
  context: RowsPackContext<G>,
): void {
  const { rows } = context;
  const styleAt = i * ROWS_ROW_STYLE_FLOATS;
  draft.rowStyles.fill(0, styleAt, styleAt + ROWS_ROW_STYLE_FLOATS);
  draft.setRowStyle(i, -1);
  if (context.surface) {
    draft.lines.surface = true;
    draft.keys[i] = rowSurfaceKey(group, row, context);
    draft.runKinds[i] = rows.hasGeometry(group, row)
      ? isLineType(rows.typeOf(group, row))
        ? 1
        : 2
      : 0;
  }
  if (rows.hasGeometry(group, row)) {
    const type = rows.typeOf(group, row);
    switch (type) {
      case 'Point':
      case 'MultiPoint':
        collectPointRow(group, row, type, styleAt, draft, origin, context);
        break;
      case 'LineString':
      case 'Freehand':
      case 'MultiLineString':
        collectLineRow(group, row, type, styleAt, draft, origin, context);
        break;
      case 'Polygon':
      case 'MultiPolygon':
      case 'Circle':
        collectPolygonRow(group, row, type, styleAt, draft, origin, context);
        break;
    }
  }
  draft.rowFirst[i + 1] = draft.instanceCount;
  draft.coordFirst[i + 1] = draft.coordCount;
}

function collectPointRow<G extends object>(
  group: G,
  row: number,
  type: string,
  styleAt: number,
  draft: RowsDraft,
  origin: readonly [number, number],
  context: RowsPackContext<G>,
): void {
  const geometry = rowGeometryOf(context.rows, group, row);
  if (!geometry || (geometry.reader.type !== 'Point' && geometry.reader.type !== 'MultiPoint')) {
    return;
  }
  const { reader, at } = geometry;
  const styleNumber = context.rows.styleNumberOf(group, row);
  const ruleColor = context.slots.ruleColorOf(group, row);
  const picture = context.rows.pictureNumberOf(group, row);
  const style =
    picture > 0
      ? context.rowsStyles.marker(styleNumber, type, ruleColor)
      : context.rowsStyles.point(styleNumber, type, ruleColor);
  // A shape that is not instanced is drawn at once; it is not packed
  if (style === null) return;
  writeRowStyle(draft, styleAt, style, undefined);
  if (picture > 0) {
    draft.picture(picture, context.slots.point(styleNumber, type, ruleColor).packed[8] as number);
  }
  const coords = reader.coords;
  const stride = reader.stride;
  const first = reader.vertexStart(at);
  const end = reader.depth === 0 ? first + 1 : reader.vertexStart(at + 1);
  const terrain = context.surface?.terrain;
  for (let v = first; v < end; v++) {
    const x = coords[v * stride];
    const y = coords[v * stride + 1];
    const from = startPart(draft, [x, y, x, y], origin);
    const index = draft.coord(x - from[0], y - from[1], v - first);
    // On the surface, the elevation of the ground the hit testing projects the point with
    const elevation = terrain ? anchorElevationMeters(terrain, x, y) : 0;
    draft.instance(ROWS_KIND.point, row, index, -1, -1, -1, elevation, picture);
  }
}

function collectLineRow<G extends object>(
  group: G,
  row: number,
  type: string,
  styleAt: number,
  draft: RowsDraft,
  origin: readonly [number, number],
  context: RowsPackContext<G>,
): void {
  const geometry = rowGeometryOf(context.rows, group, row);
  if (!geometry) return;
  const { reader, at } = geometry;
  const o = reader.offsets;
  // The parts of two coordinates or more, as runs of the coordinates of the column
  const parts: number[] = [];
  if (reader.type === 'LineString') {
    if (o[0][at + 1] - o[0][at] >= 2) parts.push(o[0][at], o[0][at + 1]);
  } else if (reader.type === 'MultiLineString') {
    for (let p = o[0][at]; p < o[0][at + 1]; p++) {
      if (o[1][p + 1] - o[1][p] >= 2) parts.push(o[1][p], o[1][p + 1]);
    }
  }
  if (parts.length === 0) return;
  const rowFirst = reader.vertexStart(at);
  const styleNumber = context.rows.styleNumberOf(group, row);
  const ruleColor = context.slots.ruleColorOf(group, row);
  const style = context.rowsStyles.line(styleNumber, type, ruleColor);
  writeRowStyle(draft, styleAt, style, rowCreatedZoom(context.rows, group, row));
  if ((context.rowsStyles.layoutOf(style) & ROWS_LAYOUT.dashed) !== 0) draft.dashed = true;
  const stroke = context.slots.line(styleNumber, type, ruleColor).stroke;
  const dashed = stroke.lineStyle !== 'solid';
  const coords = reader.coords;
  const stride = reader.stride;
  // On the surface, the longest segment of the line, in meters and on the Mercator plane: each
  // segment of it is drawn in the stations a batch of this line alone is drawn in
  let rowMeters = 0;
  let rowMercator = 0;
  if (context.surface) {
    for (let k = 0; k < parts.length; k += 2) {
      for (let v = parts[k]; v < parts[k + 1] - 1; v++) {
        const a = v * stride;
        const b = a + stride;
        const meters = segmentMetersXY(coords[a], coords[a + 1], coords[b], coords[b + 1]);
        if (meters > rowMeters) rowMeters = meters;
        const mercator =
          screenPixelDistanceXY(coords[a], coords[a + 1], coords[b], coords[b + 1], 0) /
          WORLD_TILE_SIZE;
        if (mercator > rowMercator) rowMercator = mercator;
      }
    }
    draft.segment(rowMeters, rowMercator);
    const i = styleAt / ROWS_ROW_STYLE_FLOATS;
    draft.runMeters[i] = rowMeters;
    draft.runMercator[i] = rowMercator;
  }
  for (let k = 0; k < parts.length; k += 2) {
    const start = parts[k];
    const end = parts[k + 1];
    const single = reader.type === 'LineString';
    const box = single
      ? rowPartBox(context.rows, group, row, reader, start, end)
      : coordsBox(reader, start, end);
    const from = startPart(draft, box, origin);
    const base = draft.coordCount;
    for (let v = start; v < end; v++) {
      draft.coord(coords[v * stride] - from[0], coords[v * stride + 1] - from[1], v - rowFirst);
    }
    const n = end - start;
    // The length of the part before each segment, as the dashes measure it (zoom 0)
    let before = 0;
    for (let s = 0; s < n - 1; s++) {
      draft.instance(
        ROWS_KIND.segment,
        row,
        s > 0 ? base + s - 1 : -1,
        base + s,
        base + s + 1,
        s + 2 < n ? base + s + 2 : -1,
        dashed ? before : 0,
        context.surface ? rowMeters : 0,
        context.surface ? rowMercator : 1,
      );
      if (dashed) {
        const a = (start + s) * stride;
        const b = (start + s + 1) * stride;
        before += dashSegmentLength(coords[a], coords[a + 1], coords[b], coords[b + 1]);
      }
    }
    const zoom = rowCreatedZoom(context.rows, group, row);
    if (dashed) noteDashedRow(draft.lines, before, stroke.width, zoom, stroke.lineStyle);
  }
}

function collectPolygonRow<G extends object>(
  group: G,
  row: number,
  type: string,
  styleAt: number,
  draft: RowsDraft,
  origin: readonly [number, number],
  context: RowsPackContext<G>,
): void {
  const styleNumber = context.rows.styleNumberOf(group, row);
  const ruleColor = context.slots.ruleColorOf(group, row);
  const slot = context.slots.polygon(styleNumber, type, ruleColor);
  if (!slot.hasStroke && slot.fillColor[3] <= 0) return;
  const polygons = rowPolygonsOf(context.rows, group, row, type);
  if (polygons.length === 0) return;
  const style = context.rowsStyles.polygon(styleNumber, type, ruleColor);
  writeRowStyle(draft, styleAt, style, rowCreatedZoom(context.rows, group, row));
  // A Circle is one part, its center (packed before its ring) included
  const circle = type === 'Circle';
  let from = origin;
  if (circle) {
    from = startPart(draft, ringBox(polygons[0]?.[0] ?? []), origin);
    packCircleCenter(context.rows, group, row, draft, styleAt, from);
  }
  if ((context.rowsStyles.layoutOf(style) & ROWS_LAYOUT.dashed) !== 0) draft.dashed = true;
  const solidOutline = slot.hasStroke && !slot.dashedStroke;
  const dashedOutline = slot.hasStroke && slot.dashedStroke;
  const surface = context.surface;
  const step = surface?.fill ?? null;
  const { triangulator } = context;
  const id = step || triangulator ? context.rows.featureIdOf(group, row) : undefined;
  let source = 0;
  let partIndex = -1;
  for (const polygon of polygons) {
    partIndex++;
    const outer = polygon[0];
    const count = polygon.reduce((sum, ring) => sum + ring.length, 0);
    const { flatCoords, holeIndices, rings } = buildEarcutInput(polygon);
    if (!outer || outer.length < 3 || rings.length === 0) {
      source += count;
      continue;
    }
    if (!circle) {
      const part = { coords: flatCoords, stride: 2 };
      const end = flatCoords.length / 2;
      const single = polygons.length === 1 && type === 'Polygon';
      const box = single
        ? rowPartBox(context.rows, group, row, part, 0, end)
        : coordsBox(part, 0, end);
      from = startPart(draft, box, origin);
    }
    // The coordinates of the rings kept, read by the fill and the outline alike
    const base = draft.coordCount;
    for (let c = 0; c < flatCoords.length; c += 2) {
      draft.coord(flatCoords[c] - from[0], flatCoords[c + 1] - from[1], source + c / 2);
    }
    source += count;
    // The step the fill was cut with, which the outline is cut with too (on one grid)
    let polygonStep: TessellationStep | null = null;
    // 1. The fill, a triangle per instance
    if (slot.fillColor[3] > 0) {
      let triangles: number[] = triangulator
        ? (triangulator.triangulate({ featureId: id, partIndex, flatCoords, holeIndices }) ?? [])
        : earcut(flatCoords, holeIndices);
      let fillBase = base;
      if (step && surface && triangles.length > 0) {
        const cut = tessellateSurfaceFill(
          surface.terrain,
          id,
          partIndex,
          flatCoords,
          triangles,
          step,
        );
        polygonStep = cut.step;
        if (cut.flatCoords !== flatCoords) {
          fillBase = draft.coordCount;
          const cutCoords = cut.flatCoords;
          for (let c = 0; c < cutCoords.length; c += 2) {
            draft.coord(cutCoords[c] - from[0], cutCoords[c + 1] - from[1]);
          }
        }
        triangles = cut.indices;
      }
      for (let t = 0; t < triangles.length; t += 3) {
        const c = fillBase + triangles[t + 2];
        draft.instance(
          ROWS_KIND.fill,
          row,
          fillBase + triangles[t],
          fillBase + triangles[t + 1],
          c,
          c,
        );
      }
    }
    // 2. The outline: the edges of every ring
    if (!solidOutline && !dashedOutline) continue;
    let ringBase = base;
    let drawnRings = rings;
    if (step) {
      // A polygon without a fill takes the step from its size
      const ringStep = polygonStep ?? polygonTessellationStep(step, flatCoords);
      const cut = tessellateRings(rings, ringStep);
      if (cut !== rings) {
        drawnRings = cut.filter((ring) => ring.length >= 3);
        ringBase = draft.coordCount;
        for (const ring of drawnRings) {
          for (const coordinate of ring) {
            draft.coord(coordinate[0] - from[0], coordinate[1] - from[1]);
          }
        }
      }
    }
    for (const ring of drawnRings) {
      const n = ring.length;
      const at = (j: number) => ringBase + (((j % n) + n) % n);
      let before = 0;
      for (let j = 0; j < n; j++) {
        if (solidOutline) {
          draft.instance(ROWS_KIND.outline, row, at(j - 1), at(j), at(j + 1), at(j + 2));
          continue;
        }
        // A dashed ring is a line from its first coordinate around back to it, with a round end
        // at both ends of it, as the dashes of a ring are cut
        draft.instance(
          ROWS_KIND.dashedOutline,
          row,
          j > 0 ? at(j - 1) : -1,
          at(j),
          at(j + 1),
          j + 1 < n ? at(j + 2) : -1,
          before,
        );
        const a = ring[j];
        const b = ring[(j + 1) % n];
        before += dashSegmentLength(a[0], a[1], b[0], b[1]);
      }
      // The pattern of the outline of a Circle does not slide (`row-motion-dash.ts`)
      const pattern = circle || !dashedOutline ? 'solid' : slot.lineStyle;
      noteDashedRow(
        draft.lines,
        before,
        slot.strokeWidth,
        rowCreatedZoom(context.rows, group, row),
        pattern,
      );
      ringBase += n;
    }
  }
}
