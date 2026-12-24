// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The external files of a draw instance: the images the document names and does not hold, whose
 * content the file providers give
 *
 * There is one per instance, beside the renderers: the contents outlive the GPU resources, which
 * are made again when the style of the map changes or the context is lost.
 *
 * A file is asked for only when a texture is to be made of it (`need`, which the
 * `TextureCache` tells at the end of a frame). The contents held are within limits of their number
 * and of their bytes, which count the files being asked for as well: past them, those that are
 * not needed are let go of, and asked for again when a texture is to be made of them.
 */

import { DrawError } from '../shared/errors.js';
import { readImageBlob } from '../shared/utils/embedded-image.js';

/** The most files held and being asked for */
const MAX_FILES = 256;

/** The most bytes of the files held */
const MAX_BYTES = 128_000_000;

/** The bytes a file asked for is taken to have, before any file has arrived */
const ASSUMED_BYTES = 4_000_000;

/**
 * What gives the content of a file by its ID (`FileProvider` of the extensions)
 *
 * @internal
 */
export interface FileSource {
  getFile(id: string): Promise<Blob | undefined>;
}

/**
 * What the content of a file is needed for: a texture larger than the one there is (or the first
 * one), a smaller one, which gives GPU memory back that the others may wait for, or nothing
 *
 * @internal
 */
export type FileNeed = 'larger' | 'smaller' | null;

/**
 * A file the document names and does not hold: one object per ID, for the life of the instance
 *
 * @internal
 */
export interface ExternalFile {
  readonly id: string;
  /** The content, while it is held */
  readonly blob: Blob | null;
  /** Why no provider gave it, until it is to be asked for again */
  readonly error: DrawError | null;
  /** The texture to be made of it: set by the `TextureCache` at the end of a frame */
  need: FileNeed;
}

interface FileRecord extends ExternalFile {
  blob: Blob | null;
  error: DrawError | null;
  asking: boolean;
  /** Whether it is to be asked for again if the providers being asked do not have it */
  askAgain: boolean;
  /** The bytes of its content, once it has arrived */
  bytes: number | null;
  /** The last frame it was drawn in */
  frame: number;
  /** The features told that it failed, since its content last arrived */
  readonly toldFeatures: Set<string>;
}

/**
 * The limits of the files held
 *
 * @internal
 */
export interface ExternalFileLimits {
  files: number;
  bytes: number;
}

/**
 * The external files of a draw instance
 *
 * A frame is `beginFrame`, `use` for each file drawn, and `endFrame`, which asks for those needed.
 *
 * @internal
 */
export class ExternalFiles {
  private readonly records = new Map<string, FileRecord>();
  private readonly sources: FileSource[] = [];
  /** The files whose content is held, from the one drawn least lately */
  private readonly held = new Set<FileRecord>();
  private readonly asking = new Set<FileRecord>();
  /** The files drawn in the last frame */
  private readonly drawn = new Set<FileRecord>();
  private heldBytes = 0;
  private arrivals = 0;
  private arrivedBytes = 0;
  private frame = 0;
  private disposed = false;

  /**
   * @param requestFrame - Asks for a frame: a file has arrived, or is not to be had
   */
  constructor(
    private readonly requestFrame: () => void,
    private readonly limits: ExternalFileLimits = { files: MAX_FILES, bytes: MAX_BYTES },
  ) {}

  /**
   * Adds a source of files, asked after those added before it. The files no other gave are asked
   * for again
   *
   * @returns The function that takes it out; the contents it gave stay
   */
  addSource(source: FileSource): () => void {
    this.sources.push(source);
    this.clearFailures();
    this.requestFrame();
    return () => {
      const index = this.sources.indexOf(source);
      if (index >= 0) this.sources.splice(index, 1);
    };
  }

  /** Starts a frame */
  beginFrame(): void {
    this.frame++;
    this.drawn.clear();
  }

  /** The file of an ID, which is drawn in this frame */
  use(id: string): ExternalFile {
    let record = this.records.get(id);
    if (!record) {
      record = {
        id,
        blob: null,
        error: null,
        need: null,
        asking: false,
        askAgain: false,
        bytes: null,
        frame: 0,
        toldFeatures: new Set(),
      };
      this.records.set(id, record);
    }
    if (record.frame !== this.frame) {
      record.frame = this.frame;
      this.drawn.add(record);
      if (this.held.delete(record)) this.held.add(record);
    }
    return record;
  }

  /**
   * Ends a frame: asks for the files drawn in it that are needed, as far as the limits allow. Those
   * of the textures to be made smaller come first: the others may wait for the memory they give back
   */
  endFrame(): void {
    if (this.sources.length === 0 || this.disposed) return;
    if (this.askFor('smaller')) this.askFor('larger');
  }

  /** Asks for the files needed for something. Returns whether there was room for all of them */
  private askFor(need: FileNeed): boolean {
    for (const record of this.drawn) {
      if (record.need !== need || record.blob || record.asking || record.error) continue;
      // The next ones wait too, or a large file would never have its turn
      if (!this.makeRoom(record, this.expectedBytes(record), this.expectedOfAsking())) return false;
      this.ask(record);
    }
    return true;
  }

  /** Whether the content of a file that is not held is still to arrive */
  isComing(file: ExternalFile): boolean {
    return !file.error && (this.sources.length > 0 || this.records.get(file.id)?.asking === true);
  }

  /**
   * The failure of a file to tell of a feature that draws it, or null when it did not fail or the
   * feature was told already since the content last arrived
   */
  takeFailure(file: ExternalFile, featureId: string): DrawError | null {
    const told = this.records.get(file.id)?.toldFeatures;
    if (!file.error || !told || told.has(featureId) || this.sources.length === 0) return null;
    told.add(featureId);
    return file.error;
  }

  /**
   * Forgets the failures, so that the files are asked for again when they are drawn. The contents
   * held stay
   *
   * @param ids - The files; every file when it is left out
   */
  clearFailures(ids?: Iterable<string>): void {
    const clear = (record: FileRecord | undefined): void => {
      if (!record) return;
      record.error = null;
      if (record.asking) record.askAgain = true;
    };
    if (ids) for (const id of ids) clear(this.records.get(id));
    else for (const record of this.records.values()) clear(record);
  }

  /** Lets go of everything. What arrives afterwards is dropped */
  dispose(): void {
    this.disposed = true;
    this.records.clear();
    this.held.clear();
    this.drawn.clear();
    this.heldBytes = 0;
  }

  private ask(record: FileRecord): void {
    record.asking = true;
    record.askAgain = false;
    this.asking.add(record);
    this.findContent(record.id).then((found) => {
      record.asking = false;
      this.asking.delete(record);
      if (this.disposed) return;
      if (found instanceof Blob) this.receive(record, found);
      else if (!record.askAgain && this.sources.length > 0) record.error = found;
      this.requestFrame();
    });
  }

  /** Asks the sources in turn, until one gives an image */
  private async findContent(id: string): Promise<Blob | DrawError> {
    // The sources are code of the application: they do not run while the map is drawn
    await Promise.resolve();
    let cause: unknown;
    for (const source of [...this.sources]) {
      if (this.disposed) break;
      // Taken out while another was asked
      if (!this.sources.includes(source)) continue;
      try {
        const given: unknown = await source.getFile(id);
        if (given === undefined) continue;
        return await this.checkContent(given);
      } catch (error) {
        cause = error;
      }
    }
    return new DrawError('notFound', `No file provider has the file ${JSON.stringify(id)}`, {
      id,
      ...(cause !== undefined && { cause }),
    });
  }

  /** The content given, with the type its bytes have; throws when it cannot be used */
  private async checkContent(given: unknown): Promise<Blob> {
    if (!(given instanceof Blob)) throw new TypeError('The content of a file must be a Blob');
    if (given.size > this.limits.bytes) throw new Error('The file is too large to be held');
    const info = await readImageBlob(given);
    if (!info) throw new Error('The file is not a PNG, JPEG, WebP or GIF image');
    return given.type === info.mimeType ? given : given.slice(0, given.size, info.mimeType);
  }

  /** Holds the content of a file. With no room for it, it is asked for again when there is */
  private receive(record: FileRecord, blob: Blob): void {
    this.arrivals++;
    this.arrivedBytes += blob.size;
    record.bytes = blob.size;
    record.toldFeatures.clear();
    if (!this.makeRoom(record, blob.size, 0)) return;
    record.blob = blob;
    this.held.add(record);
    this.heldBytes += blob.size;
  }

  private expectedBytes(record: FileRecord): number {
    const typical = this.arrivals > 0 ? this.arrivedBytes / this.arrivals : ASSUMED_BYTES;
    return record.bytes ?? Math.min(typical, this.limits.bytes);
  }

  private expectedOfAsking(): number {
    let bytes = 0;
    for (const record of this.asking) bytes += this.expectedBytes(record);
    return bytes;
  }

  /**
   * Lets go of the contents not needed until a file fits, first those not drawn in the last frame,
   * from the one drawn least lately. For a texture to be made smaller, the contents that wait to
   * be made into larger ones are let go of too: they may wait for its memory. Nothing is let go of
   * when it would not fit even then
   *
   * @param record - The file; the content of one drawn is not given up for one that is not
   * @param bytes - The bytes it is to have
   * @param reservedBytes - The bytes kept for the files being asked for
   * @returns Whether it fits
   */
  private makeRoom(record: FileRecord, bytes: number, reservedBytes: number): boolean {
    let files = this.held.size + this.asking.size + 1 - this.limits.files;
    let excess = this.heldBytes + reservedBytes + bytes - this.limits.bytes;
    if (files <= 0 && excess <= 0) return true;

    const isDrawn = (other: FileRecord) => other.frame === this.frame;
    const given: FileRecord[] = [];
    const giveUp = (isCandidate: (other: FileRecord) => boolean): boolean => {
      for (const other of this.held) {
        if (files <= 0 && excess <= 0) break;
        if (!isCandidate(other)) continue;
        given.push(other);
        files--;
        excess -= other.blob?.size ?? 0;
      }
      return files <= 0 && excess <= 0;
    };
    const fits =
      giveUp((other) => !isDrawn(other)) ||
      (isDrawn(record) && giveUp((other) => isDrawn(other) && !other.need)) ||
      (isDrawn(record) &&
        record.need === 'smaller' &&
        giveUp((other) => isDrawn(other) && other.need === 'larger'));
    if (fits) for (const other of given) this.letGo(other);
    return fits;
  }

  private letGo(record: FileRecord): void {
    this.held.delete(record);
    this.heldBytes -= record.blob?.size ?? 0;
    record.blob = null;
  }
}
