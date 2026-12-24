// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The rows of a dataset as the drawing of the rows packs and classifies them (`DatasetRows`)
 *
 * The rows are numbered in segments of `DATASET_SEGMENT_ROWS` rows, in their order. A table is read
 * from its arrays as they are. A feature of an array has its coordinates laid out in one work array
 * when they are asked for, those of the last row asked only.
 *
 * A row left out (one that is not visible, or a point an external renderer draws) reads as a row
 * without a geometry. That is decided once for a row, when it is first read; so is the picture a
 * point is drawn with.
 */

import type { Coordinate, Feature, FeatureStyle } from '../shared/types/model.js';
import { coordinatesOf } from '../shared/utils/coordinates.js';
import { DATASET_SEGMENT_ROWS } from '../table/partition.js';
import { OFFSET_LEVELS, type TableReader } from '../table/table.js';
import type { GeometryType } from '../table/types.js';
import type { DrawnGeometry, DrawnGeometryReader, RowsToDraw } from '../view/layer/rows-to-draw.js';
import type { DisplaySource } from './source.js';
import { TableSource } from './table-source.js';

/**
 * A run of rows of a dataset: a row of it is numbered from `from`
 *
 * @internal
 */
export interface DatasetSegment {
  readonly from: number;
  readonly length: number;
}

/** What is read of a row besides its box, by its number in the dataset */
interface RowReader {
  typeOf(row: number): string;
  /** Whether the row is visible */
  visible(row: number): boolean;
  /** The geometry of a row that has one, read before the next is asked */
  geometryOf(row: number): DrawnGeometry;
  attributeOf(row: number, key: string): unknown;
  styleNumberOf(row: number): number;
  styleOf(number: number): Readonly<FeatureStyle> | undefined;
}

/** Whether a row is drawn: not decided yet, drawn, or left out */
const UNDECIDED = 0;
const DRAWN = 1;
const LEFT_OUT = 2;

/** What is kept of a row asked for its picture that has none (0: not asked yet) */
const NO_PICTURE = -1;

/**
 * The rows of a dataset as they are packed and classified
 *
 * @internal
 */
export class DatasetRows implements RowsToDraw<DatasetSegment> {
  /** The segments of the rows, in order */
  readonly segments: readonly DatasetSegment[];
  private readonly reader: RowReader;
  private readonly decided: Uint8Array;
  /** Asks for the name of the picture of a point (null while the points have none) */
  private pictureOf: ((row: number) => string | null) | null = null;
  /** The number of the picture of each row asked (null until the first is) */
  private pictures: Int32Array | null = null;
  /**
   * The names of the pictures, in the order of their numbers. A number keeps its name as long as
   * the contents are the same: chunks packed before are drawn with those packed after
   */
  private readonly pictureNames: string[] = [];
  private readonly pictureNumbers = new Map<string, number>();

  /**
   * @param source The contents of the dataset
   * @param datasetId Put before the ids of the rows, so that what is kept by the id of a feature is
   *   not taken for that of another dataset
   * @param drawnElsewhere Whether a row that is a Point is drawn by an external renderer
   */
  constructor(
    readonly source: DisplaySource,
    private readonly datasetId: string,
    private readonly drawnElsewhere: (row: number) => boolean,
  ) {
    const segments: DatasetSegment[] = [];
    for (let from = 0; from < source.length; from += DATASET_SEGMENT_ROWS) {
      segments.push({ from, length: Math.min(DATASET_SEGMENT_ROWS, source.length - from) });
    }
    this.segments = segments;
    this.reader = source instanceof TableSource ? new TableRows(source.table) : featureRows(source);
    this.decided = new Uint8Array(source.length);
  }

  /**
   * Decides again which rows are left out (what the external renderer draws may have changed), and
   * asks again for the pictures
   */
  decideAgain(): void {
    this.decided.fill(UNDECIDED);
    this.pictures?.fill(0);
  }

  /** Takes what gives the name of the picture of a point (null for points without pictures) */
  askPictures(pictureOf: ((row: number) => string | null) | null): void {
    this.pictureOf = pictureOf;
    this.pictures = null;
  }

  /** The name of a picture by its number */
  pictureNameOf(number: number): string {
    return this.pictureNames[number - 1];
  }

  lengthOf(segment: DatasetSegment): number {
    return segment.length;
  }

  typeOf(segment: DatasetSegment, row: number): string {
    return this.reader.typeOf(segment.from + row);
  }

  hasGeometry(segment: DatasetSegment, row: number): boolean {
    const at = segment.from + row;
    if (this.decided[at] === UNDECIDED) this.decided[at] = this.isDrawn(at) ? DRAWN : LEFT_OUT;
    return this.decided[at] === DRAWN;
  }

  geometryOf(segment: DatasetSegment, row: number): DrawnGeometry | undefined {
    return this.hasGeometry(segment, row) ? this.reader.geometryOf(segment.from + row) : undefined;
  }

  boxOf(segment: DatasetSegment, row: number, out: Float64Array): boolean {
    if (!this.hasGeometry(segment, row)) return false;
    const { bounds } = this.source;
    const at = (segment.from + row) * 4;
    for (let i = 0; i < 4; i++) out[i] = bounds[at + i];
    return true;
  }

  numberOf(segment: DatasetSegment, row: number, key: string): number | undefined {
    const value = this.attributeOf(segment, row, key);
    return typeof value === 'number' ? value : undefined;
  }

  attributeOf(segment: DatasetSegment, row: number, key: string): unknown {
    return this.reader.attributeOf(segment.from + row, key);
  }

  styleNumberOf(segment: DatasetSegment, row: number): number {
    return this.reader.styleNumberOf(segment.from + row);
  }

  styleOf(number: number): Readonly<FeatureStyle> | undefined {
    return this.reader.styleOf(number);
  }

  /** A number keeps its style as long as the contents are the same */
  styleEpochOf(): number {
    return 0;
  }

  pictureNumberOf(segment: DatasetSegment, row: number): number {
    if (!this.pictureOf) return 0;
    this.pictures ??= new Int32Array(this.source.length);
    const at = segment.from + row;
    if (this.pictures[at] === 0) {
      const name = this.reader.typeOf(at) === 'Point' ? this.pictureOf(at) : null;
      this.pictures[at] = name === null ? NO_PICTURE : this.numberOfPicture(name);
    }
    return Math.max(this.pictures[at], 0);
  }

  featureIdOf(segment: DatasetSegment, row: number): string {
    return `${this.datasetId}/${this.source.idOf(segment.from + row)}`;
  }

  private numberOfPicture(name: string): number {
    let number = this.pictureNumbers.get(name);
    if (number === undefined) {
      number = this.pictureNames.push(name);
      this.pictureNumbers.set(name, number);
    }
    return number;
  }

  private isDrawn(row: number): boolean {
    if (!this.source.hasGeometry(row) || !this.reader.visible(row)) return false;
    return this.reader.typeOf(row) !== 'Point' || !this.drawnElsewhere(row);
  }
}

/** The rows of a table, read from its arrays (a row of a table has no style of its own) */
class TableRows implements RowReader {
  private readonly held: { reader: DrawnGeometryReader; at: number };

  constructor(private readonly table: TableReader) {
    this.held = { reader: table.children[0], at: 0 };
  }

  typeOf(row: number): string {
    return this.table.columnOf(row)?.type ?? 'Point';
  }

  visible(): boolean {
    return true;
  }

  geometryOf(row: number): DrawnGeometry {
    this.held.reader = this.table.children[this.table.childOf(row)];
    this.held.at = this.table.childRowOf(row);
    return this.held;
  }

  attributeOf(row: number, key: string): unknown {
    return this.table.value(key, row);
  }

  styleNumberOf(): number {
    return -1;
  }

  styleOf(): undefined {
    return undefined;
  }
}

/** The rows of an array of features */
function featureRows(source: DisplaySource): RowReader {
  const geometry = new FeatureGeometry();
  const held: DrawnGeometry = { reader: geometry, at: 0 };
  let laidOut = -1;
  const styles = new StyleNumbers();
  return {
    typeOf: (row) => source.featureAt(row).type,
    visible: (row) => source.featureAt(row).visible,
    geometryOf: (row) => {
      if (row !== laidOut) geometry.layOut(source.featureAt(row));
      laidOut = row;
      return held;
    },
    attributeOf: (row, key) => source.featureAt(row).properties?.[key],
    styleNumberOf: (row) => styles.numberOf(source.featureAt(row).style),
    styleOf: (number) => styles.byNumber[number],
  };
}

/** The numbers of the styles of the features: one for the styles of the same contents */
class StyleNumbers {
  readonly byNumber: Readonly<FeatureStyle>[] = [];
  private readonly byStyle = new WeakMap<object, number>();
  private readonly byContents = new Map<string, number>();

  /** The number of a style (-1 for a feature of no style) */
  numberOf(style: Readonly<FeatureStyle> | undefined): number {
    if (!style) return -1;
    let number = this.byStyle.get(style);
    if (number === undefined) {
      number = this.numberOfContents(style);
      this.byStyle.set(style, number);
    }
    return number;
  }

  private numberOfContents(style: Readonly<FeatureStyle>): number {
    const entries = Object.entries(style);
    if (entries.length === 0) return -1;
    // A value JSON has no word for (undefined hides the one of the base style) is told apart
    const key = JSON.stringify(entries, (_key, value) =>
      value === undefined || (typeof value === 'number' && !Number.isFinite(value))
        ? { not: String(value) }
        : value,
    );
    let number = this.byContents.get(key);
    if (number === undefined) {
      number = this.byNumber.push(style) - 1;
      this.byContents.set(key, number);
    }
    return number;
  }
}

/**
 * The geometry of one feature at a time, laid out in arrays used again: its coordinates, and the
 * offsets of its parts at each level
 */
class FeatureGeometry implements DrawnGeometryReader {
  type = 'Point';
  depth = 0;
  coords = new Float64Array(64);
  readonly stride = 2;
  readonly offsets: Int32Array[] = [];
  /** The entries written of the offsets of each level */
  private readonly filled = [0, 0, 0];
  private vertices = 0;
  private nested: unknown;

  /** Lays out the geometry of a feature, in the place of the one before */
  layOut(feature: Feature): void {
    this.type = feature.geometry.type;
    this.nested = coordinatesOf(feature);
    this.depth = OFFSET_LEVELS[this.type as GeometryType];
    this.vertices = 0;
    this.offsets.length = Math.min(this.offsets.length, this.depth);
    while (this.offsets.length < this.depth) this.offsets.push(new Int32Array(16));
    this.filled.fill(0);
    for (let level = 0; level < this.depth; level++) this.offset(level, 0);
    this.walk(this.nested as readonly unknown[], 0);
  }

  vertexStart(at: number): number {
    let start = at;
    for (const offsets of this.offsets) start = offsets[start];
    return start;
  }

  position(v: number): Coordinate {
    return [this.coords[v * 2], this.coords[v * 2 + 1]];
  }

  coordinatesOf(): unknown {
    return this.nested;
  }

  /** Lays out an element of a level (the coordinates of a vertex below the last one) */
  private walk(element: readonly unknown[], level: number): void {
    if (level === this.depth) {
      const at = this.vertices++ * 2;
      if (at + 2 > this.coords.length) {
        const grown = new Float64Array(this.coords.length * 2);
        grown.set(this.coords);
        this.coords = grown;
      }
      this.coords[at] = element[0] as number;
      this.coords[at + 1] = element[1] as number;
      return;
    }
    for (const part of element) this.walk(part as readonly unknown[], level + 1);
    this.offset(level, level + 1 < this.depth ? this.filled[level + 1] - 1 : this.vertices);
  }

  /** Writes the next entry of the offsets of a level */
  private offset(level: number, value: number): void {
    const at = this.filled[level]++;
    if (at >= this.offsets[level].length) {
      const grown = new Int32Array(this.offsets[level].length * 2);
      grown.set(this.offsets[level]);
      this.offsets[level] = grown;
    }
    this.offsets[level][at] = value;
  }
}
