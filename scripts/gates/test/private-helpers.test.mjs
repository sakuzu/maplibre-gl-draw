// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { check } from '../private-helpers.mjs';
import { cleanUp, tree, write } from './fixture.mjs';

afterEach(cleanUp);

/** A class with a # field, as the build emits it for ES2022 */
const NATIVE = `export class Bits {
    #least;
    constructor(least) { this.#least = least; }
    has(ref) { return ref >= this.#least; }
}
`;

/** The same class as the build emits it for ES2020 */
const HELPED = `var __classPrivateFieldGet = (this && this.__classPrivateFieldGet) || function () {};
var __classPrivateFieldSet = (this && this.__classPrivateFieldSet) || function () {};
var _Bits_least;
export class Bits {
    constructor(least) {
        _Bits_least.set(this, void 0);
        __classPrivateFieldSet(this, _Bits_least, least, "f");
    }
    has(ref) { return ref >= __classPrivateFieldGet(this, _Bits_least, "f"); }
}
_Bits_least = new WeakMap();
`;

const base = () =>
  tree({
    'dist/index.js': NATIVE,
    'dist/view/ui/boxes.js': NATIVE,
  });

describe('the gate of the helpers of the private members', () => {
  it('passes on built files whose # members are the engine own', () => {
    const r = check({ root: base() });
    expect(r.errors).toEqual([]);
    expect(r.notes).toEqual(['2 files']);
  });

  it('fails on a file of a nested folder that reads and writes a # field through the helpers', () => {
    const root = base();
    write(root, { 'dist/view/ui/boxes.js': HELPED });
    expect(check({ root }).errors).toEqual([
      'dist/view/ui/boxes.js calls __classPrivateFieldGet: the build made a # member a helper; build to ES2022 or later',
      'dist/view/ui/boxes.js calls __classPrivateFieldSet: the build made a # member a helper; build to ES2022 or later',
    ]);
  });

  it('fails on a file that checks a # member with the helper of `in`', () => {
    const root = base();
    write(root, {
      'dist/index.js': `${NATIVE}export const isBits = (v) => __classPrivateFieldIn(_Bits_least, v);\n`,
    });
    expect(check({ root }).errors).toEqual([
      'dist/index.js calls __classPrivateFieldIn: the build made a # member a helper; build to ES2022 or later',
    ]);
  });

  it('reads only the .js files', () => {
    const root = base();
    write(root, {
      'dist/index.d.ts': 'export declare const __classPrivateFieldGet: unknown;\n',
      'dist/index.js.map': '{"names":["__classPrivateFieldGet"]}\n',
    });
    const r = check({ root });
    expect(r.errors).toEqual([]);
    expect(r.notes).toEqual(['2 files']);
  });

  it('fails when dist/ is missing, and when it has no .js file', () => {
    const root = base();
    rmSync(join(root, 'dist'), { recursive: true });
    expect(check({ root }).errors).toEqual(['dist/ is missing: run the build first']);
    mkdirSync(join(root, 'dist'));
    write(root, { 'dist/index.d.ts': 'export {};\n' });
    expect(check({ root }).errors).toEqual(['dist/ has no .js file: run the build first']);
  });
});
