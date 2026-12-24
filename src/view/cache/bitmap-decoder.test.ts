// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for BitmapDecoder, on a Worker played by the test: there is none in Node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BitmapDecoder } from './bitmap-decoder.js';

interface Request {
  id: number;
  blob: Blob;
  options: ImageBitmapOptions;
}

const workers: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  readonly asked: Request[] = [];
  terminated = false;
  constructor(readonly url: string) {
    workers.push(this);
  }
  postMessage(request: Request): void {
    this.asked.push(request);
  }
  terminate(): void {
    this.terminated = true;
  }
  tell(data: unknown): void {
    this.onmessage?.({ data });
  }
  crash(message: string): void {
    this.onerror?.({ message, preventDefault: () => {} });
  }
}

const IMAGE = new Blob(['image'], { type: 'image/webp' });
const OPTIONS: ImageBitmapOptions = { resizeWidth: 2, resizeHeight: 1 };
const bitmap = (name: string) => ({ name, close: vi.fn() }) as unknown as ImageBitmap;
const HERE = bitmap('here');

const decodeHere = vi.fn(async (_blob: Blob, _options?: ImageBitmapOptions) => HERE);
const revoke = vi.fn();

beforeEach(() => {
  workers.length = 0;
  decodeHere.mockClear();
  revoke.mockClear();
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('createImageBitmap', decodeHere);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:script');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('BitmapDecoder', () => {
  it('decodes in one Worker, made with the first image, and gives each its own answer', async () => {
    const decoder = new BitmapDecoder();
    expect(workers).toHaveLength(0);
    const first = decoder.decode(IMAGE, OPTIONS);
    const second = decoder.decode(IMAGE, {});
    expect(workers).toHaveLength(1);
    const [worker] = workers;
    expect(worker.asked.map(({ blob, options }) => [blob, options])).toEqual([
      [IMAGE, OPTIONS],
      [IMAGE, {}],
    ]);
    worker.tell('ready');
    expect(revoke).toHaveBeenCalledWith('blob:script');
    const [a, b] = [bitmap('a'), bitmap('b')];
    worker.tell({ id: worker.asked[1].id, bitmap: b });
    worker.tell({ id: worker.asked[0].id, bitmap: a });
    expect(await first).toBe(a);
    expect(await second).toBe(b);
    expect(decodeHere).not.toHaveBeenCalled();
  });

  it('fails for an image that cannot be decoded, and goes on with the others', async () => {
    const decoder = new BitmapDecoder();
    const first = decoder.decode(IMAGE, OPTIONS);
    const second = decoder.decode(IMAGE, OPTIONS);
    const [worker] = workers;
    worker.tell('ready');
    worker.tell({ id: worker.asked[0].id, message: 'not an image' });
    await expect(first).rejects.toThrow('not an image');
    const made = bitmap('made');
    worker.tell({ id: worker.asked[1].id, bitmap: made });
    expect(await second).toBe(made);
  });

  it('decodes here, from then on, when the script of the Worker is not let run', async () => {
    const decoder = new BitmapDecoder();
    const waiting = [decoder.decode(IMAGE, OPTIONS), decoder.decode(IMAGE, OPTIONS)];
    workers[0].crash('refused by the policy');
    expect(await Promise.all(waiting)).toEqual([HERE, HERE]);
    expect(decodeHere).toHaveBeenCalledWith(IMAGE, OPTIONS);
    expect(workers[0].terminated).toBe(true);
    expect(await decoder.decode(IMAGE, OPTIONS)).toBe(HERE);
    expect(workers).toHaveLength(1);
  });

  it('decodes here where a Worker cannot be made', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('SecurityError');
        }
      },
    );
    const decoder = new BitmapDecoder();
    expect(await decoder.decode(IMAGE, OPTIONS)).toBe(HERE);
    expect(revoke).toHaveBeenCalledWith('blob:script');
    vi.stubGlobal('Worker', undefined);
    expect(await new BitmapDecoder().decode(IMAGE, OPTIONS)).toBe(HERE);
  });

  it('fails for what waits when a running Worker fails, and makes another for the next image', async () => {
    const decoder = new BitmapDecoder();
    const waiting = decoder.decode(IMAGE, OPTIONS);
    workers[0].tell('ready');
    workers[0].crash('out of memory');
    await expect(waiting).rejects.toThrow('failed');
    expect(workers[0].terminated).toBe(true);
    expect(decodeHere).not.toHaveBeenCalled();
    const next = decoder.decode(IMAGE, OPTIONS);
    expect(workers).toHaveLength(2);
    const made = bitmap('made');
    workers[1].tell('ready');
    workers[1].tell({ id: workers[1].asked[0].id, bitmap: made });
    expect(await next).toBe(made);
  });

  it('decodes the images of a Worker that failed one at a time, so that only the cause fails', async () => {
    const images = ['a', 'b', 'bad', 'c'].map((name) => new Blob([name]));
    const decoder = new BitmapDecoder();
    const settled = Promise.allSettled(images.map((image) => decoder.decode(image, OPTIONS)));
    workers[0].tell('ready');
    workers[0].crash('out of memory');
    // An image given meanwhile is in none of their Workers
    const other = decoder.decode(IMAGE, OPTIONS);
    const shared = workers[2];
    expect(shared.asked.map(({ blob }) => blob)).toEqual([IMAGE]);
    shared.tell('ready');
    shared.tell({ id: shared.asked[0].id, bitmap: HERE });
    expect(await other).toBe(HERE);
    for (const image of images) {
      const running = workers.filter((worker) => !worker.terminated && worker !== shared);
      expect(running).toHaveLength(1);
      const [worker] = running;
      expect(worker.asked.map(({ blob }) => blob)).toEqual([image]);
      worker.tell('ready');
      if (image === images[2]) worker.crash('out of memory');
      else worker.tell({ id: worker.asked[0].id, bitmap: HERE });
    }
    expect((await settled).map(({ status }) => status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
    decoder.stop();
    expect(workers).toHaveLength(6);
    expect(workers.every(({ terminated }) => terminated)).toBe(true);
    expect(decodeHere).not.toHaveBeenCalled();
  });

  it('decodes here the images of a Worker that failed when no other one starts', async () => {
    const start = () => {
      const decoder = new BitmapDecoder();
      const all = Promise.all([1, 2, 3].map(() => decoder.decode(IMAGE, OPTIONS)));
      workers[0].tell('ready');
      return all;
    };
    const all = start();
    for (let i = 0; i < 4; i++) workers[i].crash('no memory');
    expect(await all).toEqual([HERE, HERE, HERE]);
    expect(workers).toHaveLength(4);
    workers.length = 0;
    const refused = start();
    const [first] = workers;
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('no memory');
        }
      },
    );
    first.crash('no memory');
    expect(await refused).toEqual([HERE, HERE, HERE]);
  });

  it('tries the last image of a Worker again when it was given others before', async () => {
    const decoder = new BitmapDecoder();
    const first = decoder.decode(IMAGE, OPTIONS);
    const last = decoder.decode(IMAGE, OPTIONS);
    workers[0].tell('ready');
    workers[0].tell({ id: workers[0].asked[0].id, bitmap: HERE });
    workers[0].crash('out of memory');
    workers[1].tell('ready');
    workers[1].tell({ id: workers[1].asked[0].id, bitmap: HERE });
    expect(await Promise.all([first, last])).toEqual([HERE, HERE]);
  });

  it('uses Workers when one starts after another did not', async () => {
    const photo = { size: 32_000_000 } as Blob;
    const decoder = new BitmapDecoder();
    const all = [decoder.decode(photo, OPTIONS), decoder.decode(photo, OPTIONS)];
    workers[1].crash('no memory');
    workers[0].tell('ready');
    workers[0].tell({ id: workers[0].asked[0].id, bitmap: HERE });
    await Promise.all(all);
    const next = decoder.decode(photo, OPTIONS);
    expect(workers).toHaveLength(3);
    workers[2].tell({ id: workers[2].asked[0].id, bitmap: HERE });
    await next;
  });

  it('fails for the images to be decoded one at a time when it is stopped', async () => {
    const decoder = new BitmapDecoder();
    const settled = Promise.allSettled([1, 2, 3].map(() => decoder.decode(IMAGE, OPTIONS)));
    workers[0].tell('ready');
    workers[0].crash('out of memory');
    decoder.stop();
    expect((await settled).map(({ status }) => status)).toEqual(Array(3).fill('rejected'));
    expect(workers).toHaveLength(2);
    expect(workers[1].terminated).toBe(true);
  });

  it('goes on with Workers after one that did not start, when one ran before', async () => {
    const photo = { size: 32_000_000 } as Blob;
    const decoder = new BitmapDecoder();
    const first = decoder.decode(photo, OPTIONS);
    workers[0].tell('ready');
    workers[0].tell({ id: workers[0].asked[0].id, bitmap: bitmap('first') });
    await first;
    const second = decoder.decode(IMAGE, OPTIONS);
    workers[1].crash('no memory');
    expect(await second).toBe(HERE);
    const third = decoder.decode(IMAGE, OPTIONS);
    expect(workers).toHaveLength(3);
    workers[2].tell({ id: workers[2].asked[0].id, bitmap: HERE });
    await third;
    decoder.stop();
  });

  it('gives a Worker 32,000,000 bytes at most, and ends it once it has decoded them', async () => {
    const photo = { size: 20_000_000 } as Blob;
    const decoder = new BitmapDecoder();
    const waiting = [1, 2, 3].map(() => decoder.decode(photo, OPTIONS));
    expect(workers.map(({ asked }) => asked.length)).toEqual([2, 1]);
    const [full, next] = workers;
    full.tell('ready');
    full.tell({ id: full.asked[0].id, bitmap: HERE });
    expect(full.terminated).toBe(false);
    full.tell({ id: full.asked[1].id, bitmap: HERE });
    expect(full.terminated).toBe(true);
    expect(next.terminated).toBe(false);
    next.tell('ready');
    next.tell({ id: next.asked[0].id, bitmap: HERE });
    expect(await Promise.all(waiting)).toEqual([HERE, HERE, HERE]);
    decoder.stop();
    expect(next.terminated).toBe(true);
  });

  it('ends a Worker that has had nothing to decode for a second', async () => {
    vi.useFakeTimers();
    const decoder = new BitmapDecoder();
    const decode = () => {
      const waiting = decoder.decode(IMAGE, OPTIONS);
      const worker = workers[workers.length - 1];
      worker.tell('ready');
      return {
        worker,
        waiting,
        finish: () => worker.tell({ id: worker.asked.at(-1)?.id, bitmap: HERE }),
      };
    };
    const first = decode();
    vi.advanceTimersByTime(5_000);
    expect(first.worker.terminated).toBe(false);
    first.finish();
    vi.advanceTimersByTime(900);
    const second = decode();
    expect(second.worker).toBe(first.worker);
    vi.advanceTimersByTime(900);
    second.finish();
    vi.advanceTimersByTime(999);
    expect(first.worker.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(first.worker.terminated).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const third = decode();
    expect(workers).toHaveLength(2);
    third.finish();
    decoder.stop();
  });

  it('fails for what waits when an answer cannot be read', async () => {
    const waiting = new BitmapDecoder().decode(IMAGE, OPTIONS);
    workers[0].tell('ready');
    workers[0].onmessageerror?.();
    await expect(waiting).rejects.toThrow('failed');
    expect(workers[0].terminated).toBe(true);
  });

  it('lets go of the script when it is stopped before the Worker runs', async () => {
    const decoder = new BitmapDecoder();
    const waiting = decoder.decode(IMAGE, OPTIONS);
    decoder.stop();
    await expect(waiting).rejects.toThrow('stopped');
    expect(revoke).toHaveBeenCalledWith('blob:script');
  });

  it('ends the Worker when it is stopped, and closes what still arrives', async () => {
    const decoder = new BitmapDecoder();
    decoder.stop();
    const waiting = decoder.decode(IMAGE, OPTIONS);
    const [worker] = workers;
    worker.tell('ready');
    decoder.stop();
    expect(worker.terminated).toBe(true);
    await expect(waiting).rejects.toThrow('stopped');
    const late = bitmap('late');
    worker.tell({ id: worker.asked[0].id, bitmap: late });
    expect(late.close).toHaveBeenCalled();
  });
});
