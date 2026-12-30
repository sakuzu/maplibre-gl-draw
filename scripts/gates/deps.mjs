// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The gate of the dependencies: every package of `dependencies`, `optionalDependencies` and
// `peerDependencies` of package.json, and of shapes/package.json, is one of
// scripts/gates/deps-allowed.json.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readList, result } from './lib/files.mjs';

export const name = 'deps';

/** @param {{ root: string }} ctx */
export function check(ctx) {
  const { root } = ctx;
  const out = result(name);
  const allowed = readList(root, 'deps-allowed.json');
  const checkFile = (file, dependencies, peerDependencies) => {
    const pkg = JSON.parse(readFileSync(join(root, file), 'utf8'));
    const lists = [
      ['dependencies', dependencies],
      ['optionalDependencies', dependencies],
      ['peerDependencies', peerDependencies],
    ];
    for (const [field, names] of lists) {
      for (const dep of Object.keys(pkg[field] ?? {})) {
        if (!names.includes(dep)) {
          out.errors.push(
            `${field} of ${file} has ${dep}, which scripts/gates/deps-allowed.json does not list`,
          );
        }
      }
    }
  };
  checkFile('package.json', allowed.dependencies, allowed.peerDependencies);
  // The package of the geometry, whose dependencies the users of the library get too
  if (existsSync(join(root, 'shapes/package.json'))) {
    checkFile('shapes/package.json', allowed.shapes, []);
  }
  return out;
}
