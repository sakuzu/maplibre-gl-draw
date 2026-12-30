// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The pictures the points of the rows are drawn with, in the draw of the rows (`RowsRenderer`)
 *
 * A picture (an emoji, a map symbol) lies with others in one texture, the atlas, which the side that
 * makes the pictures holds. An instance of a point holds the number of its picture only (from 1; 0
 * for none, `writeRowsInstance`), and where the picture is in the atlas is in one table a set of
 * rows has ({@link RowsPictures}): when a picture arrives, or moves in the atlas, the table is
 * written and the chunks stay as they are. While the table has no place for a picture, the shader
 * draws the point as it draws a point without one.
 *
 * The table is a texture (`RGBA32F`), {@link PICTURE_TEXELS} texels a picture: where it is in the
 * atlas (u0, v0, u1, v1, from 0 to 1, v0 its upper edge), then its width by its height (0 while it
 * cannot be drawn). It is written at once, in the middle of the pass, and only the places that
 * changed: where a picture is in the atlas is known when the chunks are about to be drawn.
 *
 * The program reads both textures for the chunks that hold a picture ({@link PictureUnits}). For the
 * others it is given a texture of one texel and a table of no picture, so that its samplers always
 * have a texture they may read.
 */

import { type GpuLedger, giveStorage, textureBytes } from '../../gpu-ledger.js';
import { TexelWrites, texelPlaceGlsl, widthShift } from './rows-writes.js';

/** The texture units of the table and of the atlas (the others are in `rows-uniforms.ts`) */
export const UNIT_PICTURES = 4;
export const UNIT_PICTURE_ATLAS = 5;

/** The texels of the place of one picture */
const PICTURE_TEXELS = 2;
/** The floats of a texel of the table */
const TEXEL_FLOATS = 4;
/** The floats of the place of one picture in the table */
const PICTURE_FLOATS = PICTURE_TEXELS * TEXEL_FLOATS;
/** The width of the table (texels per line; a power of two, fixed in the shader) */
const PICTURES_WIDTH = 256;
/** The pictures of a line of the table */
const LINE_PICTURES = PICTURES_WIDTH / PICTURE_TEXELS;

/**
 * The values of the place of a picture as they are given: u0, v0, u1, v1, then its width by its
 * height (0 for a picture that cannot be drawn yet)
 *
 * @internal
 */
export const PLACE_VALUES = 5;

/**
 * The pictures of the points of a chunk of rows: the number of each picture one of its points has,
 * each once, and the radius (CSS px) of the largest point that has it
 *
 * @internal
 */
export interface RowsChunkPictures {
  readonly numbers: Int32Array;
  readonly radii: Float32Array;
}

/**
 * The pictures of a chunk whose rows were written in place. A write adds to it, and the lists are
 * made when they are read, once a draw: thousands of rows are written between two draws
 */
class WrittenPictures implements RowsChunkPictures {
  private readonly largest = new Map<number, number>();
  private lists: RowsChunkPictures | null = null;

  constructor(first: RowsChunkPictures) {
    this.add(first);
  }

  get numbers(): Int32Array {
    return this.read().numbers;
  }

  get radii(): Float32Array {
    return this.read().radii;
  }

  add({ numbers, radii }: RowsChunkPictures): void {
    const { largest } = this;
    for (let i = 0; i < numbers.length; i++) {
      if ((largest.get(numbers[i]) ?? -1) >= radii[i]) continue;
      largest.set(numbers[i], radii[i]);
      this.lists = null;
    }
  }

  private read(): RowsChunkPictures {
    this.lists ??= {
      numbers: Int32Array.from(this.largest.keys()),
      radii: Float32Array.from(this.largest.values()),
    };
    return this.lists;
  }
}

/**
 * The pictures of a chunk with those of rows written into it in place: the ones the rows had
 * before stay until the chunk is made again, as another row may still have them
 *
 * @internal
 */
export function withPictures(
  held: RowsChunkPictures | null | undefined,
  written: RowsChunkPictures | null | undefined,
): RowsChunkPictures | null {
  if (!written) return held ?? null;
  if (!held) return written;
  const pictures = held instanceof WrittenPictures ? held : new WrittenPictures(held);
  pictures.add(written);
  return pictures;
}

/**
 * What the pictures of a chunk are drawn from: the table of their places, and the atlas
 *
 * @internal
 */
export interface DrawnPictures {
  readonly table: WebGLTexture;
  /** The pictures the table has room for (a larger number has no place) */
  readonly count: number;
  readonly atlas: WebGLTexture;
}

/**
 * The places of the pictures of a set of rows in the atlas, and the texture the shader reads them
 * from
 *
 * @internal
 */
export class RowsPictures implements DrawnPictures {
  /** The places written, as the texture holds them */
  private values = new Float32Array(0);
  private readonly writes = new TexelWrites(TEXEL_FLOATS);
  private readonly texel = new Float32Array(TEXEL_FLOATS);
  private texture: WebGLTexture | null = null;
  private atlasTexture: WebGLTexture | null = null;

  /** @param part The part of the ledger its texture is recorded under */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
    private readonly part: string,
  ) {}

  /** What the chunks are drawn with (null while there is no atlas: their points have no picture) */
  get drawn(): DrawnPictures | null {
    return this.texture && this.atlasTexture ? this : null;
  }

  get table(): WebGLTexture {
    return this.texture as WebGLTexture;
  }

  get atlas(): WebGLTexture {
    return this.atlasTexture as WebGLTexture;
  }

  get count(): number {
    return this.values.length / PICTURE_FLOATS;
  }

  /**
   * Writes where pictures are in an atlas: the places that differ from those the table holds, now.
   * The places of the pictures not given stay, unless the atlas is another one: they were places in
   * the atlas before, and are forgotten
   *
   * @param numbers The numbers of the pictures (from 1), each once
   * @param places {@link PLACE_VALUES} values a picture, in the order of the numbers
   */
  write(atlas: WebGLTexture, numbers: ArrayLike<number>, places: ArrayLike<number>): void {
    if (this.atlasTexture !== atlas) this.forget();
    this.atlasTexture = atlas;
    let last = 0;
    for (let i = 0; i < numbers.length; i++) last = Math.max(last, numbers[i] as number);
    const grown = last > this.count;
    if (grown) this.grow(last);
    for (let i = 0; i < numbers.length; i++) {
      const at = i * PLACE_VALUES;
      const first = ((numbers[i] as number) - 1) * PICTURE_TEXELS;
      const { texel } = this;
      for (let k = 0; k < TEXEL_FLOATS; k++) texel[k] = places[at + k] as number;
      this.writeTexel(first);
      texel.fill(0);
      texel[0] = places[at + TEXEL_FLOATS] as number;
      this.writeTexel(first + 1);
    }
    if (grown) this.makeTexture();
    else this.upload();
  }

  /** Forgets every place, and the atlas: the points are drawn without their pictures */
  clear(): void {
    this.forget();
    this.atlasTexture = null;
    this.upload();
  }

  dispose(): void {
    this.release();
    this.values = new Float32Array(0);
    this.writes.clear();
    this.atlasTexture = null;
  }

  /** Makes every picture one that cannot be drawn */
  private forget(): void {
    this.texel.fill(0);
    for (let picture = 0; picture < this.count; picture++) {
      this.writeTexel(picture * PICTURE_TEXELS + 1);
    }
  }

  /** Makes room for the pictures up to a number: whole lines of the table, twice as many at least */
  private grow(last: number): void {
    const lines = Math.max(Math.ceil(last / LINE_PICTURES), (this.count / LINE_PICTURES) * 2);
    const values = new Float32Array(lines * PICTURES_WIDTH * TEXEL_FLOATS);
    values.set(this.values);
    this.values = values;
  }

  /** Writes `texel` into the table, when it differs from what the table holds */
  private writeTexel(at: number): void {
    const { texel, values } = this;
    const base = at * TEXEL_FLOATS;
    let same = true;
    for (let k = 0; k < TEXEL_FLOATS; k++) same &&= values[base + k] === texel[k];
    if (same) return;
    values.set(texel, base);
    this.writes.write(at, texel);
  }

  /** Makes the texture for the room there is now, and writes every place into it */
  private makeTexture(): void {
    this.release();
    this.writes.clear();
    const height = this.values.length / (PICTURES_WIDTH * TEXEL_FLOATS);
    this.texture = makeTexture(this.gl, this.ledger, this.part, PICTURES_WIDTH, height);
    if (this.texture) this.uploadRun(0, 0, PICTURES_WIDTH, height, this.values);
  }

  /** Writes the texels that wait into the texture */
  private upload(): void {
    if (this.writes.size === 0 || !this.texture) return;
    this.writes.drain(widthShift(PICTURES_WIDTH), (line, first, run) => {
      this.uploadRun(first, line, run.length / TEXEL_FLOATS, 1, run);
    });
  }

  private uploadRun(x: number, y: number, width: number, height: number, run: Float32Array): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.FLOAT, run);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private release(): void {
    if (!this.texture) return;
    this.ledger.release(this.texture);
    this.gl.deleteTexture(this.texture);
    this.texture = null;
  }
}

/**
 * Binds the textures of the pictures of the chunks on their units
 *
 * @internal
 */
export class PictureUnits {
  /** The texture of one texel the samplers read for a chunk without a picture */
  private blank: WebGLTexture | null;

  /** @param part The part of the ledger the texture of one texel is recorded under */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
    part: string,
  ) {
    this.blank = makeTexture(gl, ledger, part, 1, 1);
  }

  /** Binds the table and the atlas a chunk is drawn with (null for none); the unit 0 is active after */
  bind(pictures: DrawnPictures | null): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + UNIT_PICTURES);
    gl.bindTexture(gl.TEXTURE_2D, pictures?.table ?? this.blank);
    gl.activeTexture(gl.TEXTURE0 + UNIT_PICTURE_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, pictures?.atlas ?? this.blank);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    if (!this.blank) return;
    this.ledger.release(this.blank);
    this.gl.deleteTexture(this.blank);
    this.blank = null;
  }
}

/** Makes an `RGBA32F` texture of zeros read with `texelFetch`, recorded in the ledger */
function makeTexture(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  part: string,
  width: number,
  height: number,
): WebGLTexture | null {
  const texture = gl.createTexture();
  if (!texture) return null;
  ledger.record(texture, part, 'texture');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  giveStorage(gl, ledger, texture, () =>
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height),
  );
  ledger.record(texture, part, 'texture', textureBytes(width, height, TEXEL_FLOATS * 4));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

/**
 * The GLSL that draws the picture of a point in the vertex stage (after `quadCorner`, before
 * `drawPoint`, whose outputs it writes over)
 *
 * The picture stands upright on the screen, as high as the point is wide (its stroke left out). On
 * a pitched map it is smaller the farther it is, by half of what the perspective makes it, as the
 * icons drawn one at a time are; and a picture smaller than a pixel of the device is drawn a pixel
 * large and fainter by as much, so that it does not flicker.
 *
 * @internal
 */
export const ROWS_PICTURES_VERTEX_GLSL = `
// Where each picture is in the atlas (xyzw: u0, v0, u1, v1), then its width by its height (x; 0
// while it cannot be drawn); and the pictures the table has room for (0 for a chunk without any)
uniform highp sampler2D u_pictures;
uniform float u_picture_count;
// The w of the clip position of the center of the screen (0 when it is not known)
uniform float u_camera_to_center_w;

vec4 rowsPicture(int texel) {
    return texelFetch(u_pictures, ${texelPlaceGlsl('texel', String(PICTURES_WIDTH - 1), String(widthShift(PICTURES_WIDTH)))}, 0);
}

// Draws the point with its picture in place of its shape, when the picture can be drawn. radius:
// that of the point (device px); depth: the one the point is drawn at; ink: the opacity of the
// point for the terrain hiding it
void drawPicture(int picture, float radius, vec4 centerClip, float depth, float ink) {
    int at = (picture - 1) * ${PICTURE_TEXELS};
    float aspect = rowsPicture(at + 1).x;
    if (!(aspect > 0.0)) return;
    float perspective = 1.0;
    if (u_camera_to_center_w > 0.0 && centerClip.w > 0.0) {
        perspective = clamp(0.5 + 0.5 * (u_camera_to_center_w / centerClip.w), 0.0, 4.0);
        // On the globe the pictures keep their size
        perspective = mix(perspective, 1.0, u_projection_transition);
    }
    vec2 halfPx = vec2(radius * aspect, radius) * perspective;
    float extent = 2.0 * max(halfPx.x, halfPx.y);
    if (extent < 1.0) {
        ink *= extent * extent;
        halfPx /= max(extent, 1e-6);
    }
    vec2 corner = quadCorner();
    gl_Position = vec4(centerClip.xy / centerClip.w + corner * halfPx * u_pixel_to_clip, depth, 1.0);
    vec4 place = rowsPicture(at);
    // v0 is the upper edge of the picture, and the corners go up the screen
    v_geom.xy = mix(place.xw, place.zy, corner * 0.5 + 0.5);
    v_params = vec4(0.0, 0.0, ink, PICTURE_SHAPE);
}
`;

/**
 * The GLSL both stages tell a point drawn with its picture by: the shape of its parameters, which
 * no shape of a point has (`POINT_SHAPE_CODE`)
 *
 * @internal
 */
export const ROWS_PICTURE_SHAPE_GLSL = `
const float PICTURE_SHAPE = -1.0;
`;

/**
 * The GLSL that draws the picture of a point in the fragment stage
 *
 * @internal
 */
export const ROWS_PICTURES_FRAGMENT_GLSL = `
uniform sampler2D u_picture_atlas;

// The color of the picture at the fragment. The atlas holds colors multiplied by their alpha, and
// the blending of the frame takes them without it
vec4 shadePicture() {
    vec4 texel = textureLod(u_picture_atlas, v_geom.xy, 0.0);
    if (texel.a <= 0.0) discard;
    return vec4(texel.rgb / texel.a, texel.a * u_opacity * v_params.z);
}
`;
