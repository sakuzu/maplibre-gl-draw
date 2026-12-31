// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The one line at the top of the map that tells a visitor what to try first. It goes away for
// good at the first thing the visitor does: a feature selected, a tool taken, or its button.

import type { Draw } from '@sakuzu/maplibre-gl-draw';

/** Shows the line over the map until the visitor selects something, takes a tool or closes it */
export function addHint(draw: Draw, container: HTMLElement, ja: boolean): void {
  const hint = document.createElement('p');
  hint.className = 'pg-hint';
  hint.textContent = ja
    ? '図形をクリックすると、動かしたり、色を変えたりできます。下の道具で、新しく描けます。'
    : 'Click a shape to move it or change its colors. Draw your own with the tools below.';
  const close = document.createElement('button');
  close.type = 'button';
  close.ariaLabel = ja ? '閉じる' : 'Close';
  close.textContent = '×';
  hint.append(close);

  // A press beside the shapes writes an empty selection: the visitor has selected nothing yet
  const onselection = () => {
    if (draw.selection.get().ids.count() > 0) remove();
  };
  const remove = () => {
    hint.remove();
    draw.off('selection.changed', onselection);
    draw.off('mode.changed', remove);
  };
  close.addEventListener('click', remove);
  draw.on('selection.changed', onselection);
  draw.on('mode.changed', remove);
  container.append(hint);
}
