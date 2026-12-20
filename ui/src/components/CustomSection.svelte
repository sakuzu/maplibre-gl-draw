<!--
  SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
  SPDX-License-Identifier: AGPL-3.0-only
-->
<script lang="ts">
  import { FieldList, InspectorSection } from '@sakuzu/kata/svelte';
  import type { Attachment } from 'svelte/attachments';
  import { applicableSections } from '../inspector/sections.js';
  import type {
    InspectorField,
    InspectorSectionSpec,
    InspectorSelection,
  } from '../inspector/types.js';
  import type { SelectedFeatures } from '../selection-summary.js';

  // CustomSection: a section the application added. Its fields are drawn by kata's FieldList
  // and their changes go to the section's onchange, with the features selected at that moment
  // (what shows may be older in the middle of a bulk edit) and only when the section applies to
  // them; what render draws goes under them. render runs again with the features whenever they
  // change, after the function it returned is called.
  let {
    spec,
    selection,
    selected,
    editable,
  }: {
    spec: InspectorSectionSpec;
    selection: InspectorSelection;
    selected: SelectedFeatures;
    /** Whether the features can be edited now; the fields are disabled when they cannot */
    editable: boolean;
  } = $props();

  const fields = $derived.by((): InspectorField[] => {
    let out: InspectorField[] = [];
    try {
      out = spec.fields?.(selection) ?? [];
    } catch (error) {
      console.error(`The inspector section "${spec.id}" failed to give its fields`, error);
    }
    return editable ? out : out.map((f) => ({ ...f, disabled: true }));
  });

  function draw(
    spec: InspectorSectionSpec,
    selection: InspectorSelection,
  ): Attachment<HTMLElement> {
    return (element) => spec.render?.(element, selection);
  }

  function onchange(key: string, value: unknown) {
    const now = selected.now();
    if (now && applicableSections([spec], now).length > 0) spec.onchange?.(key, value, now);
  }
</script>

<InspectorSection title={spec.title}>
  {#if fields.length > 0}
    <FieldList {fields} {onchange} />
  {/if}
  {#if spec.render}
    <div data-section={spec.id} {@attach draw(spec, selection)}></div>
  {/if}
</InspectorSection>
