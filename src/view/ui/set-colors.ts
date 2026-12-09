// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The colors of the sets of features framed in a color, as the frames on the GPU read them
 *
 * The color of the number of a set is the texel `number - 1` of a texture one line high and as wide
 * as the sets can be many (`RGBA8`, `HIGHLIGHT_CAPACITY` texels: about a kilobyte), read with
 * `texelFetch` in the vertex shader. An array of uniforms would hold as many colors only on the
 * devices with more vertex uniforms than WebGL2 promises, so the colors are in a texture.
 *
 * The drawing of the frames holds one (`bulk-frames.ts`): it is made when the frames of a set are
 * first drawn, written when the colors change, and released with the other objects of the frames
 * when no set and no selection of many features is drawn, or the context is lost. A texture made
 * again (after a release) is always written, whatever the colors were last written for.
 *
 * @internal
 */

import type { GpuLedger } from '../gpu-ledger.js';
import { giveStorage, textureBytes } from '../gpu-ledger.js';
import { HIGHLIGHT_CAPACITY } from '../highlight-sets.js';

/** The texture unit the colors are read on (the frames read the rows' state on 1, the DEM on 6) */
export const SET_COLORS_TEXTURE_UNIT = 2;

/**
 * The GLSL that reads the color of the number of a set (from 1): `setColor(number)`
 */
export const SET_COLORS_GLSL = `
uniform sampler2D u_set_colors;

vec3 setColor(uint number) {
    return texelFetch(u_set_colors, ivec2(int(number) - 1, 0), 0).rgb;
}
`;

/**
 * The colors of the numbers of the sets, as they are written: four bytes a number from 1 (the
 * alpha 255), and what advances whenever they change
 *
 * @internal
 */
export interface SetColors {
  readonly colors: Uint8Array;
  readonly version: number;
}

/**
 * The texture of the colors of the sets of a drawing of the frames
 *
 * @internal
 */
export class SetColorsTexture {
  #texture: WebGLTexture | null = null;
  /** The version of the colors the texture holds (null for none written) */
  #written: number | null = null;
  /** The writes of the colors made, counted for the tests */
  writes = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger,
    private readonly part: string,
  ) {}

  /** Whether it holds a texture */
  get held(): boolean {
    return this.#texture !== null;
  }

  /**
   * Binds the texture of the colors on its unit (made, and written when the colors changed) and
   * points the sampler at it; the unit 0 is active again afterwards
   *
   * @returns False when the context makes no texture (a lost context)
   */
  bind(colors: SetColors, sampler: WebGLUniformLocation | null | undefined): boolean {
    const gl = this.gl;
    if (!this.#texture && !this.#make()) return false;
    gl.activeTexture(gl.TEXTURE0 + SET_COLORS_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.#texture);
    if (this.#written !== colors.version) {
      const data = new Uint8Array(4 * HIGHLIGHT_CAPACITY);
      data.set(colors.colors.subarray(0, data.length));
      const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT) as number;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        HIGHLIGHT_CAPACITY,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data,
      );
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment);
      this.#written = colors.version;
      this.writes++;
    }
    gl.activeTexture(gl.TEXTURE0);
    if (sampler) gl.uniform1i(sampler, SET_COLORS_TEXTURE_UNIT);
    return true;
  }

  /** Releases the texture (made and written again when it is next bound) */
  release(): void {
    if (!this.#texture) return;
    this.ledger.release(this.#texture);
    this.gl.deleteTexture(this.#texture);
    this.#texture = null;
    this.#written = null;
  }

  /** Makes the texture, recorded in the ledger, its colors not written */
  #make(): boolean {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) return false;
    this.ledger.record(texture, this.part, 'texture');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    giveStorage(gl, this.ledger, texture, () =>
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, HIGHLIGHT_CAPACITY, 1),
    );
    this.ledger.record(texture, this.part, 'texture', textureBytes(HIGHLIGHT_CAPACITY, 1, 4));
    // Read with texelFetch, never filtered
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.#texture = texture;
    this.#written = null;
    return true;
  }
}
