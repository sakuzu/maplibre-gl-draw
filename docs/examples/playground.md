---
aside: false
---

# Playground

A map to try the library on, with a small drawing to start from: the plan
of a street fair east of Tokyo Station.

```example
playground
```

## Things to try

- Click a shape, and drag it to move it.
- Click an area, such as the violet one. Drag a round handle to reshape
  it, a corner of the frame to resize it, and the dot above the frame to
  turn it.
- Change its colors, its lines and its name in the panel that opens.
- Draw your own with the tools at the bottom: points, lines, areas,
  circles, freehand lines and images.
- Open the layers with the button at the top left. Drag a row to change
  what lies in front, or hide it with the eye.
- On a wide enough map, turn it into a globe with the button at the
  right, and zoom out.
- Drop a GeoJSON file or an image of your own on the map.

Press `?` for the keys. Nothing is saved: load the page again to start
over.

## Put it on your own map

[Get started](get-started.md) is the same editor in a few lines of code.
Then the other examples add one thing each:

- [200,000 features](200000-features.md): a whole city that stays
  editable
- [Terrain](terrain.md) and [Globe](globe.md): drawing on 3D terrain and
  on the globe
- [Style rules and legend](style-rules-and-legend.md) and
  [Datasets](datasets.md): colors from your data
- [Save and load](save-and-load.md): keeping a drawing
- [Read-only viewer](read-only-viewer.md): showing one without editing
- [Plugins](plugins.md) and
  [Custom feature types](custom-feature-types.md): tools of your own
- [Build your own UI](custom-ui.md): the library without the standard UI

The page itself is in `playground/` of the repository
(`npm run dev:playground`, on port 3300).
