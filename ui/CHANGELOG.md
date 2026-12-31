# Changelog

All notable changes to `@sakuzu/maplibre-gl-draw-ui` are recorded here.
The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package
follows semantic versioning.

## [Unreleased]

## [2.2.0] - 2026-12-31

The left panel can start closed, for a map in a small frame. Code written for
2.1 works as it is.

### Added in 2.2.0

- `layersOpen: false` of `createDrawUI` starts with the left panel (the
  layers and the legend) closed, behind its button at the top left of
  the map. The button and Shift+L open it.

## [2.1.0] - 2026-12-29

Built with kata 2.0.0: the rows of the layer panel are dragged in a new
way, and buttons and fields that lost a press or a key take it. The API
is the same.

### Changed in 2.1.0

- A row of the layer panel is dragged by its grip only with a finger or a
  pen, so that a swipe on a row scrolls the panel and a tap selects. A
  mouse drags a row from anywhere on it but its buttons, as before. The
  grips always show on a device with a touch screen.
- While a row is dragged, the others stay in place: a line shows where the
  row would land, the layer or the group it would go into is outlined, and
  the panel scrolls near its edges. Escape stops the drag.
- A row dropped on the middle of a closed layer or group goes to the front
  of it, and the layer or the group stays closed, unless the row is
  selected or was held there for a moment. Into a layer that shows only
  the number of its features, it goes to the back, as before.
- The elements with the role `group` around the rows inside a layer or a
  group are gone: the rows of the panel are one list, and `aria-level`
  gives the depth.

### Fixed in 2.1.0

- Enter and Space on the eye or the lock of a row press the button. They
  pressed the row instead.
- With `features: false`, a group dropped on a layer itself (closed, or
  with no groups) goes in front of its features, which do not show. It
  went behind them in a layer with no groups.
- The row that shows the number of features of a layer cannot be picked up
  by dragging anywhere on it. Only its text refused a drag.
- A press on something under a description being edited in the inspector
  makes its click. It had to be pressed twice.
- The color picker shows a color changed from outside while it is open,
  such as by an undo.
- The Delete buttons of the inspector turn red under the pointer again,
  and the button that runs a buffer keeps its fill.
- On a map too narrow for the whole toolbar between the panes, a pane
  over a part of it ends above it instead of covering its tools.

## [2.0.0] - 2026-12-27

Any number of features selected: the inspector, the layer panel and the
legend read what the features have in common from core instead of
making every one of them, and a style is written into many features in
parts. It works with core 3.0.0.

### Added in 2.0.0

- `InspectorSelection`, the type of what a section gets.

### Changed in 2.0.0

- The sections an application adds to the inspector
  (`InspectorSectionSpec`) get an `InspectorSelection` instead of an
  array of the features selected: `appliesTo`, `fields`, `onchange` and
  `render` take `{ ids, summary }`, the IDs of the features (an
  `IdSet`) and what `draw.features.summarize(ids)` gives of them. A
  section reads the rest from the draw instance: an attribute with
  `features.getProperty`, a feature with `features.get`, all of them
  with `selection.listFeatures()` (up to 10,000). For example:

  ```ts
  // before
  appliesTo: (features) => features.every((f) => f.type === 'Point'),
  fields: ([first]) => [/* ...first.properties.checked... */],
  onchange: (key, value, features) => {
    const patch = { properties: { [key]: value } };
    draw.features.updateMany(features.map((f) => ({ id: f.id, patch })));
  },
  // after
  appliesTo: ({ summary }) => summary.types.every((t) => t.type === 'Point'),
  fields: ({ ids }) => {
    const [first] = ids.iterate();
    const checked = draw.features.getProperty(first, 'checked');
    return [/* ...checked... */];
  },
  onchange: (key, value, { ids }) => {
    void draw.features.updateAll(ids, { properties: { [key]: value } });
  },
  ```

- The functions of a section are called again when the options of the
  draw instance change too, and, while a bulk edit writes its parts,
  once, after the last one.
- While a bulk edit writes its parts, the inspector and the legend show
  what was there before it, and change when it ends. A style changed for
  more than 100 features shows the new value of the fields changed at
  once (not when the style is reset), and goes back to the value of the
  drawing when the edit is refused or fails. When another operation ends
  in the middle, they show the values of that moment.
- The colors, names, visibility and locks of the rows of the layer panel
  do not change during a bulk edit that only writes values of the
  features, and change when it ends.
- The style of more than 100 features is written with
  `features.updateAll`, in parts, and a color when it is let go of, not
  at each color while it is dragged on the map: a drag is at most one
  operation of the drawing instead of one for each color. The changes
  made while it is written are merged, the last value of each field
  being written, also after the inspector is removed. A feature locked
  while it is written is skipped, where one locked feature refused the
  whole write before; a selection with a locked feature still cannot be
  changed.
- An opacity whose values round to the same percent (0.501 and 0.499)
  shows as mixed, not as 50%.
- The operations of several features can be pressed when a circle
  without a radius (data in error) is among them; core refuses it, and
  the error goes to `console.error`.
- A selection of more than 1,000 features that a panel hides is revealed
  from the box core gives of it, so on a map turned or tilted it can pan
  a little more than before.
- In the layer panel, a range selected with Shift keeps the rows selected
  before first in the order of the selection, and the order says which
  area a difference keeps: with the areas C, B and A from the top, A
  pressed and then C with Shift, A is kept, where C was before.
- kata ^1.11.0, for the color picker that tells when a color is let go
  of.

### Fixed in 2.0.0

- The legend of a layer of more than 10,000 features shows its rule; it
  threw `tooManyItems` before.
- Selecting many features, and each part of a bulk edit on them, no
  longer makes the panels read every feature selected (about 3 seconds
  for 100,000 in Node, at each part). They read the summary once, after
  the last part, and the layer panel counts the features of a layer
  without listing its items.

## [1.3.1] - 2026-10-04

kata ^1.9.2: the panes follow kata's measuring of what is seen.

### Fixed in 1.3.1

- The description of a feature is as far from the next block as other
  text (md + md), empty or not, and its name shares the baseline of its
  first line (#17).
- A ghost button alone in a Floating (the theme switch, the collapsed
  actions card) keeps its hit area inside the Floating's line, and the
  card's text is no longer against the line.
- Rows with ghost buttons and fields at rest are as tall as their text
  (kata 1.9): the inspector and the layer rows are tighter.

## [1.3.0] - 2026-10-04

From the review of the standard UI on kata 1.8: the map at a narrow
width, the actions card, the attribution and a selection under a pane.

### Added in 1.3.0

- A selection of drawn features that the panes hide is revealed: when
  its box on the screen is not inside the part of the map left visible
  (the container less the panes, the bottom sheet, the toolbar's band
  and the attribution), the map pans its centre there, without changing
  the zoom. A selection made on the map is visible and does not move it
  (#15).
- At a narrow width the attribution comes folded to its (i) button and
  the globe and compass controls are left out; zoom stays. A wide width
  is unchanged (#23).

### Changed in 1.3.0

- Each action of the actions card is one pressable row (a kata
  ListItem) with its name and its key at the end; the switch rows use
  the same columns, so the keys line up (#16).
- The attribution has the box of the corner controls in both forms: the
  line of a control group, square corners, and the corner's margin, so
  it no longer touches the map's edges or the toolbar (#18).
- kata ^1.8.1: the panes show kata's scrollbar when they scroll, so a
  layer pane above an open actions card shows that it scrolls (#20);
  disabled shapes have no hue.

### Fixed in 1.3.0

- A layer panel or a legend mounted alone paints the panel's surface
  and declares it, so what covers part of a row matches it.

## [1.2.1] - 2026-10-02

### Fixed in 1.2.1

- In a sheet the inspector passes the sheet's height to its panel, so
  the content scrolls and the foot stays in view (#14).
- The delete button of the toolbar is off while the draw is read-only,
  as the Delete of the inspector is (#19).
- The bottom corners and the actions card write what their observers
  measure in the next frame, so WebKit reports no ResizeObserver loop
  (#21).

## [1.2.0] - 2026-10-02

The narrow screen and the stage, from the visual review: the map's
padding and its controls follow the panes kata's Shell reports, the
actions card stands above the attribution and fits the map, the
inspector takes the width of its sheet and keeps its tabs in the head,
Delete has one place, maplibre-gl's controls follow the theme, and every
dataset is dragged among the layers. It reads kata 1.6.0.

### Added in 1.2.0

- maplibre-gl's controls in the map's container, those of the
  application too, follow the theme of `createDrawUI` (#10). The control
  container (`.maplibregl-control-container`) has `data-mgd-ui-controls`,
  to which the build moves kata's tokens as it does to `.mgd-ui`, and
  the `data-color-mode` of the root, following `setTheme` and the
  system; `destroy()` removes both. The groups of buttons, the lines
  between them, the attribution and the scale are painted with the
  tokens, and maplibre-gl's icons are inverted in the dark look.

### Changed in 1.2.0

- Every dataset is dragged among the layers in the layer panel (#6). A
  dataset of `above-store` or `below-store` dropped among the layers is
  moved to `layer-order` (`datasets.move`) and placed with
  `layers.reorder`; when the reorder is refused, it goes back to its
  own order. `LayerPanelDraw` needs `datasets.move`.
- The map's padding follows the inset of kata's Shell (`onlayout`)
  (#8): at the left, the room the left pane takes, beside the map or
  floating over it with its gap; at the bottom, the height of the
  sheets. The right pane, which opens with the selection, and the
  toolbar are no longer padding, so the view does not jump on a
  selection.
- The controls of the bottom right of the map (not the attribution)
  move to the left of the right pane, gap-md apart, while they would be
  under it, and the bottom left corner (the scale) rises above the
  attribution's box where that box reaches it across, as the two-line
  attribution of a narrow map does (#8). The attribution is only read;
  its compact form stays maplibre-gl's own.
- The actions card stands above the higher of the scale and the
  attribution's box where that box reaches the card across (#7). Its
  height is capped to the map above its place, less gap-md at the top
  and the button that opens the layer panel again while it shows, and
  the whole card scrolls.
- In a sheet, on a narrow map, the inspector takes the width of the
  sheet instead of the width of a panel (#9). The inspector of a feature
  passes its tabs to kata's InspectorFrame, so they stay in the head
  while the content scrolls; its measurements are under the head, and
  its description starts the content of each tab.
- Delete is in the lead of the foot for several features, layers or
  groups, as for one feature, instead of among the operations (#11).
- kata 1.6.0: the Footer of an inspector stacks only when its row does
  not fit, a sheet's half stage is the content's height, a narrow map
  opens one side sheet at a time, and the actions of a row of the layer
  panel that show on hover take no room until the row is hovered.

## [1.1.0] - 2026-10-01

The basemaps as the back of the stack in the layer panel, the datasets
as rows of the stack, a limit on the features the panel lists, the
snapping settings on the magnet, the actions of the application in a
card, the inspector on the first tab of its options, and the layer panel
without a pencil, in-place renaming and row counts. The word
`activeLayer` leaves the `Messages` type (a locale that still sets it is
ignored at runtime).

### Added in 1.1.0

- The datasets are rows of the layer panel, in their place in
  the stack: those of `above-store` in front of every layer, those of
  `layer-order` where `layers.getOrder()` places them among the layers,
  and those of `below-store` behind every layer. A row shows the ID of
  the dataset with a database mark, and the eye shows and hides it with
  `setVisible`. It has no lock, and a press
  on it leaves the selection as it is. A
  `layer-order` dataset is dragged among the layers (`layers.reorder`
  with its ID); the others stay. The rows follow `dataset.added`,
  `dataset.removed`, `dataset.reordered` and the `changed` event of each
  dataset. The option `datasets: false` (`LayerPanelOptions`) leaves
  them out. New word: `datasets`.
- The basemaps of the layer panel, `basemaps` (`{ id, label,
  style, preview }`), `basemap` and `onbasemap`, in the options of
  `createDrawUI` and of `createLayerPanel` (`LayerPanelOptions`). With
  two or more, the basemap row opens them on the right, in the place of
  the inspector: a list of their labels, each with its `preview` (a
  value of CSS `background`; a neutral square without one) and a check
  on the current one. Opening it clears the selection; a selection made
  on the map or in the tree, its close button and Escape close it.
  Choosing one replaces the map's style, calls `onbasemap` and leaves
  the list open; `basemap` names the current one at the start, and
  `ui.setBasemap(id)` and `ui.getBasemap()` change and read it. The
  drawing is drawn again on top of the new style. The layer panel put
  alone opens the list in the place of its sections.
- The legend lists the style rules of the datasets as well as
  those of the layers, in the order of the stack: a block for each
  dataset with a rule (`Dataset.getStyleRule()` of core), titled with
  its ID, with the rows `deriveLegend` gives and swatches shaped after
  the types of its first rows. It follows `dataset.added`,
  `dataset.removed`, `dataset.reordered` and the `changed` event of each
  dataset (the reasons `style` and `rows`). The word `noLegend` now says
  that no layer or dataset has a style rule. It needs core with
  `Dataset.getStyleRule()`.
- The actions of the application, rows of a card at the bottom
  left of the map, above maplibre-gl's scale: `ui.actions` (`add`,
  `remove`, `list`, `refresh`) and the options `actions` and
  `actionsTitle` of `createDrawUI`. An action (`ActionSpec`) is a switch
  (`kind: 'toggle'`), which shows what `checked` returns, or a button
  (`kind: 'action'`), and its `shortcut` is a key of the interface,
  listed with `?` under the title of the card. `run` is called by a
  press and by the key; `checked` and `disabled` are read again after
  each run and on `refresh()`, and `hint` is a caption under the row. A
  key the interface or another action uses is refused with an error, and
  `tools.add` refuses the key of an action. The card folds into one
  button from its head, starts folded on a map narrower than 48rem, and
  stands above the toolbar where it would reach it across; the layer
  panel floating at the left ends above it. New word: `actions`.
  `actionsOpen: false` starts the card folded.

### Changed in 1.1.0

- The layer panel lists up to 1,000 features in a layer, those
  of its groups included. A layer that holds more lists none of them and
  none of its groups: its one child is a row with their number and a
  hint, "12,345 features. Select them on the map.", which is not
  pressed, hidden, locked or dragged. The row of the layer works as
  before. Each row of the panel costs about a third of a millisecond to
  draw, so a layer of 20,000 features took seconds. `features`
  (`LayerPanelOptions`) is now `boolean | number`: `true` (the default)
  for the limit of 1,000, a number for another limit, `false` for no
  features; a number less than 0 throws. New word: `manyFeatures` (with
  `{count}`).
- The layer panel is a stack of two sections, as in the
  reference layout. The first, Stack (the new word `stack`), is the
  tree with the add menu in its head; the second, Basemap, holds one
  row with a globe mark and the name of the basemap the map shows: the
  label of the current one of `basemaps`, else the `name` of the map's
  style, else the word `basemap`. The panel lists the stack from the
  front, and the basemap is its back. The row is not a node of the tree:
  it is not dragged, hidden, locked or selected. Before the release, the
  menu of the basemaps was a button at the top right of the map, beside
  the theme button, and then a menu under the tree; both are gone.
- The inspector of a feature opens on the first tab of
  `inspector.tabs`, so `['attributes', 'style']` opens on Attributes.
  The default stays `['style', 'attributes']`, which opens on Style. Once
  a tab is chosen, it is kept from one feature to the next as before.
- The magnet of the toolbar opens the snapping settings above
  the toolbar instead of switching snapping: snapping, the kinds of
  target under it (vertices, edges, intersections and guides, off while
  snapping is off), snapping to datasets, tracing edges and moving shared
  vertices together, and the key that pauses snapping. Each switch writes
  `draw.options.update` and follows `options.changed`. The magnet stays
  pressed while snapping is on. New words: `snapVertex`, `snapEdge`,
  `snapIntersection`, `snapGuide`, `snapDatasets`, `traceEdges`,
  `sharedVertexDrag` and `snapPauseKey` (with `{key}`).

### Removed in 1.1.0

- Renaming in place in the layer panel (F2 or a double click on
  a row), as in the reference layout. The names of layers, groups and
  features are changed in the head of the inspector, which also ends a
  defect: a locked row could still be renamed in the tree.
- The pencil that marked the active layer (the layer drawn
  features go into) in the layer panel, as in the reference layout: the
  row of a layer looks the same whether it is active or not. Pressing a
  layer still makes it active (`layers.setActive`). The word
  `activeLayer` is gone with it; at run time a locale that still gives
  it is accepted and the word is ignored.

### Fixed in 1.1.0

- In the inspector of a feature, what a tab shows first is spaced
  from the line of the tabs as the content of a panel is from its head
  (pad-md to the first field, pad-lg to a section title). The panel of
  the tab is now a Stack of its own under the tabs, so kata's spacing of
  a first group applies; before, the title of the first section touched
  the line.
- The fields of the style have no "Style" title any more: they
  sit straight under the Style tab, and the sections of the application
  and Operations keep their titles. The reset of the style, which was an
  icon button in that title, is a "Reset the style" text action after
  the fields. In the same way, the shared fields of a selection, the
  fields of a group and the fields of a layer have no title repeating
  what the head says; the style rule of a layer keeps its title.
- The page without a bundler in the README names
  `@sakuzu/maplibre-gl-draw/geometry` in its import map, which the
  single-file build imports. The README also shows the package from
  React and from Vue, and a page that loads it from a CDN.

## [1.0.0] - 2026-10-01

The first release of the standard user interface of
`@sakuzu/maplibre-gl-draw`: the toolbar, the layer panel and the legend,
and the inspector, laid over the map with `createDrawUI` or put alone in
an element, built with kata and driven through a plain JavaScript API.
It works with `@sakuzu/maplibre-gl-draw` 2.x.

### Added

- `createDrawUI(draw, options)` lays kata's Shell over the map, with the
  toolbar at the bottom and the keyboard shortcuts.
- `createToolbar(draw, { target })` puts the toolbar alone in an element.
- The toolbar has the seven built-in tools (select, point, line,
  polygon, circle, freehand and image), the delete button and the
  snapping switch, and follows the mode and the selection of the draw
  instance.
- `ui.tools.add`, `ui.tools.remove` and `ui.tools.list` change the tools
  of the toolbar.
- The words come in English and Japanese, and any of them can be
  replaced (`locale`, `ui.setLocale`).
- `style.css` keeps kata's tokens on the root element `.mgd-ui`.
- The left region of `createDrawUI` holds the layer panel and the
  legend in two tabs (`layers`, `legend`), and Shift+L opens and closes
  it. `ui.layers` and `ui.legend` remove them.
- `createLayerPanel(draw, { target })` puts the tree of the layers,
  groups and features alone in an element: the eye, the lock, renaming,
  reordering by dragging, and the add menu.
- `createLegend(draw, { target })` puts the legend of the style rules of
  the layers alone in an element.
- The inspector on the right of `createDrawUI` (`inspector`, `units`):
  the name, the style, the measurements and the attributes of a
  feature; the shared fields and the operations of several features;
  the settings of a layer and of a group. `createInspector(draw,
  { target })` puts it alone in an element, and
  `ui.inspector.sections.add` adds a section of the application.
- `createDrawUI` keeps the map's padding to the interface: the width of
  a panel that stands beside the map on its side, and the toolbar's
  height with its gap at the bottom, so that `fitBounds` and `easeTo`
  keep clear of them. Floating panels and sheets leave the sides at 0,
  and `destroy()` gives the map its padding back. `padding: false`
  turns it off.
- The root element of the interface is kata's root in the page
  (`data-kata-root`): the tooltips and the probes kata appends go into
  it, where kata's tokens, the language and the theme apply.
- Built with kata 1.1.0. The Shell of `createDrawUI` lies over the map
  with kata's `overlay`: the map takes the pointer everywhere but the
  regions of the shell (the panels beside it, the toolbar, the scrim
  and the floating panels, and the sheets).
- The `theme` option (`light`, `dark`, or `auto` to follow the system's
  `prefers-color-scheme` as it changes; `auto` by default) of
  `createDrawUI`, `createToolbar`, `createLayerPanel`, `createLegend`
  and `createInspector`, and `ui.setTheme`. Light switches every token
  of kata's light theme on the root element.
- While the left region of `createDrawUI` is closed, a button at the top
  left of the map opens it again.
- The inspector of one feature shows its measurements and its
  description (changed where it stands) under its name, before the
  tabs; the Style tab has the fields of the style, the sections of the
  application and the operations, and the Attributes tab the list of
  the attributes. The line style and the shape of a point are selects.
- A button at the top right of `createDrawUI` switches between the
  light and the dark look (`themeToggle: false` leaves it out). It
  stands to the left of the inspector while the inspector is open.
- `createDrawUI` adds maplibre-gl's own controls to the map: the globe,
  the compass and the zoom at the bottom right, the scale at the bottom
  left (`mapControls`, true by default; false for none, or an object for
  some of them). `destroy()` removes them. A bottom corner the toolbar
  reaches across is lifted above the toolbar.
