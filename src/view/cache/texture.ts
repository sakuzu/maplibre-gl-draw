// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * TextureCache
 *
 * Manages the images of Image features as cached WebGL textures.
 *
 * Every texture is made at the size the image covers on the screen (`image-levels.ts`), so that
 * the images on the screen are all drawn within the limit of the instance, whatever their number
 * and their size. An image is kept as its encoded content (a `Blob`), and decoded each time a
 * texture of it is made at another size: no decoded image stays. The content of an image the
 * document does not hold stays with the `ExternalFiles`, which may let go of it once the texture
 * is made.
 *
 * Every texture is uploaded while the engine is rendering (inside the custom layer's render),
 * never when a decode finishes: the GL context is shared with maplibre, and outside a render call
 * its state belongs to maplibre. A decoded image waits for the next frame that draws it.
 */

import {
  embeddedImageToBlob,
  isEmbeddedImageDataUrl,
  readImageBlob,
} from '../../shared/utils/embedded-image.js';
import { readOrientation } from '../../shared/utils/image-orientation.js';
import type { ExternalFile, ExternalFiles, FileNeed } from '../external-files.js';
import { GpuLedger, giveStorage, mipmappedTextureBytes } from '../gpu-ledger.js';
import { BitmapDecoder, DecoderEndedError } from './bitmap-decoder.js';
import {
  bytesAtLevel,
  type ImageSize,
  type ImageToPlan,
  planLevels,
  sizeAtLevel,
} from './image-levels.js';

/** The part the textures of the images are recorded under in the GPU ledger */
const IMAGES_PART = 'images';

/** The part of the texture of the frames, which is always held: they are drawn for want of room */
const FRAME_PART = 'imageQuads';

/** The color of the frame drawn in the place of an image: #cccccc */
const FRAME_COLOR = [0xcc, 0xcc, 0xcc, 0xff] as const;

/** How long an image not drawn stays (ms). It is made again from its source when it is drawn */
const IMAGE_RETENTION_MS = 30_000;

/** The most pixels uploaded in a frame. An image of more is uploaded alone */
const FRAME_UPLOAD_PIXELS = 4_194_304;

/** The most images decoded at once, and the most pixels they have: a decode takes them whole */
const MAX_DECODES = 4;
const MAX_DECODING_PIXELS = 2 * 4096 * 4096;

/** The most images whose size is read at once, and how long reading them may hold the thread */
const MAX_OPENINGS = 8;
const OPENING_BUDGET_MS = 8;

/**
 * What an image is drawn from: an embedded PNG/JPEG/WebP/GIF data URL, or a file the document does
 * not hold
 *
 * @internal
 */
export type ImageSource = string | ExternalFile;

/** The content of an image */
interface ImageContent {
  /** Null for an external file, which has its own (`contentOf`) */
  readonly blob: Blob | null;
  /** The size in pixels, as the image is turned */
  readonly size: ImageSize;
}

/** How many times in a row a level is tried, when its failure may be no fault of the image */
const MAX_ATTEMPTS = 3;

/** An image decoded at a level */
interface DecodedLevel {
  bitmap: ImageBitmap;
  level: number;
}

/** The texture of an image at a level */
interface TextureLevel {
  texture: WebGLTexture;
  level: number;
  bytes: number;
}

/** An image drawn lately */
interface ImageEntry {
  readonly src: ImageSource;
  /** The content and the size of the image, or null until they are read */
  content: ImageContent | null;
  /** The size the image is told to have, for its room until it is read (an external file) */
  expectedSize: ImageSize | null;
  /** Whether the content is being read */
  opening: boolean;
  /** Whether the size is known to be the one of the image as it is turned (`checkSize`) */
  turnKnown: boolean;
  /** Whether it was decoded once: a decode that fails later is not a fault of the image */
  readable: boolean;
  /** Why it cannot be read. Such an image holds nothing else, and is not tried again */
  error: Error | null;
  /** The level that failed last, once the image is readable, and how many times in a row */
  failure: { level: number; count: number; error: Error } | null;
  texture: TextureLevel | null;
  /** Decoded, waiting for its upload */
  decoded: DecodedLevel | null;
  /** The level being decoded */
  decoding: number | null;
  /** The level to draw from: undefined until it is chosen, null when there is no room */
  target: number | null | undefined;
  /** The pixels of the screen per pixel of the image, the most of the draws of the frame */
  scale: number;
  /** The frame it was drawn in last */
  frame: number;
  lastUsed: number;
}

/**
 * Texture information
 *
 * @internal
 */
export interface TextureInfo {
  texture: WebGLTexture;
  /** The size of the image itself, not of the texture */
  width: number;
  height: number;
}

/**
 * The number of pixels of the screen an image takes per pixel of its own, for its size: the one of
 * the side that takes the most
 *
 * @internal
 */
export type ImageScaleFn = (size: Readonly<ImageSize>) => number;

/**
 * TextureCache
 *
 * A frame is `beginFrame`, `acquireImageTexture` for each image drawn, and `endFrame`, which
 * chooses the level of each image drawn and starts the decodes.
 *
 * @internal
 */
export class TextureCache {
  private readonly entries = new Map<ImageSource, ImageEntry>();
  private readonly decoder = new BitmapDecoder();
  private openings = 0;
  private decodes = 0;
  private decodingPixels = 0;
  private frame = 0;
  private uploadedPixels = 0;
  private frameTexture: WebGLTexture | null = null;
  /** Set by dispose(); a decode that finishes afterwards is dropped */
  private disposed = false;
  /** MAX_TEXTURE_SIZE of the context (read once, 0 = not read yet) */
  private maxTextureSize = 0;

  /**
   * @param ledger Where the bytes of the textures are recorded, under the limit of the instance
   * @param requestFrame Asks for a frame: an image is ready to be drawn, or has failed
   * @param files The files the document does not hold, whose frames follow the ones here
   */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly ledger: GpuLedger = new GpuLedger(),
    private readonly requestFrame: () => void = () => {},
    private readonly files: ExternalFiles | null = null,
  ) {}

  /** Starts a frame */
  beginFrame(): void {
    this.frame++;
    this.uploadedPixels = 0;
    this.files?.beginFrame();
  }

  /**
   * The texture of an image, uploaded in this call if it is decoded and the frame has room for it
   *
   * Call it while rendering. It returns null while there is no texture to draw: the image is being
   * read, has failed (`getImageError`), or has no room. A frame is asked for when that changes.
   *
   * @param src What the image is drawn from
   * @param scaleOf How large the image is drawn
   * @param expectedSize The size an external file is told to have. Room is kept for it until it
   *   arrives: the images drawn before it would be made again at a coarser level otherwise
   */
  acquireImageTexture(
    src: ImageSource,
    scaleOf: ImageScaleFn,
    expectedSize: ImageSize | null = null,
  ): TextureInfo | null {
    const entry = this.entries.get(src) ?? this.addEntry(src);
    entry.lastUsed = Date.now();
    if (entry.frame !== this.frame) {
      entry.frame = this.frame;
      entry.scale = 0;
    }
    if (!entry.content) {
      entry.expectedSize = expectedSize;
      if (expectedSize) entry.scale = Math.max(entry.scale, scaleOf(expectedSize));
      return null;
    }
    const { size } = entry.content;
    entry.scale = Math.max(entry.scale, scaleOf(size));
    this.uploadDecoded(entry);
    return entry.texture && { texture: entry.texture.texture, ...size };
  }

  /**
   * The error of an image that cannot be read, or that has no texture since the level it needs was
   * given up; or null
   */
  getImageError(src: ImageSource): Error | null {
    const entry = this.entries.get(src);
    if (!entry) return null;
    if (entry.error) return entry.error;
    return isGivenUp(entry) && !entry.texture && !entry.decoded ? entry.failure.error : null;
  }

  /**
   * The texture of the frame drawn in the place of an image with no texture
   *
   * @returns null when it cannot be made (a lost context)
   */
  acquireFrameTexture(): WebGLTexture | null {
    if (!this.frameTexture) {
      this.frameTexture = makeTexture(this.gl, this.ledger, FRAME_PART, false, (gl) =>
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(FRAME_COLOR),
        ),
      );
      this.ledger.record(this.frameTexture, FRAME_PART, 'texture', FRAME_COLOR.length);
    }
    return this.frameTexture;
  }

  /**
   * Ends a frame: starts reading the images drawn for the first time, chooses the level of the
   * others drawn, and starts the decodes they need. The images not drawn for a while are forgotten,
   * and the external files needed are asked for
   *
   * @param now - The time, as `Date.now`
   */
  endFrame(now: number): void {
    this.forgetUnused(now);
    this.openImages();
    this.makeLevels();
    if (!this.files) return;
    for (const entry of this.entries.values()) {
      if (typeof entry.src !== 'string') entry.src.need = this.needOf(entry);
    }
    this.files.endFrame();
  }

  /** Chooses the levels of the images drawn, and starts the decodes they need */
  private makeLevels(): void {
    const drawn: (ImageEntry & { content: ImageContent })[] = [];
    let heldBytes = 0;
    for (const entry of this.entries.values()) {
      heldBytes += entry.texture?.bytes ?? 0;
      if (entry.frame === this.frame && hasContent(entry)) {
        drawn.push(entry);
      } else {
        entry.target = undefined;
        entry.failure = null;
        this.dropDecoded(entry);
      }
    }
    if (drawn.length === 0) return;

    const availableBytes = this.ledger.roomBytes + heldBytes;
    const planned = drawn.map((entry) => ({
      size: entry.content.size,
      scale: entry.scale,
      // A level given up is not one the image is kept at
      current: (isGivenUp(entry) ? null : entry.target) ?? entry.texture?.level ?? null,
    }));
    const levels = planLevels(
      [...planned, ...this.listExpected()],
      availableBytes,
      this.readMaxTextureSize(),
    );
    drawn.forEach((entry, i) => {
      entry.target = levels[i];
      if (entry.failure?.level !== entry.target) entry.failure = null;
      if (entry.target === null) this.release(entry);
      // A picture of another level is still better than the frame
      else if (entry.texture && entry.decoded?.level !== entry.target) this.dropDecoded(entry);
    });
    this.keepGivenUp(drawn, availableBytes);
    this.decodeImages();
    // What waits is uploaded in the next frame, unless this one uploaded nothing and there is
    // still no room: a decode that gives some back asks for a frame then
    const waits = drawn.some(
      (entry) =>
        entry.decoded && (this.uploadedPixels > 0 || this.makeRoom(entry.decoded, entry, 0)),
    );
    if (waits) this.requestFrame();
  }

  /**
   * Whether an image drawn in the last frame is still to be drawn from another texture (an image
   * that cannot be read, one whose level was given up and one with no room are not)
   */
  get hasPendingWork(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.frame !== this.frame || entry.error || entry.target === null) continue;
      // An external file no provider gives is not waited for
      if (!this.canBeMade(entry)) continue;
      // What was decoded at another level before is still to be uploaded
      if (isGivenUp(entry) && (entry.texture || !entry.decoded)) continue;
      if (entry.target === undefined || entry.texture?.level !== entry.target) return true;
    }
    return false;
  }

  /**
   * Disposes of the resources
   *
   * A decode still in progress is dropped when it finishes (it never reaches the GL context).
   */
  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) this.release(entry);
    this.entries.clear();
    this.decoder.stop();
    if (this.frameTexture) this.deleteTexture(this.frameTexture);
    this.frameTexture = null;
  }

  /**
   * Forgets the images not drawn for a while (one drawn in this frame stays, however long ago the
   * frame before was)
   */
  private forgetUnused(now: number): void {
    for (const entry of this.entries.values()) {
      if (entry.frame === this.frame || now - entry.lastUsed < IMAGE_RETENTION_MS) continue;
      this.release(entry);
      // The failure of an image that cannot be read is remembered: it is not read again
      if (!entry.error) this.entries.delete(entry.src);
    }
  }

  private addEntry(src: ImageSource): ImageEntry {
    const entry: ImageEntry = {
      src,
      content: null,
      expectedSize: null,
      opening: false,
      turnKnown: false,
      readable: false,
      failure: null,
      // Only embedded raster images are decoded. Any other URL would make every viewer of the
      // data send a request to an outside host (the data may come from another participant).
      // The start tells: the rest, which can be long, is checked as it is read. The external
      // files are checked as they arrive.
      error:
        typeof src !== 'string' || isEmbeddedImageDataUrl(src.slice(0, 64))
          ? null
          : new Error(
              'Refused to load an image that is not an embedded PNG/JPEG/WebP/GIF data URL',
            ),
      texture: null,
      decoded: null,
      decoding: null,
      target: undefined,
      scale: 0,
      frame: this.frame,
      lastUsed: 0,
    };
    this.entries.set(src, entry);
    return entry;
  }

  /** What the content of an image drawn in this frame is still to be read or decoded for */
  private needOf(entry: ImageEntry): FileNeed {
    if (entry.frame !== this.frame || entry.error) return null;
    if (!entry.content) return 'larger';
    const { target, texture, decoded } = entry;
    if (typeof target !== 'number' || isGivenUp(entry)) return null;
    if (texture?.level === target || decoded?.level === target) return null;
    return texture && texture.level < target ? 'smaller' : 'larger';
  }

  /** Whether an image has what a texture is made of, or its file is still to arrive */
  private canBeMade({ src, decoded }: ImageEntry): boolean {
    if (typeof src === 'string' || src.blob || decoded) return true;
    return this.files?.isComing(src) === true;
  }

  /** The images drawn whose file is still to arrive, as large as they are told to be */
  private listExpected(): ImageToPlan[] {
    const expected: ImageToPlan[] = [];
    for (const entry of this.entries.values()) {
      const { frame, content, expectedSize: size, error, scale } = entry;
      if (frame !== this.frame || content || !size || error) continue;
      if (this.canBeMade(entry)) expected.push({ size, scale, current: null });
    }
    return expected;
  }

  /** Whether an image is still to be drawn, for what finishes later */
  private isHeld(entry: ImageEntry): boolean {
    return !this.disposed && this.entries.get(entry.src) === entry;
  }

  /** Marks an image as one that cannot be read, for good */
  private fail(entry: ImageEntry, error: unknown): void {
    entry.error = toError(error);
    this.release(entry);
    entry.content = null;
    this.requestFrame();
  }

  /**
   * Counts a failure to make a level of an image that was decoded before (for want of memory, for
   * one), or whose Worker ended. The level is tried again until it is given up, which lasts while
   * it is the one needed and the image is on the screen
   */
  private failLevel(entry: ImageEntry, level: number, error: unknown): void {
    const count = entry.failure?.level === level ? entry.failure.count + 1 : 1;
    entry.failure = { level, count, error: toError(error) };
    if (count >= MAX_ATTEMPTS) this.requestFrame();
  }

  /**
   * Lets the images whose level was given up, or whose file is not to be had any more, be drawn
   * from what they have, as long as the levels chosen for the others still fit beside it
   */
  private keepGivenUp(drawn: (ImageEntry & { content: ImageContent })[], available: number): void {
    const givenUp = drawn.filter((entry) => isGivenUp(entry) || !this.canBeMade(entry));
    if (givenUp.length === 0) return;
    let left = available;
    for (const { target, content } of drawn) {
      if (typeof target === 'number') left -= bytesAtLevel(content.size, target);
    }
    for (const entry of givenUp) {
      const held = entry.texture ?? entry.decoded;
      if (!held) continue;
      const { size } = entry.content;
      const planned = typeof entry.target === 'number' ? bytesAtLevel(size, entry.target) : 0;
      const more = bytesAtLevel(size, held.level) - planned;
      if (more <= left) {
        left -= Math.max(0, more);
      } else {
        this.release(entry);
        // Its frame is drawn, and the others are uploaded
        this.requestFrame();
      }
    }
  }

  // -------------------------------------------------------------------------
  // The content and the size
  // -------------------------------------------------------------------------

  /** Reads the images to be read, some at a time: making a Blob of a data URL holds the thread */
  private openImages(): void {
    const start = performance.now();
    for (const entry of this.entries.values()) {
      if (entry.content || entry.opening || entry.error || entry.frame !== this.frame) continue;
      if (typeof entry.src !== 'string' && !entry.src.blob) continue;
      if (this.openings >= MAX_OPENINGS) return;
      if (this.openings > 0 && performance.now() - start >= OPENING_BUDGET_MS) return;
      entry.opening = true;
      this.openings++;
      this.openImage(entry).finally(() => {
        entry.opening = false;
        this.openings--;
        this.openImages();
      });
    }
  }

  private async openImage(entry: ImageEntry): Promise<void> {
    try {
      const { src } = entry;
      const isEmbedded = typeof src === 'string';
      const blob = isEmbedded ? embeddedImageToBlob(src) : src.blob;
      if (!blob) return;
      const size = await readImageBlob(blob);
      if (!this.isHeld(entry)) return;
      if (!size) throw new Error('The size of the image cannot be read');
      const { width, height, mimeType } = size;
      const turned = (await readOrientation(blob)) >= 5;
      if (!this.isHeld(entry)) return;
      // Every browser turns a JPEG. The first decode tells for the others
      const isJpeg = mimeType === 'image/jpeg';
      entry.turnKnown = !turned || isJpeg;
      entry.content = {
        blob: isEmbedded ? blob : null,
        size: turned && isJpeg ? { width: height, height: width } : { width, height },
      };
      this.requestFrame();
    } catch (error) {
      if (this.isHeld(entry)) this.fail(entry, error);
    }
  }

  // -------------------------------------------------------------------------
  // The decodes
  // -------------------------------------------------------------------------

  /** Starts the decodes of the images whose level is not made, while there is room for them */
  private decodeImages(): void {
    if (this.disposed) return;
    let waitingPixels = 0;
    const wanted: {
      entry: ImageEntry;
      blob: Blob;
      size: ImageSize;
      level: number;
      grows: number;
    }[] = [];
    for (const entry of this.entries.values()) {
      const { content, target, texture, decoded } = entry;
      if (decoded) waitingPixels += decoded.bitmap.width * decoded.bitmap.height;
      if (!content || entry.error || target === null || target === undefined) continue;
      if (entry.decoding !== null || target === texture?.level || target === decoded?.level) {
        continue;
      }
      // The content of an external file let go of is asked for at the end of the frame
      const blob = contentOf(entry);
      if (isGivenUp(entry) || !blob) continue;
      const { size } = content;
      const grows = bytesAtLevel(size, target) - (texture?.bytes ?? 0);
      wanted.push({ entry, blob, size, level: target, grows });
    }
    // Those that give bytes back come first, and do not wait: the others need their room
    wanted.sort((a, b) => a.grows - b.grows);
    for (const { entry, blob, size, level, grows } of wanted) {
      if (this.decodes >= MAX_DECODES) return;
      // An image that waits decoded at another level is replaced: it adds nothing to what waits
      if (grows > 0 && !entry.decoded && waitingPixels >= FRAME_UPLOAD_PIXELS) continue;
      const pixels = size.width * size.height;
      if (this.decodes > 0 && this.decodingPixels + pixels > MAX_DECODING_PIXELS) return;
      this.decodes++;
      this.decodingPixels += pixels;
      this.decodeImage(entry, blob, size, level).finally(() => {
        this.decodes--;
        this.decodingPixels -= pixels;
        this.decodeImages();
      });
    }
  }

  private async decodeImage(
    entry: ImageEntry,
    blob: Blob,
    size: ImageSize,
    level: number,
  ): Promise<void> {
    entry.decoding = level;
    try {
      const bitmap = await this.decoder.decode(blob, optionsAtLevel(size, level, entry.turnKnown));
      entry.decoding = null;
      entry.readable = true;
      const wanted =
        this.isHeld(entry) &&
        this.checkSize(entry, bitmap, level) &&
        typeof entry.target === 'number' &&
        (level === entry.target || !(entry.texture || entry.decoded));
      if (!wanted) {
        bitmap.close();
        return;
      }
      this.dropDecoded(entry);
      entry.decoded = { bitmap, level };
      this.requestFrame();
    } catch (error) {
      entry.decoding = null;
      if (!this.isHeld(entry)) return;
      const mayBeRead = entry.readable || error instanceof DecoderEndedError;
      if (mayBeRead) this.failLevel(entry, level, error);
      else this.fail(entry, error);
    }
  }

  /**
   * Whether an image decoded has the size of its level, which is what its room was counted with
   *
   * Not every browser turns a PNG or a WebP as its EXIF orientation says. The first decode of one
   * that says so tells: if it is turned, the size is turned too, and the level chosen again.
   */
  private checkSize(entry: ImageEntry, bitmap: ImageBitmap, level: number): boolean {
    const { content } = entry;
    if (entry.turnKnown || !content) return true;
    entry.turnKnown = true;
    const { width, height } = content.size;
    if ((width - height) * (bitmap.width - bitmap.height) < 0) {
      entry.content = { blob: content.blob, size: { width: height, height: width } };
    }
    const planned = sizeAtLevel(entry.content?.size ?? content.size, level);
    if (bitmap.width === planned.width && bitmap.height === planned.height) return true;
    entry.target = undefined;
    this.requestFrame();
    return false;
  }

  // -------------------------------------------------------------------------
  // The textures
  // -------------------------------------------------------------------------

  /**
   * Uploads an image decoded, in the place of its texture. It keeps waiting when the frame has
   * uploaded enough, or while there is no room for it
   */
  private uploadDecoded(entry: ImageEntry): void {
    const { decoded } = entry;
    if (!decoded) return;
    const { width, height } = decoded.bitmap;
    const pixels = width * height;
    if (this.uploadedPixels > 0 && this.uploadedPixels + pixels > FRAME_UPLOAD_PIXELS) return;
    // An image drawn in the frame before may be drawn later in this one
    if (!this.makeRoom(decoded, entry, 1)) return;

    this.dropTexture(entry);
    entry.decoded = null;
    this.uploadedPixels += pixels;
    const bytes = mipmappedTextureBytes(width, height, 4);
    try {
      const texture = makeTexture(this.gl, this.ledger, IMAGES_PART, true, (gl) =>
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, decoded.bitmap),
      );
      if (!texture) return;
      this.ledger.record(texture, IMAGES_PART, 'texture', bytes);
      entry.texture = { texture, level: decoded.level, bytes };
      entry.failure = null;
    } catch (error) {
      this.failLevel(entry, decoded.level, error);
    } finally {
      decoded.bitmap.close();
    }
  }

  /**
   * Gives up the textures of the images not on the screen until an image decoded fits in the
   * place of the texture it has, the oldest first
   *
   * @param frames - The frames before this one an image drawn last in is still on the screen
   * @returns Whether it fits
   */
  private makeRoom({ bitmap }: DecodedLevel, { texture }: ImageEntry, frames: number): boolean {
    const bytes = mipmappedTextureBytes(bitmap.width, bitmap.height, 4) - (texture?.bytes ?? 0);
    const fits = () => bytes <= 0 || this.ledger.fits(bytes);
    if (fits()) return true;
    const offScreen = [...this.entries.values()]
      .filter((entry) => entry.texture && entry.frame < this.frame - frames)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const entry of offScreen) {
      this.dropTexture(entry);
      if (fits()) return true;
    }
    return false;
  }

  private readMaxTextureSize(): number {
    if (this.maxTextureSize === 0) {
      const max = Number(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE));
      this.maxTextureSize = Number.isFinite(max) && max > 0 ? max : 4096;
    }
    return this.maxTextureSize;
  }

  private release(entry: ImageEntry): void {
    this.dropDecoded(entry);
    this.dropTexture(entry);
  }

  private dropDecoded(entry: ImageEntry): void {
    entry.decoded?.bitmap.close();
    entry.decoded = null;
  }

  private dropTexture(entry: ImageEntry): void {
    if (entry.texture) this.deleteTexture(entry.texture.texture);
    entry.texture = null;
  }

  private deleteTexture(texture: WebGLTexture): void {
    this.ledger.release(texture);
    this.gl.deleteTexture(texture);
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** The content of an image, or null while the one of an external file is not held */
function contentOf({ src, content }: ImageEntry): Blob | null {
  return typeof src === 'string' ? (content?.blob ?? null) : src.blob;
}

/** Whether the level an image needs is no longer tried */
function isGivenUp<T extends ImageEntry>(
  entry: T,
): entry is T & { failure: NonNullable<ImageEntry['failure']> } {
  const { failure, target } = entry;
  return failure !== null && failure.count >= MAX_ATTEMPTS && failure.level === target;
}

/** Whether an image has been read, and has not failed */
function hasContent(entry: ImageEntry): entry is ImageEntry & { content: ImageContent } {
  return entry.content !== null;
}

/**
 * How an image is decoded at a level: with straight alpha and turned as its EXIF orientation says
 *
 * @param turnKnown - Whether the size is the one of the image as it is turned. Otherwise only the
 *   shorter side is given, and the browser finds the other: an image turned comes out smaller than
 *   its level, never larger
 */
function optionsAtLevel(size: ImageSize, level: number, turnKnown: boolean): ImageBitmapOptions {
  const { width, height } = sizeAtLevel(size, level);
  const shorter = width < height ? { resizeWidth: width } : { resizeHeight: height };
  const scaled = turnKnown ? { resizeWidth: width, resizeHeight: height } : shorter;
  return {
    premultiplyAlpha: 'none',
    imageOrientation: 'from-image',
    ...(level > 0 ? { ...scaled, resizeQuality: 'high' } : {}),
  };
}

/**
 * Makes an RGBA texture with the unpack state the engine's shaders expect
 *
 * The shaders output colors that are not premultiplied and read the image with its first row at
 * the top, so the upload sets `UNPACK_PREMULTIPLY_ALPHA_WEBGL` and `UNPACK_FLIP_Y_WEBGL` to
 * false explicitly instead of inheriting whatever maplibre left in the context (an `ImageBitmap`
 * does not read them: it is made straight and unflipped). The pixel store and the texture binding
 * are borrowed and given back (maplibre-coupling.md): the values found are restored after the
 * upload.
 *
 * @param part The part of the ledger the texture is recorded under when it is made (its bytes are
 *   recorded by the caller, which knows the levels it holds)
 * @param mipmap Whether to build mipmaps (for images, drawn at sizes between two levels)
 * @param store Gives the texture bound its storage
 * @returns The texture, or null when it cannot be created (a lost context)
 */
function makeTexture(
  gl: WebGL2RenderingContext,
  ledger: GpuLedger,
  part: string,
  mipmap: boolean,
  store: (gl: WebGL2RenderingContext) => void,
): WebGLTexture | null {
  const texture = gl.createTexture();
  if (!texture) return null;
  ledger.record(texture, part, 'texture');

  const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  const previousFlipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) === true;
  const previousPremultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) === true;

  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  giveStorage(gl, ledger, texture, () => store(gl));

  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (mipmap) {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  } else {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  }

  gl.bindTexture(gl.TEXTURE_2D, previousTexture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, previousFlipY);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, previousPremultiply);
  return texture;
}
