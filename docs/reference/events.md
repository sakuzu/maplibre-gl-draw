# Events

Every event that `draw.on()` delivers, what it carries, when it fires and in
which order. The names and payloads are the keys of
[`DrawEvents`](../api/maplibre-gl-draw/interfaces/DrawEvents.md), and a
dataset has events of its own,
[`DatasetEvents`](../api/maplibre-gl-draw/interfaces/DatasetEvents.md). For
the method signatures see the [generated API reference](../api/index.md).

## Subscribing

```ts
import { createDraw } from '@sakuzu/maplibre-gl-draw';

const draw = createDraw(map);

const stop = draw.on('feature.created', ({ feature, source }) => {
  console.log('created', feature.id, source);
});

// Later: call the returned function, or pass the same listener to off()
stop();

// Only the next occurrence
draw.once('document.loaded', ({ result }) => console.log(result.featureIds.count()));
```

`on` and `once` return the function that unsubscribes. `off(event,
listener)` removes a listener given to either of them. A listener that is
not a function throws a `DrawError` with the code `invalidInput`.

An extension subscribes with `on`, `off` and `once` of its context. They
take the same names and payloads, and the subscriptions end by themselves
when the extension is removed (see [Plugins](../guides/plugins.md)).

## Delivery

Listeners run synchronously, inside the call that caused the change. When
`draw.features.create()` returns, its `feature.created` listeners have
already run.

A listener that throws is logged with `console.error`. It stops neither
the other listeners of the same event nor the operation that emitted it.

A listener added or removed while an event is being delivered takes effect
from the next event.

When a listener reads the instance (for example `draw.features.get()`), it
sees the state after the whole transaction, not the state between two
events of it.

No event can refuse or rewrite a change: every event arrives after the
change is made.

`draw.destroy()` drops every listener. No event fires after it.

## Event list

### Features

| Event | Payload |
| --- | --- |
| `feature.created` | `{ feature; source; hasMoreParts }` |
| `feature.updated` | `{ feature; previous; source; hasMoreParts }` |
| `feature.deleted` | `{ feature; source; hasMoreParts }` |
| `feature.moved` | `{ feature; from; to; source; hasMoreParts }` |

### Layers and groups

| Event | Payload |
| --- | --- |
| `layer.created` | `{ layer; source }` |
| `layer.updated` | `{ layer; previous; source }` |
| `layer.deleted` | `{ layer; source }` |
| `layer.reordered` | `{ order; previous; source }` |
| `group.created` | `{ group; source }` |
| `group.updated` | `{ group; previous; source }` |
| `group.moved` | `{ group; from: MoveTarget; to: MoveTarget; source }` |
| `group.deleted` | `{ group; source }` |

### The document

| Event | Payload |
| --- | --- |
| `metadata.updated` | `{ metadata; previous; source }` |
| `document.changed` | `DocumentChange` |
| `document.loaded` | `{ result: LoadResult; source }` |

### The state of this client

| Event | Payload |
| --- | --- |
| `selection.changed` | `{ selection; previous; operationId }` |
| `editingFeatures.changed` | `{ ids }` |
| `vertexSelection.changed` | `{ selection; previous }` |
| `mode.changed` | `{ mode; previous }` |
| `hidden.changed` | `{ ids }` |
| `rowFilter.changed` | `{ layerIds }` |
| `readOnly.changed` | `{ readOnly }` |
| `interactionLock.changed` | `{ locked }` |
| `options.changed` | `{ options: RuntimeOptions; previous: RuntimeOptions }` |

### Input

| Event | Payload |
| --- | --- |
| `drag.started` | `{ kind; operationId; selection; featureIds }` |
| `drag.changed` | as `drag.started`, and `{ operation; vertices; patch }` |
| `drag.ended` | as `drag.started`, and `{ operation; cancelled }` |
| `drag.written` | as `drag.started` |
| `snap.changed` | `{ result: SnapResult \| null }` |
| `preview.changed` | `{ feature; confirmedVertices?; highlightVertex? }` |
| `map.clicked` | `{ lngLat; point; hit: Hit \| null }` |
| `dataset.clicked` | `{ datasetId; rowIndex; row; lngLat; point }` |
| `image.requested` | `{ lngLat; zoom; layerId }` |

### Datasets

| Event | Payload |
| --- | --- |
| `dataset.added` | `{ dataset: Dataset }` |
| `dataset.removed` | `{ datasetId }` |
| `dataset.reordered` | `{ order; previous }` |

### Drawing

| Event | Payload |
| --- | --- |
| `layerStack.changed` | `{ entries: LayerStackEntry[] }` |
| `image.failed` | `{ error: DrawError; source; featureId? }` |

`lngLat` is `[longitude, latitude]` in degrees, and `point` is `[x, y]` in
CSS pixels from the top left of the map.

## Transactions

Every write belongs to a transaction. A method of the API is one
transaction, and so is a method such as `createMany`, a drag step and
`draw.transact(fn)`. A nested `transact` joins the outermost one.

A bulk edit (`features.translate`, `deleteMany`, `updateAll` and the
others of [`FeaturesCollection`](../api/maplibre-gl-draw/interfaces/FeaturesCollection.md),
a load and the write of a drag) is one operation, written in parts for
many features. Each part is a transaction of its own, with the
`operationId` of the operation and `hasMoreParts` on every part but the
last. `document.loaded` arrives after the last part of a load.

The events of the document fire when the outermost transaction ends, all
together, in the order below.

### One event per item

`feature.*`, `layer.*` and `group.*` fire once for every item that
changed, whatever caused the change. Loading 1,000 features fires
`feature.created` 1,000 times. This is what a listener that keeps another
copy in step (a server, a search index) needs.

Within one transaction, several updates of the same layer or group arrive
as one `layer.updated` or `group.updated`: its `previous` is the state
before the transaction and its `layer` or `group` the state after it.

`layer.updated` and `group.updated` tell of the values of the layer or the
group itself. Creating or deleting a feature in it does not fire them, and
neither does a change of the order inside it, which arrives as
`feature.moved` and `group.moved`.

### One event per transaction

`document.changed` fires once per transaction that changed the document
(features, layers, groups, metadata or files), after every other event of
it, with a [`DocumentChange`](../api/maplibre-gl-draw/interfaces/DocumentChange.md)
that holds every change of the transaction by category. `features` is
always there; another category is present only when the transaction changed
it.

| Field | What it holds |
| --- | --- |
| `source` | Where the writes came from |
| `operationId` | The operation, the same for every part of a bulk edit |
| `hasMoreParts` | `true` when more changes of the same operation follow |
| `stopped` | `true` on the last part of a bulk edit that stopped early |
| `features` | The IDs (`IdSet`) created, updated, deleted and moved |
| `layers` | The layers created, updated and deleted, and the stacking order |
| `groups` | `created`, `updated`, `deleted` and `moved` |
| `metadata` | The new metadata, the one before and the keys written |
| `files` | The embedded files created and deleted |
| `reset` | `true` when the whole document was cleared (see below) |

A listener that rebuilds a view on any change (a feature list, a legend)
listens to `document.changed`, so that a load of 1,000 features costs one
rebuild per part instead of 1,000. A listener that waits for the whole of
a bulk edit waits for the change without `hasMoreParts`.

A change has `reset` when a load with `mode: 'replace'` clears the
document in its first part, or when a Store takes in a document from
elsewhere. In such a change, everything the clear took out is told as
deleted, and what was written again in the same change, with the same
IDs, as created: a feature, layer or group kept by a replacement arrives
deleted and created, never updated.

A change of the selection, of the editing or of the mode alone does not
fire `document.changed`: it has its own event (`selection.changed`,
`editingFeatures.changed`, `mode.changed`). A listener that saves the
document can therefore save on every `document.changed`.

Neither the shape being drawn nor the state of a drag fires
`document.changed`. Hiding an item on this client (`draw.hidden`),
setting a filter of rows (`draw.rowFilters`), read-only, the interaction
lock and the options fire `hidden.changed`, `rowFilter.changed`,
`readOnly.changed`, `interactionLock.changed` and `options.changed`, and
never `document.changed`.

### Order within one transaction

The events of one transaction are emitted in this order.

1. `feature.created` for each created feature
2. `feature.updated` for each updated feature, each followed by
   `feature.moved` when the update moved it to another layer or group, then
   `feature.moved` for each feature moved within its layer or group
3. `feature.deleted` for each deleted feature
4. `layer.created`, `layer.updated`, `layer.deleted`, then
   `layer.reordered`
5. `group.created`, `group.updated`, `group.moved`, `group.deleted`
6. `metadata.updated`
7. `selection.changed`, then `editingFeatures.changed`
8. `mode.changed`
9. `vertexSelection.changed`
10. `hidden.changed`, `rowFilter.changed`, `readOnly.changed`, then
    `interactionLock.changed`
11. `document.changed`

In a change with `reset`, everything the change took out is told before
anything it wrote: first `feature.deleted`, `layer.deleted` and
`group.deleted`, then the other events in the order above. A listener
that applies the events in the order they arrive, and keeps features
under their layer or group, deletes first and then creates, so it keeps
what the replacement kept.

## Sources

The events of features, layers, groups and metadata carry `source`, and
so does `document.changed`. It says where the writes of the transaction
came from.

| Source | Writes |
| --- | --- |
| `local` | The user's operations and the calls of the API: the default |
| `load` | A load of any format, with the replacement of `mode: 'replace'` |
| `batch` | A bulk change meant to be one step |
| `silent` | A change a recorder of changes leaves out |
| `remote` | A change a replaced Store applies from outside the instance |
| `import` | Data an application or an extension loads by its own means |
| any other | Given to `transact`, by an extension or by a replaced Store |

The library itself writes `local`, `load` and `silent` (the selection a
drawing mode clears as it is entered). A load of any format is one
operation with `load`, written in parts: with `mode: 'replace'`, its first
part clears the document and carries `reset`. `document.loadMany` writes
all its sources as one such operation.

The library keeps no history of changes. `source`, the transaction
boundary and the `operationId` of the parts are what a listener that
records changes goes by (see
[Saving and loading](../guides/save-load.md)).

## Drags

A drag of the select mode (moving, resizing or rotating features, moving
or adding a vertex, dragging a handle) writes nothing while the pointer
moves. The features are drawn where the drag puts them, and the document
changes once, when the pointer is released. A drag that is cancelled
writes nothing.

`drag.started` fires when a drag starts, `drag.changed` on every move of
the pointer, and `drag.ended` when it ends, before the write. The write
arrives after `drag.ended`, as the operation `operationId` (in parts for
many features), so a listener groups its changes by that number.
`drag.written` fires once the write is over: after the last change of
that operation, or as soon as the write is refused or writes nothing.
The sketch of the drag is gone by then.

- `kind` is `feature` for moving, rotating or resizing the selected
  features (from a feature or from a handle of the box of the selection),
  `vertex` for moving or adding a vertex, and `handle` for the handles
  that give a patch (the radius of a circle, the handles of a feature type
  or of a handle provider)
- `selection` is what was selected when the drag started, and
  `featureIds` (an `IdSet`) the features the drag changes
- `drag.changed` carries what the drag shows now: `operation` for a move,
  a rotation or a scaling, `vertices` for a drag of vertices, and `patch`
  for a handle that gives a patch. The others are `null`. A handle whose
  patch changes where the pointer is released fires one more
  `drag.changed` there, before `drag.ended`
- `cancelled` is `true` when the drag was cancelled (Escape, a change of
  mode, read-only, nothing left in the drag). Nothing is written then,
  and no `drag.written` follows

A drag of a handle that belongs to no feature (`listGlobalHandles`) fires none
of these.

## Details per event

### feature.moved

Fires for a feature that changed its layer or its group, after its
`feature.updated`, and for one put at another position in the same layer or
group: `features.move`, `groups.create`, `selection.group` and the rest.
`from` and `to` are `MoveTarget`s, with the position in each place as
`index`. `{ groupId: null }` in `to` means the feature left its group and
stayed in its layer.

A move to another position in the same layer or group changes no field of
the feature, so it fires no `feature.updated`.

### group.moved

Fires when a group moved to another layer, or to another position in its
layer. `from` and `to` are `MoveTarget`s with the `layerId` and the
`index`.

### layer.reordered

Fires when the stacking order changed. `order` and `previous` are the whole
stacking order, from the back, including the entries that are not layers.

### document.loaded

Fires after `draw.document.load()` read something, when every event of the
load has fired, and once per item after `draw.document.loadMany()`.
`result` is the `LoadResult` the promise resolves to (the one of the item),
and `source` is the source of its writes, `load`. A load refused because
the document is read-only, and a load that fails, fire nothing. The layer
and the group that `LoadOptions.layer` and `LoadOptions.group` create come
in the same `document.changed` as the features, with `layer.created` and
`group.created` before this event, and `result.layerId` and
`result.groupId` name them.

### selection.changed

`selection` and `previous` are `{ type, ids }`, where `type` is `feature`,
`group`, `layer` or `null` when nothing is selected, and `ids` an `IdSet`.
`operationId` is the operation of the change of the document it came with,
or `null` when the selection changed alone. The selection holds only what
can be seen, so hiding or deleting a selected item fires it too.

### vertexSelection.changed

Fires when the selected vertices change. `selection` is `null` when no
vertex is selected.

### hidden.changed

Fires when the items this client hides change: `draw.hidden`, or the
deletion of a hidden item. `ids` is the whole set after the change, not the
difference.

### rowFilter.changed

Fires when the rows the filters of `draw.rowFilters` hide change: a filter
is set or taken away, or a change of the document creates, writes, moves
or deletes rows. `layerIds` lists the layers whose hidden rows changed. It
fires once per change, however many layers it lists, and not at all when
the same rows stay hidden. A layer that goes with the change is not
listed: `layer.deleted` tells it. While the deletion of a large layer is
written in parts, each part that deletes hidden rows lists the layer,
which is still there (the deletion can stop before the layer goes).

### readOnly.changed and interactionLock.changed

Fire when `draw.setReadOnly` or `draw.setInteractionLocked` changes the
value. Setting the value it already has fires nothing.

### options.changed

Fires inside `draw.options.update` once the new options are applied.
`options` and `previous` are what `draw.options.get()` returns after and
before the call, so a listener can compare them to see what changed. An
update that leaves every value as it was, such as `update({})`, fires
nothing, and neither does an update that throws. The options belong to
this client and are not part of the document, so the event is not part of
a transaction and fires no `document.changed`.

```ts
draw.on('options.changed', ({ options, previous }) => {
  if (options.snapping?.enabled !== previous.snapping?.enabled) {
    const pressed = String(options.snapping?.enabled === true);
    snapButton.setAttribute('aria-pressed', pressed);
  }
});
```

### snap.changed

Fires while drawing or editing, when the target of the snapping changes.
When the pointer leaves every target, it fires once with `result: null`.
Use it for a status line such as "snapped to a vertex".

### preview.changed

Fires every time the shape being drawn changes: at each vertex, at each
move of the pointer that moves the shape, and once with `feature: null`
when the shape is created, discarded or left. Nothing is throttled.
`feature` has the type, the geometry and the layer of the shape, the ID it
will be created with, and the radius of a circle. `confirmedVertices` and
`highlightVertex` are the options the shape was shown with
(`ModeContext.preview.set`): how many vertices from the start are placed,
and the vertex drawn highlighted. Each is left out when the mode did not
give it, and both are left out when the shape is cleared. Use it to show
the length while drawing, or to share the shape with other users and
draw it for them as the drawing user sees it.

### map.clicked

Every click on the map in the select mode, whether it hit a feature, a row
of a dataset or nothing. `lngLat` is the position of the pointer before
snapping, and `hit` the frontmost thing under it (`kind` is `feature`,
`dataset` or `companion`), or `null` when the click hit nothing. It does
not change the selection, and it does not fire in the drawing modes nor for
a click that an extension consumed. Use it when you need "a click anywhere
on the map", such as placing a marker of your own.

### dataset.clicked

A click in the select mode on a row of an interactive dataset that is the
frontmost thing under the pointer. It fires just before `map.clicked`, and
the dataset itself fires `clicked` with the same payload. A click on a
feature of the document, or on nothing, does not fire it: listen to
`map.clicked` for those.

### image.requested

Fires when the mode `drawImage` starts. The library does not open a file
dialog: your application picks the file and loads it with
`draw.document.load(file, { coordinate: lngLat, zoom, layerId })`.
`lngLat` is the clicked position when a click led to the mode (a listener
of `map.clicked` entered it), and the center of the map when the mode was
entered otherwise, such as by `draw.setMode('drawImage')` from a button.
`layerId` is the layer the image goes into. The mode returns to `select`
right after, and the mode cannot start while no layer can be written.

### dataset.added and dataset.removed

A dataset was added or removed.

- `dataset.added` fires in `draw.datasets.add`, once the dataset is
  listed: `draw.datasets.get(id)` returns it inside the listener
- `dataset.removed` fires in `draw.datasets.remove`, once the dataset is
  no longer listed
- Neither fires for a move (that is `dataset.reordered`), for a change of
  the rows or the look (that is the `changed` event of the dataset), nor
  when the instance is destroyed

The datasets that exist before you subscribe are not announced, so read
`draw.datasets.list()` once when you start following them (see
[Showing large data](../guides/large-data.md)).

### dataset.reordered

`draw.datasets.move` changed the order of the datasets. `order` and
`previous` are their IDs from the back to the front, as
`draw.datasets.list()` returns them.

- It fires when a dataset moved within its side of the document, or to
  another side, even when the IDs read in the same sequence
- A move that leaves the dataset where it was fires nothing
- The position of a dataset with `order: 'layerOrder'` follows the
  stacking order of the document, which is `layer.reordered`

### layerStack.changed

Fires when the divisions of the stacking order change: one is added or
removed, or the range of layers it draws changes. `entries` is the same
list that `draw.getLayerStack()` returns. An application that places its
own MapLibre layers between the divisions places them again here (see
[Layers](../guides/layers.md)).

### image.failed

The image of an Image feature could not be drawn. `source` is `image`,
`featureId` names the feature, and `error` is a `DrawError`:

- `unsupportedFormat` when the image could not be decoded. `details` holds
  what was thrown. It fires once per feature and image
- `notFound` when the document does not hold the file and no provider of
  `draw.extensions.fileProviders` gave it. `details.id` is the ID of the
  file, and `details.cause` what the last provider that failed threw, if
  one did. It fires once per feature until the file arrives, however often
  the file is asked for again. Without a provider it does not fire

A gray box is drawn in the place of an image that has nothing to be drawn
from.

A failure of `draw.document.load()` rejects its promise instead.

## The events of a dataset

A dataset has its own events, subscribed on the dataset with `on` and
`off`.

```ts
const roads = draw.datasets.add({ id: 'roads', rows, interactive: true });

roads.on('clicked', ({ row, lngLat }) => {
  showPopup(row.properties, lngLat);
});
roads.on('hovered', ({ rowIndex }) => setHighlight(rowIndex));
roads.on('changed', ({ reason }) => rebuildLegend(reason));
```

- `clicked` with `{ datasetId, rowIndex, row, lngLat, point }` fires when
  a row of this dataset is the frontmost hit of a click
- `hovered` with the same fields fires when the pointer moves onto another
  row, or off every row
- `changed` with `{ reason }` fires when the rows, the look, the
  visibility, the selection or the thinning changed

`clicked` and `hovered` fire only in the select mode, and only for a
dataset with `interactive: true`. `rowIndex` is the index of the row in
what the dataset was given, and `row` the row as a GeoJSON feature. When
the pointer leaves every row, `hovered` fires once with `rowIndex` and
`row` set to `null`. Moving over the same row fires nothing.

`changed` fires whatever `interactive` is. `reason` is one of these.

- `rows`: `setRows`, `setTable`, or the rows a provider returned
- `style`: `setStyleRule` or `setBaseStyle`
- `visibility`: `setVisible` switched it
- `selection`: `setSelectedRowIds` changed the selected rows
- `thinning`: the rows the thinning of overlapping points draws changed.
  One caused by `setCollisionThinning` or `setZoomScale` fires inside the
  call; one caused by the camera entering another zoom band fires right
  after the map drew the new rows

See [Showing large data](../guides/large-data.md).
