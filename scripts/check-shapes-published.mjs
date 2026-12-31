#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Checks that the version of @sakuzu/geo-shapes in shapes/ is on npm, before a release of the
 * library that depends on it is published. The gates link the package from shapes/, so that they
 * pass with one that nobody can install. The sources have to be those of the version too, or users
 * would get older ones than the gates ran on.
 *
 * It asks the registry, and is for the release workflow and the steps of docs/internals/releasing.md.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url);
const { name, version } = JSON.parse(
  readFileSync(new URL('../shapes/package.json', import.meta.url), 'utf8'),
);
const spec = `${name}@${version}`;
const { status, stdout } = spawnSync('npm', ['view', spec, 'version'], { encoding: 'utf8' });
if (status !== 0 || stdout.trim() !== version) {
  console.error(`${spec} is not on npm: release it first (tag shapes-v${version})`);
  process.exit(1);
}
const tag = `shapes-v${version}`;
// A checkout of a workflow has the released commit only
const git = (...args) => spawnSync('git', args, { encoding: 'utf8', cwd: ROOT });
// --depth would cut the history of a full clone, so only a shallow one is fetched into with it
const isShallow = git('rev-parse', '--is-shallow-repository').stdout.trim() === 'true';
const depth = isShallow ? ['--depth=1'] : [];
if (git('fetch', ...depth, 'origin', `refs/tags/${tag}`).status !== 0) {
  console.error(`the tag ${tag} cannot be fetched`);
  process.exit(1);
}
const paths = ['shapes/src', 'shapes/package.json', ':(exclude,glob)shapes/src/**/*.test.ts'];
const changed = git('diff', '--name-only', 'FETCH_HEAD', 'HEAD', '--', ...paths);
if (changed.status !== 0 || changed.stdout) {
  console.error(`shapes/ is not that of ${tag}: raise its version, and release it first`);
  console.error(changed.stdout || changed.stderr);
  process.exit(1);
}
console.log(`${spec} is on npm, and shapes/ is what it was made of`);
