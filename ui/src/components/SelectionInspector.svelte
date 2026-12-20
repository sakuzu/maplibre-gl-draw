<!--
  SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
  SPDX-License-Identifier: AGPL-3.0-only
-->
<script lang="ts">
  import { Button, Footer, Row, SelectionSummary } from '@sakuzu/kata/svelte';
  import { applicableOperations, type OperationId, runOperation } from '../inspector/operations.js';
  import { selectedFeatureIds } from '../inspector/selected.js';
  import type { StyleEdits } from '../inspector/style-edits.js';
  import type {
    InspectorDraw,
    InspectorSectionSpec,
    InspectorSelection,
    InspectorSettings,
  } from '../inspector/types.js';
  import { kindCounts } from '../inspector/view.js';
  import { fillWord, type Messages } from '../messages.js';
  import type { SelectedFeatures } from '../selection-summary.js';
  import BufferDialog from './BufferDialog.svelte';
  import StyleFields from './StyleFields.svelte';

  // SelectionInspector: several features, any number of them, in kata's SelectionSummary, from
  // their summary. It counts them by type,
  // shows the fields of the style they share (a field whose values differ is mixed) and the
  // sections of the application that apply to all of them, and offers the operations that apply
  // and grouping, which act on what is selected when they are pressed. Delete is in the lead of the foot, as in the inspector of one feature.
  let {
    draw,
    selection,
    editable,
    readOnly,
    m,
    settings,
    sections = [],
    selected,
    edits,
    onclose,
  }: {
    draw: InspectorDraw;
    selection: InspectorSelection;
    editable: boolean;
    readOnly: boolean;
    m: Messages;
    settings: InspectorSettings;
    sections?: InspectorSectionSpec[];
    selected: SelectedFeatures;
    edits: StyleEdits;
    onclose?: () => void;
  } = $props();

  const summary = $derived(selection.summary);
  const operations = $derived(settings.operations ? applicableOperations(summary.types) : []);
  const oneLayer = $derived(summary.layerIds.length === 1);
  let bufferOpen = $state(false);

  const LABELS: Record<OperationId, keyof Messages> = {
    union: 'opUnion',
    intersection: 'opIntersection',
    difference: 'opDifference',
    split: 'opSplit',
    buffer: 'opBuffer',
  };

  function run(op: OperationId) {
    if (op === 'buffer') {
      bufferOpen = true;
      return;
    }
    const ids = selectedFeatureIds(draw);
    if (!ids) return;
    try {
      runOperation(draw, op, ids);
    } catch (error) {
      console.error(error);
    }
  }
</script>

{#snippet fields()}
  <StyleFields {draw} {selection} {editable} {m} {sections} {selected} {edits} />
{/snippet}

{#snippet actions()}
  <Row wrap>
    {#each operations as op (op)}
      <Button disabled={!editable} onclick={() => run(op)}>{m[LABELS[op]]}</Button>
    {/each}
    <Button disabled={readOnly || !oneLayer} onclick={() => draw.selection.group()}>
      {m.groupAction}
    </Button>
  </Row>
{/snippet}

{#snippet foot()}
  <Footer>
    {#snippet lead()}
      <Button variant="danger" disabled={readOnly} onclick={() => draw.selection.delete()}>
        {m.delete}
      </Button>
    {/snippet}
  </Footer>
{/snippet}

<SelectionSummary
  count={summary.count}
  kinds={kindCounts(summary.types, m)}
  title={fillWord(m.selectedCount, { count: summary.count })}
  {fields}
  {actions}
  {foot}
  {onclose}
/>

{#if operations.includes('buffer')}
  <BufferDialog bind:open={bufferOpen} {draw} units={settings.units} {m} />
{/if}
