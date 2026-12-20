<!--
  SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
  SPDX-License-Identifier: AGPL-3.0-only
-->
<script lang="ts">
  import { Button, Footer, Panel, SelectionSummary, State } from '@sakuzu/kata/svelte';
  import { applicableSections } from '../inspector/sections.js';
  import type { StyleWriter } from '../inspector/style-writer.js';
  import type {
    InspectorDraw,
    InspectorSectionSpec,
    InspectorSelection,
    InspectorSettings,
    InspectorTab,
  } from '../inspector/types.js';
  import { INSPECTOR_EVENTS, readView } from '../inspector/view.js';
  import { fillWord, type Messages } from '../messages.js';
  import type { SelectedFeatures } from '../selection-summary.js';
  import { type Box, endsOperation, follow } from '../store.js';
  import FeatureInspector from './FeatureInspector.svelte';
  import GroupInspector from './GroupInspector.svelte';
  import LayerInspector from './LayerInspector.svelte';
  import SelectionInspector from './SelectionInspector.svelte';

  // Inspector: the panel of what is selected. It keeps nothing of the drawing: what it shows is
  // read from the draw instance (readView) again after each change of the selection, of the
  // document, of what this client hides and of read-only, so a change made anywhere shows at
  // once; a bulk edit, which writes in parts, shows when its last part is written. Nothing selected shows an empty state; one feature its inspector, several features a
  // summary, a layer or a group theirs. Every change calls the public API of the draw instance.
  // In a sheet (a narrow map) the panel takes the sheet's width, the width of a panel being for a
  // side pane, and the sheet's height, so that its content scrolls and its foot stays in view.
  let {
    draw,
    messages,
    settings,
    sections,
    selected,
    writer,
    onclose,
    sheet = false,
  }: {
    draw: InspectorDraw;
    messages: Box<Messages>;
    settings: InspectorSettings;
    /** The sections the application added */
    sections: Box<InspectorSectionSpec[]>;
    /** The features selected, with their summary */
    selected: SelectedFeatures;
    /** Writes the style of many features */
    writer: StyleWriter;
    /** Called by the close button; clears the selection when left out */
    onclose?: () => void;
    /** Whether it is in a sheet, whose width the panel takes */
    sheet?: boolean;
  } = $props();

  const view = $derived(
    follow(draw, INSPECTOR_EVENTS, () => readView(draw, selected), endsOperation),
  );
  const v = $derived(view.get());
  const m = $derived(messages.get());
  // The tab chosen last, kept from one feature to the next; none until one is chosen, so the
  // first tab of the options opens
  let tab = $state<InspectorTab | undefined>();

  const close = () => (onclose ? onclose() : draw.selection.clear());
  const applying = (selection: InspectorSelection) => applicableSections(sections.get(), selection);
</script>

<div class="inspector" data-role="inspector" data-sheet={sheet ? '' : undefined}>
  {#if v.kind === 'feature'}
    <FeatureInspector
      {draw}
      view={v}
      {m}
      {settings}
      sections={applying(v.selection)}
      {selected}
      {writer}
      bind:tab
      onclose={close}
    />
  {:else if v.kind === 'features'}
    <SelectionInspector
      {draw}
      selection={v.selection}
      editable={v.editable}
      readOnly={v.readOnly}
      {m}
      {settings}
      sections={applying(v.selection)}
      {selected}
      {writer}
      onclose={close}
    />
  {:else if v.kind === 'layer'}
    <LayerInspector
      {draw}
      layer={v.layer}
      onlyLayer={v.onlyLayer}
      readOnly={v.readOnly}
      {m}
      onclose={close}
    />
  {:else if v.kind === 'group'}
    <GroupInspector {draw} group={v.group} layer={v.layer} readOnly={v.readOnly} {m} onclose={close} />
  {:else if v.kind === 'items'}
    {@const label = v.type === 'layer' ? m.typeLayer : m.typeGroup}
    <SelectionSummary
      count={v.count}
      kinds={[{ label, count: v.count }]}
      title={fillWord(m.selectedCount, { count: v.count })}
      onclose={close}
    >
      {#snippet foot()}
        <Footer>
          {#snippet lead()}
            <Button variant="danger" disabled={v.readOnly} onclick={() => draw.selection.delete()}>
              {m.delete}
            </Button>
          {/snippet}
        </Footer>
      {/snippet}
    </SelectionSummary>
  {:else}
    <Panel label={m.inspector}>
      <State text={m.nothingSelected} note={m.nothingSelectedNote} />
    </Panel>
  {/if}
</div>

<style>
  .inspector {
    display: flex;
    min-width: 0;
    min-height: 0;
    height: 100%;
    max-height: 100%;
  }
  /* In a sheet the height of the sheet reaches the panel, which scrolls its content and keeps
     its foot in view: a column that may shrink, and a panel that takes it and may shrink too */
  .inspector[data-sheet] {
    flex-direction: column;
    min-height: 0;
  }
  .inspector[data-sheet] > :global([data-role='panel']) {
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
  }
</style>
