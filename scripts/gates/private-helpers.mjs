// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The gate of the helpers of the private members: the build targets ES2022, where the `#` members
// of a class are the engine's own. Below ES2022, TypeScript makes every `#` member a call of a
// helper over a WeakMap or a WeakSet (`__classPrivateFieldGet` and the others), several times
// slower than the engine's own: reading the frames and the boxes of the highlighted sets after a
// delete was about six times slower in dist than in src. The gate reads every `.js` file of
// dist/ and fails when one calls a helper of TypeScript, so a lower target is noticed (another
// build tool names its helpers otherwise and is not looked for). A missing dist/, and a dist/
// without a `.js` file, fail too. CI runs this gate after the build, before the package is
// published.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { result, walk } from './lib/files.mjs';

export const name = 'private-helpers';

/** The helpers TypeScript emits for the `#` members of a class below ES2022 */
export const HELPERS = [
  '__classPrivateFieldGet',
  '__classPrivateFieldSet',
  '__classPrivateFieldIn',
];

/** @param {{ root: string }} ctx */
export function check(ctx) {
  const { root } = ctx;
  const out = result(name);
  if (!existsSync(join(root, 'dist'))) {
    out.errors.push('dist/ is missing: run the build first');
    return out;
  }
  const files = walk(root, 'dist', (f) => f.endsWith('.js'));
  if (files.length === 0) {
    out.errors.push('dist/ has no .js file: run the build first');
    return out;
  }
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8');
    for (const helper of HELPERS) {
      if (text.includes(helper)) {
        out.errors.push(
          `${file} calls ${helper}: the build made a # member a helper; build to ES2022 or later`,
        );
      }
    }
  }
  out.notes.push(`${files.length} files`);
  return out;
}
