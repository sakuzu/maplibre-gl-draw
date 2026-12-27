# Migrating

This guide moves an app and an extension from one major version to the
next. From 2.x, read [From 2.x to 3.0](#from-2x-to-30). From 1.0, go
to 3.0 at once: read
[the sections on 1.0](#from-10-what-changed-and-why), whose code is that
of 3.0, and then the one on 3.0 for how loads, deletions and changes
behave.

## From 2.x to 3.0

### Loads

`LoadResult.featureIds` is an `IdSet` instead of an array, as the IDs of
a `DocumentChange` are. Read it with `count()`, `has()`, `iterate()` or
`toArray()`; `toArray()` throws `tooManyItems` above 10,000 IDs, so read
the IDs of a large load with `iterate()`.

<!-- docs-check: skip -->

```ts
// 2.x
console.log(result.featureIds.length);
```

<!-- docs-check:
declare const file: File;
-->

```ts
// 3.0
const result = await draw.document.load(file);
console.log(result?.featureIds.count());
for (const id of result?.featureIds.iterate() ?? []) console.log(id);
```

A load is now a bulk edit, as `features.translate` is. It is written in
parts that share one `operationId`, with a pause between two parts, so a
large load is several `document.changed`, and `LoadResult` carries the
counts of the edit (`operationId`, `changedCount`, `stopped` and the
others). Code that took the one `document.changed` of a load as all of
it waits for the change without `hasMoreParts`, or listens to
`document.loaded`. The promise resolves only after the parts, which are
written in later tasks: a test that uses fake timers runs them while it
waits for a load. A load called inside `draw.transact` is not part of
that transaction.

A replacement now clears the whole document in its first part, which
carries `reset: true`:

- with GeoJSON and an image, the layers, their order, the metadata and
  the files are kept as before, but a listener receives them deleted and
  created again with the same IDs, where 2.x sent only the deletion of
  the features and the groups
- with a document of the library, the metadata becomes that of the file:
  a key the file does not have is gone, where 2.x kept the keys of the
  document it replaced

See [Saving and loading](save-load.md#while-a-load-writes) for what can
happen between two parts.

### Saved files

`document.toJSON()` writes the native format `4.0.0` (`4.1.0` from 3.1),
where 2.x wrote `3.0.0`. 3.0 reads the files of 2.x as they are, but 2.x
refuses every file 3.0 writes. Where several applications, or a server that
checks the version, read the same files, update all of them before the
first save.

### Lists

`features.list`, `groups.list` and `selection.listFeatures` throw a
`DrawError` with the new code `tooManyItems` when more than 10,000 items
match. 2.x had no limit. Read more with `features.iterate(filter)` and
`groups.iterate(filter)`, or ask only for what you need with `count`,
`features.getBBox` and `features.summarize`.

### Deletions

These methods return a promise of the counts of the edit (`EditCounts`),
or of `null` when the deletion is refused, where 2.x returned `true` or
`false` at once:

- `features.deleteMany`
- `layers.delete` and `layers.deleteMany`
- `selection.delete`

A promise is always truthy, so a test of the result written for 2.x no
longer sees a refusal. Await it. What is deleted is gone for certain once
the promise resolves, because many features are deleted in parts.

<!-- docs-check: skip -->

```ts
// 2.x
if (draw.selection.delete()) save();
```

<!-- docs-check:
declare function save(): void;
-->

```ts
// 3.0
if (await draw.selection.delete()) save();
```

`features.delete`, of one feature, still returns `true` or `false`.

`features.deleteMany` is no longer all or none. Locked features stay and
are counted in `lockedCount`, and the others are deleted; `null` means
that nothing was. An ID that names nothing is counted in `missingCount`
instead of throwing a `DrawError`, by `layers.delete` and
`layers.deleteMany` too. One locked layer still refuses the whole call.

### Sets of IDs

These values are an `IdSet` instead of an array too, read as the
`featureIds` of a load above:

- `Selection.ids`, so `draw.selection.get().ids`, and the `selection` and
  `previous` of `selection.changed`
- `draw.hidden.list()`, and the `ids` of `hidden.changed`
- the `featureIds` of `drag.started` and `drag.ended`
- what `Plugin.interaction.filterSelection` is given and returns: make the
  one it returns with `createIdSet`

`selection.set`, `add` and `remove` take an array or an `IdSet`, and so
do the bulk edits (`features.translate`, `deleteMany` and the others).
The methods that take an array of IDs (`features.union`, `moveMany`,
`groups.create`, `hidden.addMany`) do not: pass `ids.toArray()`.

### Layers and groups in 3.0

`Layer.items` and `Group.featureIds` are gone, so that reading a layer
does not list everything in it. Ask for what you need:

| 2.x | 3.0 |
| --- | --- |
| `layer.items.length` | `layers.countItems(id)` |
| `layer.items` | `layers.listItemIds(id, { start, end })` |
| `layer.items.indexOf(featureId)` | `features.getPosition(featureId)` |
| `layer.items.indexOf(groupId)` | `groups.getPosition(groupId)` |
| `group.featureIds.length` | `groups.countFeatures(id)` |
| `group.featureIds` | `groups.listFeatureIds(id, { start, end })` |

`features.getPosition` and `groups.getPosition` give the container of an
item and its `index` there, and `null` for an item that is not there. A
range holds at most 10,000 positions. The
document that `document.toJSON()` writes still has `items` and
`featureIds`, in the types `DocumentLayer` and `DocumentGroup`.

### Changes and events

`DocumentChange`, the payload of `document.changed`, carries the IDs of
the features and not the features:

| 2.x | 3.0 |
| --- | --- |
| `features.created`, an array of features | an `IdSet` |
| `features.updated`, with `previous` | an `IdSet` |
| `features.deleted`, an array of features | an `IdSet` |
| `features`, absent without changes | always there, its sets empty |
| `layerReorder`, `groupReorder` | `features.moved` and `groups.moved` |
| `selection` | the event `selection.changed` |
| `editing` | the event `editingFeatures.changed` |
| `mode` | the event `mode.changed` |

Read a feature created or updated with `features.get`. A
`DocumentChange` can no longer be given to `JSON.stringify` or
`postMessage`, where its sets come out empty or are refused: read the
sets first (see [A store of your
own](save-load.md#a-store-of-your-own)). To put back what a change did,
subscribe with `draw.document.subscribe` and the option
`previousValues`, and call `features.restore([change.previousValues])`,
with the values of every change of an edit in parts. `previousValues` is
there only when the change wrote features. `restore` writes back
features and the groups deleted with them, not layers nor metadata: when
a layer was deleted, create it again first, from `change.layers`. The
events `feature.updated` and `feature.deleted` still carry the feature
as it was, one event per feature.

- `feature.updated` has no `intermediate` any more. A drag writes nothing
  until it is let go of; `drag.changed` tells what it shows meanwhile
- `drag.ended` fires before the drag is written, where 2.x fired it after.
  Code that reads or saves the result listens to `drag.written`, or to the
  `document.changed` with the same `operationId`
- The `kind` of the drag events is `'feature'`, and no longer `'handle'`,
  for a drag that rotates or resizes the selection
- Creating, deleting or moving a feature no longer fires `layer.updated`
  or `group.updated`. Code that counts the items of a layer there listens
  to `feature.created`, `feature.deleted` and `feature.moved`, or to
  `document.changed`
- An item put at another position in its layer or its group fires
  `feature.moved` or `group.moved`, and not `layer.updated` or
  `group.updated`
- The event `error` is `image.failed`, with the same payload

### The Store in 3.0

An application that passes no `store` to `createDraw`, and does not call
`getStore()`, has nothing to change here. An extension reaches the same
Store as `ctx.store`.

The types `Store` and `StoreView` come from the entry
`@sakuzu/maplibre-gl-draw/store`, and are made anew. The Store holds the
features as rows of columns, and gives no feature objects.

- To read or write features, use `draw.features`. `getFeature`,
  `listFeatures`, `listFeaturesInOrder`, `createFeature`, `updateFeature`,
  `deleteFeature`, `reorderInLayer` and `reorderInGroup` of the Store are
  gone; its rows are read with `store.tables` and written
  with `createRows` and `writeRows`
- The state of this client is not in the Store any more. Use
  `draw.selection`, `draw.vertexSelection`, `draw.editingFeatures`,
  `draw.hidden`, `getMode` and `isReadOnly`
- `store.subscribe` delivers a `StoreChange`, with references to rows. For
  a `DocumentChange`, use `draw.document.subscribe`
- `store.transact` has to be told its `source`, and a group written to the
  Store has an `orderKey`
- A Store of your own is made by wrapping the one `createStore()` returns,
  and taking over some of its writes, rather than by writing every method

<!-- docs-check: skip -->

```ts
// 2.x
import type { Store } from '@sakuzu/maplibre-gl-draw';
```

```ts
// 3.0
import { createDraw } from '@sakuzu/maplibre-gl-draw';
import { createStore, type Store } from '@sakuzu/maplibre-gl-draw/store';

const base = createStore();
const store: Store = {
  ...base,
  // Refuses an empty title
  setMetadata: (metadata) =>
    metadata.title === '' ? false : base.setMetadata(metadata),
};
const draw = createDraw(map, { store });
```

### The standard UI

The version of `@sakuzu/maplibre-gl-draw-ui` for core 3.0 is 2.0. Update
the two packages together:

```sh
npm install @sakuzu/maplibre-gl-draw@^3.0.0 @sakuzu/maplibre-gl-draw-ui@^2.0.0
```

### Points drawn outside a dataset

`DatasetOptions.externalPointRender` and `Dataset.setExternalPointRender`
are gone. Give the pictures of the points with `pointPictures` and
`setPointPictures`, which draw them in the order of the rows (see
[Drawing points with pictures](large-data.md#drawing-points-with-pictures)).

### Heights and measures

2.x dropped the third value of a GeoJSON position. 3.0 keeps it, as a
height, and the fourth, as a measure, and `Feature.axes` names what they
are ([Heights and measures](../reference/data-format.md#heights-and-measures)).

- A position of `Feature.geometry` may have three or four values, and one
  that a position does not have is `NaN`. Code that hands a geometry to
  another library, or that takes a position for a pair, reads the first two
  values
- `features.update` with a `geometry` alone keeps the axes, and refuses
  positions with another number of values than they take. To write a
  geometry of longitudes and latitudes alone to a feature with heights,
  give `axes: null` with it
- `LoadResult` and `ParsedDocument` have `valuesLeftOutCount`, the number of
  features something of their positions was left out of
- `featureToGeoJSON` and `featuresToGeoJSON` throw `invalidInput` for a
  feature whose positions have three values or more and that has no `axes`
- An application that searched the file for heights before a load, to ask
  the user, no longer needs to

### Features without a geometry

2.x left a feature of a GeoJSON file with the geometry `null` out, and
named it in `skipped`. 3.0 loads it. It keeps its attributes and is not
drawn.

- `draw.features` gives it with the geometry
  `{ type: 'Point', coordinates: [] }`, so code that reads
  `coordinates[0]` of a point has to expect `undefined`
- In what `toJSON()`, `toGeoJSON()`, `featureToGeoJSON` and
  `featuresToGeoJSON` give, the type of `geometry` allows `null`

### Names

Methods that read a value, and the functions an extension gives, begin
with a verb, one thing has one name, and the values that are words are in
camelCase. These names of 2.x are gone, without an alias:

| 2.x | 3.0 |
| --- | --- |
| the modes `draw_` and a shape | `drawPoint`, `drawLine` and so on |
| `DrawErrorCode` with a hyphen | `notFound`, `invalidInput` and so on |
| `GeometryErrorCode` with a hyphen | `invalidInput`, `engineFailure` |
| `below-store` of `DatasetOrder` | `belowLayers` |
| `above-store` of `DatasetOrder` | `aboveLayers` |
| `layer-order` of `DatasetOrder` | `layerOrder` |
| `clickTolerance` of `RuntimeOptions` | `clickTolerancePx` |
| `dragThreshold` of `RuntimeOptions` | `dragThresholdPx` |
| `draw.selection.features()` | `listFeatures()` |
| `draw.hidden.get(id)` | `has(id)` |
| the event `error` | `image.failed` |
| `Dataset.getRowBounds(index)` | `getRowBBox(index)` |
| `PreparedTable.bounds` | `bbox` |
| `TableGeometry.coords` | `coordinates` |
| `ModeContext.writableLayer()` | `getWritableLayer()` |
| `ScreenContext.bounds(feature)` | `getBounds(feature)` |
| `ScreenContext.outline(feature)` | `getOutline(feature)` |
| `SnapContext.excludeIds` | `exceptIds` |
| `TerrainAnchors.elevation(lngLat)` | `getElevationMeters(lngLat)` |
| `TerrainAnchors.ghostOpacity(lngLat)` | `getOpacity(lngLat)` |
| `TerrainAnchors.generation()` | `getRevision()` |
| `FeatureTypeDefinition.bbox` | `getBBox` |
| `FeatureTypeDefinition.bounds` | `getBounds` |
| `FeatureTypeDefinition.outline` | `getOutline` |
| `FeatureTypeDefinition.handles` | `listHandles` |
| `FeatureTypeDefinition.snapCandidates` | `listSnapCandidates` |
| `SnapProvider.candidates` | `listCandidates` |
| `HandleProvider.handles` | `listHandles` |
| `HandleProvider.globalHandles` | `listGlobalHandles` |
| `Plugin.interaction.container` | `getContainer` |

An extension that still gives a function by its name of 2.x
(`FeatureTypeDefinition`, `SnapProvider`, `HandleProvider` and
`Plugin.interaction`) is refused with a `DrawError` (`invalidInput`)
that tells the new name. Left as it was, it would only have stopped
working without a word.

### Values and definitions

- The package depends on `@sakuzu/kasane`. A page that names its modules
  in an import map, or a project that lists the packages it allows, adds
  it
- The shape `'icon'` of the handles and the markers, and `iconId`, are
  gone. The built-in renderers drew a circle for it: give `'circle'`.
  Either is refused with `invalidInput`
- `TableGeometry.dimensions` is `'xy'` or `'xyz'` instead of `2` or `3`,
  which are refused. Without it the coordinates are still read as `'xy'`
- `appliesTo` of a built-in type overridden is not given the feature, but
  a `FeatureCandidate`: its `type`, its `style` and `getProperty(key)`.
  Read `feature.getProperty('icon')` instead of `feature.properties.icon`.
  There is no `id` and no `geometry`
- `CompanionProvider.has` is given the same `FeatureCandidate`. Read
  `feature.getProperty('highlight')` instead of
  `feature.properties.highlight`. A provider that answered from a list of
  IDs or from the geometry writes an attribute that tells the feature has
  a companion, and reads it. `draw`, `hitTest` and `onClick` are given the
  feature as before
- Many features drawn for the first time come over several frames, from
  the bottom of the stack, and not all in one. `draw.hasPendingWork()` is
  true meanwhile. To take a picture of the map, wait as in
  [Complete frames for a picture](./performance.md#complete-frames-for-a-picture).
  With `rendering: { timeSlicing: false }` the rows the Store has read are
  all drawn in the frame, as before
- The automatic names (`LineString 14`) start again from the largest
  number of the document when a load replaces it, where 2.x went on from
  the document before. Deleting a feature still does not free its number
- `Store.getMaxNameNumber` and `Store.recordNameNumber` are gone, and
  nothing calls them

## From 1.0: what changed and why

These sections move an application or an extension of 1.0 to 3.0. The
[migration table](../../CHANGELOG.md#migration-table) of 2.0.0 in the
change log lists every name of 1.0 with its name in 2.0; what changed
again is in [From 2.x to 3.0](#from-2x-to-30).

In 1.0 the instance had 81 methods side by side, named in several
styles, and each kind of extension was registered its own way. 2.0
groups the methods under the things they act on (features, layers,
groups, the selection, the document), and every collection has the
same standard methods. Writes return what they wrote, a wrong argument
throws a `DrawError`, and a refusal for the state returns `null` or
`false`. A feature holds GeoJSON, so what you pass in is what you get
back and what the GeoJSON export writes. Every 1.0 name changes and
none is kept as an alias, so an app is migrated in one step.

## The shape of the API

`createDraw(map, options)` returns a `Draw`. Its methods live on
resources:

- The collections are plural: `draw.features`, `draw.layers`,
  `draw.groups`, `draw.datasets`, `draw.hidden`, and the collections of
  `draw.extensions`
- A collection that records (features, layers, groups) has the eleven
  standard methods `get`, `getMany`, `list`, `count`, `has`, `create`,
  `createMany`, `update`, `updateMany`, `delete` and `deleteMany`. A
  collection of things added and removed (datasets, hidden items,
  extensions) has `get`, `list`, `count`, `has`, `add`, `addMany`,
  `remove` and `removeMany`; `draw.hidden` holds IDs alone, and has no
  `get`
- The single resources are singular: `draw.selection`,
  `draw.vertexSelection`, `draw.metadata`, `draw.options` and
  `draw.document`
- What the standard methods cannot say is a verb on the collection:
  `features.move`, `layers.reorder`, `features.union`, `features.split`.
  `get` and `set` in a verb are only for the state of the resource
  (`layers.getActive`, `layers.setActive`)
- What is not a resource stays on `draw`: `getMap`, `getMode`,
  `setMode`, `setReadOnly`, `transact`, `on`, `off`, `once`, `destroy`

Four rules hold everywhere:

- `create` and `update` return the resource they wrote. `update(id,
  patch)` changes only the keys given; `properties` and `style` merge
  key by key, and `undefined` removes a key
- `createMany`, `updateMany` and `moveMany` are one transaction: all of
  the items change, or none. `deleteMany` of the features and the other
  bulk edits are written in parts and return a promise
- A wrong argument (an unknown ID, an input of the wrong shape) throws
  a `DrawError` with a `code` (`notFound`, `alreadyExists`,
  `invalidInput`, `unsupportedFormat`, `invalidState`, `tooManyItems`).
  The bulk edits count an unknown ID instead. A write
  refused because of the state (read-only, a lock) returns `null` or
  `false`. In both cases nothing changes
- Events are named `resource.pastParticiple`: `feature.created`,
  `layer.reordered`, `selection.changed`. Apps and plugins subscribe to
  the same list, `DrawEvents`. `document.changed` arrives once per
  transaction with every change to the document, and the events of
  features, layers, groups and metadata carry the `source` of the
  write

A feature is `{ id, type, geometry, layerId, groupId, properties,
style, visible, locked }`. `geometry` is a GeoJSON geometry, and
`properties` are the GeoJSON properties. The library keeps its own
values there under keys that start with `maplibre-gl-draw:`
(`maplibre-gl-draw:rotation`); every other key is yours.
`isDrawProperty(key)` tells them apart.

## Migrating an app

### Install

Update the package, then let the type checker list the calls to
change:

```sh
npm install @sakuzu/maplibre-gl-draw@^3.0.0
```

A file saved by 1.0 (native format 2.x) loads as it is: it is upgraded
to the format 4.x on load.

### Create the instance

<!-- docs-check: skip -->

```ts
// 1.0
import { createMapLibreGLDraw } from '@sakuzu/maplibre-gl-draw';

const draw = createMapLibreGLDraw(map, { defaultMode: 'select' });
```

```ts
// 3.0
import { createDraw } from '@sakuzu/maplibre-gl-draw';

const draw = createDraw(map, { defaultMode: 'select' });
```

The modes that draw are named `drawPoint`, `drawLine`, `drawPolygon`,
`drawCircle`, `drawFreehand` and `drawImage`, where 1.0 wrote `draw_`
before the shape; `select` does not change. `setMode` throws a `DrawError`
for a mode it does not know.

### Features

<!-- docs-check: skip -->

```ts
// 1.0
const id = draw.addFeature({
  type: 'Point',
  coordinates: [139.767, 35.681],
  properties: { name: 'Station' },
});
if (id) {
  const point = draw.getFeature(id);
  draw.updateFeature(id, {
    properties: { ...point?.properties, visited: true },
  });
  draw.deleteFeature(id);
}
```

```ts
// 3.0
const point = draw.features.create({
  type: 'Point',
  geometry: { type: 'Point', coordinates: [139.767, 35.681] },
  properties: { name: 'Station' },
});
if (point) {
  draw.features.update(point.id, { properties: { visited: true } });
  draw.features.delete(point.id);
}
```

`create` returns the `Feature`, or `null` when the instance is
read-only. `update` merges the patch, so `name` stays. A patch cannot
change the ID, the type or the layer; `features.move` moves a feature.

The lists take a filter in place of separate methods:

```ts
const all = draw.features.list();
const visible = draw.features.list({ shown: true });
const inLayer = draw.features.count({ layerId });
```

`getVisibleFeatures()` becomes `list({ shown: true })`: the feature, its
group and its layer are all visible. `{ visible: true }` reads the
feature's own flag only.

`deleteAllFeatures()` becomes `deleteMany` with every layer:

```ts
await draw.features.deleteMany({
  layerIds: draw.layers.list().map((layer) => layer.id),
});
```

An unknown ID throws, where 1.0 threw a plain `Error` or did nothing:

```ts
import { DrawError } from '@sakuzu/maplibre-gl-draw';

try {
  draw.features.update(featureId, { visible: false });
} catch (error) {
  if (error instanceof DrawError && error.code === 'notFound') {
    console.warn('the feature is gone');
  } else {
    throw error;
  }
}
```

### Layers and groups

<!-- docs-check: skip -->

```ts
// 1.0
const roadsId = draw.addLayer('Roads');
if (roadsId) {
  draw.setActiveLayer(roadsId);
  draw.moveToLayer(featureId, roadsId);
  draw.setLayerOrder([...draw.getLayerOrder()].reverse());
}
const groupId = draw.addGroup([featureId], layerId, 'Block');
draw.removeFeatureFromGroup(featureId);
```

```ts
// 3.0
const roads = draw.layers.create({ name: 'Roads' });
if (roads) {
  draw.layers.setActive(roads.id);
  draw.features.move(featureId, { layerId: roads.id });
  draw.layers.reorder(draw.layers.list().map((l) => l.id).reverse());
}
const block = draw.groups.create({ featureIds: [featureId], name: 'Block' });
draw.features.move(featureId, { groupId: null });
```

`features.move` and `groups.move` take a `MoveTarget`: `{ layerId,
index? }` or `{ groupId, index? }`, where `index` 0 is the back and a
missing `index` is the front. `{ groupId: null }` takes a feature out of
its group and puts it just in front of the group. `Layer.order` is gone:
read it with `layers.listItemIds` and change it with `move`. A group has the
`layerId` of its layer. `groups.delete` dissolves a group and keeps its
features, as `ungroupGroup` did. `layers.getActive()` returns the
`Layer`, not its ID.

### Selection and hidden items

<!-- docs-check: skip -->

```ts
// 1.0
draw.select([featureId]);
const ids = draw.getSelectedIds();
draw.deselect();
draw.setLocallyHidden(layerId, true);
```

```ts
// 3.0
draw.selection.set('feature', [featureId]);
const ids = draw.selection.get().ids; // an IdSet
draw.selection.clear();
draw.hidden.add(layerId);
```

`selection.set` takes the type first. `selection.group()` returns the
new `Group`, and `selection.delete()` deletes what is selected and
returns a promise.

### Load and export

<!-- docs-check: skip -->

```ts
// 1.0
await draw.load(file);
const native = draw.export('native').data; // a string
const geojson = JSON.parse(draw.export('geojson').data);
```

<!-- docs-check:
declare const file: File;
-->

```ts
// 3.0
const result = await draw.document.load(file); // null when read-only
const native = JSON.stringify(draw.document.toJSON());
const geojson = draw.document.toGeoJSON();
```

`toJSON()` returns the document object (`DrawDocument`) and
`toGeoJSON()` a FeatureCollection; serialize them yourself, and name
the file in the app. `load` takes a `File`, a string, the native
document or GeoJSON (a FeatureCollection, a Feature or a geometry).
`options.mode` chooses between replacing the document (`replace`, the
default for the native format) and adding to it (`merge`, the default
for GeoJSON).

The GeoJSON export writes `properties` as they are stored, so the
values of the library appear under the `maplibre-gl-draw:` prefix. A
reader that wants only your attributes drops the keys for which
`isDrawProperty(key)` is true.

### Events

<!-- docs-check: skip -->

```ts
// 1.0
draw.on('draw.feature.create', ({ feature }) => console.log(feature.id));
draw.on('draw.features.change', () => save());
```

<!-- docs-check:
declare function save(): void;
-->

```ts
// 3.0
draw.on('feature.created', ({ feature, source }) => {
  console.log(feature.id, source);
});
const stop = draw.on('document.changed', () => save());
```

`on` returns the function that unsubscribes, and `once` subscribes to
one occurrence. `document.changed` covers layers, groups and metadata
too. To make several writes one change, wrap them in `transact`:

```ts
draw.transact(
  () => {
    draw.features.update(featureId, { visible: false });
    draw.layers.update(layerId, { opacity: 0.5 });
  },
  { source: 'toolbar' },
);
```

`draw.geometry.applied` is gone: `features.union` and the other
operations return their result.

### Options

<!-- docs-check: skip -->

```ts
// 1.0
const draw = createMapLibreGLDraw(map, {
  snap: { enabled: true },
  trace: { enabled: false },
  pixelRatio: 2,
});
draw.snapping.setEnabled(false);
draw.setRenderScale(0.5);
```

```ts
// 3.0
const draw = createDraw(map, {
  snapping: { enabled: true },
  tracing: { enabled: false },
  rendering: { pixelRatio: 2 },
  style: { polygon: { fillColor: '#3b82f6', fillOpacity: 0.3 } },
});
draw.options.update({ snapping: { enabled: false } });
draw.options.update({ rendering: { renderScale: 0.5 } });
```

Every option but `defaultMode`, `store`, `initDefaultLayer`, `generateId`
and `acceptsId` can change at run time through `draw.options`. The default
styles are keyed `point`, `line`, `polygon`, `circle` and `image`, with
the keys of `FeatureStyle`, and every color is a CSS color string. The look of the
shape being drawn is `previewStyle` (`style.tentative` in 1.0), and the
look of the selection box is `selectionStyle.boxSelection`
(`renderingStyle.boxSelectionStyle` in 1.0).

### Datasets

<!-- docs-check: skip -->

```ts
// 1.0
const places = draw.addDataset({ id: 'places', features });
places.on('click', ({ feature }) => console.log(feature.properties));
```

<!-- docs-check:
declare const rows: import('@sakuzu/maplibre-gl-draw').DatasetRow[];
-->

```ts
// 3.0
const places = draw.datasets.add({ id: 'places', rows });
places.on('clicked', ({ row }) => console.log(row.properties));
```

A dataset takes GeoJSON features in `rows`, a table in `table`, or a
`provider`. Its members use the word row: `setRows`, `setTable`,
`getRow`, `listRows`, `getSelectedRowIds`. `draw.datasets.remove(id)`
removes it. For a large table read in a Worker, the subpath
`@sakuzu/maplibre-gl-draw/columnar` is `@sakuzu/maplibre-gl-draw/table`:

<!-- docs-check:
declare const features: import('geojson').Feature[];
-->

```ts
import { prepareTable, tableFromFeatures } from '@sakuzu/maplibre-gl-draw/table';

const prepared = prepareTable(tableFromFeatures(features));
draw.datasets.add({ id: 'parcels', table: prepared });
```

### Geometry

`@sakuzu/maplibre-gl-draw/geometry` takes and returns GeoJSON, uses the
names of Turf, and measures in meters:

<!-- docs-check: skip -->

```ts
// 1.0
import {
  haversineDistanceMeters,
  sphericalArea,
  unionAll,
} from '@sakuzu/maplibre-gl-draw/geometry';
```

```ts
// 3.0
import { area, distance, union } from '@sakuzu/maplibre-gl-draw/geometry';

const meters = distance([139.7, 35.6], [139.8, 35.7]);
const polygons = draw.document
  .toGeoJSON()
  .features.flatMap((f) => (f.geometry?.type === 'Polygon' ? [f.geometry] : []));
const merged = union(polygons);
if (merged) console.log(area(merged), 'm²');
```

Where 1.0 had a two-argument form and an `All` form, there is now one
function that takes an array (`union`, `intersection`, `difference`).
`circle` replaces `generateCirclePolygon`, which is no longer exported
from the main entry. `EARTH_RADIUS_METERS` is 6371008.8, so lengths
and areas differ slightly from 1.0.

The operations that change the document are methods of `features`:
`features.union(ids)`, `features.difference(id, ids)`,
`features.intersection(ids)`, `features.split(id, lineId)` and
`features.buffer(ids, { distanceMeters })`. They take the IDs (pass
`draw.selection.get().ids.toArray()` for the selection) and return the features
they made.

## Migrating an extension

### Plugins

<!-- docs-check: skip -->

```ts
// 1.0
const plugin: Plugin = {
  name: 'logger',
  onInstall(ctx) {
    ctx.on('feature.create', ({ feature }) => console.log(feature.id));
  },
  hooks: {
    'drag:end': ({ featureIds }) => console.log(featureIds),
  },
  onKeyDown(event) {
    return event.key === 'l';
  },
};
draw.addPlugin(plugin);
```

```ts
// 3.0
import type { Plugin } from '@sakuzu/maplibre-gl-draw';

const logger: Plugin = {
  name: 'logger',
  onAdd(ctx) {
    ctx.on('feature.created', ({ feature }) => console.log(feature.id));
    ctx.on('drag.ended', ({ featureIds }) => console.log(featureIds.toArray()));
  },
  input: {
    onKeyDown: (event) => event.key === 'l',
  },
};
const removeLogger = draw.extensions.plugins.add(logger);
```

- `onInstall` and `onUninstall` are `onAdd` and `onRemove`
- `hooks` are events: `ctx.on` takes the names of `DrawEvents`, and
  the subscriptions end when the plugin is removed. `drag:start` and
  `drag:end` are `drag.started` and `drag.ended`
- The input receivers move to `input` (`onKeyDown`, `onPointerMove`,
  `onDrag`, `onPointerLeave`), and returning true consumes the event
- `filterSelection`, `onFeatureClick`, `onFeatureDoubleClick`,
  `onFeatureCreated` and the exclusive interaction (`isInteracting`,
  `finishInteraction`, `cancelInteraction`, `getInteractionContainer`)
  move to `interaction` as `filterSelection`, `onFeatureClick`,
  `onFeatureDoubleClick`, `onDrawCommit`, `isBusy`, `finish`, `cancel`
  and `getContainer`. The click receivers get the `Feature` and the event
- `Plugin.modes` goes: add modes with `ctx.extensions.modes.add`
- Plugins talk to each other through `api`, read with
  `draw.extensions.plugins.getApi(name)`. `emit` is gone

### Contexts

Every kind of extension gets one context. They share
`ExtensionContext`:

- `draw`, the whole public API. Read and write the document through
  it; `ctx.draw.features.update` replaces `ctx.updateFeature`, and
  `ctx.draw.transact(fn, { source })` replaces `ctx.batch` and the
  `source` argument of each write
- `store`, the `Store` of the instance, to read and subscribe to
- `on`, `off` and `once`, ended with the extension
- `terrain`, with `project`, `getElevationMeters`, `getOpacity` and
  `getRevision` (`projectAnchor`, `anchorElevationMeters` and
  `getAnchorElevationGeneration` in 1.0)
- `names`, whose `next(type)` gives the automatic name
- `screen`, with `project`, `unproject`, `getBounds(feature)`,
  `getOutline(feature)`, `zoom` and `pixelRatio` (`getBounds` replaces
  `computeBoundingBox`)
- `invalidate({ type, ids })`, which redraws (`invalidateFeatures`)
- `drawing`, the same object as `draw.drawing`, with `undoVertex()`,
  `redoVertex()` and `isDrawing()` for the vertices of the shape being
  drawn (`undoVertex` and `redoVertex` of the 1.0 `PluginContext`),
  `cancel()`, which cancels the shape, and `addVertex`, `moveTo`,
  `finish` and `isActive`, which drive it from code

A `PluginContext` adds `extensions`, the collections of
`draw.extensions`. What a plugin adds there is removed with the
plugin.

### Modes, feature types, overlays and providers

Every kind is added with `draw.extensions.<kind>.add` (or
`ctx.extensions` in a plugin), which returns the function that removes
it:

| 1.0 | 3.0 |
| --- | --- |
| `registerMode(name, factory)` | `extensions.modes.add(name, factory)` |
| `registerFeatureHandler` | `extensions.featureTypes.add` |
| `addOverlayRenderer` | `extensions.overlays.add` |
| `snapping.register` | `extensions.snapProviders.add` |
| `registerAuxiliaryHandleProvider` | `extensions.handleProviders.add` |
| `registerFeatureCompanionProvider` | `extensions.companionProviders.add` |

A mode factory receives its `ModeContext`, and its handler has
`onEnter` and `onExit` in place of `onStart` and `onStop`. Pointer
input arrives as `DrawPointerEvent` (`point`, `lngLat`, `snapped`,
`modifiers`, `pointerType`, `original`) in `onPointerDown`,
`onPointerMove`, `onPointerUp`, `onClick`, `onDoubleClick`,
`onDragStart`, `onDrag`, `onDragEnd` and `onDragCancel`, and keys as
`DrawKeyEvent`. The context of every extension, that of a mode and
that of a plugin, gives `hitTest(point)` and `snap(point)` in place of
the hit test services. The context of a mode also gives
`commitFeature(input)`, which gives a new feature its ID, layer,
automatic name and reference zoom the way the built-in modes do.
`preview.set` shows the shape being drawn, `cursor.set` changes the
cursor, and `listTraceRows(bbox)` gives the rows of datasets to trace
along (`getDatasetTraceFeatures`). On the handler, `writesFeatures` is
`writes`, `getSnapPreference` and `isSnapEnabledFor` are one
`snapPreference`, and `undoVertex` and `redoVertex` are `onUndoVertex`
and `onRedoVertex`.

<!-- docs-check: skip -->

```ts
// 1.0
draw.registerMode('draw_marker', () => ({
  modeName: 'draw_marker',
  onStart(context) {},
  onClick(event) {
    context.store.createFeature({ /* ... */ });
  },
}));
```

```ts
// 3.0
import type { ModeFactory } from '@sakuzu/maplibre-gl-draw';

const drawMarker: ModeFactory = (ctx) => ({
  onClick(event) {
    ctx.commitFeature({
      type: 'Point',
      geometry: { type: 'Point', coordinates: event.snapped.lngLat },
    });
    return true;
  },
});
draw.extensions.modes.add('draw_marker', drawMarker);
```

A custom feature type is a `FeatureTypeDefinition`: its `type`, the
`geometry` kind it holds, its `renderer`, and optional `hitTest`,
`boxSelect`, `getBounds`, `getOutline`, `getBBox`, `listHandles`,
`onHandleDrag` and `listSnapCandidates`.
Handles and snapping candidates of your own type belong there; a
`HandleProvider` or a `SnapProvider` is for adding them to a type that
is not yours. `onHandleDrag` and `HandleProvider.onDrag` return a
`FeaturePatch`. `candidateReachPx` is `hitPaddingPx`, and
`resizeStrategy` is gone: write a resize with `listHandles` and
`onHandleDrag`. A `HandleProvider` gives handles that belong to no
feature with `listGlobalHandles` (`getGlobalHandles`), and is told of the
start and the end of a drag with `onDragStart` and `onDragEnd`
(`onHandleDragStart` and `onHandleDragEnd`); a definition has
`onHandleDragStart` and `onHandleDragEnd` for the same. A
`CompanionProvider` keeps `has` and takes clicks with `onClick`
(`onCompanionClick`).

### RenderContext

A renderer receives one `RenderContext` in place of
`CustomRendererDrawContext`. `onAdd` and `onRemove` take `(map, gl)`,
the order of a MapLibre custom layer.

| `CustomRendererDrawContext` | `RenderContext` |
| --- | --- |
| `shaderData` | `shader` |
| `mainMatrixArray` | `projection` |
| `centerLngLat` | `offset`, already computed |
| `sdfLineRenderer` | `line` |
| `fillShaderManager` | `fill` |
| `pointShapeRenderer` | `point` |
| `terrain`, `opacity`, `pixelRatio` | the same names |

An overlay draws with `draw(ctx)` (with `ctx.projection` and
`ctx.zoom`), between layers with `drawForLayer(layerId, ctx)` and at
the level of the vertices with `drawVertices(ctx)`; `order` sets its
place among the overlays. The
`offset` is computed for you, so a call to `calculateOffsetUniforms` is
no longer needed. The shared renderers draw with `draw(geometry,
style, options)`.

### The webgl entry

The building blocks for custom shaders move from the main entry to
`@sakuzu/maplibre-gl-draw/webgl`: `OFFSET_MODE_GLSL`,
`ProjectionUniformManager`, `createProgram`, `applyDrawBlendState`,
`QuadShader` and the rest. That entry may change in a minor release;
the main entry follows semver. `getStrokeDashPattern` and
`getTerrainTessellationStep` are `dashPattern` and
`terrainTessellationStep` there. `ShaderData` and `OffsetUniforms`,
the types of the fields of `RenderContext`, stay in the main entry.
The parts that draw on the terrain take the `RenderContext` of the draw
call (or its `terrain`) in place of the terrain state
(`FrameDrawContext.terrain`): write `setTerrain(ctx)`,
`terrainTessellationStep(ctx)` and `drawQuadSurfaceOnTerrain(ctx, ...)`,
and construct `ProjectionUniformManager` and `QuadShader` without a
terrain. `TerrainContext` and `TerrainRenderState` are not exported. The
pure math that 1.0 exported
(oriented boxes, conversions between pixels and degrees, contrast
colors) is not exported any more: keep your own copy.

### The Store

A replacement Store is still passed as `options.store`, but the contract
is a new one: the Store holds the features as rows of columns, and
neither the state of this client nor that of the input is in it. Make one
from the built-in Store, as in [The Store in 3.0](#the-store-in-30).

## The full table

The [migration table](../../CHANGELOG.md#migration-table) of the
change log maps every 1.0 name to 2.0: the instance methods, the
events, the options, the model, the extensions, the exports of the main
entry, `/geometry` and `/table`.

## From 2.0 to 2.1

Nothing to change. 2.1 adds the event `options.changed`,
`Dataset.getStyleRule()` and the standard UI package
`@sakuzu/maplibre-gl-draw-ui`, and fixes the order of the layers after a
diffed `map.setStyle` (the drawing stays on top of the new style, as the
documentation always said). An app that called `setStyle` with
`{ diff: false }` to work around that can keep doing so or drop it.

## From mapbox-gl-draw or terra-draw

The concepts carry over: modes, a store of features, events and custom
modes. There is no built-in toolbar; your UI calls `setMode`. Events
are subscribed on the draw instance, and they fire for writes made
through the API as well.

| mapbox-gl-draw | This library |
| --- | --- |
| `new MapboxDraw()`, `map.addControl(draw)` | `createDraw(map)` |
| `changeMode('simple_select')` | `setMode('select')` |
| `changeMode('direct_select', ...)` | `setMode('select')` |
| `changeMode('draw_line_string')` | `setMode('drawLine')` |
| `add(featureCollection)` | `document.load(featureCollection)` |
| `get(id)` | `features.get(id)` |
| `getAll()` | `document.toGeoJSON()` |
| `getSelectedIds()` | `selection.get().ids.toArray()` |
| `delete(ids)` | `features.deleteMany(ids)` |
| `trash()` | `selection.delete()` |
| `setFeatureProperty(id, key, value)` | `features.update(id, patch)` |
| `draw.create`, `draw.update` | `feature.created`, `feature.updated` |
| `draw.delete` | `feature.deleted` |
| `draw.selectionchange` | `selection.changed` |
| `draw.modechange` | `mode.changed` |

| terra-draw | This library |
| --- | --- |
| `new TerraDraw({ adapter, modes })` | `createDraw(map)` |
| `setMode('linestring')` | `setMode('drawLine')` |
| `getSnapshot()` | `document.toGeoJSON()` |
| `addFeatures(features)` | `document.load(featureCollection)` |
| `removeFeatures(ids)` | `features.deleteMany(ids)` |
| `clear()` | `features.deleteMany(ids)` with every ID |
| `selectFeature(id)` | `selection.set('feature', [id])` |
| `on('change', ...)` | `on('document.changed', ...)` |

The select mode does the jobs of `simple_select` and `direct_select`:
the vertices of a selected feature can be dragged there. A feature
needs no `mode` property; its type decides. There is no built-in undo:
`draw.document.subscribe` gives the state before each change, and
`features.restore` writes it back (see [save and load](save-load.md)).
