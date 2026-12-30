// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Where the pictures of the points of a set of rows are in the atlas that holds them
 * (`PicturePlaces`), for the rows of a dataset and those of a layer
 *
 * The side that makes the pictures holds them in one texture, the atlas, and is asked on every draw
 * where the pictures in view are in it. The places go into the table the shader reads
 * (`RowsPictures`), so a picture that arrives or moves builds no chunk again. Asking on every draw
 * also tells the other side which pictures are on screen, so that it does not drop them.
 */

import type { GpuLedger } from '../gpu-ledger.js';
import { type DrawnPictures, PLACE_VALUES, RowsPictures } from '../renderers/rows/rows-pictures.js';
import { ROWS_PART, type RowsChunk } from '../renderers/rows/rows-renderer.js';

/** Holds pictures in one texture, and tells where they are in it */
export interface PointPictureSource {
  /** Gives the places of the pictures about to be drawn (null while there is no texture) */
  resolve(request: PointPictureRequest): PointPictureResult | null;
}

/** The pictures about to be drawn */
export interface PointPictureRequest {
  readonly gl: WebGL2RenderingContext;
  readonly pixelRatio: number;
  /** Whether the camera is still */
  readonly settled: boolean;
  /** The names of the pictures, each once */
  readonly pictures: readonly string[];
  /** The largest height each is drawn at (CSS px), before the perspective of a tilted map */
  readonly heights: Float32Array;
}

/** Where pictures are in a texture */
export interface PointPictureResult {
  /** RGBA, the colors multiplied by the alpha */
  readonly texture: WebGLTexture;
  /**
   * Five values a picture: u0, v0, u1, v1 (v0 is its upper edge), then its width by its height (0
   * for a picture that cannot be drawn yet)
   */
  readonly places: Float32Array;
}

/**
 * What the places of the pictures are asked for with
 *
 * @internal
 */
export interface PicturesAsked {
  readonly gl: WebGL2RenderingContext;
  readonly ledger: GpuLedger;
  readonly settled: boolean;
  readonly pixelRatio: number;
  /** The factor of the sizes of the draw */
  readonly scale: number;
  /** The name of a picture by its number */
  nameOf(number: number): string;
}

/**
 * How far two shapes of one picture may differ (width by height) and count as one: the sizes a
 * picture is kept at are rounded to whole pixels, and two copies of the world may ask for two sizes
 */
const SAME_ASPECT = 0.04;

/**
 * The places of the pictures of one set of rows, numbered on their own
 *
 * @internal
 */
export class PicturePlaces {
  private table: RowsPictures | null = null;
  /** The width by the height each picture had when it was last asked for (0: not drawn), by number */
  private readonly aspects = new Map<number, number>();
  /** Advances when the shape points are drawn in changes: a picture came, went or is another one */
  arrived = 0;
  /** The height of each picture in view (CSS px), by its number */
  private readonly heights = new Map<number, number>();

  /** @param failed Told of what the source threw (the points are then drawn without a picture) */
  constructor(private readonly failed: (error: unknown) => void) {}

  /** What the chunks are drawn with now (null: every point without a picture) */
  get drawn(): DrawnPictures | null {
    return this.table?.drawn ?? null;
  }

  /** Asks where the pictures of the chunks about to be drawn are, and writes it into the table */
  resolve(source: PointPictureSource, chunks: Iterable<RowsChunk>, asked: PicturesAsked): void {
    const { heights } = this;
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
    const places = this.ask(source, numbers, asked);
    if (!places) {
      this.table?.clear();
      this.noteShapes(numbers, null);
      return;
    }
    this.table ??= new RowsPictures(asked.gl, asked.ledger, ROWS_PART);
    this.table.write(places.texture, numbers, places.places);
    this.noteShapes(numbers, places.places);
  }

  /** Releases the table (it is made again by the next draw with a picture) */
  release(): void {
    this.table?.dispose();
    this.table = null;
    this.aspects.clear();
  }

  /** Notes the shapes given for the pictures asked for (null: none of them is drawn) */
  private noteShapes(numbers: readonly number[], places: Float32Array | null): void {
    const { aspects } = this;
    let changed = false;
    numbers.forEach((number, i) => {
      const given = places?.[(i + 1) * PLACE_VALUES - 1] ?? 0;
      // (what is not a number is not drawn either)
      const aspect = given > 0 ? given : 0;
      const held = aspects.get(number) ?? 0;
      if (held > 0 === aspect > 0 && Math.abs(held - aspect) <= SAME_ASPECT) return;
      aspects.set(number, aspect);
      changed = true;
    });
    if (changed) this.arrived++;
  }

  private ask(
    source: PointPictureSource,
    numbers: readonly number[],
    { gl, pixelRatio, settled, nameOf }: PicturesAsked,
  ): PointPictureResult | null {
    try {
      const result = source.resolve({
        gl,
        pixelRatio,
        settled,
        pictures: numbers.map(nameOf),
        heights: Float32Array.from(this.heights.values()),
      });
      if (result && result.places.length < numbers.length * PLACE_VALUES) {
        throw new Error(`places must hold ${PLACE_VALUES} values for each picture`);
      }
      return result;
    } catch (error) {
      this.failed(error);
      return null;
    }
  }
}
