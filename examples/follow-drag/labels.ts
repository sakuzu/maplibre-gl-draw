// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

// The plugin of follow-drag: the name of each feature it is given, as a label of HTML over the
// map that follows the feature while it is dragged.
//
// A drag writes nothing until the pointer is let go of: the feature is drawn moved by a sketch,
// and the document keeps the shape it had. The labels read the shapes as they are drawn
// (`draw.rendered`), so they follow the feature before anything is written: in a drag of this
// user, of its vertices, and in a sketch another program adds. Read from the document
// (`draw.features`), a label would stay behind until the write. Once the write arrives, the
// feature is drawn as the document holds it and `draw.rendered` gives that shape, so the label
// does not jump.

import type { Feature, Plugin, Position } from '@sakuzu/maplibre-gl-draw';

export function followingLabelsPlugin(options: {
  /** The element over the map that holds the labels */
  container: HTMLElement;
  /** The features that get a label */
  featureIds: readonly string[];
}): Plugin {
  const labels = new Map<string, HTMLElement>();
  let stop = () => {};
  return {
    name: 'followingLabels',
    onAdd(ctx) {
      const map = ctx.draw.getMap();
      const place = () => {
        // The shapes as they are drawn: moved by a drag, or by a sketch, before anything is written
        const features = ctx.draw.rendered.getMany(options.featureIds);
        features.forEach((feature, i) => {
          const id = options.featureIds[i];
          const name = feature?.properties.name;
          const label = labels.get(id) ?? newLabel(options.container, id, labels);
          if (!feature || typeof name !== 'string') {
            label.hidden = true;
            return;
          }
          const [x, y] = ctx.screen.project(anchorOf(feature));
          label.hidden = false;
          // Text, not markup: a name is never read as HTML
          label.textContent = name;
          label.style.transform = `translate(${x}px, ${y}px)`;
        });
      };
      // Once per frame of the map, and at each move of a drag of this user
      map.on('render', place);
      ctx.on('drag.changed', place);
      stop = () => map.off('render', place);
      place();
    },
    onRemove() {
      stop();
      for (const label of labels.values()) label.remove();
      labels.clear();
    },
  };
}

function newLabel(
  container: HTMLElement,
  id: string,
  labels: Map<string, HTMLElement>,
): HTMLElement {
  const label = document.createElement('div');
  label.className = 'feature-label';
  label.dataset.featureId = id;
  container.append(label);
  labels.set(id, label);
  return label;
}

/** Where the label of a feature goes: its point, or the first position of its shape */
function anchorOf(feature: Feature): Position {
  const geometry = feature.geometry;
  switch (geometry.type) {
    case 'Point':
      return geometry.coordinates;
    case 'LineString':
    case 'MultiPoint':
      return geometry.coordinates[0];
    case 'Polygon':
    case 'MultiLineString':
      return geometry.coordinates[0][0];
    case 'MultiPolygon':
      return geometry.coordinates[0][0][0];
    default:
      return [0, 0];
  }
}
