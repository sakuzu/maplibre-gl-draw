// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures the points of the layers are drawn with (`LayerPictures`)
 *
 * An extension decides them (`extensions.layerPictures`): for a layer it gives what picks the
 * picture of a point from the style the point holds itself and from the value of one attribute
 * (`LayerPicturePicker`), and it holds the pictures in one texture (`PointPictureSource`). The
 * drawing packs a point with the number of its picture, and asks for the places of the pictures in
 * view before the chunks are drawn (`picture-places.ts`), as it does for the rows of a dataset.
 *
 * What the picker reads is told in advance (`property`), so that a write of that attribute alone
 * packs the row again. The numbers are kept by layer, and one keeps its name as long as the layer
 * is drawn: the chunks of the cut before and those of the new one read the same table.
 *
 * What throws on the other side does not stop the drawing: the points are drawn in their shape, and
 * the error is told once.
 */

import type { FeatureStyle, Layer } from '../../shared/types/model.js';
import { type PixelRatioInput, resolvePixelRatio } from '../../shared/utils/pixel-ratio.js';
import type { DrawnPictures } from '../renderers/rows/rows-pictures.js';
import type { RowsChunk } from '../renderers/rows/rows-renderer.js';
import { PicturePlaces, type PicturesAsked, type PointPictureSource } from './picture-places.js';

/**
 * Picks the picture of the points of one layer
 *
 * @internal
 */
export interface LayerPicturePicker {
  /** The key of the one attribute the picture is picked from (undefined for none) */
  readonly property: string | undefined;
  /**
   * The name of the picture of a point (null for a point drawn in its shape)
   *
   * @param style The style the point holds itself
   * @param value The value of `property` (undefined without one)
   */
  getPicture(style: Readonly<FeatureStyle> | undefined, value: unknown): string | null;
}

/**
 * What the pictures of the points of the layers come from
 *
 * @internal
 */
export interface LayerPointPictures {
  /** What picks the pictures of a layer (null for a layer whose points have none) */
  pickerOf(layer: Layer): LayerPicturePicker | null;
  /** What holds the pictures */
  readonly source: PointPictureSource;
}

/** What the pictures are drawn with, of the options of the drawing of the layers */
interface LayerPicturesOptions extends Pick<PicturesAsked, 'gl' | 'ledger'> {
  readonly pixelRatio?: PixelRatioInput;
}

/**
 * The pictures of the points of one layer
 *
 * @internal
 */
export class LayerPictures {
  private given: LayerPointPictures | null = null;
  private picker: LayerPicturePicker | null = null;
  /** The names, by their numbers from 1 */
  private readonly names: string[] = [];
  private readonly numbers = new Map<string, number>();
  private readonly places = new PicturePlaces((error) => this.tell('source.resolve', error));
  /** The methods of what was given that threw, told once each */
  private readonly told = new Set<string>();

  constructor(private readonly layerId: string) {}

  /** Whether the points of the layer may have pictures */
  get on(): boolean {
    return this.picker !== null;
  }

  /** The key of the attribute the pictures are picked from (undefined for none) */
  get property(): string | undefined {
    return this.picker?.property;
  }

  /** What the chunks are drawn with now (null: every point without a picture) */
  get drawn(): DrawnPictures | null {
    return this.places.drawn;
  }

  /** Advances when the shape of a picture becomes known: a frame made before may be of another */
  get arrived(): number {
    return this.places.arrived;
  }

  /**
   * Asks what picks the pictures of the layer. The places of another source are forgotten: its
   * atlas may be gone by the next draw
   */
  ask(pictures: LayerPointPictures | null, layer: Layer): void {
    if (pictures !== this.given) {
      if (pictures?.source !== this.given?.source) this.places.release();
      this.given = pictures;
      this.told.clear();
    }
    try {
      this.picker = pictures?.pickerOf(layer) ?? null;
    } catch (error) {
      this.picker = null;
      this.tell('pickerOf', error);
    }
    // Drawn without a picture until one is picked again
    if (!this.picker) this.places.release();
  }

  /** The number of the picture of a point (from 1; 0 for a point drawn in its shape) */
  numberOf(style: Readonly<FeatureStyle> | undefined, value: unknown): number {
    const { picker } = this;
    if (!picker) return 0;
    let name: string | null;
    try {
      name = picker.getPicture(style, value);
    } catch (error) {
      this.tell('getPicture', error);
      return 0;
    }
    // An extension in JavaScript may return nothing
    if (typeof name !== 'string') return 0;
    let number = this.numbers.get(name);
    if (number === undefined) {
      number = this.names.push(name);
      this.numbers.set(name, number);
    }
    return number;
  }

  /**
   * Asks where the pictures of the chunks about to be drawn are, and writes it into the table
   *
   * @param settled Whether the camera is still
   * @param scale The factor of the sizes of the draw
   */
  resolve(
    chunks: Iterable<RowsChunk>,
    { gl, ledger, pixelRatio }: LayerPicturesOptions,
    settled: boolean,
    scale: number,
  ): void {
    if (!this.given || !this.picker) return;
    this.places.resolve(this.given.source, chunks, {
      gl,
      ledger,
      settled,
      pixelRatio: resolvePixelRatio(pixelRatio),
      scale,
      nameOf: (number) => this.names[number - 1],
    });
  }

  /** Releases the table of the places (it is made again by the next draw with a picture) */
  release(): void {
    this.places.release();
  }

  private tell(method: string, error: unknown): void {
    if (this.told.has(method)) return;
    this.told.add(method);
    console.error(`Error in layerPictures.${method} of layer "${this.layerId}":`, error);
  }
}
