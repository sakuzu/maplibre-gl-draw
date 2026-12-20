<!--
  SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
  SPDX-License-Identifier: AGPL-3.0-only
-->
<script lang="ts">
  import { Block, FieldList, LinkAction, Stack } from '@sakuzu/kata/svelte';
  import type { FeatureStyle, IdSet } from '@sakuzu/maplibre-gl-draw';
  import { selectedFeatureIds } from '../inspector/operations.js';
  import {
    applyStyle,
    displayValue,
    ownStyleKeys,
    resetPatch,
    type StyleKey,
    sharedStyleKeys,
    styleFields,
    stylePatch,
  } from '../inspector/style.js';
  import { LIVE_LIMIT, type StyleEdits } from '../inspector/style-edits.js';
  import type {
    InspectorDraw,
    InspectorSectionSpec,
    InspectorSelection,
  } from '../inspector/types.js';
  import type { Messages } from '../messages.js';
  import type { SelectedFeatures } from '../selection-summary.js';
  import CustomSection from './CustomSection.svelte';

  // StyleFields: the fields of the style of features, and the sections the application added that
  // apply to them. The fields are those the features share, with the values they are drawn with; a
  // change is written into the style of every feature selected, and the reset removes the keys the
  // features set themselves. Up to LIVE_LIMIT features are written in one transaction, and a color
  // at each step while it is dragged. More of them are written in parts (style-edits.ts), a color
  // when it is let go, and the fields show the values on their way. The fields have no title of
  // their own: they come first, under the Style tab or the head that already names them, in a
  // Block (the content of a panel has no padding), and the reset is a text action after them. The
  // sections of the application follow with their titles.
  let {
    draw,
    selection,
    editable,
    m,
    sections = [],
    selected,
    edits,
  }: {
    draw: InspectorDraw;
    /** The features selected, as they are shown */
    selection: InspectorSelection;
    /** Whether the features can be edited now */
    editable: boolean;
    m: Messages;
    /** The sections of the application that apply to the features */
    sections?: InspectorSectionSpec[];
    /** The features selected, as they are now */
    selected: SelectedFeatures;
    /** Writes the style of more than LIVE_LIMIT features */
    edits: StyleEdits;
  } = $props();

  const writing = $derived(edits.values());
  const fields = $derived(styleFields(selection.summary, m, !editable, writing));
  const own = $derived(ownStyleKeys(selection.summary, writing));

  /** Writes a style into the features selected; false when core refused it */
  function write(ids: IdSet, style: FeatureStyle): boolean {
    if (ids.count() <= LIVE_LIMIT) return applyStyle(draw, ids, style) !== null;
    edits.write(ids, style);
    return true;
  }

  // The last color written while it is dragged, which is reported again when it is let go
  let dragged: { ids: IdSet; key: string; hex: string } | null = null;

  function onpick(key: string, hex: string) {
    const ids = selectedFeatureIds(draw);
    if (!ids || ids.count() > LIVE_LIMIT) return;
    dragged = write(ids, stylePatch(key, hex)) ? { ids, key, hex } : null;
  }

  function onchange(key: string, value: unknown) {
    const last = dragged;
    dragged = null;
    const ids = selectedFeatureIds(draw);
    if (!ids) return;
    if (last?.ids === ids && last.key === key && last.hex === value && shows(key, value)) return;
    write(ids, stylePatch(key, value));
  }

  /** Whether the features selected all have a value */
  function shows(key: string, value: unknown): boolean {
    const k = key as StyleKey;
    return displayValue(k, selected.now()?.summary.style[k]) === displayValue(k, value);
  }

  // Every field, and not only those known to be set: a value still on its way to the features is
  // removed too
  function reset() {
    const now = selected.now();
    if (now) write(now.ids, resetPatch(sharedStyleKeys(now.summary.types)));
  }
</script>

{#if fields.length > 0}
  <Block>
    <Stack gap="sm">
      <FieldList {fields} {onchange} {onpick} />
      {#if editable && own.length > 0}
        <LinkAction icon="undo-2" onclick={reset}>{m.resetStyle}</LinkAction>
      {/if}
    </Stack>
  </Block>
{/if}
{#each sections as spec (spec.id)}
  <CustomSection {spec} {selection} {selected} {editable} />
{/each}
