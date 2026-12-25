// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures the points of a dataset are drawn with (`DatasetPictures`)
 *
 * The side that makes the pictures holds them in one texture, the atlas, and is asked for two
 * things: the name of the picture of a row, once when the row is packed (`rows.ts` keeps the
 * answers as numbers), and where the pictures in view are in the atlas, on every draw. The places go
 * into the table the shader reads (`RowsPictures`), so a picture that arrives or moves builds no
 * chunk again. Asking on every draw also tells the other side which pictures are on screen, so that
 * it does not drop them.
 *
 * What throws on the other side does not stop the drawing: the points are drawn as they are without
 * a picture, and the error is told once.
 */

import type { Feature } from '../shared/types/model.js';
import {
  type DrawnPictures,
  PLACE_VALUES,
  RowsPictures,
} from '../view/renderers/rows/rows-pictures.js';
import { ROWS_PART, type RowsChunk } from '../view/renderers/rows/rows-renderer.js';
import type { DatasetFrame, DatasetPointPictures, PointPictureResult } from './types.js';

/**
 * What the places of the pictures are asked for with
 *
 * @internal
 */
export interface PicturesAsked {
  readonly frame: DatasetFrame;
  readonly pixelRatio: number;
  /** The factor of the sizes of the draw */
  readonly scale: number;
  /** The name of a picture by its number */
  nameOf(number: number): string;
}

/**
 * The pictures of the points of one dataset
 *
 * @internal
 */
export class DatasetPictures {
  private given: DatasetPointPictures | null = null;
  private table: RowsPictures | null = null;
  /** The methods of what was given that threw, told once each */
  private readonly told = new Set<keyof DatasetPointPictures>();
  /** The height of each picture in view (CSS px), by its number */
  private readonly heights = new Map<number, number>();

  constructor(private readonly datasetId: string) {}

  /** Whether the points are drawn with pictures */
  get on(): boolean {
    return this.given !== null;
  }

  /** What the chunks are drawn with now (null: every point without a picture) */
  get drawn(): DrawnPictures | null {
    return this.table?.drawn ?? null;
  }

  /**
   * Takes what the pictures come from (null for none). The places of the source before are
   * forgotten: its atlas may be gone by the next draw
   */
  give(pictures: DatasetPointPictures | null): void {
    if (pictures?.source !== this.given?.source) this.release();
    this.given = pictures;
    this.told.clear();
  }

  /** The name of the picture of a row (null for a point drawn without one) */
  nameOf(row: Feature): string | null {
    try {
      return this.given?.getPicture(row) ?? null;
    } catch (error) {
      this.tell('getPicture', error);
      return null;
    }
  }

  /** Asks where the pictures of the chunks about to be drawn are, and writes it into the table */
  resolve(chunks: Iterable<RowsChunk>, asked: PicturesAsked): void {
    const { given, heights } = this;
    if (!given) return;
    heights.clear();
    for (const { data } of chunks) {
      const { pictures } = data;
      if (!pictures) continue;
      const { numbers, radii } = pictures;
      for (let i = 0; i < numbers.length; i++) {
        const height = radii[i] * 2 * asked.scale;
        if (height > (heights.get(numbers[i]) ?? -1)) heights.set(numbers[i], height);
      }
    }
    if (heights.size === 0) return;
    const numbers = [...heights.keys()];
    const places = this.ask(given, numbers, asked);
    if (!places) {
      this.table?.clear();
      return;
    }
    const { gl, ledger } = asked.frame;
    this.table ??= new RowsPictures(gl, ledger, ROWS_PART);
    this.table.write(places.texture, numbers, places.places);
  }

  /** Releases the table (it is made again by the next draw with a picture) */
  release(): void {
    this.table?.dispose();
    this.table = null;
  }

  private ask(
    { source }: DatasetPointPictures,
    numbers: readonly number[],
    { frame, pixelRatio, nameOf }: PicturesAsked,
  ): PointPictureResult | null {
    try {
      const result = source.resolve({
        gl: frame.gl,
        pixelRatio,
        settled: frame.settled,
        pictures: numbers.map(nameOf),
        heights: Float32Array.from(this.heights.values()),
      });
      if (result && result.places.length < numbers.length * PLACE_VALUES) {
        throw new Error(`places must hold ${PLACE_VALUES} values for each picture`);
      }
      return result;
    } catch (error) {
      this.tell('source', error);
      return null;
    }
  }

  private tell(what: keyof DatasetPointPictures, error: unknown): void {
    if (this.told.has(what)) return;
    this.told.add(what);
    const method = what === 'source' ? 'source.resolve' : what;
    console.error(`Error in pointPictures.${method} of dataset "${this.datasetId}":`, error);
  }
}
