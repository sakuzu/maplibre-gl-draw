# Styles

A feature's look comes from four places: its own `style`, the style rule
of its layer, the base style of its layer, and the defaults of the
instance. This guide covers each of them, the order in which they apply,
the legend a rule gives, and the strings the library returns, which a host
can replace for its language.

## Minimal code

```ts
// Color the features of a layer by an attribute
draw.layers.update(layerId, {
  styleRule: {
    kind: 'categorical',
    property: 'landuse',
    map: { park: '#4caf50', water: '#2196f3' },
    other: '#9e9e9e',
  },
});

// One feature keeps its own color whatever the rule says
draw.features.update(featureId, { style: { fillColor: '#ff9800' } });
```

The rule is evaluated when the layer is drawn, so a feature whose
`landuse` changes takes its new color at once, without touching `style`.

## A feature's own style

`Feature.style` is a `FeatureStyle`. Every key is optional; a key left out
takes the rule color, the base style of the layer or the default.

| Types | Keys |
| --- | --- |
| points | `pointColor`, `pointRadius`, `pointShape`, `pointOpacity` |
| outlines of points | `pointStrokeColor`, `pointStrokeWidth` |
| lines | `strokeColor`, `strokeOpacity`, `strokeWidth`, `lineStyle` |
| areas | the line keys, `fillColor`, `fillOpacity` |
| `Image` | `imageOpacity` |

Points are `Point` and `MultiPoint`; lines are `LineString`,
`MultiLineString` and `Freehand`; areas are `Polygon`, `MultiPolygon` and
`Circle`. The outline of a point marker is `pointStrokeColor` (white by
default) and `pointStrokeWidth` (2 by default); `strokeColor` and
`strokeWidth` are the lines and the outlines of areas only.

```ts
draw.features.create({
  type: 'LineString',
  geometry: {
    type: 'LineString',
    coordinates: [
      [139.7, 35.68],
      [139.71, 35.69],
    ],
  },
  style: { strokeColor: '#1e88e5', strokeWidth: 4, lineStyle: 'dashed' },
});
```

`features.update` merges the style key by key: the keys you give change,
the others stay, and a key given as `undefined` is removed, so the
feature takes what is under it again.

```ts
// Thicker, and back to the color of the rule
draw.features.update(featureId, {
  style: { strokeWidth: 6, strokeColor: undefined },
});
```

- Colors are CSS colors (`#1e88e5`, `rgb(30 136 229)`, `hsl(...)`,
  `tomato`); opacities run from 0 to 1. A value of the wrong type or
  form throws a `DrawError` with the code `invalidInput`
- `lineStyle` is `solid`, `dashed` or `dotted`
- `strokeWidth` is in pixels at the zoom the feature was drawn at, its
  reference zoom (the property `maplibre-gl-draw:createdZoom`). The line
  then grows and shrinks with the map like its geometry, like a line
  drawn on paper. There is no lower limit: below a pixel the line is
  drawn fainter instead of thinner, so it fades out as the map is zoomed
  out
- The drawing modes write the reference zoom unless the option
  `scaleWithZoom` is `false`. A feature without it (one created with
  `features.create`, or drawn with that option off) keeps its width in
  pixels on the screen at every zoom, unless its layer has a reference
  zoom
- A layer gives a reference zoom to its lines and outlines that have none
  of their own with the same key in its `metadata`
  ([below](#the-reference-zoom-of-a-layer))
- A point keeps its size on screen at every zoom
- `pointShape` is `circle`, `square`, `triangle` or `star`, and wins over
  the shape of the defaults, so the points of one instance can mix
  shapes. Whatever the shape, a point is hit like the circle that encloses
  it
- A locked feature refuses a style change ([Layers and groups](layers.md))
- A key that `FeatureStyle` does not define is kept, saved and loaded
  unchanged without a check, so an extension can store its own keys; the
  code that reads such a key checks its value

## Defaults

The keys that neither a feature nor its layer gives are set for the
instance with the option `style`, one `FeatureStyle` per kind: `point`,
`line`, `polygon`, `circle` and `image`. A key left out keeps the built-in
default.

```ts
import { createDraw } from '@sakuzu/maplibre-gl-draw';

const draw = createDraw(map, {
  style: {
    point: { pointColor: 'tomato', pointRadius: 6, pointShape: 'square' },
    line: { strokeColor: '#1e88e5', strokeWidth: 3 },
    polygon: { strokeColor: '#1a3380', fillColor: '#1a3380', fillOpacity: 0.15 },
  },
  previewStyle: { strokeColor: '#ff6f00' },
  selectionStyle: {
    boxSelection: {
      fillColor: '#ff6f00',
      fillOpacity: 0.1,
      strokeColor: '#ff6f00',
      strokeWidth: 1,
    },
  },
});
```

- `previewStyle` is the look of the shape being drawn: its stroke keys
  give its lines, its point keys its vertices (`pointStrokeColor` and
  `pointStrokeWidth` their outlines)
- `selectionStyle` is the look of the box around the selection and of its
  handles (resize, rotate, vertex, midpoint and radius handles, the center
  of a circle and the box of a box selection). Each part you give
  replaces the default of that part, so give it whole. Its colors are CSS
  colors and its sizes CSS pixels
- `circle` falls back to `polygon` when it is left out, and `image` takes
  only `imageOpacity`

Every one of them can change while the instance runs. `options.update`
merges what you give into the values already set:

```ts
draw.options.update({ style: { polygon: { fillOpacity: 0.4 } } });
draw.options.update({ scaleWithZoom: false });
```

An update that changed a value fires `options.changed` with the options
after and before it, so a control that shows an option can follow it (see
[the event reference](../reference/events.md#optionschanged)).

## The base style of a layer

A layer's `baseStyle` is the look its features share: one partial
`FeatureStyle` for the points (`point`), one for the lines (`stroke`) and
one for the areas (`fill`, their outline included).

```ts
// White outlines and a light fill for the areas, thicker lines
draw.layers.update(layerId, {
  baseStyle: {
    stroke: { strokeWidth: 4 },
    fill: { fillOpacity: 0.2, strokeColor: '#ffffff', strokeWidth: 1 },
  },
});

// Remove it
draw.layers.update(layerId, { baseStyle: undefined });
```

- The features are not written: a layer of any size changes in one write,
  a feature drawn later takes it too, and a feature with a key of its own
  keeps that key
- `layers.update` replaces the whole base style. To change one key, give
  what the layer has with that key changed
- An `Image` and a feature of a custom type do not take it
- It is saved with the document, and a change of it arrives as
  `layer.updated`. An export to GeoJSON does not write it, as it does not
  write the color of a rule
- A freehand stroke is created with a `strokeWidth` of 3 of its own,
  unless the base style of its layer has one
- A key that `FeatureStyle` does not define is kept unchanged, as in the
  style of a feature

`layers.create` and `layers.update` refuse a base style that is not valid
with `invalidInput`. The Store takes what it is given: for a layer you
write to it, `sanitizeBaseStyle(value)` of
`@sakuzu/maplibre-gl-draw/store` gives the usable part of a value that
comes from elsewhere, and `sanitizeStyleRule(value)` that of a style
rule. An extension that draws beside a feature, or
measures it, reads the style over the base style with `resolveLayerStyle`:

```ts
import { resolveLayerStyle } from '@sakuzu/maplibre-gl-draw';

const style = resolveLayerStyle(feature.style, draw.layers.get(layerId), feature.type);
```

## The reference zoom of a layer

Features created from code, such as those of an imported file, have no
reference zoom, and their lines stay as wide on the screen at every zoom.
To have them grow and shrink with the map as drawn lines do, give their
layer one, with the key `maplibre-gl-draw:createdZoom` in its `metadata`:

```ts
draw.layers.create({
  name: 'Roads',
  metadata: { 'maplibre-gl-draw:createdZoom': map.getZoom() },
});
```

- It applies to the lines, the freehand strokes, the areas and the
  circles without a reference zoom of their own. Points, images and
  features of a custom type do not take it
- The features are not written, so a layer of any size changes in one
  write
- `features.move` and `groups.move` to a layer with another reference
  zoom, or with none, write the one of the layer they leave to the
  features that took it, so that their widths stay as they were. A feature
  that had none takes that of the layer it goes to
- It is saved with the document. An export to GeoJSON does not write it

An extension that measures a width reads the zoom with
`resolveCreatedZoom(feature, layer)`: the one of the feature, then that of
the layer, or `undefined` when the width is fixed on the screen.

## Style rules

A layer's `styleRule` derives a color from the properties of each feature.
There are four kinds:

| `kind` | Use | Fields besides `property` and `other` |
| --- | --- | --- |
| `single` | one color for every feature | `color` only |
| `categorical` | a color per value | `map` |
| `graduated` | classes by breaks | `breaks`, `colors` |
| `continuous` | a ramp between two colors | `min`, `max`, `ramp` |

<!-- docs-check:
declare const otherLayerId: string;
-->

```ts
draw.layers.update(layerId, {
  styleRule: {
    kind: 'graduated',
    property: 'population',
    breaks: [1000, 5000, 10000],
    colors: ['#eff3ff', '#bdd7e7', '#6baed6', '#2171b5'],
    other: '#cccccc',
  },
});

draw.layers.update(otherLayerId, {
  styleRule: {
    kind: 'continuous',
    property: 'height',
    min: 0,
    max: 300,
    ramp: ['#fff5eb', '#7f2704'],
    other: '#cccccc',
  },
});

// Remove the rule
draw.layers.update(layerId, { styleRule: undefined });
```

- The colors of a rule are CSS colors; `evaluateStyleRule` and
  `deriveLegend` return them as `#rrggbb`
- `categorical` matches strings, numbers and booleans by their text
  (`String(value)`) against the keys of `map`
- `graduated` takes n ascending `breaks` and n + 1 `colors`: a value below
  `breaks[i]` gets `colors[i]`, and a value below none of them gets the
  last color
- `continuous` blends the two colors of `ramp` from `min` to `max` in the
  OKLab color space, so the middle does not turn muddy; values out of
  range take the color of the nearer end
- `styleRule` is an ordinary field of the layer: it is saved with the
  document, and a change of it arrives as `layer.updated` like any other
  change

A dataset takes the same rule type; see
[Showing large data](large-data.md).

## Which style wins

The look is put together key by key. The first of these that has the key
gives it; a key whose value is `undefined` counts as left out.

1. The feature's own `style`
2. The layer's rule, for the color of one channel: `pointColor` for
   points, `strokeColor` for lines, `fillColor` for areas and other types
3. The layer's `baseStyle`
4. The default of the instance

- The rule colors one channel only. An area gets its fill from the rule;
  its outline comes from its own style, the base style or the default
- Style keys other than the color (width, opacity, line style) apply
  together with the rule color
- A feature that lacks the property, or whose value does not fit the rule,
  gets `other`, not the default, so "no value" can be told from "no rule"
- `graduated` and `continuous` accept numbers only; a numeric string gets
  `other`

`features.getAppliedStyle(id)` returns the look a feature is drawn with,
every key filled in (the defaults of `style.circle` and `style.image`
included), which an inspector panel can show:

```ts
const look = draw.features.getAppliedStyle(featureId);
if (look) console.log(look.fillColor, look.strokeWidth, look.lineStyle);
```

The colors of the `style` option, of the base style of the layer and of
the style of the feature come back as the strings they were given, alpha
included; the color of a rule comes back as `#rrggbb`.

For many features, `features.summarize(target)` gives what they have in
common without reading them one at a time: how many there are, their
types, their layers, how many are locked, and the keys of the look that
are the same for all of them. It takes the same targets as the bulk
edits, the selection among them:

```ts
const { count, types, style } = draw.features.summarize({ selection: true });
if (count > 0) {
  const fill = style.fillColor ?? 'several colors';
  console.log(`${count} features filled with ${fill}`);
}
console.log(types.map((each) => `${each.type}: ${each.count}`).join(', '));
```

A key whose value differs between the features is not in `style`, which
is empty when the target holds no feature.
`ownStyleKeys` tells which keys some of the features set in their own
style, so a panel knows whether there is a style to take off. The call
reads every feature of the target before it returns: read it once when
the selection or the document changes, not in every frame.

The evaluation is also exposed as pure functions for other uses, such as
coloring a table row the same way as the map:

<!-- docs-check:
declare const rule: import('@sakuzu/maplibre-gl-draw').StyleRule;
-->

```ts
import { evaluateStyleRule, getStyleRuleChannel } from '@sakuzu/maplibre-gl-draw';

const color = evaluateStyleRule(rule, feature.properties);
const channel = getStyleRuleChannel(feature.type); // 'point', 'stroke' or 'fill'
```

## Legends

`deriveLegend(rule)` turns a rule into label and color pairs. The library
draws no legend; the host builds it.

```ts
import { deriveLegend } from '@sakuzu/maplibre-gl-draw';

const layer = draw.layers.get(layerId);
const entries = layer?.styleRule ? deriveLegend(layer.styleRule) : [];

const list = document.querySelector('#legend');
list?.replaceChildren(
  ...entries.map(({ label, color }) => {
    const item = document.createElement('li');
    item.style.setProperty('--swatch', color);
    item.textContent = label;
    return item;
  }),
);
```

| `kind` | Entries (English defaults) |
| --- | --- |
| `single` | `All` |
| `categorical` | the keys of `map` in order, then `Other` |
| `graduated` | `Below 1000`, `1000 to below 5000`, ..., `Other` |
| `continuous` | `min`, `max`, then `Other` |

Numbers are written with `String()`; digit separators and units are left
to the host.

## Messages

Every string the library returns as a value (the legend labels, the
descriptions of the snapping guides) comes from a table of messages. The
defaults are in English, the only language the library ships. Replace
entries for an instance with the option `messages`; the entries left out
keep the English default.

<!-- docs-check:
declare const rule: import('@sakuzu/maplibre-gl-draw').StyleRule;
-->

```ts
import { createDraw, deriveLegend } from '@sakuzu/maplibre-gl-draw';

const draw = createDraw(map, {
  messages: {
    legendOther: 'Autres',
    legendBelow: (upper) => `Moins de ${upper}`,
  },
});

// The table can change later
draw.options.update({ messages: { legendAll: 'Tout' } });

// deriveLegend has no instance, so it takes the table as an argument
deriveLegend(rule, { legendOther: 'Autres' });
```

A value is a string or a function that formats one from numbers already
turned into strings. The table belongs to the instance, so two maps on a
page can use different languages. There is no locale detection.

The words of the names the library gives new features, layers and groups
(`Layer 1`) are not in this table. Translate them with the option
`autoName` ([Drawing and editing](drawing.md)).

## Examples

- [Style features](../examples/style-features.md) gives each feature a
  style of its own, side by side, and changes the defaults of a type
- [Style rules and legend](../examples/style-rules-and-legend.md) gives
  a layer each kind of rule and shows its rows in the legend of the
  standard UI
- [Zoom and scale](../examples/zoom-and-scale.md) sets the reference
  zoom of features, compares widths that follow the zoom with widths
  fixed on the screen, and switches `scaleWithZoom`

## Reference

- [`FeatureStyle`](../api/maplibre-gl-draw/interfaces/FeatureStyle.md)
  and
  [`FeatureStyleResolved`](../api/maplibre-gl-draw/type-aliases/FeatureStyleResolved.md)
- [`StyleRule`](../api/maplibre-gl-draw/type-aliases/StyleRule.md)
- [`deriveLegend`](../api/maplibre-gl-draw/functions/deriveLegend.md)
  and [`LegendEntry`](../api/maplibre-gl-draw/interfaces/LegendEntry.md)
- [`evaluateStyleRule`](../api/maplibre-gl-draw/functions/evaluateStyleRule.md)
  and
  [`getStyleRuleChannel`](../api/maplibre-gl-draw/functions/getStyleRuleChannel.md)
- [`LayerBaseStyle`](../api/maplibre-gl-draw/type-aliases/LayerBaseStyle.md),
  [`resolveLayerStyle`](../api/maplibre-gl-draw/functions/resolveLayerStyle.md),
  [`resolveCreatedZoom`](../api/maplibre-gl-draw/functions/resolveCreatedZoom.md),
  [`sanitizeBaseStyle`](../api/maplibre-gl-draw/store/functions/sanitizeBaseStyle.md)
  and
  [`sanitizeStyleRule`](../api/maplibre-gl-draw/store/functions/sanitizeStyleRule.md)
- [`RuntimeOptions`](../api/maplibre-gl-draw/interfaces/RuntimeOptions.md)
  (`style`, `previewStyle`, `selectionStyle`, `scaleWithZoom`,
  `messages`) and
  [`SelectionStyleOptions`](../api/maplibre-gl-draw/interfaces/SelectionStyleOptions.md)
- [`Messages`](../api/maplibre-gl-draw/interfaces/Messages.md)
