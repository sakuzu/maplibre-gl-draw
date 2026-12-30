// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The arrays of a chunk of rows drawn in one draw while it is packed (`table-collect.ts` packs the
 * rows into them): the instances, the coordinates, the style of each row, and where each row
 * starts in them
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import {
  ROWS_INSTANCE_FLOATS,
  ROWS_KIND,
  ROWS_ROW_STYLE_FLOATS,
  ROWS_TURNS_MIXED,
  type RowsChunkData,
  type RowsKind,
  type RowsLineMetrics,
  type RowsPalette,
  widenPacked,
  writeRowsInstance,
} from '../renderers/rows/rows-format.js';

/**
 * The arrays of a chunk of rows being packed: the instances, the coordinates, the style of each
 * row, and where each row starts in them
 *
 * @internal
 */
export class RowsDraft {
  instances: Float32Array;
  instanceCount = 0;
  coords: Float32Array;
  coordCount = 0;
  readonly rowStyles: Float32Array;
  /** The resolved style of each row (-1 for none), counted in the palette while it is held */
  readonly rowStyle: Int32Array;
  readonly rowFirst: Int32Array;
  readonly coordFirst: Int32Array;
  /** The fingerprint of what each row is cut with on the surface (`rowSurfaceKey`; 0: none) */
  readonly keys: Int32Array;
  /**
   * On the surface, what each row is in the runs of the lines a batch of lines is drawn from: 0 a
   * row without a geometry (it joins the run it is in), 1 a line, 2 a row of another kind (it ends
   * the run)
   */
  readonly runKinds: Uint8Array;
  /** On the surface, the longest segment of each line, then of its run, in meters */
  readonly runMeters: Float32Array;
  /** On the surface, the longest segment of each line, then of its run, on the Mercator plane */
  readonly runMercator: Float32Array;
  /**
   * The turn the parts of each row are packed on (0 for a row without instances, or
   * `ROWS_TURNS_MIXED`)
   */
  readonly turns: Int8Array;
  /** The box of the parts on the turns they are packed on (west, south, east, north) */
  readonly packedBounds = new Float64Array([Infinity, Infinity, -Infinity, -Infinity]);
  /** Half of the width of the widest part, in degrees of longitude */
  partHalfWidth = 0;
  /** The turn of the part packed now (`part`), which its instances carry */
  private turn = 0;
  /** What the stations of the segments are decided from */
  readonly lines: RowsLineMetrics = { surface: false, maxSegmentMeters: 0, maxSegmentMercator: 0 };
  /** Whether a row packed is dashed or dotted (by the layout of its resolved style) */
  dashed = false;
  /**
   * Whether a row packed has instances of a fill and none of an outline: the edge pass of the
   * extents takes the positions of the fills of the chunk then (`motion-extents/extent-pass.ts`)
   */
  fillsWithoutOutline = false;
  /** The pictures of the points packed, and the radius (CSS px) of the largest point of each */
  private readonly pictures = new Map<number, number>();
  /** The row whose instances are added now, and whether it has a fill and an outline so far */
  private readonly marking = { row: -1, fill: false, outline: false };

  /**
   * @param rows The rows of the chunk
   * @param rowBase The first row of the chunk in its group
   * @param coords The coordinates expected (the arrays grow past it)
   * @param palette The palette the resolved styles of the rows are counted in (none when null)
   */
  constructor(
    readonly rows: number,
    readonly rowBase: number,
    coords = 64,
    readonly palette: RowsPalette | null = null,
  ) {
    this.coords = new Float32Array(Math.max(coords, 4) * 2);
    this.instances = new Float32Array(Math.max(coords, 4) * 2 * ROWS_INSTANCE_FLOATS);
    this.rowStyles = new Float32Array(Math.max(rows, 1) * ROWS_ROW_STYLE_FLOATS);
    this.rowStyle = new Int32Array(rows).fill(-1);
    this.rowFirst = new Int32Array(rows + 1);
    this.coordFirst = new Int32Array(rows + 1);
    this.turns = new Int8Array(rows);
    this.keys = new Int32Array(rows);
    this.runKinds = new Uint8Array(rows);
    this.runMeters = new Float32Array(rows);
    this.runMercator = new Float32Array(rows);
  }

  /** Sets the resolved style of a row, counted in the palette (the one it had is not counted) */
  setRowStyle(i: number, style: number): void {
    const old = this.rowStyle[i];
    if (old === style) return;
    if (style >= 0) this.palette?.retain(style);
    if (old >= 0) this.palette?.release(old);
    this.rowStyle[i] = style;
  }

  /** Stops counting the resolved styles of the rows (a draft dropped without its chunk) */
  releaseStyles(): void {
    if (this.palette) this.palette.releaseAll(this.rowStyle);
    this.rowStyle.fill(-1);
  }

  /**
   * Starts a part of a row (a point, a line, a polygon), before its coordinates and its instances:
   * the instances added from here to the next part carry its turn
   *
   * @param k The number of turns of 360 degrees the part is packed on (-4 to 3)
   * @param box The box of the part on that turn, which widens the box of the parts (null: it is
   *   not widened)
   */
  part(k: number, box: BBox | null): void {
    this.turn = k;
    if (box) widenPacked(this, box, (box[2] - box[0]) / 2);
  }

  /** Notes the picture a point packed is drawn with, and the radius of the point (CSS px) */
  picture(number: number, radius: number): void {
    this.pictures.set(number, Math.max(this.pictures.get(number) ?? 0, radius));
  }

  /**
   * Adds a coordinate (an offset from the origin) and returns its number
   *
   * @param _source The place of the coordinate among the coordinates of its row (-1 for none)
   */
  coord(x: number, y: number, _source = -1): number {
    const at = this.coordCount * 2;
    if (at + 2 > this.coords.length) this.coords = grown(this.coords, at + 2);
    this.coords[at] = x;
    this.coords[at + 1] = y;
    return this.coordCount++;
  }

  /** Adds an instance, on the turn of the part packed now */
  instance(
    kind: RowsKind,
    row: number,
    i0: number,
    i1: number,
    i2: number,
    i3: number,
    extra = 0,
    t0 = 0,
    t1 = 1,
  ) {
    this.mark(kind, row);
    if ((this.instanceCount + 1) * ROWS_INSTANCE_FLOATS > this.instances.length) {
      this.instances = grown(this.instances, (this.instanceCount + 1) * ROWS_INSTANCE_FLOATS);
    }
    writeRowsInstance(
      this.instances,
      this.instanceCount++,
      kind,
      row,
      this.turn,
      i0,
      i1,
      i2,
      i3,
      extra,
      t0,
      t1,
    );
  }

  /**
   * Follows the turns, the fills and the outlines of the row an instance is added to (the instances
   * of a row are added one after the other), and marks the draft when a row before it had fills only
   */
  private mark(kind: RowsKind, row: number): void {
    const marking = this.marking;
    const at = row - this.rowBase;
    if (row !== marking.row) {
      this.settleMark();
      marking.row = row;
      this.turns[at] = this.turn;
    } else if (this.turns[at] !== this.turn) {
      this.turns[at] = ROWS_TURNS_MIXED;
    }
    if (kind === ROWS_KIND.fill) marking.fill = true;
    else if (kind === ROWS_KIND.outline || kind === ROWS_KIND.dashedOutline) marking.outline = true;
  }

  /** Marks the draft when the row whose instances were added last had fills only */
  private settleMark(): void {
    const marking = this.marking;
    if (marking.fill && !marking.outline) this.fillsWithoutOutline = true;
    marking.fill = false;
    marking.outline = false;
  }

  /** The packed arrays of the chunk */
  finish(origin: [number, number], palette: RowsPalette): RowsChunkData {
    this.settleMark();
    const { pictures } = this;
    return {
      origin,
      rowBase: this.rowBase,
      rows: this.rows,
      instances: this.instances,
      instanceCount: this.instanceCount,
      coords: this.coords,
      coordCount: this.coordCount,
      rowStyles: this.rowStyles,
      rowStyle: this.rowStyle,
      rowFirst: this.rowFirst,
      coordFirst: this.coordFirst,
      turns: this.turns,
      packedBounds: this.packedBounds,
      partHalfWidth: this.partHalfWidth,
      palette,
      lines: this.lines,
      dashed: this.dashed,
      fillsWithoutOutline: this.fillsWithoutOutline,
      pictures:
        pictures.size > 0
          ? {
              numbers: Int32Array.from(pictures.keys()),
              radii: Float32Array.from(pictures.values()),
            }
          : null,
    };
  }

  /**
   * Gives every segment of a run of lines the longest segment of the run: the lines that follow
   * each other with no row of another kind between them are the lines a batch of lines is drawn
   * from, and its segments are drawn in the stations of the longest segment of the batch
   * (`resolveLineStations`)
   */
  spreadRuns(): void {
    const kinds = this.runKinds;
    let from = 0;
    while (from < this.rows) {
      if (kinds[from] !== 1) {
        from++;
        continue;
      }
      let to = from;
      let meters = 0;
      let mercator = 0;
      while (to < this.rows && kinds[to] !== 2) {
        if (kinds[to] === 1) {
          meters = Math.max(meters, this.runMeters[to]);
          mercator = Math.max(mercator, this.runMercator[to]);
        }
        to++;
      }
      for (let i = from; i < to; i++) {
        if (kinds[i] !== 1) continue;
        this.runMeters[i] = meters;
        this.runMercator[i] = mercator;
        this.writeRun(i, meters, mercator);
      }
      from = to;
    }
  }

  /** Writes the longest segment of its run into the segments of a line */
  writeRun(i: number, meters: number, mercator: number): void {
    for (let k = this.rowFirst[i]; k < this.rowFirst[i + 1]; k++) {
      this.instances[k * ROWS_INSTANCE_FLOATS + 5] = meters;
      this.instances[k * ROWS_INSTANCE_FLOATS + 6] = mercator;
    }
  }

  /** Widens the longest segment of the lines by the longest segment of a line */
  segment(meters: number, mercator: number): void {
    const lines = this.lines;
    if (meters > lines.maxSegmentMeters) lines.maxSegmentMeters = meters;
    if (mercator > lines.maxSegmentMercator) lines.maxSegmentMercator = mercator;
  }
}

/**
 * Packs the coordinates of one row and hands on the ones of a range of its coordinates: what a
 * write of the positions of a row that keeps its shape writes (the coordinates are numbered as
 * the packing of the row numbers them, from its first)
 *
 * The instances of the row stay as they are, and carry the turns its parts were packed on. A part
 * on another turn is therefore refused: no coordinate is handed on from there, and the whole row is
 * to be written. The coordinates handed on before lie as the instances take them
 *
 * @internal
 */
export class RowCoordsDraft extends RowsDraft {
  /** Whether a part was refused */
  refused = false;

  /**
   * @param from The first coordinate of the row handed on (counted as `coord` counts it)
   * @param to The end of the coordinates handed on
   * @param emit Receives the number of each coordinate in the packing of the row and its values
   * @param turnHeld The turn the row is packed on now (`RowsChunkLayout.turns`): a part on another
   *   one, and every part of a row on more than one, is refused
   */
  constructor(
    private readonly from: number,
    private readonly to: number,
    private readonly emit: (coord: number, x: number, y: number) => void,
    private readonly turnHeld: number,
  ) {
    super(1, 0, 4, null);
  }

  override part(k: number, box: BBox | null): void {
    super.part(k, box);
    // (a row on more than one turn holds ROWS_TURNS_MIXED, which no part is on)
    if (k !== this.turnHeld) this.refused = true;
  }

  override coord(x: number, y: number, source = -1): number {
    const number = this.coordCount++;
    if (!this.refused && source >= this.from && source < this.to) this.emit(number, x, y);
    return number;
  }

  override instance(): void {}

  override setRowStyle(): void {}
}

/** A Float32Array of at least `length` floats with the values of `array` */
function grown(array: Float32Array, length: number): Float32Array {
  let size = Math.max(array.length * 2, 16);
  while (size < length) size *= 2;
  const out = new Float32Array(size);
  out.set(array);
  return out;
}
