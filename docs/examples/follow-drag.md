---
aside: false
---

# Labels that follow a drag

Labels of HTML over the map that follow their features while they are
dragged, before anything is written, read from the shapes as they are
drawn.

```example
follow-drag
```

Each feature has a label with its name. Select the plaza and drag it:
the label moves with it while the pointer is down, and stays where it
is when the pointer is let go of. Select the walking route and drag its
first vertex, where its label is: the label follows the vertex. A drag
writes nothing until it ends, so the document keeps the old shape
meanwhile; the labels read the shapes as they are drawn, not the
document.

The page has one action of its own, a switch in the card of actions at
the bottom left of the map. Its key is listed with `?` and left alone
while a field of the panels has the keyboard:

| Action | Key | What it does |
| --- | --- | --- |
| Drag of another program | `M` | Shows the plaza moved by a sketch, or not |

Turn the switch on: the plaza is drawn about 145 m to the east with a
dashed red outline, as an extension shows a feature that another
program is dragging, and its label goes with it. Nothing is written:
`draw.features.get` still gives the plaza where it was. Click the plaza
where it is drawn now and it is selected; a click where it was selects
nothing. Turn the switch off and the plaza is drawn where the document
holds it again.

## Code

The plugin (`labels.ts`) places a label for each feature it is given
in an element over the canvas of the map (3). It reads the features
with `draw.rendered.getMany`, the features as they are drawn with the
sketches applied, and projects the first position of each with
`ctx.screen.project`. It places them on every frame of the map and on
every `drag.changed`, and removes its labels in `onRemove`. The name is
set as text, so it is never read as markup.

The switch (4) adds a sketch with `draw.sketches.add`: a `transform`
that moves the plaza, with a `style` drawn over its look. The page
removes it with `draw.sketches.remove`, as an extension removes the
sketches it added. While the sketch is shown, the hit test, the box
selection and the snapping find the plaza where it is drawn.

::: code-group
<<< @/../examples/follow-drag/main.ts
<<< @/../examples/follow-drag/labels.ts
<<< @/../examples/follow-drag/data.ts
<<< @/../examples/follow-drag/style.css
<<< @/../examples/follow-drag/index.html
:::

## Related

- [Showing features moved without writing them](../guides/plugins.md#showing-features-moved-without-writing-them)
  and
  [reading the shapes as they are drawn](../guides/plugins.md#reading-the-shapes-as-they-are-drawn)
  in the guide to plugins
- [`SketchesCollection`](../api/maplibre-gl-draw/interfaces/SketchesCollection.md)
  and
  [`RenderedResource`](../api/maplibre-gl-draw/interfaces/RenderedResource.md)
- [The events](../reference/events.md), `drag.changed` among them
