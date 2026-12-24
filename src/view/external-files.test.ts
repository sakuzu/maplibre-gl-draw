// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the external files: when they are asked for, what is taken of what arrives, and the
 * limits of what is held
 */

import { describe, expect, it, vi } from 'vitest';
import { settle } from '../test-support/image-decoder.js';
import { pngHeader } from '../test-support/images.js';
import { type ExternalFile, ExternalFiles, type FileSource } from './external-files.js';

/** A PNG of a number of bytes */
function png(bytes = 100, type = 'image/png'): Blob {
  return new Blob([pngHeader(64, 32), new Uint8Array(bytes - 24)], { type });
}

/** A source whose files the test gives */
function manualSource() {
  const waiting = new Map<string, (blob: Blob | undefined) => void>();
  const asked: string[] = [];
  const source: FileSource = {
    getFile(id) {
      asked.push(id);
      return new Promise((resolve) => waiting.set(id, resolve));
    },
  };
  const give = async (id: string, blob: Blob | undefined) => {
    waiting.get(id)?.(blob);
    waiting.delete(id);
    await settle();
  };
  return { source, asked, waiting, give };
}

/** Draws a frame of files, all of them needed but those left out */
function drawFrame(
  files: ExternalFiles,
  ids: readonly string[],
  isNeeded: (id: string) => boolean = () => true,
): ExternalFile[] {
  files.beginFrame();
  const drawn = ids.map((id) => files.use(id));
  for (const file of drawn) file.need = isNeeded(file.id) ? 'larger' : null;
  files.endFrame();
  return drawn;
}

/** The files held among some */
const heldOf = (drawn: ExternalFile[]) => drawn.filter((file) => file.blob).map((file) => file.id);

describe('asking for the files', () => {
  it('asks for a file drawn and needed once, outside the frame', async () => {
    const requestFrame = vi.fn();
    const files = new ExternalFiles(requestFrame);
    const { source, asked, give } = manualSource();
    files.addSource(source);
    requestFrame.mockClear();

    drawFrame(files, ['a', 'b'], (id) => id === 'a');
    expect(asked).toEqual([]);
    await settle();
    drawFrame(files, ['a', 'b'], (id) => id === 'a');
    await settle();
    expect(asked).toEqual(['a']);
    expect(files.isComing(files.use('a'))).toBe(true);

    expect(requestFrame).not.toHaveBeenCalled();
    await give('a', png());
    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(heldOf(drawFrame(files, ['a']))).toEqual(['a']);
    await settle();
    expect(asked).toEqual(['a']);
  });

  it('asks the sources in turn past those that do not have it, fail, or give no image', async () => {
    const files = new ExternalFiles(() => {});
    const asked: string[] = [];
    const source = (name: string, give: () => unknown): FileSource => ({
      getFile: (async () => {
        asked.push(name);
        return give();
      }) as FileSource['getFile'],
    });
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/svg+xml' });
    files.addSource(source('none', () => undefined));
    files.addSource({
      getFile: () => {
        asked.push('throws');
        throw new Error('offline');
      },
    });
    files.addSource(source('svg', () => svg));
    files.addSource(source('named an image', () => new Blob(['text'], { type: 'image/png' })));
    files.addSource(source('not a Blob', () => ({ dataURL: 'data:image/png;base64,AAAA' })));
    files.addSource(source('image', () => png(100, 'text/html')));
    files.addSource(source('not asked', () => png()));

    const [file] = drawFrame(files, ['a']);
    await settle();
    expect(asked).toEqual(['none', 'throws', 'svg', 'named an image', 'not a Blob', 'image']);
    // The type is the one its bytes have
    expect(file.blob?.type).toBe('image/png');
    expect(file.error).toBeNull();
  });

  it('asks for nothing, and tells of no failure, without a source', async () => {
    const files = new ExternalFiles(() => {});
    const [file] = drawFrame(files, ['a']);
    await settle();
    expect(files.isComing(file)).toBe(false);
    expect(files.takeFailure(file, 'feature')).toBeNull();

    // Nor when the last one is taken out while it is asked
    const { source, give } = manualSource();
    const remove = files.addSource(source);
    drawFrame(files, ['a']);
    await settle();
    remove();
    await give('a', undefined);
    expect(files.takeFailure(file, 'feature')).toBeNull();
    expect(files.isComing(file)).toBe(false);
  });

  it('drops what arrives after it is disposed of', async () => {
    const requestFrame = vi.fn();
    const files = new ExternalFiles(requestFrame);
    const { source, give } = manualSource();
    files.addSource(source);
    const [file] = drawFrame(files, ['a']);
    await settle();
    files.dispose();
    requestFrame.mockClear();
    await give('a', png());
    expect(file.blob).toBeNull();
    expect(requestFrame).not.toHaveBeenCalled();
  });
});

describe('a source taken out', () => {
  it('is not asked any more, also by an asking under way', async () => {
    const files = new ExternalFiles(() => {});
    const { source, give } = manualSource();
    const removed = vi.fn(async () => png());
    files.addSource(source);
    const remove = files.addSource({ getFile: removed });
    drawFrame(files, ['a']);
    await settle();
    remove();
    await give('a', undefined);
    expect(removed).not.toHaveBeenCalled();
  });

  it('leaves no failure to be told when it was the last one', async () => {
    const files = new ExternalFiles(() => {});
    const remove = files.addSource({ getFile: async () => undefined });
    const [file] = drawFrame(files, ['a']);
    await settle();
    expect(files.takeFailure(file, 'one')).not.toBeNull();
    remove();
    expect(files.takeFailure(file, 'two')).toBeNull();
  });
});

describe('a file no source gives', () => {
  it('is told once per feature until it arrives, and asked for again when told to', async () => {
    const files = new ExternalFiles(() => {});
    const { source, asked, give } = manualSource();
    files.addSource(source);
    const fail = async () => {
      drawFrame(files, ['a']);
      await settle();
      await give('a', undefined);
    };
    await fail();
    const [file] = drawFrame(files, ['a']);
    expect(file.error).toMatchObject({ code: 'notFound', details: { id: 'a' } });
    expect(files.takeFailure(file, 'one')).toBe(file.error);
    expect(files.takeFailure(file, 'one')).toBeNull();
    expect(files.takeFailure(file, 'two')).toBe(file.error);
    await settle();
    expect(asked).toEqual(['a']);

    files.clearFailures(['another']);
    drawFrame(files, ['a']);
    await settle();
    expect(asked).toEqual(['a']);

    files.clearFailures(['a']);
    await fail();
    expect(asked).toEqual(['a', 'a']);
    expect(files.takeFailure(file, 'one')).toBeNull();

    // A source added is asked as well
    files.addSource({ getFile: async () => png() });
    await fail();
    expect(asked).toEqual(['a', 'a', 'a']);
    expect(file.blob).not.toBeNull();
  });

  it('is asked for again when that is told while it is being asked for', async () => {
    const files = new ExternalFiles(() => {});
    const { source, asked, give } = manualSource();
    files.addSource(source);
    const [file] = drawFrame(files, ['a']);
    await settle();
    files.clearFailures();
    await give('a', undefined);
    expect(file.error).toBeNull();
    drawFrame(files, ['a']);
    await settle();
    expect(asked).toEqual(['a', 'a']);
    await give('a', undefined);
    expect(file.error).not.toBeNull();
  });

  it('keeps the contents held when the failures are cleared', async () => {
    const files = new ExternalFiles(() => {});
    const getFile = vi.fn(async () => png());
    files.addSource({ getFile });
    drawFrame(files, ['a']);
    await settle();
    files.clearFailures();
    expect(heldOf(drawFrame(files, ['a']))).toEqual(['a']);
    await settle();
    expect(getFile).toHaveBeenCalledTimes(1);
  });
});

describe('the limits of the files', () => {
  it('counts the files being asked for', async () => {
    const files = new ExternalFiles(() => {}, { files: 3, bytes: 1e9 });
    const { source, asked, give } = manualSource();
    files.addSource(source);
    const ids = ['a', 'b', 'c', 'd'];
    drawFrame(files, ids);
    await settle();
    expect(asked).toEqual(['a', 'b', 'c']);
    // What is held is needed: the last one waits
    await give('a', png());
    drawFrame(files, ids);
    await settle();
    expect(asked).toHaveLength(3);
    // Its texture is made: its content gives way
    const drawn = drawFrame(files, ids, (id) => id !== 'a');
    await settle();
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
    expect(heldOf(drawn)).toEqual([]);
  });

  it('gives up those not drawn first, from the one drawn least lately', async () => {
    const files = new ExternalFiles(() => {}, { files: 3, bytes: 1e9 });
    files.addSource({ getFile: async () => png() });
    for (const id of ['a', 'b', 'c']) {
      drawFrame(files, [id]);
      await settle();
    }
    const [a, d] = drawFrame(files, ['a', 'd'], (id) => id === 'd');
    await settle();
    files.beginFrame();
    expect([a, files.use('b'), files.use('c'), d].map((file) => file.blob !== null)).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });

  it('holds no more bytes than the limit, and asks again for what did not fit', async () => {
    const files = new ExternalFiles(() => {}, { files: 256, bytes: 1000 });
    const { source, asked, give } = manualSource();
    files.addSource(source);
    drawFrame(files, ['a']);
    await settle();
    await give('a', png(100));
    // Taken to be as large as the one that arrived
    drawFrame(files, ['a', 'b', 'c']);
    await settle();
    expect(asked).toEqual(['a', 'b', 'c']);
    await give('b', png(700));
    await give('c', png(250));
    let drawn = drawFrame(files, ['a', 'b', 'c']);
    expect(heldOf(drawn)).toEqual(['a', 'b']);
    await settle();
    // Its size is known now: it is not asked for in vain
    expect(asked).toHaveLength(3);
    drawn = drawFrame(files, ['a', 'b', 'c'], (id) => id === 'c');
    await settle();
    expect(asked).toEqual(['a', 'b', 'c', 'c']);
    // Only as much is given up as it takes
    expect(heldOf(drawn)).toEqual(['b']);
  });

  it('keeps what is drawn when a file no longer drawn arrives', async () => {
    const files = new ExternalFiles(() => {}, { files: 256, bytes: 1000 });
    const { source, give } = manualSource();
    files.addSource(source);
    drawFrame(files, ['a']);
    await settle();
    await give('a', png(100));
    drawFrame(files, ['a', 'late']);
    await settle();
    const drawn = drawFrame(files, ['a'], () => false);
    await give('late', png(950));
    expect(heldOf(drawn)).toEqual(['a']);
    expect(files.use('late').blob).toBeNull();
  });

  it('refuses a file larger than the limit', async () => {
    const files = new ExternalFiles(() => {}, { files: 256, bytes: 1000 });
    files.addSource({ getFile: async () => png(1001) });
    const [file] = drawFrame(files, ['a']);
    await settle();
    expect(file.error?.code).toBe('notFound');
  });

  it('gives the turn and the room to a texture to be made smaller', async () => {
    const files = new ExternalFiles(() => {}, { files: 2, bytes: 1e9 });
    const { source, asked, give } = manualSource();
    files.addSource(source);
    drawFrame(files, ['a', 'b']);
    await settle();
    await give('a', png());
    await give('b', png());
    // Both held are needed still, and give way to c, not to d
    const drawWith = (need: 'larger' | 'smaller') => {
      files.beginFrame();
      const drawn = ['a', 'b', 'd', 'c'].map((id) => files.use(id));
      for (const file of drawn) file.need = file.id === 'c' ? need : 'larger';
      files.endFrame();
      return drawn;
    };
    expect(heldOf(drawWith('larger'))).toEqual(['a', 'b']);
    expect(heldOf(drawWith('smaller'))).toEqual(['b']);
    await settle();
    expect(asked).toEqual(['a', 'b', 'c']);
  });
});
