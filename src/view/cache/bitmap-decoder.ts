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
 * A Worker that fails while it runs (for want of memory, say) takes every image it was decoding with
 * it, and does not tell which one was the cause. Those are decoded again one at a time, each in a
 * Worker of its own, so that only the image that ends its own Worker fails.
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
  /** The number of images given to it so far */
  given: number;
  /** The bytes of them */
  bytes: number;
  /** Whether its script runs: a failure before it means that no Worker can be used here */
  isReady: boolean;
}

/** @internal */
export class BitmapDecoder {
  /** The Worker the next image is given to */
  private current: Running | null = null;
  /** Every Worker not ended: the current one, and those that decode the last images given to them */
  private readonly workers = new Set<Running>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastId = 0;
  /** The images of a Worker that failed, to be decoded one at a time */
  private suspects: Job[] = [];
  /** The Worker that decodes one of them */
  private alone: Running | null = null;
  /** Whether a Worker ran here once: a later one that cannot start is not refused by the page */
  private hasRun = false;
  /** Whether a Worker cannot be used here */
  private isRefused = typeof Worker !== 'function' || typeof URL.createObjectURL !== 'function';

  /** Decodes an image, as `createImageBitmap` does */
  decode(blob: Blob, options: ImageBitmapOptions): Promise<ImageBitmap> {
    this.current ??= this.isRefused ? null : this.start();
    const running = this.current;
    if (!running) return createImageBitmap(blob, options);
    this.stopIdleTimer();
    running.bytes += blob.size;
    if (running.bytes >= MAX_WORKER_BYTES) this.current = null;
    return new Promise((resolve, reject) => {
      this.give(running, { blob, options, resolve, reject });
    });
  }

  /** Ends the Workers, and what they have not decoded yet fails. A later image makes another one */
  stop(): void {
    this.stopIdleTimer();
    const waiting = this.suspects.splice(0);
    for (const running of [...this.workers]) {
      waiting.push(...takeAll(running.jobs));
      this.end(running);
    }
    for (const { reject } of waiting) reject(new Error('The decoding of the image was stopped'));
  }

  private give(running: Running, job: Job): void {
    const id = ++this.lastId;
    running.given += 1;
    running.jobs.set(id, job);
    running.worker.postMessage({ id, blob: job.blob, options: job.options });
  }

  private start(): Running | null {
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([SCRIPT], { type: 'text/javascript' }));
      const worker = new Worker(url);
      const running: Running = { worker, url, jobs: new Map(), given: 0, bytes: 0, isReady: false };
      worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (data === 'ready') {
          running.isReady = true;
          this.hasRun = true;
          this.isRefused = false;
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
      // Refused by the policy of the page, unless one ran before
      URL.revokeObjectURL(url);
      this.isRefused = !this.hasRun;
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
      this.decodeSuspect();
      return;
    }
    this.stopIdleTimer();
    this.idleTimer = setTimeout(() => this.end(running), IDLE_MS);
  }

  /** A Worker failed: for want of memory, say, or because its script was not let run */
  private fail(running: Running, message: string): void {
    if (!this.workers.has(running)) return;
    const jobs = takeAll(running.jobs);
    if (!running.isReady) {
      this.isRefused = !this.hasRun;
      for (const job of jobs) decodeHere(job);
    } else if (running.given === 1) {
      const error = new Error(`The Worker that decodes the image failed: ${message}`);
      for (const { reject } of jobs) reject(error);
    } else this.suspects.push(...jobs);
    this.end(running);
    this.decodeSuspect();
  }

  /** Decodes the next image of a Worker that failed, once the one before is done */
  private decodeSuspect(): void {
    while (!this.alone) {
      const job = this.suspects.shift();
      if (!job) return;
      this.alone = this.start();
      if (this.alone) this.give(this.alone, job);
      else decodeHere(job);
    }
  }

  private end(running: Running): void {
    this.workers.delete(running);
    if (this.current === running) {
      this.current = null;
      this.stopIdleTimer();
    }
    if (this.alone === running) this.alone = null;
    running.worker.terminate();
    if (!running.isReady) URL.revokeObjectURL(running.url);
  }

  private stopIdleTimer(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

/** Decodes an image on the thread that asks */
function decodeHere({ blob, options, resolve }: Job): void {
  resolve(createImageBitmap(blob, options));
}

/** Takes the images out: an answer that still arrives is of none of them, and is let go of */
function takeAll(jobs: Map<number, Job>): Job[] {
  const taken = [...jobs.values()];
  jobs.clear();
  return taken;
}
