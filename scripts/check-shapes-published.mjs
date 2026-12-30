#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Checks that the version of @sakuzu/geo-shapes in shapes/ is on npm, before a release of the
 * library that depends on it is published. The gates link the package from shapes/, so that they
 * pass with one that nobody can install.
 *
 * It asks the registry, and is for the release workflow and the steps of docs/internals/releasing.md.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { name, version } = JSON.parse(
  readFileSync(new URL('../shapes/package.json', import.meta.url), 'utf8'),
);
const spec = `${name}@${version}`;
const { status, stdout } = spawnSync('npm', ['view', spec, 'version'], { encoding: 'utf8' });
if (status !== 0 || stdout.trim() !== version) {
  console.error(`${spec} is not on npm: release it first (tag shapes-v${version})`);
  process.exit(1);
}
console.log(`${spec} is on npm`);
