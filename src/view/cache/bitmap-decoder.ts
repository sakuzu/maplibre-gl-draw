// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * BitmapDecoder: `createImageBitmap` called in a Worker
 *
 * Not every browser decodes an image off the thread that asks for it: Safari holds the thread for
 * a tenth of a second and more for each photo. So the images are decoded in a Worker of the draw
 * instance.
 *
 * A Worker holds the content of every image given to it until it collects its garbage, which it
 * hardly ever does: it makes nothing but small objects. So a Worker is given a bounded amount of
 * them ({@link MAX_WORKER_BYTES}), and ends once it has decoded them; the next image makes another
 * one. It also ends when no image has come for a while.
 *
 * The library is not bundled and cannot name a file a Worker would load, so the script is given as
 * a `blob:` URL. A page whose Content-Security-Policy does not allow it (`worker-src blob:`), and a
 * place with no Worker, decode on the thread that asks, as before.
 */

/** What a Worker runs: a `ready`, then an answer to each image given, by its number */
const SCRIPT = `
if (typeof createImageBitmap !== 'function') throw new Error('No createImageBitmap in a Worker');
onmessage = async ({ data: { id, blob, options } }) => {
  try {
    const bitmap = await createImageBitmap(blob, options);
    postMessage({ id, bitmap }, [bitmap]);
  } catch (error) {
    postMessage({ id, message: String((error && error.message) || error) });
  }
};
postMessage('ready');
`;

/** The bytes of the images a Worker is given, after which it takes no more */
const MAX_WORKER_BYTES = 32_000_000;

/** How long a Worker with nothing to decode is kept (ms) */
const IDLE_MS = 1_000;

type Answer = 'ready' | { id: number; bitmap: ImageBitmap } | { id: number; message: string };

/** An image given to be decoded, and not decoded yet */
interface Job {
  readonly blob: Blob;
  readonly options: ImageBitmapOptions;
  resolve(bitmap: ImageBitmap | Promise<ImageBitmap>): void;
  reject(error: Error): void;
}

/** A Worker, and the images it has not decoded yet */
interface Running {
  readonly worker: Worker;
  /** The URL of its script, until it runs */
  readonly url: string;
  readonly jobs: Map<number, Job>;
  /** The bytes of the images given to it so far */
  bytes: number;
  /** Whether its script runs: a failure before it means that no Worker can be used here */
  isReady: boolean;
}

/**
 * The Worker ended before it decoded an image, which may be no fault of the image: another one
 * may have taken the memory
 *
 * @internal
 */
export class DecoderEndedError extends Error {
  override readonly name = 'DecoderEndedError';
}

/** @internal */
export class BitmapDecoder {
  /** The Worker the next image is given to */
  private current: Running | null = null;
  /** Every Worker not ended: the current one, and those that decode the last images given to them */
  private readonly workers = new Set<Running>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastId = 0;
  /** Whether a Worker cannot be used here */
  private isRefused = typeof Worker !== 'function' || typeof URL.createObjectURL !== 'function';

  /**
   * Decodes an image, as `createImageBitmap` does
   *
   * @throws {@link DecoderEndedError} (the promise rejects) when the Worker ended before
   */
  decode(blob: Blob, options: ImageBitmapOptions): Promise<ImageBitmap> {
    this.current ??= this.isRefused ? null : this.start();
    const running = this.current;
    if (!running) return createImageBitmap(blob, options);
    this.stopIdleTimer();
    running.bytes += blob.size;
    if (running.bytes >= MAX_WORKER_BYTES) this.current = null;
    return new Promise((resolve, reject) => {
      const id = ++this.lastId;
      running.jobs.set(id, { blob, options, resolve, reject });
      running.worker.postMessage({ id, blob, options });
    });
  }

  /** Ends the Workers, and what they have not decoded yet fails. A later image makes another one */
  stop(): void {
    this.stopIdleTimer();
    for (const running of [...this.workers]) {
      this.end(running, new DecoderEndedError('The decoding of the image was stopped'));
    }
  }

  private start(): Running | null {
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([SCRIPT], { type: 'text/javascript' }));
      const worker = new Worker(url);
      const running: Running = { worker, url, jobs: new Map(), bytes: 0, isReady: false };
      worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (data === 'ready') {
          running.isReady = true;
          URL.revokeObjectURL(url);
        } else this.answer(running, data);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        this.fail(running, event.message);
      };
      worker.onmessageerror = () => this.fail(running, 'an answer could not be read');
      this.workers.add(running);
      return running;
    } catch {
      // Refused by the policy of the page
      URL.revokeObjectURL(url);
      this.isRefused = true;
      return null;
    }
  }

  private answer(running: Running, answer: Exclude<Answer, 'ready'>): void {
    const { jobs } = running;
    const job = jobs.get(answer.id);
    jobs.delete(answer.id);
    if ('bitmap' in answer) {
      if (job) job.resolve(answer.bitmap);
      else answer.bitmap.close();
    } else job?.reject(new Error(answer.message));
    if (jobs.size > 0 || !this.workers.has(running)) return;
    if (running !== this.current) {
      this.end(running);
      return;
    }
    this.stopIdleTimer();
    this.idleTimer = setTimeout(() => this.end(running), IDLE_MS);
  }

  /** A Worker failed: for want of memory, say, or because its script was not let run */
  private fail(running: Running, message: string): void {
    if (!this.workers.has(running)) return;
    if (running.isReady) {
      const text = `The Worker that decodes the images failed: ${message}`;
      this.end(running, new DecoderEndedError(text));
      return;
    }
    this.isRefused = true;
    const waiting = takeAll(running.jobs);
    this.end(running);
    for (const { blob, options, resolve } of waiting) resolve(createImageBitmap(blob, options));
  }

  /** Ends a Worker; `error` is what the images it has not decoded fail with */
  private end(running: Running, error?: Error): void {
    this.workers.delete(running);
    if (this.current === running) {
      this.current = null;
      this.stopIdleTimer();
    }
    running.worker.terminate();
    if (!running.isReady) URL.revokeObjectURL(running.url);
    if (error) for (const { reject } of takeAll(running.jobs)) reject(error);
  }

  private stopIdleTimer(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

/** Takes the images out: an answer that still arrives is of none of them, and is let go of */
function takeAll(jobs: Map<number, Job>): Job[] {
  const taken = [...jobs.values()];
  jobs.clear();
  return taken;
}
