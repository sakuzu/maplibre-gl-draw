// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The arrays of a chunk of rows drawn in one draw while it is packed (`table-collect.ts` packs the
 * rows into them): the instances, the coordinates, the style of each row, and where each row
 * starts in them
 */

import {
  ROWS_INSTANCE_FLOATS,
  ROWS_KIND,
  ROWS_ROW_STYLE_FLOATS,
  type RowsChunkData,
  type RowsKind,
  type RowsLineMetrics,
  type RowsPalette,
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
  /** What the stations of the segments are decided from */
  readonly lines: RowsLineMetrics = { surface: false, maxSegmentMeters: 0, maxSegmentMercator: 0 };
  /** Whether a row packed is dashed or dotted (by the layout of its resolved style) */
  dashed = false;
  /**
   * Whether a row packed has instances of a fill and none of an outline: the edge pass of the
   * extents takes the positions of the fills of the chunk then (`motion-extents/extent-pass.ts`)
   */
  fillsWithoutOutline = false;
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

  /** Adds an instance */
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
   * Follows the fills and the outlines of the row an instance is added to (the instances of a row
   * are added one after the other), and marks the draft when a row before it had fills only
   */
  private mark(kind: RowsKind, row: number): void {
    const marking = this.marking;
    if (row !== marking.row) {
      this.settleMark();
      marking.row = row;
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
      palette,
      lines: this.lines,
      dashed: this.dashed,
      fillsWithoutOutline: this.fillsWithoutOutline,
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
 * @internal
 */
export class RowCoordsDraft extends RowsDraft {
  /**
   * @param from The first coordinate of the row handed on (counted as `coord` counts it)
   * @param to The end of the coordinates handed on
   * @param emit Receives the number of each coordinate in the packing of the row and its values
   */
  constructor(
    private readonly from: number,
    private readonly to: number,
    private readonly emit: (coord: number, x: number, y: number) => void,
  ) {
    super(1, 0, 4, null);
  }

  override coord(x: number, y: number, source = -1): number {
    const number = this.coordCount++;
    if (source >= this.from && source < this.to) this.emit(number, x, y);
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
