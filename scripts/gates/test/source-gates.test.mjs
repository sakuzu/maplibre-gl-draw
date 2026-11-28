// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import { check as checkState } from '../module-state.mjs';
import { check as checkWrites } from '../store-writes.mjs';
import { cleanUp, tree, write } from './fixture.mjs';

afterEach(cleanUp);

describe('the gate of the module state', () => {
  const base = () =>
    tree({
      'scripts/gates/module-state-allowed.json': {
        state: [{ file: 'src/shared/utils/id.ts', name: 'pool', kind: 'let', reason: 'shared' }],
      },
      'src/shared/utils/id.ts': 'let pool = 0;\nexport const next = () => ++pool;\n',
      'src/view/draw.ts':
        "const KINDS: readonly string[] = ['a', 'b'];\nexport function draw() {\n  const cache = new Map();\n  return [KINDS, cache];\n}\n",
      'src/view/draw.test.ts': 'const seen = new Set();\nexport { seen };\n',
    });

  it('passes on the allowed state, the state inside a function, and the tests', () => {
    expect(checkState({ root: base() }).errors).toEqual([]);
  });

  it('fails on a cache at the top level of a module', () => {
    const root = base();
    write(root, {
      'src/geometry/memo.ts':
        'const cache = new Map();\nexport const get = (k: string) => cache.get(k);\n',
    });
    expect(checkState({ root }).errors.join('\n')).toContain(
      'src/geometry/memo.ts:1: module state new Map cache',
    );
  });

  it('fails on a top-level let and on a set of instances', () => {
    const root = base();
    write(root, {
      'src/api/impl/memory.ts':
        'let total = 0;\nconst instances = new Set<object>();\nexport { total, instances };\n',
    });
    const e = checkState({ root }).errors.join('\n');
    expect(e).toContain('module state let total');
    expect(e).toContain('module state new Set instances');
  });

  it('fails on a top-level array and an object, but not on a literal written as const or a string', () => {
    const root = base();
    write(root, {
      'src/modes/order.ts':
        "const order: string[] = [];\nconst NAMES = ['a', 'b'] as const;\nconst LOOK = { width: 1 };\nconst NAME = 'a';\nexport { order, NAMES, LOOK, NAME };\n",
    });
    const e = checkState({ root }).errors.join('\n');
    expect(e).toContain('src/modes/order.ts:1: module state array order');
    expect(e).not.toContain('NAMES');
    expect(e).toContain('src/modes/order.ts:3: module state object LOOK');
    expect(e).not.toMatch(/ NAME$/m);
  });

  it('passes on tables of constants whose type annotation is read-only', () => {
    const root = base();
    write(root, {
      'src/shared/tables.ts': [
        "const KINDS: ReadonlySet<string> = new Set(['a', 'b']);",
        "const SIZES: ReadonlyMap<string, number> = new Map([['a', 1]]);",
        "const ORDER: ReadonlyArray<string> = ['a', 'b'];",
        "const EDGES: readonly string[] = ['top', 'left'];",
        'export { KINDS, SIZES, ORDER, EDGES };',
        '',
      ].join('\n'),
    });
    expect(checkState({ root }).errors).toEqual([]);
  });

  it('still fails on a read-only annotation over a let, and on a mutable annotation over a const', () => {
    const root = base();
    write(root, {
      'src/shared/tables.ts':
        "let KINDS: ReadonlySet<string> = new Set(['a']);\nconst SIZES: Map<string, number> = new Map();\nconst SEEN = new Set<string>() as ReadonlySet<string>;\nexport { KINDS, SIZES, SEEN };\n",
    });
    const e = checkState({ root }).errors.join('\n');
    expect(e).toContain('module state let KINDS');
    expect(e).toContain('module state new Map SIZES');
    expect(e).toContain('module state new Set SEEN');
  });

  it('fails on an object, the result of a call, a regular expression with g, a static field and a let in an if', () => {
    const root = base();
    write(root, {
      'src/view/memory.ts': [
        'const leaked = { bytes: 0, objects: 0 };',
        'function makeTable(): { count: number } {',
        '  return { count: 0 };',
        '}',
        'const table = makeTable();',
        'const WORDS = /\\w+/g;',
        'const STICKY = /a/y;',
        'export class Builder {',
        '  private static nextId = 1;',
        '  static readonly make = () => new Builder();',
        '  readonly id = Builder.nextId++;',
        '}',
        "if (typeof window !== 'undefined') {",
        '  let seen = 0;',
        '  seen++;',
        '}',
        'try {',
        '  var tried = 1;',
        '} catch {}',
        'for (let round = 0; round < 1; round++) {}',
        'export { leaked, table, WORDS, STICKY, tried };',
        '',
      ].join('\n'),
    });
    const e = checkState({ root }).errors.join('\n');
    expect(e).toContain('src/view/memory.ts:1: module state object leaked');
    expect(e).toContain('src/view/memory.ts:5: module state call table');
    expect(e).toContain('src/view/memory.ts:6: module state regex WORDS');
    expect(e).toContain('src/view/memory.ts:7: module state regex STICKY');
    expect(e).toContain('src/view/memory.ts:9: module state static Builder.nextId');
    expect(e).not.toContain('Builder.make');
    expect(e).toContain('src/view/memory.ts:14: module state let seen');
    expect(e).toContain('src/view/memory.ts:18: module state var tried');
    expect(e).toContain('src/view/memory.ts:20: module state let round');
  });

  it('passes on frozen tables, literals written as const, read-only types, plain expressions and calls that make no object', () => {
    const root = base();
    write(root, {
      'src/shared/utils/deep-freeze.ts':
        'export function deepFreeze<T>(value: T): T {\n  return Object.freeze(value);\n}\n',
      'src/view/tables.ts': [
        "import { deepFreeze } from '../shared/utils/deep-freeze.js';",
        'const FROZEN = Object.freeze({ width: 1 });',
        'const DEEP = deepFreeze({ line: { width: 1 }, dash: [4, 2] });',
        'const LOOK = { width: 1 } as const;',
        "const KINDS: ReadonlySet<string> = new Set(['a']);",
        'const SIZES: ReadonlyMap<string, number> = new Map();',
        "const EDGES: readonly string[] = ['top'];",
        'const DATA_URL = /^data:([^;,]+)/i;',
        "const PREFIX: string = String('a');",
        'const LIMIT = Math.max(1, 2);',
        "const KEY = Symbol('key');",
        'const make = (n: number) => () => n;',
        'const next = make(1);',
        'export { FROZEN, DEEP, LOOK, KINDS, SIZES, EDGES, DATA_URL, PREFIX, LIMIT, KEY, next };',
        '',
      ].join('\n'),
    });
    expect(checkState({ root }).errors).toEqual([]);
  });

  it('still fails on a Readonly<...> annotation, which makes only the first level read-only', () => {
    const root = base();
    write(root, {
      'src/view/look.ts':
        'const LOOK: Readonly<{ dash: number[] }> = { dash: [] };\nexport { LOOK };\n',
    });
    expect(checkState({ root }).errors.join('\n')).toContain(
      'src/view/look.ts:1: module state object LOOK',
    );
  });

  it('fails on a row without a reason and on a row with another reason, and passes on the five reasons', () => {
    const rows = (reasons) =>
      reasons.map((reason, i) => ({
        file: 'src/view/state.ts',
        name: `v${i}`,
        kind: 'let',
        ...(reason === undefined ? {} : { reason }),
      }));
    const file = (n) => `${Array.from({ length: n }, (_, i) => `let v${i} = 0;`).join('\n')}\n`;
    const five = ['scratch', 'pure-cache', 'instance-key', 'shared', 'fixed'];
    const ok = tree({
      'scripts/gates/module-state-allowed.json': { state: rows(five) },
      'src/view/state.ts': file(5),
    });
    expect(checkState({ root: ok }).errors).toEqual([]);

    const bad = tree({
      'scripts/gates/module-state-allowed.json': { state: rows([undefined, 'cache']) },
      'src/view/state.ts': file(2),
    });
    const e = checkState({ root: bad }).errors.join('\n');
    expect(e).toContain('without one of the reasons');
    expect(e).toContain('src/view/state.ts v0 null');
    expect(e).toContain('src/view/state.ts v1 "cache"');
  });

  it('fails on an allowed row that is no longer there', () => {
    const root = base();
    write(root, { 'src/shared/utils/id.ts': 'export const next = () => 1;\n' });
    expect(checkState({ root }).errors.join('\n')).toContain('no longer module state');
  });
});

describe('the gate of the uses of the Store', () => {
  /** The Store, the layer over it and the parts of a small library */
  const STORE = `export interface StoreView {
  getFeature(id: string): string | undefined;
  subscribe(listener: () => void): () => void;
}
export interface Store extends StoreView {
  updateFeature(id: string, name: string): boolean;
  transact<T>(fn: () => T): T;
}
`;
  const ACCESS = `export interface DocumentAccess {
  getFeature(id: string): string | undefined;
  updateFeature(id: string, name: string): boolean;
  subscribe(listener: () => void): () => void;
  transact<T>(fn: () => T): T;
}
`;
  const base = () =>
    tree({
      'scripts/gates/store-write-files.json': {
        types: { 'src/store/store.ts': ['Store', 'StoreView'] },
        files: ['src/api/impl/document-access.ts'],
        folders: ['src/store/', 'src/store/memory/'],
        writerFolders: ['src/store/', 'src/store/memory/'],
        writers: ['src/api/impl/document-access.ts'],
        writeMembers: ['updateFeature', 'transact'],
      },
      'src/store/store.ts': STORE,
      'src/store/document-access.ts': ACCESS,
      'src/store/memory.ts': `import type { Store } from './store.js';
export const self = (store: Store) => store.updateFeature('a', 'b');
`,
      'src/store/memory/bus.ts': `import type { Store } from '../store.js';
export const listen = (store: Store) => store.subscribe(() => {});
`,
      'src/api/impl/document-access.ts': `import type { DocumentAccess } from '../../store/document-access.js';
import type { Store } from '../../store/store.js';
export function createDocumentAccess(store: Store): DocumentAccess {
  return {
    getFeature: (id) => store.getFeature(id),
    updateFeature: (id, name) => store.updateFeature(id, name),
    subscribe: (listener) => store.subscribe(listener),
    transact: (fn) => store.transact(fn),
  };
}
`,
      // A part that goes through the layer, under the name the Store had
      'src/modes/select/drag.ts': `import type { DocumentAccess } from '../../store/document-access.js';
export class Drag {
  constructor(private readonly store: DocumentAccess) {}
  run(deps: { store: DocumentAccess }): void {
    this.store.transact(() => deps.store.updateFeature('a', this.store.getFeature('a') ?? ''));
    deps.store.subscribe(() => {});
  }
}
`,
      // The store of something else, whatever its name
      'src/view/tiles.ts': `interface Store { transact(): void }
export const t = (o: { tileStore: Store; store: Store }) => { o.tileStore.transact(); o.store.transact(); };
`,
    });

  /** A part that holds the Store itself (a type of the Store), passes it on and calls nothing */
  const passes = `import type { Store } from '../../store/store.js';
export const hold = (store: Store): { store: Store } => ({ store });
`;

  it('passes on the layer, the Store itself, the parts that go through the layer and the stores of other things', () => {
    const root = base();
    write(root, { 'src/modes/select/hold.ts': passes });
    expect(checkWrites({ root }).errors).toEqual([]);
  });

  it('fails when a part reads a member of a value of a type of the Store', () => {
    const root = base();
    write(root, {
      'src/modes/select/read.ts': `import type { Store } from '../../store/store.js';
export const read = (ctx: { store: Store }) => ctx.store.getFeature('a');
`,
    });
    expect(checkWrites({ root }).errors.join('\n')).toContain(
      'src/modes/select/read.ts:2: uses getFeature of a value of a type of the Store (src/store/store.ts:Store)',
    );
  });

  it('fails when a part writes through a value of a type of the Store, whatever it is named', () => {
    const root = base();
    write(root, {
      'src/operations/write.ts': `import type { Store } from '../store/store.js';
export function write(target: Store): boolean {
  const other = target;
  return other.transact(() => other.updateFeature('a', 'b'));
}
`,
    });
    const errors = checkWrites({ root }).errors.join('\n');
    expect(errors).toContain('src/operations/write.ts:4: uses transact of a value');
    expect(errors).toContain('src/operations/write.ts:4: uses updateFeature of a value');
  });

  it('fails when a part subscribes to a value of a type of the Store', () => {
    const root = base();
    write(root, {
      'src/view/coordinator.ts': `import type { StoreView } from '../store/store.js';
export const watch = (view: StoreView) => view.subscribe(() => {});
`,
    });
    expect(checkWrites({ root }).errors.join('\n')).toContain(
      'src/view/coordinator.ts:2: uses subscribe of a value of a type of the Store (src/store/store.ts:StoreView)',
    );
  });

  it('fails on a type that extends a type of the Store, picks its members or takes it apart', () => {
    const root = base();
    write(root, {
      'src/snapping/own.ts': `import type { Store } from '../store/store.js';
interface Own extends Store { extra(): void }
export const a = (s: Own) => s.getFeature('a');
export const b = (s: Pick<Store, 'getFeature'>) => s.getFeature('a');
export const c = (s: Store) => { const { getFeature } = s; return getFeature; };
`,
    });
    const errors = checkWrites({ root }).errors.join('\n');
    expect(errors).toContain('src/snapping/own.ts:3: uses getFeature');
    expect(errors).toContain('src/snapping/own.ts:4: uses getFeature');
    expect(errors).toContain('src/snapping/own.ts:5: uses getFeature');
  });

  it('fails in a folder under the Store that is not listed', () => {
    const root = base();
    write(root, {
      'src/store/spatial/index.ts': `import type { Store } from '../store.js';
export const read = (store: Store) => store.getFeature('a');
`,
    });
    expect(checkWrites({ root }).errors.join('\n')).toContain(
      'src/store/spatial/index.ts:2: uses getFeature',
    );
  });

  it('fails on a listed file that no longer uses the Store', () => {
    const root = base();
    write(root, { 'src/api/impl/document-access.ts': 'export const access = () => 1;\n' });
    expect(checkWrites({ root }).errors.join('\n')).toContain('no longer uses the Store');
  });
});

describe('the gate of the writes to the Store', () => {
  /** A Store with members that read and members that write */
  const STORE = `export interface StoreView {
  getLayer(id: string): string | undefined;
  subscribe(listener: () => void): () => void;
  transact<T>(fn: () => T): T;
}
export interface Store extends StoreView {
  writeRows(rows: number[]): boolean;
  setMetadata(metadata: object): boolean;
}
`;
  const base = () =>
    tree({
      'scripts/gates/store-write-files.json': {
        types: { 'src/store/store.ts': ['Store', 'StoreView'] },
        files: ['src/api/impl/document-access.ts'],
        folders: ['src/store/', 'src/api/impl/access/'],
        writerFolders: ['src/store/'],
        writers: ['src/api/impl/access/entry.ts'],
        writeMembers: ['transact', 'writeRows', 'setMetadata'],
      },
      'src/store/store.ts': STORE,
      // The Store writes to itself
      'src/store/memory.ts': `import type { Store } from './store.js';
export const self = (store: Store) => store.transact(() => store.writeRows([1]));
`,
      // The entry of the layer over the Store, the one file of the layer that writes to it
      'src/api/impl/access/entry.ts': `import type { Store } from '../../../store/store.js';
export class Entry {
  readonly #store: Store;
  constructor(store: Store) {
    this.#store = store;
  }
  transact<T>(fn: () => T): T {
    return this.#store.transact(fn);
  }
  writeRows(rows: number[]): boolean {
    return this.#store.writeRows(rows);
  }
}
`,
      // A part of the layer that reads the Store
      'src/api/impl/access/reads.ts': `import type { Store } from '../../../store/store.js';
export const layerOf = (store: Store, id: string) => store.getLayer(id);
`,
      // The file that makes the layer: it reads the Store and subscribes to it
      'src/api/impl/document-access.ts': `import type { Store } from '../../store/store.js';
import { Entry } from './access/entry.js';
export function createDocumentAccess(store: Store) {
  const entry = new Entry(store);
  store.subscribe(() => {});
  return { entry, read: (id: string) => store.getLayer(id) };
}
`,
    });

  it('passes on the entry, the Store itself and the files of the layer that only read the Store', () => {
    expect(checkWrites({ root: base() }).errors).toEqual([]);
  });

  it('fails when a file of the layer that is not its entry calls writeRows of the Store', () => {
    const root = base();
    write(root, {
      'src/api/impl/access/rules.ts': `import type { Store } from '../../../store/store.js';
export const put = (store: Store) => store.writeRows([1]);
`,
    });
    expect(checkWrites({ root }).errors.join('\n')).toContain(
      'src/api/impl/access/rules.ts:2: writes to the Store with writeRows (src/store/store.ts:Store)',
    );
  });

  it('fails when the file that makes the layer writes to the Store', () => {
    const root = base();
    write(root, {
      'src/api/impl/document-access.ts': `import type { Store } from '../../store/store.js';
export function createDocumentAccess(store: Store) {
  return { put: () => store.transact(() => store.setMetadata({})) };
}
`,
    });
    const errors = checkWrites({ root }).errors.join('\n');
    expect(errors).toContain(
      'src/api/impl/document-access.ts:3: writes to the Store with transact',
    );
    expect(errors).toContain(
      'src/api/impl/document-access.ts:3: writes to the Store with setMetadata',
    );
  });

  it('fails on a member that writes taken apart, picked, or read under a string', () => {
    const root = base();
    write(root, {
      'src/api/impl/access/rules.ts': `import type { Store } from '../../../store/store.js';
export const a = (store: Store) => { const { writeRows } = store; return writeRows; };
export const b = (store: Pick<Store, 'writeRows'>) => store.writeRows([1]);
export const c = (store: Store) => store['writeRows']([1]);
`,
    });
    const errors = checkWrites({ root }).errors.join('\n');
    expect(errors).toContain('src/api/impl/access/rules.ts:2: writes to the Store with writeRows');
    expect(errors).toContain('src/api/impl/access/rules.ts:3: writes to the Store with writeRows');
    expect(errors).toContain('src/api/impl/access/rules.ts:4: writes to the Store with writeRows');
  });

  it('fails on a listed entry that no longer writes to the Store', () => {
    const root = base();
    write(root, {
      'src/api/impl/access/entry.ts': `import type { Store } from '../../../store/store.js';
export const layerOf = (store: Store, id: string) => store.getLayer(id);
`,
    });
    expect(checkWrites({ root }).errors.join('\n')).toContain(
      'src/api/impl/access/entry.ts no longer writes to the Store',
    );
  });

  it('fails on a folder that may write but is not one of the folders that may use the Store', () => {
    const root = base();
    write(root, {
      'scripts/gates/store-write-files.json': {
        types: { 'src/store/store.ts': ['Store', 'StoreView'] },
        files: ['src/api/impl/document-access.ts'],
        folders: ['src/store/', 'src/api/impl/access/'],
        writerFolders: ['src/store/', 'src/store/spatial/'],
        writers: ['src/api/impl/access/entry.ts'],
        writeMembers: ['transact', 'writeRows', 'setMetadata'],
      },
      'src/store/spatial/index.ts': `import type { Store } from '../store.js';
export const put = (store: Store) => store.writeRows([store.getLayer('a') ? 1 : 0]);
`,
    });
    const errors = checkWrites({ root }).errors.join('\n');
    expect(errors).toContain(
      'src/store/spatial/index.ts:2: uses writeRows of a value of a type of the Store (src/store/store.ts:Store) outside the files and folders',
    );
    expect(errors).toContain('src/store/spatial/index.ts:2: uses getLayer of a value');
  });

  it('fails on a list that names no members that write', () => {
    const root = base();
    write(root, {
      'scripts/gates/store-write-files.json': {
        types: { 'src/store/store.ts': ['Store', 'StoreView'] },
        files: ['src/api/impl/document-access.ts'],
        folders: ['src/store/', 'src/api/impl/access/'],
        writerFolders: ['src/store/'],
        writers: ['src/api/impl/access/entry.ts'],
      },
    });
    expect(checkWrites({ root }).errors.join('\n')).toContain('names no members that write');
  });
});
