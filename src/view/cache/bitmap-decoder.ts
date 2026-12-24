// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * BitmapDecoder: `createImageBitmap` called in a Worker
 *
 * Not every browser decodes an image off the thread that asks for it: Safari holds the thread for
 * a tenth of a second and more for each photo. So the images are decoded in a Worker of the draw
 * instance, made with the first image and shared by all of them.
 *
 * The library is not bundled and cannot name a file a Worker would load, so the script is given as
 * a `blob:` URL. A page whose Content-Security-Policy does not allow it (`worker-src blob:`), and a
 * place with no Worker, decode on the thread that asks, as before.
 */

/** What the Worker runs: a `ready`, then an answer to each image given, by its number */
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
  readonly jobs: Map<number, Job>;
  /** Whether its script runs: a failure before it means that no Worker can be used here */
  isReady: boolean;
}

/** @internal */
export class BitmapDecoder {
  private running: Running | null = null;
  private lastId = 0;
  /** Whether a Worker cannot be used here */
  private isRefused = typeof Worker !== 'function' || typeof URL.createObjectURL !== 'function';

  /** Decodes an image, as `createImageBitmap` does */
  decode(blob: Blob, options: ImageBitmapOptions): Promise<ImageBitmap> {
    this.running ??= this.isRefused ? null : this.start();
    const { running } = this;
    if (!running) return createImageBitmap(blob, options);
    return new Promise((resolve, reject) => {
      const id = ++this.lastId;
      running.jobs.set(id, { blob, options, resolve, reject });
      running.worker.postMessage({ id, blob, options });
    });
  }

  /** Ends the Worker, and what it has not decoded yet fails. A later image makes another one */
  stop(): void {
    this.end(new Error('The decoding of the image was stopped'));
  }

  private start(): Running | null {
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([SCRIPT], { type: 'text/javascript' }));
      const running: Running = { worker: new Worker(url), jobs: new Map(), isReady: false };
      const release = () => URL.revokeObjectURL(url);
      running.worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (data === 'ready') {
          running.isReady = true;
          release();
        } else this.answer(running, data);
      };
      running.worker.onerror = (event) => {
        event.preventDefault();
        if (!running.isReady) release();
        if (this.running === running) this.fail(running, event.message);
      };
      return running;
    } catch {
      // Refused by the policy of the page
      URL.revokeObjectURL(url);
      this.isRefused = true;
      return null;
    }
  }

  private answer({ jobs }: Running, answer: Exclude<Answer, 'ready'>): void {
    const job = jobs.get(answer.id);
    jobs.delete(answer.id);
    if ('bitmap' in answer) {
      if (job) job.resolve(answer.bitmap);
      else answer.bitmap.close();
    } else job?.reject(new Error(answer.message));
  }

  /** The Worker failed: for want of memory, say, or because its script was not let run */
  private fail(running: Running, message: string): void {
    if (running.isReady) {
      this.end(new Error(`The Worker that decodes the images failed: ${message}`));
      return;
    }
    this.isRefused = true;
    this.running = null;
    running.worker.terminate();
    for (const { blob, options, resolve } of takeAll(running.jobs)) {
      resolve(createImageBitmap(blob, options));
    }
  }

  private end(error: Error): void {
    const { running } = this;
    if (!running) return;
    this.running = null;
    running.worker.terminate();
    for (const { reject } of takeAll(running.jobs)) reject(error);
  }
}

/** Takes the images out: an answer that still arrives is of none of them, and is let go of */
function takeAll(jobs: Map<number, Job>): Job[] {
  const taken = [...jobs.values()];
  jobs.clear();
  return taken;
}
