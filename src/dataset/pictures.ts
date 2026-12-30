// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures the points of a dataset are drawn with (`DatasetPictures`)
 *
 * The side that makes the pictures is asked for two things: the name of the picture of a row, once
 * when the row is packed (`rows.ts` keeps the answers as numbers), and where the pictures in view
 * are in its atlas, on every draw (`view/layer/picture-places.ts`).
 *
 * What throws on the other side does not stop the drawing: the points are drawn as they are without
 * a picture, and the error is told once.
 */

import type { Feature } from '../shared/types/model.js';
import { PicturePlaces, type PicturesAsked } from '../view/layer/picture-places.js';
import type { DrawnPictures } from '../view/renderers/rows/rows-pictures.js';
import type { RowsChunk } from '../view/renderers/rows/rows-renderer.js';
import type { DatasetPointPictures } from './types.js';

/**
 * The pictures of the points of one dataset
 *
 * @internal
 */
export class DatasetPictures {
  private given: DatasetPointPictures | null = null;
  private readonly places = new PicturePlaces((error) => this.tell('source', error));
  /** The methods of what was given that threw, told once each */
  private readonly told = new Set<keyof DatasetPointPictures>();

  constructor(private readonly datasetId: string) {}

  /** Whether the points are drawn with pictures */
  get on(): boolean {
    return this.given !== null;
  }

  /** What the chunks are drawn with now (null: every point without a picture) */
  get drawn(): DrawnPictures | null {
    return this.places.drawn;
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
    if (this.given) this.places.resolve(this.given.source, chunks, asked);
  }

  /** Releases the table (it is made again by the next draw with a picture) */
  release(): void {
    this.places.release();
  }

  private tell(what: keyof DatasetPointPictures, error: unknown): void {
    if (this.told.has(what)) return;
    this.told.add(what);
    const method = what === 'source' ? 'source.resolve' : what;
    console.error(`Error in pointPictures.${method} of dataset "${this.datasetId}":`, error);
  }
}
