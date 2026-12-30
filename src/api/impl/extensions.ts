// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `draw.extensions`: the collections of plugins, modes, feature types, overlays and providers
 *
 * Every collection is a registry by name over the same core: `add` installs an extension into
 * the engine and returns the function that uninstalls it, `addMany` and `removeMany` do all or
 * nothing. The installing is given by the host (`extension-host.ts`); this file only keeps the
 * names, the order and the errors. The computations of moves, rotations and scalings are not
 * named: they are kept in the order they were set ({@link TransformProviderStack}).
 */

import type { Geometry } from 'geojson';
import {
  createFieldsReader,
  type Fields,
  type RegisteredType,
} from '../../shared/transform-fields.js';
import type { TransformProvider } from '../../shared/types/model.js';
import { DrawError } from '../errors.js';
import type {
  FeatureCandidate,
  FeatureTypeDefinition,
  TransformFields,
} from '../extension/feature-type.js';
import type { ModeFactory } from '../extension/mode.js';
import type { Plugin } from '../extension/plugin.js';
import type {
  CompanionProvider,
  FileProvider,
  HandleProvider,
  SnapProvider,
} from '../extension/provider.js';
import type { OverlayRenderer } from '../extension/render.js';
import type {
  ExtensionsCollections,
  FeatureTypesCollection,
  LayerPointPictures,
  ModesCollection,
  OverlaysCollection,
  PluginsCollection,
  ProvidersCollection,
} from '../extensions.js';
import { invalidInput, notFound } from './shared.js';
import { validateLayerPictures, validateTransformProvider } from './validate-extension.js';

/**
 * How one kind of extension is installed into the engine
 *
 * @internal
 */
export interface Installer<T> {
  /** What the kind is called in the messages of the errors */
  readonly kind: string;
  /** Throws when the value cannot be installed (its shape) */
  validate(name: string, value: T): void;
  /** Whether the name is taken outside the collection (by the engine or the first API) */
  isTakenElsewhere?(name: string): boolean;
  /**
   * Installs the value
   *
   * @returns The function that uninstalls it
   */
  install(name: string, value: T): () => void;
}

/** One installed extension */
interface Entry<T> {
  readonly value: T;
  readonly uninstall: () => void;
}

/**
 * The registry by name of one kind of extension: the core of every collection
 *
 * @internal
 */
export interface Registry<T> {
  get(name: string): T | undefined;
  names(): string[];
  values(): T[];
  count(): number;
  has(name: string): boolean;
  /**
   * Installs the values, all of them or none; returns the function that removes them. With
   * `overriding`, a name the engine holds can be taken (the value overrides it).
   */
  add(
    entries: readonly (readonly [string, T])[],
    options?: { readonly overriding?: boolean },
  ): () => void;
  /** Removes the named values, all of them or none; throws notFound for a missing name */
  remove(names: readonly string[]): boolean;
  /** Whether the value is the one installed under the name */
  holds(name: string, value: T): boolean;
  /** Uninstalls everything (the instance is destroyed) */
  clear(): void;
}

/**
 * Creates the registry of one kind of extension
 *
 * @internal
 */
export function createRegistry<T>(installer: Installer<T>): Registry<T> {
  const entries = new Map<string, Entry<T>>();

  const requireName = (name: unknown): string => {
    if (typeof name !== 'string' || name === '') {
      throw invalidInput(`The name of the ${installer.kind} must be a non-empty string`);
    }
    return name;
  };

  const uninstall = (name: string, entry: Entry<T>): void => {
    if (entries.get(name) !== entry) return;
    entries.delete(name);
    entry.uninstall();
  };

  return {
    get: (name) => entries.get(name)?.value,
    names: () => [...entries.keys()],
    values: () => [...entries.values()].map((entry) => entry.value),
    count: () => entries.size,
    has: (name) => entries.has(name),
    holds: (name, value) => entries.get(name)?.value === value,

    add(list, options) {
      if (!Array.isArray(list)) throw invalidInput(`The ${installer.kind}s must be an array`);
      const seen = new Set<string>();
      for (const [rawName, value] of list) {
        const name = requireName(rawName);
        installer.validate(name, value);
        const takenElsewhere = !options?.overriding && installer.isTakenElsewhere?.(name);
        if (seen.has(name) || entries.has(name) || takenElsewhere) {
          throw new DrawError(
            'alreadyExists',
            `There is already a ${installer.kind} named ${JSON.stringify(name)}`,
            { name },
          );
        }
        seen.add(name);
      }

      const added: Array<[string, Entry<T>]> = [];
      try {
        for (const [name, value] of list) {
          const entry: Entry<T> = { value, uninstall: installer.install(name, value) };
          entries.set(name, entry);
          added.push([name, entry]);
        }
      } catch (error) {
        for (let i = added.length - 1; i >= 0; i--) uninstall(added[i][0], added[i][1]);
        throw error;
      }

      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        for (let i = added.length - 1; i >= 0; i--) uninstall(added[i][0], added[i][1]);
      };
    },

    remove(names) {
      if (!Array.isArray(names)) throw invalidInput('The names must be an array');
      for (const name of names) {
        if (!entries.has(name)) throw notFound(installer.kind, name);
      }
      for (const name of new Set(names)) {
        const entry = entries.get(name);
        if (entry) uninstall(name, entry);
      }
      return true;
    },

    clear() {
      for (const [name, entry] of [...entries].reverse()) uninstall(name, entry);
    },
  };
}

/**
 * The computations of moves, rotations and scalings set on one instance, in the order they were
 * set: the one used is the last one still there
 *
 * @internal
 */
export interface TransformProviderStack {
  /** The computation used now, or `undefined` when the built-in one is */
  current(): TransformProvider | undefined;
  /**
   * Sets a computation on top
   *
   * @returns The function that takes out this one only, wherever it stands
   */
  push(provider: TransformProvider): () => void;
  /** Takes out every computation (the instance is destroyed) */
  clear(): void;
}

/**
 * The one place for what decides the pictures of the points of the layers
 *
 * @internal
 */
export interface LayerPicturesSlot {
  /**
   * Fills it
   *
   * @returns The function that empties it again
   * @throws `DrawError` with the code `alreadyExists` when it is filled
   */
  fill(pictures: LayerPointPictures): () => void;
  /** Empties it (the instance is destroyed) */
  clear(): void;
}

/**
 * Creates the place for what decides the pictures of the points of the layers of one instance
 *
 * @param changed Told of what it holds whenever that changes
 * @internal
 */
export function createLayerPicturesSlot(
  changed: (pictures: LayerPointPictures | null) => void,
): LayerPicturesSlot {
  let held: LayerPointPictures | null = null;
  const take = (pictures: LayerPointPictures | null): void => {
    held = pictures;
    changed(pictures);
  };
  return {
    fill(pictures) {
      if (held) {
        throw new DrawError('alreadyExists', 'The pictures of the layers are already set');
      }
      take(pictures);
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        take(null);
      };
    },
    clear() {
      if (held) take(null);
    },
  };
}

/**
 * Creates the stack of the computations of moves, rotations and scalings of one instance
 *
 * @internal
 */
export function createTransformProviderStack(): TransformProviderStack {
  // One entry per call of push, so that the same provider set twice is taken out once per call
  const entries: Array<{ readonly provider: TransformProvider }> = [];
  return {
    current: () => entries[entries.length - 1]?.provider,
    push(provider) {
      const entry = { provider };
      entries.push(entry);
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
      };
    },
    clear() {
      entries.length = 0;
    },
  };
}

/** The name of an extension that carries one, as a checked string */
function nameOf(value: unknown, kind: string): string {
  const name = (value as { name?: unknown } | null)?.name;
  if (typeof name !== 'string' || name === '') {
    throw invalidInput(`The ${kind} must have a non-empty name`);
  }
  return name;
}

/**
 * The registries of every kind of extension of one instance
 *
 * @internal
 */
export interface ExtensionRegistries {
  readonly plugins: Registry<Plugin>;
  readonly modes: Registry<ModeFactory>;
  readonly featureTypes: Registry<FeatureTypeDefinition>;
  readonly overlays: Registry<OverlayRenderer>;
  readonly snapProviders: Registry<SnapProvider>;
  readonly handleProviders: Registry<HandleProvider>;
  readonly companionProviders: Registry<CompanionProvider>;
  readonly fileProviders: Registry<FileProvider>;
  readonly transformProviders: TransformProviderStack;
  readonly layerPictures: LayerPicturesSlot;
}

/**
 * Where an addition goes: every addition through the returned collections is passed to
 * `record` with the function that removes it, so that a plugin can remove what it added
 */
type Recorder = (remove: () => void) => void;

/** The collection of the extensions that are named by a member */
function namedCollection<T>(
  registry: Registry<T>,
  kind: string,
  record: Recorder | undefined,
): {
  get(name: string): T | undefined;
  list(): string[];
  count(): number;
  has(name: string): boolean;
  add(value: T): () => void;
  addMany(values: readonly T[]): () => void;
  remove(name: string): boolean;
  removeMany(names: readonly string[]): boolean;
} {
  const addAll = (values: readonly T[]): (() => void) => {
    if (!Array.isArray(values)) throw invalidInput(`The ${kind}s must be an array`);
    const remove = registry.add(values.map((value) => [nameOf(value, kind), value] as const));
    record?.(remove);
    return remove;
  };
  return {
    get: (name) => registry.get(name),
    list: () => registry.names(),
    count: () => registry.count(),
    has: (name) => registry.has(name),
    add: (value) => addAll([value]),
    addMany: addAll,
    remove: (name) => registry.remove([name]),
    removeMany: (names) => registry.remove(names),
  };
}

/**
 * The collections of `draw.extensions` over the registries
 *
 * @param record - Receives the remover of every addition; a plugin context passes it to
 *   remove what the plugin added when the plugin is removed
 * @internal
 */
export function createExtensionsCollections(
  registries: ExtensionRegistries,
  record?: Recorder,
): ExtensionsCollections {
  const plugins = namedCollection(registries.plugins, 'plugin', record);
  const pluginsCollection: PluginsCollection = {
    get: (name) => registries.plugins.get(name),
    list: () => registries.plugins.values(),
    count: plugins.count,
    has: plugins.has,
    add: plugins.add,
    addMany: plugins.addMany,
    remove: plugins.remove,
    removeMany: plugins.removeMany,
    getApi: <A>(name: string) => registries.plugins.get(name)?.api as A | undefined,
  };

  const modes: ModesCollection = {
    get: (name) => registries.modes.get(name),
    list: () => registries.modes.names(),
    count: () => registries.modes.count(),
    has: (name) => registries.modes.has(name),
    add: (name, factory) => modes.addMany([{ name, factory }]),
    addMany(entries) {
      if (!Array.isArray(entries)) throw invalidInput('The modes must be an array');
      const remove = registries.modes.add(
        entries.map((entry) => {
          if (typeof entry !== 'object' || entry === null) {
            throw invalidInput('A mode must be given as { name, factory }');
          }
          return [entry.name, entry.factory] as const;
        }),
      );
      record?.(remove);
      return remove;
    },
    remove: (name) => registries.modes.remove([name]),
    removeMany: (names) => registries.modes.remove(names),
  };

  const byType = namedCollectionByType(registries.featureTypes, record);
  const overlays: OverlaysCollection = namedCollection(registries.overlays, 'overlay', record);
  const snapProviders: ProvidersCollection<SnapProvider> = namedCollection(
    registries.snapProviders,
    'snap provider',
    record,
  );
  const handleProviders: ProvidersCollection<HandleProvider> = namedCollection(
    registries.handleProviders,
    'handle provider',
    record,
  );
  const companionProviders: ProvidersCollection<CompanionProvider> = namedCollection(
    registries.companionProviders,
    'companion provider',
    record,
  );
  const fileProviders: ProvidersCollection<FileProvider> = namedCollection(
    registries.fileProviders,
    'file provider',
    record,
  );

  return {
    plugins: pluginsCollection,
    modes,
    featureTypes: byType,
    overlays,
    snapProviders,
    handleProviders,
    companionProviders,
    fileProviders,
    getTransformProvider: () => registries.transformProviders.current(),
    setTransformProvider(provider) {
      validateTransformProvider(provider);
      nameOf(provider, 'transform provider');
      const remove = registries.transformProviders.push(provider);
      record?.(remove);
      return remove;
    },
    layerPictures: {
      set(pictures) {
        validateLayerPictures(pictures);
        const remove = registries.layerPictures.fill(pictures);
        record?.(remove);
        return remove;
      },
    },
  };
}

/**
 * The built-in feature types a definition can override, with the kind of geometry their
 * features hold
 *
 * @internal
 */
export const OVERRIDABLE_TYPES: ReadonlyMap<string, Geometry['type']> = new Map<
  string,
  Geometry['type']
>([
  ['Point', 'Point'],
  ['LineString', 'LineString'],
  ['Polygon', 'Polygon'],
  ['Circle', 'Point'],
  ['Freehand', 'LineString'],
  ['Image', 'Point'],
]);

/**
 * The definition registered under the name of a type in the feature types of an instance, and
 * whether it overrides a built-in type: what the fields of the features are read with, for the
 * moves written, for the moves drawn before they are written and for `getTransformFields`
 *
 * @internal
 */
export function registeredTypeOf(
  featureTypes: Pick<FeatureTypesCollection, 'get'>,
): (type: string) => RegisteredType | undefined {
  return (type) => {
    const definition = featureTypes.get(type);
    return definition && { definition, overrides: OVERRIDABLE_TYPES.has(type) };
  };
}

/** What is read of the feature given, and nothing else it holds (an application may pass more) */
const asGiven = (feature: FeatureCandidate): FeatureCandidate => ({
  type: feature.type,
  style: feature.style,
  getProperty: (key) => feature.getProperty(key),
  layerId: feature.layerId,
});

/**
 * The fields of a feature in the words of the declarations of the types: the keys it has, and
 * `isScaledUniformly` when it keeps its shape (one object per fields, frozen, kept in `made`)
 */
function transformFieldsOf(
  fields: Fields,
  made: WeakMap<Fields, TransformFields>,
): TransformFields {
  let declared = made.get(fields);
  if (!declared) {
    const out: { -readonly [K in keyof TransformFields]: TransformFields[K] } = {};
    if (fields.rotation !== undefined) out.rotationDegreesKey = fields.rotation;
    if (fields.bearing !== undefined) out.bearingDegreesKey = fields.bearing;
    if (fields.size !== undefined) out.sizeKey = fields.size;
    if (fields.uniform) out.isScaledUniformly = true;
    declared = Object.freeze(out);
    made.set(fields, declared);
  }
  return declared;
}

/** The type of a feature type definition, as a checked string */
function typeOf(definition: FeatureTypeDefinition): string {
  const type = (definition as { type?: unknown } | null)?.type;
  if (typeof type !== 'string' || type === '') {
    throw invalidInput('A feature type must have a non-empty type');
  }
  return type;
}

/** The feature types, named by their `type` */
function namedCollectionByType(
  registry: Registry<FeatureTypeDefinition>,
  record: Recorder | undefined,
): FeatureTypesCollection {
  const addAll = (definitions: readonly FeatureTypeDefinition[]): (() => void) => {
    if (!Array.isArray(definitions)) throw invalidInput('The feature types must be an array');
    const remove = registry.add(
      definitions.map((definition) => [typeOf(definition), definition] as const),
    );
    record?.(remove);
    return remove;
  };
  // The fields of the features, read with the one reader of their rules
  const fieldsOf = createFieldsReader(registeredTypeOf(registry));
  const declaredFields = new WeakMap<Fields, TransformFields>();
  return {
    getTransformFields(feature) {
      if (typeof feature !== 'object' || feature === null || typeof feature.type !== 'string') {
        throw invalidInput('The feature must be an object with a type');
      }
      return transformFieldsOf(fieldsOf(feature.type, asGiven, feature), declaredFields);
    },
    override(definition) {
      const type = typeOf(definition);
      const geometry = OVERRIDABLE_TYPES.get(type);
      if (geometry === undefined) {
        throw invalidInput(
          `${JSON.stringify(type)} is not a built-in type that can be overridden`,
          {
            type,
          },
        );
      }
      if (definition.geometry !== geometry) {
        throw invalidInput(
          `A definition that overrides ${type} must have the geometry ${geometry}`,
          {
            type,
            geometry: definition.geometry,
          },
        );
      }
      const remove = registry.add([[type, definition]], { overriding: true });
      record?.(remove);
      return remove;
    },
    get: (name) => registry.get(name),
    list: () => registry.names(),
    count: () => registry.count(),
    has: (name) => registry.has(name),
    add: (definition) => addAll([definition]),
    addMany: addAll,
    remove: (name) => registry.remove([name]),
    removeMany: (names) => registry.remove(names),
  };
}
