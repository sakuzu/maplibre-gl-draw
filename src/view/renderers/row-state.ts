// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The state of the rows as the drawing of the rows reads it
 *
 * Every instance of a chunk of rows carries the number of its row in its row group. The state of
 * the rows of a group is one 16-bit value per row in an integer texture (`R16UI`), and the program
 * that draws the rows looks the value up by the number: a hidden row is moved out of the clip
 * space. Writing the state of the rows of a group is one upload of a few kilobytes, and the chunks
 * are never written for it: a row hidden or shown on this client only, selected, or framed in a
 * color, writes its value. The value takes two bytes whether a set is drawn or not.
 *
 * The bits of the value of a row:
 *
 * - bit 0: the row is not drawn (hidden, by itself, by its group or on this client, deleted, or
 *   read elsewhere)
 * - bits 1 to 3: the set of motion of the row (0 for none, 1 to 7): the drawing of the rows moves
 *   the row by the motion of the `transform` sketch of the set (`row-motion.ts`), where it reads
 *   it
 * - bit 4: the row is selected (the drawing of the rows draws it as it draws any row; the frames
 *   of a selection of many features are drawn for the rows with it, `ui/bulk-frames.ts`)
 * - bit 5: the row keeps its shape when it is scaled (a circle, an image, a type that declares
 *   it): it moves by the second motion of its set, by `sizeFactor` along the east and the north
 * - bit 6: the row is selected and not drawn because this client hides it, by itself or by its
 *   group (bits 0 and 4 are set too): no frame is drawn around it, and the box of a selection of
 *   many features holds it
 * - bit 7: the byte of the row changed in the main pass of this frame, after the passes of the
 *   extents read it: the frames leave the extents written for the row alone. In the texture only,
 *   until the state is written before the next passes (`TableRowState.uploadLanded`)
 * - bits 8 to 15: the number of the set of features framed in a color the row is in (0 for none,
 *   1 to 255; the drawing of the rows draws it as it draws any row, and the frames of the sets are
 *   drawn for the rows with a number, `ui/bulk-frames.ts`)
 */

import type { GpuLedger } from '../gpu-ledger.js';
import { giveStorage, textureBytes } from '../gpu-ledger.js';
import { texelPlaceGlsl, widthShift } from './rows/rows-writes.js';

/**
 * The width of the texture of the state of a row group (rows per texture line; a power of two,
 * read with a shift and a mask fixed in the shader)
 */
export const ROW_STATE_WIDTH = 128;

/** The texture unit the texture of the state of the rows is read on */
export const ROW_STATE_TEXTURE_UNIT = 1;

/** The bit of a row that is not drawn */
export const ROW_STATE_HIDDEN = 1;
/** The first bit of the set of motion of a row */
export const ROW_STATE_MOTION_SHIFT = 1;
/** The bits of the set of motion of a row */
export const ROW_STATE_MOTION_MASK = 7 << ROW_STATE_MOTION_SHIFT;
/** The bit of a row selected */
export const ROW_STATE_SELECTED = 1 << 4;
/** The bit of a row that keeps its shape when it is scaled */
export const ROW_STATE_KEEPS_SHAPE = 1 << 5;
/** The bit of a row selected that is not drawn because this client alone hides it */
export const ROW_STATE_HIDDEN_HERE = 1 << 6;
/** The bit of a row whose byte changed after the passes of the extents read it, in this frame */
export const ROW_STATE_LANDED = 1 << 7;
/** The first bit of the number of the set framed in a color a row is in */
export const ROW_STATE_HIGHLIGHT_SHIFT = 8;
/** The bits of the number of the set framed in a color a row is in */
export const ROW_STATE_HIGHLIGHT_MASK = 255 << ROW_STATE_HIGHLIGHT_SHIFT;

/** The part the textures of the state are recorded under in the ledger (row data) */
export const ROW_STATE_PART = 'rowState';

/**
 * The GLSL that reads the state of a row: `readRowState(row)` gives the value of a row, and
 * `rowStateHidden(state)` whether it is not drawn
 */
export const ROW_STATE_GLSL = `
uniform highp usampler2D u_row_state;

uint readRowState(int index) {
    return texelFetch(u_row_state, ${texelPlaceGlsl('index', String(ROW_STATE_WIDTH - 1), String(widthShift(ROW_STATE_WIDTH)))}, 0).r;
}

bool rowStateHidden(uint state) {
    return (state & ${ROW_STATE_HIDDEN}u) != 0u;
}
`;

/**
 * The GLSL that reads the mark of a row selected from its value: `rowStateSelected(state)` (after
 * {@link ROW_STATE_GLSL})
 */
export const ROW_STATE_SELECTED_GLSL = `
bool rowStateSelected(uint state) {
    return (state & ${ROW_STATE_SELECTED}u) != 0u;
}
`;

/**
 * The GLSL that reads whether the box of a selection holds a row from its value: a row selected
 * that is drawn, or that this client alone hides: `rowStateBoxed(state)` (after
 * {@link ROW_STATE_GLSL})
 */
export const ROW_STATE_BOXED_GLSL = `
bool rowStateBoxed(uint state) {
    uint bits = state & ${ROW_STATE_HIDDEN | ROW_STATE_SELECTED | ROW_STATE_HIDDEN_HERE}u;
    return bits == ${ROW_STATE_SELECTED}u || (state & ${ROW_STATE_HIDDEN_HERE}u) != 0u;
}
`;

/**
 * The GLSL that reads the set of motion of a row from its value (0 for none, 1 to 7) and whether
 * the row keeps its shape: `rowStateMotion(state)`, `rowStateKeepsShape(state)` (after
 * {@link ROW_STATE_GLSL})
 */
export const ROW_STATE_MOTION_GLSL = `
int rowStateMotion(uint state) {
    return int((state >> ${ROW_STATE_MOTION_SHIFT}u) & 7u);
}

bool rowStateKeepsShape(uint state) {
    return (state & ${ROW_STATE_KEEPS_SHAPE}u) != 0u;
}
`;

/**
 * The GLSL that reads the number of the set framed in a color a row is in from its value (0 for
 * none): `rowStateHighlight(state)` (after {@link ROW_STATE_GLSL})
 */
export const ROW_STATE_HIGHLIGHT_GLSL = `
uint rowStateHighlight(uint state) {
    return (state >> ${ROW_STATE_HIGHLIGHT_SHIFT}u) & 255u;
}
`;

/**
 * The GLSL that reads whether the byte of a row changed after the passes of the extents read it, in
 * the frame drawn: `rowStateLanded(state)` (after {@link ROW_STATE_GLSL})
 */
export const ROW_STATE_LANDED_GLSL = `
bool rowStateLanded(uint state) {
    return (state & ${ROW_STATE_LANDED}u) != 0u;
}
`;

/** A position outside the clip space: a vertex of a hidden row goes here */
export const ROW_HIDDEN_POSITION_GLSL = 'vec4(2.0, 2.0, 2.0, 1.0)';

/**
 * A texture of the state of rows, one 16-bit value per row (an `R16UI` texture `width` rows wide)
 *
 * @internal
 */
export interface RowStateTexture {
  readonly texture: WebGLTexture;
  /** The rows per line of the texture */
  readonly width: number;
  /** The lines of the texture */
  readonly height: number;
  /** The number of rows it holds */
  readonly rows: number;
}

/**
 * Creates a texture of the state of rows, every value 0, recorded in the ledger
 *
 * @returns The texture (null when the context cannot make one: a lost context)
 * @internal
 */
export function createRowStateTexture(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  rows: number,
): RowStateTexture | null {
  const width = ROW_STATE_WIDTH;
  const height = Math.max(1, Math.ceil(rows / width));
  const texture = gl.createTexture();
  if (!texture) return null;
  ledger.record(texture, ROW_STATE_PART, 'texture');
  gl.bindTexture(gl.TEXTURE_2D, texture);
  giveStorage(gl, ledger, texture, () =>
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16UI, width, height),
  );
  ledger.record(texture, ROW_STATE_PART, 'texture', textureBytes(width, height, 2));
  // An integer texture is read with texelFetch and must not be filtered
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { texture, width, height, rows };
}

/**
 * Releases a texture of the state of rows
 *
 * @internal
 */
export function releaseRowStateTexture(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  texture: RowStateTexture,
): void {
  ledger.release(texture.texture);
  gl.deleteTexture(texture.texture);
}

/**
 * Writes the value of every row of a texture of the state of rows
 *
 * A line of the texture is `2 × width` bytes, but the alignment of the rows of an upload
 * (`UNPACK_ALIGNMENT`) is a state of the context shared with maplibre, so it is set to 1 for the
 * upload and put back after it. The values are given as 16-bit integers (`UNSIGNED_SHORT`), so the
 * order of the bytes of the device does not matter.
 *
 * @param state One value per row (at least `texture.rows`)
 * @internal
 */
export function uploadRowState(
  gl: WebGL2RenderingContext,
  texture: RowStateTexture,
  state: Uint16Array,
): void {
  const size = texture.width * texture.height;
  let data = state.subarray(0, size);
  if (data.length < size) {
    data = new Uint16Array(size);
    data.set(state);
  }
  const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT) as number;
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.bindTexture(gl.TEXTURE_2D, texture.texture);
  gl.texSubImage2D(
    gl.TEXTURE_2D,
    0,
    0,
    0,
    texture.width,
    texture.height,
    gl.RED_INTEGER,
    gl.UNSIGNED_SHORT,
    data,
  );
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment);
}

/**
 * The uniforms of `ROW_STATE_GLSL` in one program
 *
 * @internal
 */
export class RowStateUniforms {
  private readonly state: WebGLUniformLocation | null;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    program: WebGLProgram,
  ) {
    this.state = gl.getUniformLocation(program, 'u_row_state');
  }

  /**
   * Binds a texture of the state of rows on its unit and writes the uniforms (the program in use
   * must be the one given to the constructor); the unit 0 is active again afterwards
   */
  bind(texture: RowStateTexture): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + ROW_STATE_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture.texture);
    gl.activeTexture(gl.TEXTURE0);
    if (this.state) gl.uniform1i(this.state, ROW_STATE_TEXTURE_UNIT);
  }
}
