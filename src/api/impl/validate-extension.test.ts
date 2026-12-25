// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests for the shape check of the extensions: every kind accepts the contract shape and refuses
 * a wrong one with DrawError('invalidInput'), both alone and through draw.extensions
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMapStub } from '../../test-utils.js';
import type { Draw } from '../draw.js';
import { createDraw } from '../draw.js';
import { DrawError } from '../errors.js';
import type { ExtensionKind } from './validate-extension.js';
import { validateExtension } from './validate-extension.js';

const noop = (): void => {};
const renderer = { onAdd: noop, draw: noop, onRemove: noop };

/** A value of the right shape for each kind */
const VALID: Record<ExtensionKind, unknown> = {
  plugin: { name: 'p', onAdd: noop, input: { onClick: noop }, interaction: { isBusy: noop } },
  mode: () => ({}),
  'feature type': { type: 't', geometry: 'Point', renderer, hitPaddingPx: 4 },
  overlay: { name: 'o', onAdd: noop, draw: noop, onRemove: noop, order: -1 },
  'snap provider': { name: 's', listCandidates: () => [] },
  'handle provider': { name: 'h', listHandles: () => [], onDrag: () => null },
  'companion provider': { name: 'c', has: () => false, draw: noop, hitTest: () => null },
  'file provider': { name: 'f', getFile: async () => undefined },
};

/** Values of a wrong shape for each kind, with the member the error names */
const INVALID: Array<[ExtensionKind, unknown, string | undefined]> = [
  ['plugin', null, undefined],
  ['plugin', 'plugin', undefined],
  ['plugin', { name: 'p' }, 'onAdd'],
  ['plugin', { name: 'p', onAdd: noop, onRemove: 1 }, 'onRemove'],
  ['plugin', { name: 'p', onAdd: noop, input: 1 }, 'input'],
  ['plugin', { name: 'p', onAdd: noop, input: { onClick: 'x' } }, 'input.onClick'],
  ['plugin', { name: 'p', onAdd: noop, interaction: { finish: {} } }, 'interaction.finish'],
  ['mode', {}, undefined],
  ['feature type', { type: 't', renderer }, 'geometry'],
  ['feature type', { type: 't', geometry: 'Circle', renderer }, 'geometry'],
  ['feature type', { type: 't', geometry: 'Point' }, 'renderer'],
  ['feature type', { type: 't', geometry: 'Point', renderer: { draw: noop } }, 'renderer.onAdd'],
  ['feature type', { ...(VALID['feature type'] as object), hitPaddingPx: -1 }, 'hitPaddingPx'],
  ['feature type', { ...(VALID['feature type'] as object), listHandles: [] }, 'listHandles'],
  ['overlay', { name: 'o', draw: noop }, 'onAdd'],
  ['overlay', { ...(VALID.overlay as object), order: Number.NaN }, 'order'],
  ['overlay', { ...(VALID.overlay as object), drawVertices: true }, 'drawVertices'],
  ['snap provider', { name: 's' }, 'listCandidates'],
  ['handle provider', { name: 'h', listHandles: noop }, 'onDrag'],
  [
    'handle provider',
    { ...(VALID['handle provider'] as object), listGlobalHandles: 1 },
    'listGlobalHandles',
  ],
  ['companion provider', { name: 'c', has: noop, hitTest: noop }, 'draw'],
  ['companion provider', { ...(VALID['companion provider'] as object), onClick: 1 }, 'onClick'],
  ['file provider', { name: 'f' }, 'getFile'],
];

describe('validateExtension', () => {
  it('accepts the shape of the contract for every kind', () => {
    for (const [kind, value] of Object.entries(VALID)) {
      expect(() => validateExtension(kind as ExtensionKind, value)).not.toThrow();
    }
  });

  it.each(INVALID)('refuses a %s of the wrong shape', (kind, value, member) => {
    let thrown: unknown;
    try {
      validateExtension(kind, value);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DrawError);
    expect((thrown as DrawError).code).toBe('invalidInput');
    expect((thrown as DrawError).details).toEqual(
      member === undefined ? { kind } : { kind, member },
    );
  });
});

describe('the names of 2.x', () => {
  const RENAMED: Array<[ExtensionKind, string, string]> = [
    ['feature type', 'bbox', 'getBBox'],
    ['feature type', 'bounds', 'getBounds'],
    ['feature type', 'outline', 'getOutline'],
    ['feature type', 'handles', 'listHandles'],
    ['feature type', 'snapCandidates', 'listSnapCandidates'],
    ['snap provider', 'candidates', 'listCandidates'],
    ['handle provider', 'handles', 'listHandles'],
    ['handle provider', 'globalHandles', 'listGlobalHandles'],
  ];

  it.each(RENAMED)('of a %s are refused: %s is %s', (kind, was, now) => {
    expect(() =>
      validateExtension(kind, { ...(VALID[kind] as object), [now]: noop }),
    ).not.toThrow();
    expect(() => validateExtension(kind, { ...(VALID[kind] as object), [was]: noop })).toThrow(
      expect.objectContaining({ code: 'invalidInput', details: { kind, member: was } }),
    );
  });

  it('hold what an extension keeps for itself, which is not a function', () => {
    const keeper = {
      name: 'h',
      handles: new Map(),
      listHandles: noop,
      onDrag: noop,
    };
    expect(() => validateExtension('handle provider', keeper)).not.toThrow();
    const plugin = { name: 'p', onAdd: noop, interaction: { container: {} } };
    expect(() => validateExtension('plugin', plugin)).not.toThrow();
  });

  it('of the interaction of a plugin are refused, and a name never used is let be', () => {
    const withHook = (hook: string) => ({ name: 'p', onAdd: noop, interaction: { [hook]: noop } });
    expect(() => validateExtension('plugin', withHook('getContainer'))).not.toThrow();
    expect(() => validateExtension('plugin', withHook('own'))).not.toThrow();
    expect(() => validateExtension('plugin', withHook('container'))).toThrow(
      expect.objectContaining({
        code: 'invalidInput',
        details: { kind: 'plugin', member: 'interaction.container' },
      }),
    );
  });
});

describe('draw.extensions refuses a wrong shape', () => {
  let draw: Draw;

  beforeEach(() => {
    draw = createDraw(createMapStub().map);
  });

  afterEach(() => draw.destroy());

  it('with invalidInput from every collection, adding nothing', () => {
    const { extensions } = draw;
    const attempts: Array<() => unknown> = [
      () => extensions.plugins.add({ name: 'p' } as never),
      () => extensions.modes.add('m', {} as never),
      () => extensions.featureTypes.add({ type: 't', geometry: 'Point' } as never),
      () => extensions.overlays.add({ name: 'o', draw: noop } as never),
      () => extensions.snapProviders.add({ name: 's' } as never),
      () => extensions.handleProviders.add({ name: 'h', listHandles: noop } as never),
      () => extensions.companionProviders.add({ name: 'c', has: noop } as never),
    ];
    for (const attempt of attempts) {
      expect(attempt).toThrow(expect.objectContaining({ name: 'DrawError', code: 'invalidInput' }));
    }
    expect(extensions.plugins.has('p')).toBe(false);
    expect(extensions.modes.has('m')).toBe(false);
    expect(extensions.featureTypes.has('t')).toBe(false);
    expect(extensions.overlays.has('o')).toBe(false);
    expect(extensions.snapProviders.has('s')).toBe(false);
    expect(extensions.handleProviders.has('h')).toBe(false);
    expect(extensions.companionProviders.has('c')).toBe(false);
  });
});
