// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What a set of features has in common (`features.summarize`), read from the columns of its rows
 * without a feature or an ID being made
 *
 * The rows are read at once: their types, their styles, their locks and their parents. The parents
 * give the layers and the locks, looked up once each, and the look of the features is put together
 * once for each style of a type in a layer. The colors of the layer rules that read an attribute
 * come after: only the attribute is read, only of the rows the rule colors, and only while the
 * color is still the same for all of them.
 */

import { countWork, type WorkCounts } from '../../shared/work-counts.js';
import type { FeatureRowField } from '../../store/built-in/types.js';
import type { Layer } from '../../store/types.js';
import {
  applyRuleColor,
  evaluateStyleRuleValue,
  getStyleRuleChannel,
  getStyleRuleColorKey,
  layeredStyle,
  type StyleRuleChannel,
} from '../../view/style-rule.js';
import type { FeatureTarget } from '../features.js';
import type {
  FeatureStyle,
  FeatureStyleResolved,
  FeatureSummary,
  FeatureType,
  LayerBaseStyle,
  StyleRule,
} from '../model.js';
import { mergeAppliedStyle } from './applied-style.js';
import { createTargetReader } from './bulk-target.js';
import { uniqueRefs } from './document-access/row-sets.js';
import { toAppliedDefaults } from './options.js';
import type { ResourceDeps } from './shared.js';

type StyleKey = keyof FeatureStyleResolved;

/** The keys whose values are colors: the same color in another case is the same value */
const COLOR_KEYS: ReadonlySet<StyleKey> = new Set<StyleKey>([
  'fillColor',
  'strokeColor',
  'pointColor',
  'pointStrokeColor',
]);

/** The features of one type in one layer: how they are drawn, and what was read of them */
interface LookGroup {
  readonly defaults: FeatureStyleResolved;
  readonly channel: StyleRuleChannel;
  /** The key of the style the color of the layer rule goes to */
  readonly colorKey: StyleKey;
  readonly rule: StyleRule | undefined;
  /** The base style of the layer */
  readonly base: LayerBaseStyle | undefined;
  readonly type: string;
  /** The styles read so far, each with whether the layer rule gives its color */
  readonly styles: Map<unknown, boolean>;
  /** The rows whose color is that of the rule for their attribute, in the order of the target */
  readonly ruled: number[];
}

/** What the parent of a row gives it: its layer and the lock of its group and its layer */
interface ParentPlace {
  readonly layerId: string;
  readonly locked: boolean;
  /** The features of the layer, by type (shared by the parents in one layer) */
  readonly looks: Map<string, LookGroup>;
}

/** The values of the keys of the looks that are the same for every look given */
class SharedLook {
  private values: Map<StyleKey, unknown> | null = null;

  /** Whether the looks given so far have the same value for a key */
  shares(key: StyleKey): boolean {
    return this.values === null || this.values.has(key);
  }

  /** Takes a look in, without the key given (its value is not known yet) */
  add(look: FeatureStyleResolved, keys: readonly StyleKey[], without: StyleKey | null): void {
    if (this.values === null) {
      this.values = new Map(keys.map((key) => [key, key === without ? UNKNOWN : look[key]]));
      return;
    }
    for (const [key, value] of this.values) {
      if (key !== without) this.compare(key, value, look[key]);
    }
  }

  /** Takes a value of one key in; `first` for the value of the first feature, which is kept */
  addValue(key: StyleKey, value: unknown, first: boolean): void {
    if (!this.values?.has(key)) return;
    this.compare(key, this.values.get(key), value);
    if (first && this.values.has(key)) this.values.set(key, value);
  }

  toStyle(): Partial<FeatureStyleResolved> {
    return Object.fromEntries(this.values ?? []) as Partial<FeatureStyleResolved>;
  }

  private compare(key: StyleKey, held: unknown, value: unknown): void {
    if (held === UNKNOWN) this.values?.set(key, value);
    else if (!sameValue(key, held, value)) this.values?.delete(key);
  }
}

/** The value of a key no look has given yet (the rule gives it, and is read last) */
const UNKNOWN = Symbol('unknown');

/** Whether two values of a key of the style draw the same, as far as it is told from the values */
function sameValue(key: StyleKey, a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  return (
    COLOR_KEYS.has(key) &&
    typeof a === 'string' &&
    typeof b === 'string' &&
    a.toLowerCase() === b.toLowerCase()
  );
}

/** Whether the color of a rule depends on an attribute (a rule may name none, as `''`) */
function readsAttribute(rule: StyleRule): rule is Exclude<StyleRule, { kind: 'single' }> {
  return rule.kind !== 'single' && rule.property !== '';
}

/**
 * Makes `features.summarize` of an instance
 *
 * @param deps - The layer over the Store and the options of the look
 * @param counts - What the tests count, when they count
 * @internal
 */
export function createFeatureSummary(
  deps: Pick<ResourceDeps, 'store' | 'getStyleOptions'>,
  counts: WorkCounts | undefined,
): (target: FeatureTarget) => FeatureSummary {
  const { store } = deps;
  const targets = createTargetReader(store, counts);

  return (target) => {
    // The rows are read from the Store, so the places still to be written are written first
    store.writePendingPlaces();
    // Each feature once: the IDs of an array may name one twice
    const refs = uniqueRefs(targets.readTarget(target).refs);
    const { fields, deleted } = store.readRowFields(refs, ['type', 'style', 'locked', 'parent']);
    const types = fields.get('type') as readonly string[];
    const styles = fields.get('style') as readonly (FeatureStyle | undefined)[];
    const locks = fields.get('locked') as readonly unknown[];
    const parents = fields.get('parent') as readonly string[];

    const styleOptions = deps.getStyleOptions();
    const defaultsOf = new Map<string, FeatureStyleResolved>();
    const places = new Map<string, ParentPlace>();
    const looksOf = new Map<string, Map<string, LookGroup>>();
    const typeCounts = new Map<string, number>();
    const ownKeys = new Set<string>();
    const shared = new SharedLook();
    let styleKeys: StyleKey[] = [];
    let firstRef: number | undefined;
    let count = 0;
    let lockedCount = 0;

    const placeOf = (parent: string): ParentPlace => {
      const group = store.getLayer(parent) ? undefined : store.getGroup(parent);
      const layerId = group ? group.layerId : parent;
      let looks = looksOf.get(layerId);
      if (!looks) {
        looks = new Map();
        looksOf.set(layerId, looks);
      }
      const locked =
        group?.locked === true ||
        store.getLayer(layerId)?.locked === true ||
        store.isLayerBeingDeleted(layerId);
      return { layerId, locked, looks };
    };

    const groupOf = (type: string, layer: Layer | undefined): LookGroup => {
      let defaults = defaultsOf.get(type);
      if (!defaults) {
        defaults = toAppliedDefaults(styleOptions, type);
        defaultsOf.set(type, defaults);
        if (styleKeys.length === 0) styleKeys = Object.keys(defaults) as StyleKey[];
      }
      const channel = getStyleRuleChannel(type);
      const colorKey = getStyleRuleColorKey(channel);
      const rule = layer?.styleRule;
      const base = layer?.baseStyle;
      return { defaults, channel, colorKey, rule, base, type, styles: new Map(), ruled: [] };
    };

    /** Takes in a style seen for the first time in its group; whether the rule colors it */
    const addStyle = (group: LookGroup, style: FeatureStyle | undefined): boolean => {
      for (const [key, value] of Object.entries(style ?? {})) {
        if (value !== undefined) ownKeys.add(key);
      }
      const { rule, channel, colorKey, defaults, base, type } = group;
      // A rule of one color, or that names no attribute yet, reads none: its color is known here
      const byValue = rule !== undefined && readsAttribute(rule);
      const color = rule && !byValue ? evaluateStyleRuleValue(rule, undefined) : '';
      const colored = rule ? applyRuleColor(style, color, channel) : style;
      // Whether the rule gives the color is told before the base style goes under it
      const ruled = byValue && colored !== style;
      const look = layeredStyle(colored, null, base, type);
      countWork(counts, 'objectsCreated');
      shared.add(mergeAppliedStyle(defaults, look), styleKeys, ruled ? colorKey : null);
      return ruled;
    };

    for (let i = 0; i < refs.length; i++) {
      // A selection holds the rows the open transaction deleted until its change is told
      if (deleted?.[i]) continue;
      firstRef ??= refs[i];
      count += 1;
      const type = types[i];
      typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
      let place = places.get(parents[i]);
      if (!place) {
        place = placeOf(parents[i]);
        places.set(parents[i], place);
      }
      if (locks[i] === true || place.locked) lockedCount += 1;
      let group = place.looks.get(type);
      if (!group) {
        group = groupOf(type, store.getLayer(place.layerId));
        place.looks.set(type, group);
      }
      let ruled = group.styles.get(styles[i]);
      if (ruled === undefined) {
        ruled = addStyle(group, styles[i]);
        group.styles.set(styles[i], ruled);
      }
      if (ruled && shared.shares(group.colorKey)) group.ruled.push(refs[i]);
    }

    for (const looks of looksOf.values()) {
      for (const group of looks.values()) addRuleColors(group, firstRef, shared);
    }

    return {
      count,
      types: Array.from(typeCounts, ([type, size]) => ({ type: type as FeatureType, count: size })),
      layerIds: [...looksOf.keys()],
      lockedCount,
      style: shared.toStyle(),
      ownStyleKeys: [...ownKeys],
    };
  };

  /** Takes in the colors the rule gives the rows of a group, up to the first that differs */
  function addRuleColors(group: LookGroup, firstRef: number | undefined, shared: SharedLook): void {
    const { rule, colorKey, ruled } = group;
    if (!rule || !readsAttribute(rule) || ruled.length === 0 || !shared.shares(colorKey)) return;
    const field: FeatureRowField = `properties:${rule.property}`;
    const values = store.readRowFields(Int32Array.from(ruled), [field]).fields.get(field) ?? [];
    const seen = new Set<unknown>();
    for (let i = 0; i < ruled.length && shared.shares(colorKey); i++) {
      if (seen.has(values[i])) continue;
      seen.add(values[i]);
      countWork(counts, 'objectsCreated');
      shared.addValue(colorKey, evaluateStyleRuleValue(rule, values[i]), ruled[i] === firstRef);
    }
  }
}
