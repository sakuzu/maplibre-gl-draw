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
    await expect(waiting).rejects.toThrow('out of memory');
    expect(workers[0].terminated).toBe(true);
    expect(decodeHere).not.toHaveBeenCalled();
    const next = decoder.decode(IMAGE, OPTIONS);
    expect(workers).toHaveLength(2);
    const made = bitmap('made');
    workers[1].tell('ready');
    workers[1].tell({ id: workers[1].asked[0].id, bitmap: made });
    expect(await next).toBe(made);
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
