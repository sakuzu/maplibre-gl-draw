---
aside: false
---

# Plugins

A plugin adds a mode of its own to the drawing, and the page adds a tool
for that mode to the toolbar and a section for its features to the panel
on the right.

```example
plugins
```

The star at the end of the toolbar, or the key `S`, enters the mode of
the plugin: each click on the map puts a star there, until `Escape` or
another tool. Select a star: under its style, the Stamp section shows
whether it is planned or done, and a change there also changes its
color. The console logs the count the plugin keeps after each stamp and
after each change of tool.

The page has one action of its own, a switch in the card of actions at
the bottom left of the map. Its key is listed with `?` and left alone
while a field of the panels has the keyboard:

| Action | Key | What it does |
| --- | --- | --- |
| Stamp plugin | `U` | Removes or adds the plugin, its tool and its section |

Turn the switch off: the star leaves the toolbar, the Stamp section
leaves the panel, and the mode `stamp` is no longer registered, so
`draw.setMode('stamp')` throws `notFound`. The stars stay, as features
of the drawing with their state and their color. Turn it on again: the
plugin, its tool and its section come back, and the plugin counts from
zero.

## Code

The plugin (`stamp.ts`) registers the mode `stamp` through its context,
listens to `feature.created` to count the stars, and offers the count as
its `api` (2). Everything the plugin adds through its context goes away
with it when `plugins.remove` takes it out (5).

The standard UI has two openings for an extension (3, 4). `ui.tools.add`
puts a button for a registered mode on the toolbar, with its label, its
icon (SVG markup drawn with `currentColor`) and its key.
`ui.inspector.sections.add` adds a section to the inspector for the
features that `appliesTo` accepts. A section gets the IDs of the
features selected and their summary, not the features: `stampStates`
reads the attribute of each with `features.getProperty`, and stops at
the first feature that is no stamp. The UI draws the fields that
`fields` lists, and gives each change to `onchange`, which writes it
into all of the features selected with `features.updateAll`. The UI does
not know which plugin a tool or a section belongs to, so the page
removes them itself with `ui.tools.remove` and
`ui.inspector.sections.remove` as it removes the plugin (5). The page
asks the plugin for its count by name with `plugins.getApi` (7). The
switch (8) is a third opening, `ui.actions.add`: a row of the card of
actions with its key, whose state is `checked`, read again after each
press.

::: code-group
<<< @/../examples/plugins/main.ts
<<< @/../examples/plugins/stamp.ts
<<< @/../examples/plugins/data.ts
<<< @/../examples/plugins/index.html
:::

## Related

- [Plugins](../guides/plugins.md): the context of a plugin, its events,
  its api and the modes it adds
- [`Plugin`](../api/maplibre-gl-draw/interfaces/Plugin.md) and
  [`ModeContext`](../api/maplibre-gl-draw/interfaces/ModeContext.md),
  `commitFeature` among them
- [A tool for a mode of your own](../../ui/README.md#use) and
  [a section of the inspector](../../ui/README.md#inspector), the two
  openings of the standard UI
