# Changelog

All notable changes to `@sakuzu/maplibre-gl-draw` are recorded here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
the project follows semantic versioning.

## [Unreleased]

## [3.3.1] - 2027-01-01

The layer that stands in for an active layer that is gone, locked or hidden, or
that was never set, is the one at the back of the stacking order. Nothing of
the API changes.

### Fixed in 3.3.1

- When the active layer is deleted, the layer at the back becomes active, the
  first of `layers.list()`, as the guide says. It was the first layer created,
  which is another one once the layers are reordered. A drawing that cannot go
  into the active layer, as it is locked or hidden, goes into the first
  writable layer from the back in the same way, and so do the features of a
  load when an earlier document of the same `loadMany` removed the active
  layer. The same holds while no layer was made active yet: over a Store that
  already holds layers, or with `initDefaultLayer: false`. With the built-in
  Store, where the layers keep the order they were created in, nothing changes.
- The declarations of `document.load` and `document.stringify` name the cases
  that fail with `invalidState`, and that of `draw.transact` says that a load
  called inside it is an operation of its own.

## [3.3.0] - 2026-12-31

The geometry is part of the library again, and the library no longer depends on
`@sakuzu/geo-shapes`. Code written for 3.2 that does not import
`@sakuzu/geo-shapes` itself works as it is.

### Changed in 3.3.0

- The functions of `@sakuzu/maplibre-gl-draw/geometry` are in the library
  again, with the same names and results. Their files, in `dist/geometry/`,
  stay under the Apache License 2.0. The library depends on `polygon-clipping`
  instead of `@sakuzu/geo-shapes`.
- The package `@sakuzu/geo-shapes` gets no new versions. A program that imports
  it takes the same functions, and `GeometryError`, from
  `@sakuzu/maplibre-gl-draw/geometry`. The `GeometryError` of
  `@sakuzu/geo-shapes` is another class now, so `instanceof` with it is false
  for the errors of the library. The functions on arrays of coordinates of
  `@sakuzu/geo-shapes/coordinates` have no public entry any more: use those of
  `/geometry`, which take GeoJSON, where there is one.
- A page that names its modules in an import map, or a project that lists the
  packages it allows, no longer needs `@sakuzu/geo-shapes` and
  `@sakuzu/geo-shapes/coordinates`. It keeps `polygon-clipping`, which the
  library now imports itself.

## [3.2.0] - 2026-12-31

An extension draws the points of the layers with pictures in batches, and a
layer gives its lines and outlines the zoom their widths are measured at. The
geometry is a package of its own, `@sakuzu/geo-shapes`, for programs that need
no map. Code written for 3.1 works as it is.

### Added in 3.2.0

- `extensions.layerPictures` draws the `Point` features of the layers with
  pictures, such as emoji or map symbols, picked by the style of the point and
  by the value of one attribute. They are drawn in batches, in the order of
  the layer
  ([Custom types](docs/guides/custom-types.md#drawing-the-points-of-the-layers-with-pictures)).
  The types are `LayerPointPictures`, `LayerPicturePicker` and
  `LayerPicturesApi`.
- `FeatureCandidate.layerId`, the layer of the feature `appliesTo` and
  `CompanionProvider.has` are asked about. `appliesTo` is asked again when the
  base style of the layer changes.
- A layer gives a reference zoom to its lines and outlines that have none of
  their own, with the key `maplibre-gl-draw:createdZoom` in its `metadata`
  ([Styles](docs/guides/styles.md#the-reference-zoom-of-a-layer)). A feature
  moved to another layer takes it along, so its width stays.
  `resolveCreatedZoom` gives the zoom a width is measured at, and
  `FeatureStyleSample.createdZoom` of `features.updateAll` is that zoom.
  Points keep their size on the screen. A layer that already held a number
  there, which had no effect, is drawn with it.

### Changed in 3.2.0

- The functions of `@sakuzu/maplibre-gl-draw/geometry` are in a package of
  their own, `@sakuzu/geo-shapes`, which is under the Apache License 2.0. The
  library depends on it instead of `polygon-clipping`. The entry gives the
  same functions as before, and code that imports it works as it is. A page
  that names its modules in an import map, or a project that lists the
  packages it allows, adds `@sakuzu/geo-shapes` and its entry
  `@sakuzu/geo-shapes/coordinates`.

### Fixed in 3.2.0

- A double click on a feature that is not selected no longer zooms the map
  when its second click starts the interaction of a plugin, such as a text
  field.
- A double tap on a feature, or while drawing, no longer zooms the map, as a
  double click does not. Two taps too far apart to be a double click, more
  than 300 ms or 20 pixels, no longer zoom it either.
- A point of a layer whose `pointRadius` is 0 is drawn and hit at that size,
  as a row of a dataset is, and not at the default one.
- Every feature of a selection of more than 1,024, and of a highlight, has
  its frame again where a definition overrides its type and takes only some of
  its features (`appliesTo`), as the points with an icon of an extension. The
  features the definition left to the built-in type had none.

## [3.1.1] - 2026-12-30

Loading a document drawn with core alone into a shared document no longer
loses its drawing. Nothing of the API changes.

### Fixed in 3.1.1

- A load of a document of the library asks `acceptsId` about the ID of the
  `default-layer` of the file when the document loaded into has none, and
  gives the layer a new ID when it is not taken. It was kept without
  asking, so a shared document, whose sync takes only its own IDs, lost the
  layer with every feature on it, and what it held before the load.

## [3.1.0] - 2026-12-29

A layer has a base style, the look its features share, which changes the
look of a layer of any size in one write. Taking back edits brings back
more of what they changed, and a style rule of the wrong form no longer
stops the drawing. Code written for 3.0 works as it is.

### Added in 3.1.0

- `Layer.baseStyle`, the look the features of a layer share, for each part
  a style rule colors (`point`, `stroke` and `fill`), given to
  `layers.create` and `layers.update`. The look of a feature is put
  together key by key: its own style, the color of the layer rule, the base
  style, the default. The features are not written, so a layer of any size
  changes its look in one write. The drawing, the hit test, the frames of a
  selection, `features.getAppliedStyle` and `features.summarize` take it
  into account ([Styles](docs/guides/styles.md#the-base-style-of-a-layer)).
- The type `LayerBaseStyle`. `DatasetBaseStyle` is another name of it.
- `resolveLayerStyle(style, layer, type)` gives the style of a feature over
  the base style of its layer, for an extension that draws beside a feature
  or measures it.
- `sanitizeBaseStyle(value)` of the entry `/store` gives the usable part of
  a base style that came from outside, for a layer written to the Store, and
  `sanitizeStyleRule(value)` that of a style rule.
- `FeatureStyleSample.layerId`: the function given to `features.updateAll`
  is told the layer of the features.
- `RestoreOptions.exceptIds`, the features and the groups `features.restore`
  writes nothing of, for an extension that takes a step back of which a
  part was already taken back another way.
- `features.canRestore(values, { exceptIds })` tells whether the values
  hold anything `features.restore` would take back.

### Changed in 3.1.0

- The function given to `features.updateAll` is called once more for each
  further layer that has features of the same type, style and created zoom.
  It was called once for all the layers.
- `document.toJSON()` writes the native format 4.1.0, which adds the
  `baseStyle` of a layer. Data of 4.0.0 loads as it is. The library 3.0
  loads data of 4.1.0 with a warning on the console and draws the layers
  without their base style.
- A freehand stroke drawn into a layer whose base style has a `strokeWidth`
  for its lines is created without the `strokeWidth` of 3 of its own.
- A key given as `undefined` in the `style` of a row of a dataset, or in
  its `baseStyle`, counts as left out: the value under it shows. It used to
  give the default.

### Fixed in 3.1.0

- `features.restore` takes back changes of one geometry given one after the
  other, the last first. A vertex deleted before the
  one after it was deleted too stayed away, one added and then deleted came
  back for good, and one moved before a hole was added stayed moved. A
  vertex whose place cannot be told any more still stays as it is, and is
  counted in `skippedVertexCount`.
- Several places of a line or a ring changed at once: a vertex between them
  is followed by its position, and one moved is followed by those beside it
  (`VertexRef`). They were let go of when the number of vertices changed: a
  drag and the vertex selection lost them, and `features.restore` took back
  what another user did to them. The vertices of a shape moved as a whole
  keep their indices when a corner lands exactly where another one was,
  unless more of them land so than do not.
- A vertex deleted at the end of a line does not come back in another line
  of another length drawn in its place.
- A document in the native format whose layer has a style rule of the wrong
  form loads with the usable part of it, or without it. The drawing could
  throw on such a rule.
- `datasets.add` and `setStyleRule` of a dataset refuse with `invalidInput`
  a style rule that is not usable, and take the usable part of one with a
  part missing. The drawing could throw on such a rule.
- A `continuous` rule whose range has no finite length, such as one with a
  `min` of `-Infinity`, gives the first color of its ramp below `max`. The
  rows were not visible.
- A `categorical` rule gives `other` for an attribute such as
  `constructor`, which is not a key of its `map`.
- While a line or a polygon is drawn, a second click where the pointer
  placed the last vertex counts as a click on that vertex, also when
  snapping put it up to the snapping tolerance away. A double click could
  add one more vertex there, and a click on the end of a line did not
  finish it. A click that snaps exactly onto the vertex that finishes the
  shape, the first one of a polygon, finishes it from any distance: with a
  `tolerancePx` of the snapping above 10 it added a vertex there.

## [3.0.0] - 2026-12-27

A map holds hundreds of thousands of features: a layer keeps its features
as rows, and a selection, a load and a bulk edit of any size work on them
in parts. The names of the API follow one set of rules. The
[migration guide](docs/guides/migrating.md#from-2x-to-30) tells what an
application and an extension of 2.x change.

### Added in 3.0.0

- The event `drag.written` tells that the write of a drag of the select
  mode let go of is over: once for each drag `drag.ended` told not
  cancelled, after the last change of its operation, or as soon as the
  write is refused or writes nothing. The sketch of the drag is gone by
  then. A drag cancelled tells none.
- `DrawOptions.generateId`, given only when the instance is created,
  makes the ID of everything the library creates instead of the built-in
  ULIDs: features drawn or created without an ID, groups, layers, the
  files of images, the results of the geometry operations, and the
  features and files a GeoJSON load gives new IDs
  ([#36](https://github.com/sakuzu/maplibre-gl-draw/issues/36)).
- `parseGeoJSON(input, options)` and `parseNative(input, options)` read
  GeoJSON or a document of the library as `document.load` reads it and
  write nothing, the counterpart of `featuresToGeoJSON`. They return a
  `ParsedDocument`: the features, groups, files and layers with new IDs
  from `ParseOptions.generateId`, the references between them rewritten,
  and the features left out in `skipped` with a `DrawErrorCode`.
  `ParsedDocument.idMap` gives the new ID of each ID of the input, one map
  per kind, so that an application or an extension rewrites the references
  it keeps in `properties`, which the library leaves as they are
  ([#36](https://github.com/sakuzu/maplibre-gl-draw/issues/36)).
- `normalizeImage(image)` makes an image ready to be kept as
  `document.load` does with an image file: at most 4,096 pixels on its
  longer side, encoded as WebP (JPEG or PNG in a browser that cannot
  encode WebP). It takes and gives a `Blob`, and works in a Worker, where
  Safari does not hold the page while it encodes.
- `document.stringify` takes `getFile`, which gives the content of an
  image the document does not hold, so that it is written into the file.
- `draw.extensions.fileProviders` takes providers of the images the
  document names and does not hold. An image on the screen whose file is
  not in the document is asked for by its ID, and drawn when a provider
  gives its content as a `Blob`; the document stays as it is. When none
  has it, `image.failed` tells of each of its features with the code
  `notFound`, and `ctx.invalidate({ type: 'Image' })` asks again.
- `draw.highlights` draws sets of features, each feature in a frame of
  the color of its set, outside the frame of the selection, without
  changing the document or the selection. A set of two features drawn or
  more is also drawn in a dashed box of its color, and `frames: false`
  draws a set in its box only. The frames and the box follow the features
  during a drag. `getBBox` gives the box of a set as it is drawn now. As
  many sets as its `capacity` (255) are drawn at once; one more throws a
  `DrawError` with the code `tooManyItems`.
- `draw.rowFilters` shows some rows of a layer on this client, without
  changing the document: `set(layerId, { propertyKeys, isShown })` asks a
  function of the application about the values of the properties of each
  row, and then only about the rows a change creates, moves or writes one
  of the properties of. A row hidden is treated as one hidden with
  `draw.hidden`, and it works under read-only. `isHidden` and `listShown`
  tell the rows hidden, and the event `rowFilter.changed` the layers whose
  hidden rows changed.
- `features.summarize(target)` gives what a set of features has in
  common, without the features being made: their number, their types and
  layers, how many are locked, the keys of the look that are the same for
  all of them, and the keys some of them set in their own `style`. It
  takes the targets of the bulk edits (IDs, an `IdSet`, the selection,
  layers), for a panel of a selection of any size.
- `draw.selection.getBBox()` gives the box of the features selected, as
  `features.getBBox` gives it (the circle of a `Circle`, the picture of an
  `Image`), read without the features being made; null when nothing is
  selected.
- `draw.sketches` shows features of the document moved, with vertices put
  elsewhere, or with a patch over them, without writing the document and
  without a copy of them: `add`, `remove`, `list` and `get`. Extensions
  draw the drags of other users with it, and the drags of the selection
  mode are listed in it. Sketches of different kinds that name one
  feature are stacked in a fixed order (the patch, then the vertices put,
  then the move), in the coordinates of the document.
- `draw.rendered` reads features as they are drawn now, with the sketches
  that name them applied (`get` and `getMany`).
- `draw.drag.remove` takes features or vertices out of the drag going on,
  so that an extension leaves a feature another user has taken to that
  user's drag.
- The hit test, the box selection and the snapping find features where
  they are drawn: a feature a sketch draws moved, or with its vertices
  or its shape changed, is clicked, selected by a box and snapped to
  there, and not where the document holds it. So are the hit tests, the
  box selection and the snapping candidates of the feature types, and
  the hit tests of the companions.
- `hitTest` and `snap` belong to every context of an extension
  (`ExtensionContext`), not only to that of a mode, so a plugin and the
  handles it registers ask what is under a point and where it snaps.
  `hitTest` takes `exceptIds`, features not to hit with their
  companions, and `datasets: false`, which hits the feature under a row
  of a dataset. `snap` only asks: it changes neither the snap symbol on
  the map nor `snap.changed`. Once the plugin is removed or the mode is
  left, `hitTest` returns null and `snap` the position of the point.

- `draw.drag.remove(target, { write: true })` writes the features or the
  vertices taken out of the drag where the drag shows them first, as an
  operation of their own, so that the moves made of them so far are kept.
  A sketch of the select mode marked as being written draws them there
  until the write arrives, and a sketch added over them moves them from
  there. When they are all the drag changes, the drag ends as when it is
  let go of: written as its operation, `drag.ended` not cancelled, then
  `drag.written`.
- `features.getPosition(id)` and `groups.getPosition(id)` tell where an
  item is, as a `ContainerPosition`: the layer or the group it is in, and
  its position there as `layers.listItemIds` and `groups.listFeatureIds`
  count it, from the back. They find it by its place in the order,
  without reading the other items, and give `null` for an item that is
  not there and for a group with no feature.
- `layers.countItems`, `layers.listItemIds`, `groups.countFeatures`,
  `groups.listFeatureIds` and `getPosition` take an `ItemFilter`.
  `{ visible: true }` reads them as a viewer sees them: the hidden
  features and groups are left out, with the features of a hidden group,
  and the positions are counted among what is kept. A group whose
  features are all hidden stays an item, with no feature. The built-in
  Store keeps that order beside the whole one, so a range is read without
  the items before it.
- `DatasetOptions.pointPictures` and `Dataset.setPointPictures` draw the
  `Point` rows of a dataset with pictures (emoji, map symbols) in the
  order of the rows, in the same draw as the other rows. `getPicture`
  names the picture of a row, and a `PointPictureSource` tells where the
  pictures are in the texture that holds them.

- A feature keeps the heights and the measures of its positions, whatever
  the other features of its layer have. `Feature.axes`, which
  `features.create` and `features.update` take too, names what they are
  (`{ z: 'EPSG:6695' }`), and a position has two, three or four values by
  it. The native format writes them. GeoJSON writes a height above the
  ellipsoid (`OGC:CRS84h`) as the third value, and every value and name in
  `maplibre-gl-draw:coordinatesWithAxes`, which a load reads back.
- `LoadResult.valuesLeftOutCount` and `ParsedDocument.valuesLeftOutCount`
  give the number of features something of their positions was left out of,
  such as a fifth value.

- The bulk edits `features.translate`, `rotate`, `scale`, `updateAll` and
  `duplicate` edit any number of features (IDs, an `IdSet`,
  the selection, layers) as one operation, written in parts that keep the
  map responding. They return a promise of the counts of the edit.
  `features.restore` writes back the values before a change the same way.
  `draw.extensions.setTransformProvider` replaces the computation of the
  moves.
- `draw.document.subscribe` delivers every `DocumentChange`, with
  `previousValues` also the values before it, and `operationId` and
  `hasMoreParts` join the parts of one operation.
- `document.stringify` writes a large document or its GeoJSON as text
  without the objects of `toJSON` and `toGeoJSON`.
- `features.iterate` and `groups.iterate` go through any number of items,
  `features.getBBox` gives the box of features, layers or groups, and
  `features.getProperty` reads one property without making the feature.
- `draw.editingFeatures`, with its event `editingFeatures.changed`, holds
  the features this client marks as being edited in a field of an
  extension.
- The event `drag.changed` tells what a drag shows while it goes on.
- `draw.waitForWrites()` resolves when the edits started before it are
  written, and `draw.isTransacting()` tells whether a transaction is open.
- `DrawOptions.acceptsId` tells which of the IDs given by the caller or
  by a file can be kept.

### Changed in 3.0.0

- `document.toJSON()` writes the native format 4.0.0, in which a feature
  may have the geometry `null`. Files of 2.x (format 3.x) and of 1.0 load
  as before, but the library 2.x refuses the files written now: update
  every reader of them before the first save.
- `features.list`, `groups.list` and `selection.listFeatures` throw a
  `DrawError` with the new code `tooManyItems` when more than 10,000 items
  match. They had no limit.
- `drag.ended` fires before the write of the drag, and not after it.
  Listen to `drag.written` to read the result.
- A drag writes nothing until it is let go of. It wrote each step before.
- `features.deleteMany` deletes the features that are not locked and
  counts the locked ones, where it refused the whole call. An ID that names
  nothing is counted instead of throwing, by `layers.delete` and
  `layers.deleteMany` too.
- A load writes many features in parts, each a `document.changed` of its
  own. The first part of a replacement has `reset: true` and tells the
  layers as deleted and created again, and a document of the library
  replaces the metadata whole.
- A GeoJSON feature with the geometry `null` is loaded, as a feature
  without a geometry, and not left out in `skipped`. The types of what
  `toJSON`, `toGeoJSON`, `featureToGeoJSON` and `featuresToGeoJSON` give
  allow it.
- `featureToGeoJSON` and `featuresToGeoJSON` refuse positions of three
  values or more without `axes`.
- The codes of `GeometryErrorCode` are `invalidInput` and `engineFailure`.
- Creating, deleting or moving a feature does not fire `layer.updated` or
  `group.updated` any more.
- The package depends on `@sakuzu/kasane`, which holds the rows of the
  features.
- `features.deleteMany`, `layers.delete`, `layers.deleteMany` and
  `selection.delete` return a promise of the counts of the edit, or of
  `null` when it is refused, instead of a boolean. Many features are
  deleted in parts.
- The IDs of a selection, of `hidden.list()`, `hidden.changed`,
  `drag.started`, `drag.ended` and `LoadResult.featureIds`, and those
  `Plugin.interaction.filterSelection` takes and returns, are an `IdSet`
  instead of an array.
- `DocumentChange` carries the IDs of the features created, updated,
  deleted and moved instead of the features. The values before a change
  come to a subscriber of `draw.document.subscribe` that asks for them,
  and `features.restore` writes them back.
- `Store` and `StoreView` are exported by the entry
  `@sakuzu/maplibre-gl-draw/store`, which also makes the built-in Store
  (`createStore`). The contract is a new one: the Store holds the features
  as rows of columns, and the state of the client is not in it.
- The event `error` is named `image.failed`.
- A change of the order inside a layer or a group fires `feature.moved` or
  `group.moved` instead of `layer.updated` or `group.updated`.
- A load of GeoJSON keeps the third and the fourth value of a position, as
  a height and a measure named `unknown`. They were dropped before.
- The drags of the select mode that rotate or resize the selection are
  told with `kind: 'feature'` instead of `'handle'`, as a move is: they
  move the features by an operation alike. `handle` names the handles
  that give a patch (the radius of a circle, the handles of a feature type
  or of a handle provider).

- An image that cannot be drawn yet, or at all, is drawn as a gray box
  (`#cccccc`) of its place, size, rotation and opacity: while it is being
  decoded, when it is not in the document, and when its decoding failed.
  Nothing was drawn before. `draw.hasPendingWork()` is true until the
  images on the screen are drawn at their size.
- The rows of a dataset are drawn in their order, whatever their types: a
  row covers every row before it. Rows close together used to be drawn as
  polygons, then lines, then points, and the order between rows further
  apart was kept only roughly. When a dataset relied on that to show its
  points above its polygons, put the points after the polygons.
- With the terrain on, points, circles and the features of extensions are
  drawn in the stacking order, as they are without it: a polygon in front of
  a point covers the point, and the hit test takes what is seen. They were
  drawn above every polygon and line. The order between layers and datasets
  always holds. Inside one layer or dataset it holds while the features
  change from points to polygons or lines at most 8 times; past that, the
  points of that layer are drawn above its polygons and lines.
- The pieces a dataset is drawn in follow the order of its rows, not their
  place. Rows sorted by place draw fastest when a small area is in view.
  The points that thinning hides are held on the GPU too.
- Reading the box of a layer or a group (`features.getBBox`) is faster
  for many features: the rows are read a batch at a time instead of one at
  a time. `createIdSet` keeps one copy of the IDs.
- The published code is ES2022 instead of ES2020, so the private fields
  and methods of its classes run as the engine's own and not through
  helpers over a `WeakMap`. Reading the frames and the boxes of
  `draw.highlights` after a feature is deleted is several times faster.
  maplibre-gl v6 already ships ES2022 (static blocks in its classes), so
  the browsers it supports with WebGL2 are the same.
- Members of the public API have new names, without an alias: methods
  that read a value, and the functions an extension gives, begin with a
  verb, and one thing has one name. The
  [migration guide](docs/guides/migrating.md#names) lists the old names
  and the new.
  An extension that gives a function by its old name is refused with
  `invalidInput`.
- `TableGeometry.dimensions` is `'xy'` or `'xyz'` instead of `2` or `3`.
- `appliesTo` of a built-in type overridden is given a `FeatureCandidate`
  (`type`, `style` and `getProperty`) instead of the feature. The
  drawing makes no feature any more for the rows it asks about, and asks
  again when an attribute changes.
- `CompanionProvider.has` is given a `FeatureCandidate` too. A provider
  that read `feature.properties`, the `id` or the geometry has to change:
  see the [migration guide](docs/guides/migrating.md).
- Many features drawn for the first time come over several frames, from the
  bottom of the stack, instead of stopping the map for one long frame.
  `draw.hasPendingWork()` is true until the last.
- A point, a line or an area with a companion is drawn with the others of
  its layer, not one at a time, so one with many vertices no longer slows
  every frame.
- The numbers of the automatic names start again from the largest of the
  document when a load, or a write to the Store, replaces it. They went on
  from the document before.
- `draw.features.getMany` and `draw.rendered.getMany` read the features
  many at a time, and are several times faster for thousands of IDs.

### Removed in 3.0.0

- `Layer.items` and `Group.featureIds`. Read them with
  `layers.countItems`, `layers.listItemIds`, `groups.countFeatures` and
  `groups.listFeatureIds`. The saved document keeps both.
- `layerReorder`, `groupReorder`, `selection`, `editing` and `mode` of
  `DocumentChange`, and `intermediate` of `feature.updated`.
- `DatasetOptions.externalPointRender` and
  `Dataset.setExternalPointRender`. What an extension drew for them lay
  above every row. Give the pictures with `pointPictures` instead: they are
  drawn in the order of the rows. Where the predicate returned true,
  `getPicture` returns the name of the picture, and null where it returned
  false; `source.resolve` gives the texture that holds the pictures (see
  "Drawing points with pictures" in the
  [large data guide](docs/guides/large-data.md#drawing-points-with-pictures)).
  Nothing replaces them for drawing what is not a picture, such as a 3D
  model: `pointPictures` draws only rectangles of one 2D texture.
- The shape `'icon'` and `iconId` of the handles and the markers. The
  built-in renderers drew a circle for them.
- `draw.hidden.get`. `draw.hidden.has` gives the same.
- `Store.getMaxNameNumber` and `Store.recordNameNumber`, which nothing
  calls any more.

### Fixed in 3.0.0

- A selected point on the far side of the globe is no longer moved by a
  drag on the near side, and neither is any other selected feature there,
  nor its handles and vertices
  ([#25](https://github.com/sakuzu/maplibre-gl-draw/issues/25)).
- On a tilted map, and over terrain, the handles and the frame of the
  selection are grabbed where they are drawn. At a pitch of 60 degrees the
  place they were grabbed at was off by so much that a press on the middle
  of a handle could miss it.
- On a globe with terrain, points, handles and frames are drawn on the
  ground, and grabbed there. They were drawn at the height of the sea, and
  the handles and the vertices could not be grabbed.
  `TerrainAnchors.project` gives the point on the screen there too, where
  it gave a wrong one. A shader of your own that calls
  `projectTileWithElevation` with `ProjectionUniformManager` gives the
  elevation in meters on a globe, as maplibre's prelude takes it; the
  functions of `OFFSET_MODE_GLSL` do so.
- On a globe between zoom 11 and 12, where the globe turns into the flat
  map, the features on the other side of the antimeridian are drawn. They
  were missing.
- The picture of a point keeps its size while a globe turns into the flat
  map. It grew up to four times as large on the way from zoom 11 to 12.
- Over terrain, with many points selected, moving the pointer no longer
  holds the page (about 80 milliseconds a move with 1,024 points).
- Of several features selected, what is grabbed is the frame drawn around
  them, all of it, and the frame of each. With features more than half the
  world apart, a part of the frame did not grab, and places outside it
  did.
- A press beside the globe, outside the frame of a selected point near its
  edge, no longer grabs the point.
- A quick click with the mouse is no longer lost when the page is busy for
  more than 300 milliseconds between the press and the release. Nor do two
  quick taps fail to make a double click, or a tap act twice in a browser
  without `sourceCapabilities`, or a quick tap become a long press. A press
  is timed by when the input happened (`timeStamp`) and not by when the
  page handled it.
- A move of up to 1,024 selected features with the arrow keys is written as
  the key is let go of, and is no longer lost when the page is closed right
  after. Shapes of so many vertices that they take more than 50
  milliseconds to write are still written in several parts.
- The rotate handle of the selection stands off the frame by
  `selectionStyle.rotateHandle.distance` CSS pixels on a map seen from
  above, as the option says. It stood about twice as far at the equator,
  and farther at higher latitudes (25 pixels for the default of 10 at the
  latitude of Tokyo). To keep the handle about where it was, give a larger
  `distance`.
- The map no longer draws frames without end, with
  `draw.hasPendingWork()` left true, after features are moved to a layer
  that was drawn before and is hidden.
- A `clear` written to the Store directly, inside a transaction of an
  instance that wrote before it, no longer has the features, layers and
  groups it took out told as created. Inside such a transaction the
  features it takes out are always told as deleted, and an ID it took out
  can be created again.
- Over terrain, polygons and lines hidden with `draw.hidden` no longer
  stay painted on the ground, and polygons, lines and images shown again no
  longer stay missing, until the document changes or the map is zoomed.
- Over terrain with the map tilted, the outline of a polygon and a line have
  smooth edges. They were torn into small bites where the ground has fine
  relief, most of all at a high zoom, and left specks beside them
  ([#5](https://github.com/sakuzu/maplibre-gl-draw/issues/5)).
- Over terrain, a dataset removed and added again under the same ID shows its
  new contents. The polygons and lines of the one before stayed painted on
  the ground ([#29](https://github.com/sakuzu/maplibre-gl-draw/issues/29)).
- Several large images on the screen are all drawn. An image took the GPU
  memory of its whole size, so the second photo of 4,096 pixels was drawn
  very coarse, or not at all. Now an image takes the memory of the size it
  is drawn at, and when the images on the screen do not fit together, all
  of them are drawn a little coarser.
- Safari no longer holds the page for a tenth of a second and more for
  each large image it draws: the images are decoded in a Worker, made from
  a `blob:` URL when there are images to decode. Where the
  Content-Security-Policy of the page does not allow it
  (`worker-src blob:`), they are decoded on the thread of the page, as
  before.
- `document.load`, `parseNative` and `parseGeoJSON` convert an image
  without holding the thread while the browser encodes it (Safari still
  holds it), and an
  embedded image over 4,096 pixels read in a Worker is scaled down and
  kept. It was left out with its feature.
- A write of a few features (`update`, `updateMany` and the others) made
  while several bulk edits are under way comes after all of them. Only the
  edit being written was applied first to the features it touches, so an
  edit still waiting wrote over it later: features turned green right after
  two bulk edits, red then blue, ended blue. A `restore` or a `duplicate`
  that waits is still written after such a write, and so may be the edits
  started after one.
- What a listener writes while a part of a bulk edit with `ignoreLocks` is
  told keeps to the locks. It wrote to locked features.
- When the computation of moves set with `setTransformProvider` throws, the
  operation ends with a last change that has `stopped: true`, as for every
  edit that stops. The promise rejects with the error, as before.
- `destroy` ends the operation of an edit started in `draw.transact` that
  waits behind another. A subscriber was left waiting for its last change.
- Every bulk edit ends with one last change. It had two when a listener of
  the last one turned read-only on or destroyed the instance, and none
  when read-only was turned on in `draw.transact`, or when the edit
  refused inside the `draw.transact` it was started in.
- A group that `restore` writes back keeps its features when the first one
  back is deleted at once. The group was deleted with it, and the others
  came back outside any group.
- In `draw.transact`, a write to a feature that a `restore` under way has
  yet to reach reads the values written back, its group among them. It
  read the values of before: `moveMany` left the feature in its group, and
  the group stayed empty when its last feature was deleted.
- A feature deleted, created again with its ID and deleted once more in
  one `draw.transact` is told as deleted. Only `feature.updated` came, as
  if it was still there. One deleted and created twice is updated once.
  One created, deleted and created again there is told as created, once;
  it was told as deleted last.
- Another instance of the same `Store` reads the values written to a
  feature while it was in another layer, when one `draw.transact` moves it
  there and back. It kept the values of before.
- `duplicate` leaves no copy on top of its original when the computation
  of the offset throws.
- What a listener writes when it is told a change made with
  `draw.transact(fn, { ignoreLocks: true })` keeps to the locks.
- With several instances of one `Store`, each write a listener of one makes
  when it is told a write of another is a change of its own for the other,
  with its own operation, source and values before. They came as one, also
  with a write made in `store.transact`, the operation of a bulk edit ended
  that way was never told as ended, and `draw.transact` with another source
  threw there. Every instance is told the changes in the order they were
  written, each move with the positions of then; a change could come after
  a later one.
- A change that writes a feature and then deletes it tells the other
  instances the feature as it was before the change. They were told the
  values and the group it had just before its deletion. The `Store` lists
  a row deleted before its group goes to another layer, or there and back,
  as deleted only.
- When `restore` deletes a group the changes created, each feature it takes
  out of it is told once, as it was before. One that came back was told as
  created and then as updated out of that group.
- A write to a feature that a `deleteMany` under way deletes first throws a
  `DrawError` with the code `notFound`, also behind a `restore` that
  refuses. It threw an `Error` without a code there.
- The copies `duplicate` puts in a group of their own are in the layer of
  that group, when the first group moves to another layer meanwhile. When
  their group is deleted meanwhile, the copies made after go in no group;
  the edit rejected with an `Error` without a code.
- `feature.updated` of a `restore` gives in `previous` the values of before
  when no subscriber asks for the values before of its source, and
  `feature.deleted` the layer of before. A feature not read since it was
  made came with the new ones there.
- A subscriber that asks for the values before is told a change of
  geometries one of whose features an earlier listener moved to another
  layer. It was told nothing, and an error was logged.
- With the terrain on, the box of the selection, the line to its rotate
  handle and the boxes of the sets of `draw.highlights` keep their width
  on a slope. They were drawn thinner there, down to about half.
- A drag of a handle whose patch changes where the pointer is released
  fires one more `drag.changed` there, with that patch, before
  `drag.ended`, as the declaration of `drag.changed` says.
- An embedded image that has to be scaled down and that the browser
  cannot decode rejects a GeoJSON load or a load of a document of the
  library with a `DrawError` (`invalidInput`) instead of the error of
  the decoding
  ([#33](https://github.com/sakuzu/maplibre-gl-draw/issues/33)).
- An embedded image that the browser cannot encode in an accepted type
  rejects a load with `unsupportedFormat`, as an image file does,
  instead of `invalidInput`
  ([#35](https://github.com/sakuzu/maplibre-gl-draw/issues/35)).
- After a group moved, `layers.listItemIds` gave the order before, and
  `groups.getPosition` could give `null`, until the drawing had taken in
  the features of the group, a frame or more after the events of the
  move. A group moved meanwhile could end at another position than the
  one given. Both read the new order from the events of the move on.
  `features.list` and `features.iterate` still give the features in the
  order they are drawn in until the drawing is ready.

## [2.2.0] - 2026-10-10

Features can be written as GeoJSON without a drawing, a store that holds
only part of the document can keep the numbers of the automatic names,
and an image keeps a small format on a browser that cannot encode WebP.

### Added in 2.2.0

- `featuresToGeoJSON(features, options)` and `featureToGeoJSON(feature,
  options)` write features that need not be in a drawing with the rules of
  `document.toGeoJSON`: rounding, ring orientation, the antimeridian, the
  prefixed keys and the bbox. `ToGeoJSONOptions.getFile` reads the file of
  an Image by its ID, and an Image whose file it does not find is written
  without its pixels.
- `Store` gets two optional members, `getMaxNameNumber(type)` and
  `recordNameNumber(type, number)`. A store that holds only part of the
  document implements them so that a number used in the part it does not
  hold is not used again for an automatic name. A store without them is
  numbered as before.

### Changed in 2.2.0

- `FileData.mimeType` of an image that was converted is the type the
  browser returned, not the one requested
  ([#31](https://github.com/sakuzu/maplibre-gl-draw/issues/31)).
- When the browser cannot encode WebP, an image with no transparent pixel
  is encoded as JPEG (quality 0.92) instead of being kept as PNG, so a
  photo stays small. An image with a transparent pixel keeps the format
  the browser returns
  ([#34](https://github.com/sakuzu/maplibre-gl-draw/issues/34)).

## [2.1.4] - 2026-10-07

Two fixes to how sizes follow the zoom: the paths of a dataset that drew
at a fixed size, and sizes below one pixel that never disappeared.

### Fixed in 2.1.4

- A dataset applies the draw factors of its `zoomScale` (size and
  opacity) on every path it draws through. The selection highlight and
  the selected feature drawn on top of it, dashed and dotted lines and
  polygon outlines, and shapes that go through immediate mode used to be
  drawn at their stored size, so a selected point or a dashed line did
  not change with the zoom. The dash pattern is now made from the scaled
  width. `BatchManager.beginFrame` and `DisplayBatchTarget.beginFrame`
  take an optional `factors` that is combined with the layer factors
  ([#28](https://github.com/sakuzu/maplibre-gl-draw/issues/28)).
- Sizes below one pixel are drawn so that the ink on screen follows the
  real size and fades out smoothly. A point whose diameter is below
  1 px is drawn at 1 px with its alpha multiplied by the ratio of the
  areas, and a line or a polygon outline thinner than 1 px is drawn at
  1 px with its alpha multiplied by the width, on the flat map and on
  the terrain drape alike. Before, a shrinking point kept a faint blob
  of about the antialiasing width until its size was exactly 0. This
  applies to datasets and hand-drawn features. Nothing changes at 1 px
  and above, and no minimum or maximum size is added
  ([#28](https://github.com/sakuzu/maplibre-gl-draw/issues/28)).

## [2.1.3] - 2026-10-04

Two fixes: the snap indicator that stayed after its input, and the
selection frame of a point on the globe and on the terrain at a high
pitch.

### Fixed in 2.1.3

- The snap indicator stayed after the input that made it: after leaving
  the drawing mode, turning snapping off, Escape, or a pan, it went on
  showing the last result, and `snap.changed` did not report the end of
  the snap. The engine now clears the snap result when the mode changes,
  when snapping (or a kind of it) is turned off, when a mode declines to
  snap an input, and on cancel, and `snap.changed` reports `null` once
  ([#22](https://github.com/sakuzu/maplibre-gl-draw/issues/22)).
- The select mode snapped every input, so hovering near a vertex drew
  the indicator, against the guide ("only while drawing and while moving
  a vertex"). It now snaps its drags only. A select-mode plugin that
  read `event.snapped` on a hover or a click receives the raw position
  ([#22](https://github.com/sakuzu/maplibre-gl-draw/issues/22)).
- The selection frame of a point is drawn as a figure of the screen,
  like the mark: it keeps the size of the mark and the margin on the
  terrain at any pitch and at the edge of the globe, and a point on the
  far side of the globe gets no frame. The frame of a selection of
  several features is drawn on the box of its handles
  ([#12](https://github.com/sakuzu/maplibre-gl-draw/issues/12)).

## [2.1.2] - 2026-10-02

Three fixes: a plugin's fill, the click that finishes a plugin's
exclusive interaction, and the selection frame of a point on the
terrain. Nothing else changes.

### Fixed

- A plugin's `fill.draw` drew nothing: the fill shared with the render
  context of custom feature renderers was never given its shader, so a
  renderer that filled an area with it left the area empty. It is now
  prepared each frame with the other renderers.
- A click outside the element of a plugin's exclusive interaction
  finished the interaction and did nothing else, so it took a second
  click to select a feature. It now goes on as an ordinary click after
  `finish()`: it selects the feature under it, or clears the selection
  on the empty map. A click on the feature already selected does not
  call `onFeatureClick`, so it does not start another interaction.
- With the terrain on and the camera pitched, the selection frame of a
  point was stretched into a tall rectangle. It now lies flat at the
  elevation of the point and keeps the size of the marker and the margin
  ([#12](https://github.com/sakuzu/maplibre-gl-draw/issues/12)).

## [2.1.1] - 2026-10-02

Three fixes to the lines drawn on the terrain: their thickness on a
high-DPI display, their thickness between the vertices, and dashed lines
that sank into the ground. Nothing else changes.

### Fixed in 2.1.1

- With the terrain on, a solid line or the outline of a polygon was drawn
  half as thick on a high-DPI display (a device pixel ratio of 2) as
  without the terrain, when its width follows the zoom. It is now as
  thick with the terrain as without it.
- With the terrain on and the camera pitched, a solid line looked like a
  string of beads: it was thinner between its vertices than at them, and
  the outline of a polygon was thinner along its edges. Its thickness is
  now the same all along.
- With the terrain on and the camera pitched, a dashed or dotted line,
  and the dashed outline of a polygon, sank into the ground on the side
  towards the camera and showed a jagged edge. They are now painted on
  the ground like solid lines, with the same dashes as without the
  terrain.

## [2.1.0] - 2026-10-01

The standard UI package, the documentation site with twenty examples and
the playground on it, the event `options.changed`,
`Dataset.getStyleRule()`, and fixes to the order of the layers after a
diffed `setStyle`, to a drag across the antimeridian on the globe, to the
`/geometry` functions given a feature, and to `scaleWithZoom` changed at
runtime. Nothing changes incompatibly.

### Added in 2.1.0

- The event `options.changed`, with `{ options, previous }`: what
  `draw.options.get()` returns after and before a `draw.options.update`
  that changed a value. An update that changes nothing fires nothing,
  and the event is not a change of the document, so it fires no
  `document.changed`.
- Twenty examples built with the standard UI, each with its page
  on the site: `get-started`, `style-features`, `feature-properties`,
  `layers-and-groups`, `style-rules-and-legend`, `snapping-and-tracing`,
  `geometry-operations`, `images`, `editing-shapes`, `zoom-and-scale`,
  `save-and-load`, `terrain`, `globe`, `200000-features`, `datasets`,
  `columnar-data-in-a-worker`, `read-only-viewer`, `plugins`,
  `custom-feature-types` and `custom-ui`. Their basemap menu offers the
  OpenFreeMap styles.
- A sample of Overture Maps data for the examples, in
  `examples/public/data/` (not in the package): the 10,477 buildings and
  the 17,558 places of central Tokyo east of the station, as GeoJSON and
  GeoParquet. `npm run data:overture` (`scripts/fetch-overture-sample.mjs`)
  writes them again. The buildings are under the ODbL and the places
  under the CDLA Permissive 2.0;
  `THIRD_PARTY_NOTICES.md` and `examples/public/data/README.md` record
  the attribution and the licenses of every source. The `datasets`,
  `columnar-data-in-a-worker` and `style-rules-and-legend` examples show
  them.
- `Dataset.getStyleRule()`, the style rule of a dataset: the
  one last given to `setStyleRule`, or the one given to `datasets.add`,
  or `undefined` when there is none. A legend of the datasets reads it.

### Changed in 2.1.0

- The site (<https://sakuzu.github.io/maplibre-gl-draw/>) is
  the documentation site: getting started and the guides in English and
  Japanese, a gallery of the examples, each on a page that runs it
  beside its code, the playground under `/playground/` and the API
  reference under `/api/`, which opens with where each resource of
  `Draw` is. The examples with buttons of their own (`basic`,
  `save-load`, `style-rules`, `snapping-and-geometry`, `read-only`,
  `plugin`, `custom-feature-type`, `large-data` and `table-worker`) are
  replaced by the examples of the gallery, and their addresses, like
  those of the HTML pages of the API reference of 1.0 and 2.0, redirect
  to the pages that took their place. `npm run site:dev` serves the site
  with the examples and the playground for a local check.
- The playground is built on the standard UI, with the tools
  and the inspector sections of a plugin and of a custom feature type,
  and the switches that are not tools on Shift and a letter. It opens on
  an overview of every look one layer can hold; `?plain` opens it empty.
- The dev server of the examples (`npm run dev`) moves from
  port 3000 to 3200, and that of the playground
  (`npm run dev:playground`) from 3001 to 3300. They and
  `npm run test:e2e` need the standard UI built first
  (`npm run ui:build`).
- No sample geometry of the examples, the scenes of the
  playground or the development page of the standard UI lies over the
  Imperial Palace, its East Gardens or Kitanomaru Park. Each page keeps
  its data in a `data.ts` of its own, and a test walks all of it and
  fails when anything reaches into that area.

### Fixed in 2.1.0

- After `map.setStyle` in its default diff mode, the drawing is
  on top of the map again. maplibre leaves custom layers out of the
  style it diffs, so the layers of the new style were added above the
  drawing and hid it. The layers of the instance now move back on top on
  every `style.load`, in their order, with the map layers placed between
  them; a full `setStyle` (`diff: false`) works as before.
- `draw.options.update({ scaleWithZoom })` reaches the drawing
  modes at once. They kept the value given to `createDraw`, so a feature
  drawn after the option was turned off still got a reference zoom
  (`maplibre-gl-draw:createdZoom`), and one drawn after it was turned on
  got none.
- The functions of `/geometry` take a feature of the drawing as it
  is, as documented. A feature whose `type` names a geometry type
  (`Polygon`, `LineString` and so on) was read as a geometry and threw a
  `GeometryError` (`invalid-input`); an object with a `geometry` member
  that is a geometry is now read as a feature first, whatever its own
  `type`.
- On the globe, a freehand stroke drawn across the antimeridian is
  drawn as the stroke alone. The globe gives the pointer longitudes in
  [-180, 180], so where the pointer crossed the line (or slid along the
  edge of the sphere past it) the next point of the stroke was 360
  degrees from the one before, and a line went once round the globe
  along the parallel. The coordinates of a press now run on past 180 as
  they do on the flat map.

## [2.0.0] - 2026-09-30

2.0.0 redesigns the public API around resources and their collections.
Every name of 1.0 changes, and no deprecated alias is kept, so code
written for 1.0 has to be migrated: the
[migration guide](docs/guides/migrating.md) walks through it and the
tables below list every name. The package has four entries: the main
entry `@sakuzu/maplibre-gl-draw` (the instance, the model and the
extension contract, all under semver), `/geometry`, `/table`, and
`/webgl` (the building blocks for custom shaders, which may change in a
minor release). The native file format is 3.0.0, and files of 2.x are
upgraded when they are loaded. The GeoJSON export writes the values of
the library in `properties` under the `maplibre-gl-draw:` prefix.

### Added

- `draw.once` and `draw.transact(fn, { source, ignoreLocks })`; with
  `ignoreLocks` the writes of `fn` change locked features, groups and
  layers (read-only still refuses them).
- `getMany`, `count`, `has`, `createMany`, `updateMany` and
  `deleteMany` on every collection that records, and filters for
  `list` and `count`.
- `features.move`, `features.moveMany`, `groups.move` and
  `groups.moveMany`, which take a `MoveTarget`; `selection.add`,
  `selection.remove` and `selection.move`; `hidden.clear`;
  `features.getAppliedStyle`, which gives the colors of the options and
  of the feature as they were given; `features.isEditable`, which
  answers for read-only and the locks of a feature, its group and its
  layer.
- The events `feature.moved`, `document.loaded`,
  `vertexSelection.changed`, `drag.started`, `drag.ended` and
  `preview.changed`, which carries the shape being drawn and the
  `confirmedVertices` and `highlightVertex` it was shown with.
- `document.loadMany`, which reads several sources and writes all of
  them in one transaction: one `document.changed` for an import of
  several files.
- `LoadOptions.layer` and `LoadOptions.group`, which create a layer for
  the features and a group of them in the transaction of the load, for
  `load` and for each item of `loadMany`, and `LoadResult.layerId` and
  `LoadResult.groupId`, their IDs. An item of `loadMany` may name with
  `layerId` the layer an earlier item creates.
- `DRAW_PROPERTY_PREFIX`, `isDrawProperty`, `DrawProperties` and
  `MODES`.
- `layers.getOrder()`, the stacking order as `layers.reorder` takes it:
  the layers, the `layer-order` datasets and the external entries.
- `FeatureFilter.shown`, which keeps the features whose own `visible`,
  their group's and their layer's are all true; `visible` stays the
  feature's own flag.
- `FeaturePatch`, `LayerInput`, `LayerPatch`, `GroupInput`,
  `GroupPatch`, the filters, `MoveTarget`, `LoadSource`, and the `mode`
  of `LoadOptions` (`replace` or `merge`).
- `FeatureStyle.pointStrokeColor` and `pointStrokeWidth`, the outline of
  a point marker (white and 2 pixels by default). `strokeColor` and
  `strokeWidth` are the lines and the outlines of areas, also in the
  options `style.point` and `previewStyle`.
- `FeatureStyle.pointOpacity`, the option `previewStyle` for the shape
  being drawn, and `selectionStyle.boxSelection` for the selection box.
- `ScreenContext.outline`, the four corners of the selection frame of
  any feature on the screen, turned as the shape is, without the margin
  the frame is drawn with.
- `draw.drawing`, which drives the shape the current drawing mode is
  drawing from code: `addVertex`, `moveTo` and `finish` act as a click,
  a pointer move and Enter would, without snapping and through the
  `input` receivers of the plugins, and `cancel`, `undoVertex`,
  `redoVertex`, `isActive` and `isDrawing` go with them. Their positions
  are exact: the events carry `DrawPointerEvent.programmatic`, and the
  click tolerance of the pointer does not apply to them.
- The contexts of the extensions: `terrain`, `names`, `screen` and
  `invalidate` and `drawing` (the same object as `draw.drawing`) for
  every kind, and
  `hitTest`, `snap`, `commitFeature`, `preview`, `cursor` and
  `listTraceRows` for a mode.
- `FeatureTypeDefinition.outline`, the four corners of the selection
  frame of a type whose shape turns (the engine adds
  `selectionStyle.boundingBox.margin` on every side when it draws the
  frame), and `FeatureTypeDefinition.bbox`,
  the extent on the map the spatial index takes for a type that draws
  beyond its geometry.
- `onDragStart` and `onDragEnd` of `HandleProvider`, and
  `onHandleDragStart` and `onHandleDragEnd` of `FeatureTypeDefinition`,
  around a drag of a handle; `false` from the start refuses the drag.
- `DatasetRow.style`, the look of a row, which the rows read back
  carry.
- `extensions.featureTypes.override`, which puts a definition in the
  place of a built-in type of the same name until the function it
  returns puts the built-in type back, and
  `FeatureTypeDefinition.appliesTo`, which narrows an override to some
  features of the type and leaves the others to the built-in type.
- In `/geometry`: `midpoint`, `along`, `nearestPointOnLine`,
  `perimeter`, `makeValid`, `rewind` and `metersToDegrees`.
- In `/table`: `tableFromFeatures`, `createTableBuilder` and
  `TableBuilder`, which build a table from GeoJSON, and
  `PreparedTable.length` and `PreparedTable.bounds`, the number of rows
  and the extent of a prepared table (`null` when no row has a
  geometry).

### Changed

- `createMapLibreGLDraw(map, options)` is `createDraw(map, options)`,
  and the instance `MapLibreGLDraw` is `Draw`.
- The methods of the instance move under resources: the collections
  `features`, `layers`, `groups`, `datasets` and `hidden`, the single
  resources `selection`, `vertexSelection`, `metadata`, `options` and
  `document`, and the collections of `extensions`. A collection that
  records has the eleven standard methods `get`, `getMany`, `list`,
  `count`, `has`, `create`, `createMany`, `update`, `updateMany`,
  `delete` and `deleteMany`; a collection of things added and removed
  has `get`, `list`, `count`, `has`, `add`, `addMany`, `remove` and
  `removeMany`. What the standard methods cannot express is a verb on
  the collection (`features.move`, `layers.reorder`, `features.union`).
- `create` and `update` return the resource they wrote, not an ID or a
  boolean. `update(id, patch)` changes only the keys given, and merges
  `properties` and `style` key by key; `undefined` removes a key.
- A method that takes several items (`createMany`, `deleteMany` and
  the rest) runs in one transaction: all of them change, or none.
- A wrong argument (an unknown ID, an input of the wrong shape) throws
  `DrawError`, which carries a `code`. A write refused because of the
  state (read-only, a lock) returns `null` or `false`. Nothing is
  ignored without a sign, and nothing changes when either happens.
- Events are named `resource.pastParticiple` (`feature.created`,
  `layer.reordered`) in one list, `DrawEvents`, which apps and plugins
  share. The events of the document carry their `source`, and
  `document.changed` arrives once per transaction that changed the
  document, with every change to features, layers, groups, metadata and
  files.
- A feature holds a GeoJSON `geometry` in place of `coordinates`. Its
  `properties` are the GeoJSON properties: the values of the library
  are under keys with the `maplibre-gl-draw:` prefix, and every other
  key is an attribute of the user. `style` is always present. The size,
  rotation and opacity of an image move from its style to `properties`
  and `imageOpacity`.
- `Layer.order` is `Layer.items`, read-only and changed with
  `features.move` and `groups.move`. A group has the `layerId` of its
  layer.
- The options `snap`, `trace` and `renderingStyle` are `snapping`,
  `tracing` and `rendering`, `pixelRatio` moves into `rendering`, and
  every color is a CSS color string. Every option but `defaultMode`,
  `store` and `initDefaultLayer` can change at run time with
  `draw.options.update`.
- Every kind of extension is registered the same way, with
  `draw.extensions.<kind>.add`, and removed with the function it
  returns or with `remove(name)`. Each kind receives one context with
  only what it needs. A plugin has `onAdd` and `onRemove`, takes its
  input through `input` and its hooks into selection through
  `interaction`, and adds its modes, types, overlays and providers
  through `ctx.extensions`, which removes them with the plugin.
- Modes and plugins receive `DrawPointerEvent` and `DrawKeyEvent`, and
  a receiver consumes an event by returning true. A mode factory
  receives its `ModeContext`.
- A renderer receives one `RenderContext`, with the offset already
  computed, and `onAdd` and `onRemove` take `(map, gl)`.
- The building blocks for custom shaders (layer 2) move from the main
  entry to `@sakuzu/maplibre-gl-draw/webgl`.
- The building blocks of `/webgl` that draw on the terrain take the
  `RenderContext` of the draw call, or its `terrain`, in place of the
  terrain state of the instance: `ProjectionUniformManager.setTerrain`,
  `QuadShader.setTerrain`, `drawQuadSurfaceOnTerrain` and
  `terrainTessellationStep`. The constructors of
  `ProjectionUniformManager` and `QuadShader` no longer take a terrain.
- `@sakuzu/maplibre-gl-draw/geometry` takes and returns GeoJSON, uses
  the names of Turf, measures in meters, and merges the two-argument
  and array forms of a function into one. It goes from 60 exports to
  31. `EARTH_RADIUS_METERS` is 6371008.8, the mean radius of the Earth,
  so measured lengths and areas change slightly.
- `@sakuzu/maplibre-gl-draw/columnar` is `@sakuzu/maplibre-gl-draw/table`,
  and its types are named after the table, not the dataset.
- A dataset takes its rows as GeoJSON features in `rows`, or a table in
  `table`, or starts empty with neither and is filled later with
  `setRows` or `setTable`; `layers.reorder` places a `layer-order`
  dataset as soon as it is added. Its members use the word row, and it
  has its own events, `clicked`, `hovered` and `changed`.
- An extent is the four-number `BBox` of `/geometry`,
  `[west, south, east, north]`, everywhere the main entry takes or
  gives one: `FeatureFilter.bbox`, the argument of `DatasetProvider`,
  the `Dataset` methods, `ModeContext.listTraceRows` and
  `FeatureTypeDefinition.bbox`. GeoJSON's `BBox`, which may carry
  heights in six numbers, is not used.
- The native format is 3.0.0. A file of 2.x is upgraded on load.
- Every load, of any format, is one transaction with the source `load`
  once the source is read: a document of the library is no longer
  loaded with `silent`, nor an image with `local`.
- The GeoJSON export writes the `properties` of a feature as they are
  stored, with their prefix.
- The margin of the selection frame (`selectionStyle.boundingBox.margin`)
  stands outside every edge of the outline of the selection, for every
  type, points included, so a long and thin selection keeps it on its
  long sides too; 1.0 pushed the corners out along the diagonals. The
  resize and rotate handles sit on the corners of that frame.
- A built-in point is hit anywhere on its marker (the radius of
  `pointRadius` and its outline) with the click tolerance around it;
  1.0 hit it only within the tolerance of its position, so a click on
  the rim of the marker went to what was behind it, a companion drawn
  from the point among others. A feature therefore always wins over its
  own companion at the same point.
- A double click never zooms the map while a drawing mode (a mode with
  `writes: true`) is the current mode, whether or not the mode takes
  it; the freehand mode takes it, and a press it releases without a
  drag leaves the pan of the map on.

### Removed

- Every name of 1.0 that changed, with no deprecated alias. The export
  `generateCirclePolygon` of the main entry, deprecated in 1.0, is
  removed; use `circle` from `@sakuzu/maplibre-gl-draw/geometry`.
- `draw.input`, the synthetic input. `draw.drawing` drives a drawing
  mode from code.
- The namespaces `draw.geometry`, `draw.snapping`, `draw.tracing` and
  `draw.topology`: their operations are methods of `features`, options
  of `draw.options` and `extensions.snapProviders`.
- `export(format)`, its options and `getSuggestedFileName`. Use
  `document.toJSON()` and `document.toGeoJSON()`.
- The event `draw.geometry.applied`: the operations return their
  result.
- `Plugin.hooks` and `PluginContext.emit`. Plugins subscribe to
  `DrawEvents` and talk to each other through their `api`.
- From the main entry: the pure math (oriented boxes, conversions
  between pixels, degrees and Mercator, contrast colors), the services
  of the 1.0 contexts (registries, hit test services, the plugin
  manager, the event emitter), `MemoryStore`, the lock predicates, the
  factory of the guide snap provider and the trace graph functions.
- From the Store contract: the state of the input (the shape being
  drawn, the box selection, the drag, the followed vertices).

### Migration table

Every name the tables leave out keeps its name in 2.0; its shape may
still change, as the tables of the model and the extensions say.

#### Instance methods

The 81 members of `MapLibreGLDraw`, by the resource they move to. The
operations of the namespaces follow their namespace. `draw.` is left
out on both sides.

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `getMap` | `getMap` | |
| `getStore` | `getStore` | Returns a `StoreView` |
| `getMode` | `getMode` | |
| `setMode` | `setMode` | An unknown mode throws |
| `isReadOnly` | `isReadOnly` | |
| `setReadOnly` | `setReadOnly` | |
| `isInteractionLocked` | `isInteractionLocked` | |
| `setInteractionLock` | `setInteractionLocked` | |
| `getRenderSlots` | `getLayerStack` | |
| `getTerrainDiagnostics` | `debug.terrain()` | |
| `hasPendingWork` | `hasPendingWork` | |
| `on` | `on` | The names of `DrawEvents` |
| `off` | `off` | |
| `destroy` | `destroy` | |
| `addFeature` | `features.create` | Returns the `Feature` |
| `getFeature` | `features.get` | |
| `getAllFeatures` | `features.list()` | |
| `getVisibleFeatures` | `features.list({ shown: true })` | |
| `updateFeature` | `features.update` | A patch; returns the `Feature` |
| `deleteFeature` | `features.delete` | |
| `deleteAllFeatures` | `features.deleteMany(ids)` | Pass every ID |
| `addFeatureToGroup` | `features.move(id, { groupId, index })` | |
| `removeFeatureFromGroup` | `features.move(id, { groupId: null })` | |
| `reorderInGroup` | `features.move(id, { groupId, index })` | |
| `reorderInLayer` | `features.move`, `groups.move` | `{ layerId, index }` |
| `moveToLayer` | `features.move`, `groups.move` | `{ layerId }` |
| `geometry` | `features` | |
| `geometry.union` | `features.union(ids)` | Returns the `Feature` |
| `geometry.subtract` | `features.difference(id, ids)` | |
| `geometry.intersect` | `features.intersection(ids)` | |
| `geometry.split` | `features.split(id, lineId)` | Returns the features |
| `geometry.buffer` | `features.buffer(ids, options)` | `distanceMeters` |
| `getAllLayers` | `layers.list()` | |
| `getLayer` | `layers.get` | |
| `addLayer(name?)` | `layers.create({ name })` | Returns the `Layer` |
| `updateLayer` | `layers.update` | |
| `deleteLayer` | `layers.delete` | |
| `getLayerOrder` | `layers.list()` | Their `id`, from the back |
| `setLayerOrder` | `layers.reorder` | |
| `getActiveLayer` | `layers.getActive()` | Returns the `Layer` |
| `setActiveLayer` | `layers.setActive` | Returns a boolean |
| `getAllGroups` | `groups.list()` | |
| `getGroup` | `groups.get` | |
| `addGroup(ids, layerId, name?)` | `groups.create({ featureIds, name })` | |
| `updateGroup` | `groups.update` | |
| `deleteGroup` | `groups.delete` | The members stay |
| `ungroupGroup` | `groups.delete` | |
| `addDataset` | `datasets.add` | |
| `getDataset` | `datasets.get` | |
| `getDatasets` | `datasets.list()` | |
| `moveDataset` | `datasets.move` | |
| `removeDataset` | `datasets.remove` | An unknown ID throws |
| `isLocallyHidden` | `hidden.has` | |
| `getLocallyHidden` | `hidden.list()` | An array |
| `setLocallyHidden(id, true)` | `hidden.add(id)` | |
| `setLocallyHidden(id, false)` | `hidden.remove(id)` | |
| `getSelection` | `selection.get()` | |
| `getSelectedIds` | `selection.get().ids` | |
| `select(ids, type?)` | `selection.set(type, ids)` | The type comes first |
| `deselect` | `selection.clear()` | |
| `getSelectedFeatures` | `selection.features()` | |
| `deleteSelection` | `selection.delete()` | |
| `groupSelection` | `selection.group()` | Returns the `Group` |
| `ungroupSelection` | `selection.ungroup()` | Returns a boolean |
| `getSelectedVertices` | `vertexSelection.get()` | |
| `selectVertices` | `vertexSelection.set` | |
| `deselectVertices` | `vertexSelection.clear()` | |
| `deleteVertices` | `vertexSelection.delete()` | The selected ones |
| `getMetadata` | `metadata.get()` | |
| `setMetadata` | `metadata.update` | Returns the `Metadata` |
| `load` | `document.load`, `loadMany` | `null` when read-only |
| `export('native')` | `document.toJSON()` | An object, not a string |
| `export('geojson')` | `document.toGeoJSON()` | An object, not a string |
| `getSuggestedFileName` | (removed) | The app names its files |
| `getRenderScale` | `options.get()` | `rendering.renderScale` |
| `setRenderScale` | `options.update` | `rendering.renderScale` |
| `getPixelRatio` | `options.get()` | `rendering.pixelRatio` |
| `snapping` | `options`, `extensions.snapProviders` | |
| `snapping.register` | `extensions.snapProviders.add` | |
| `snapping.setEnabled` | `options.update` | `snapping.enabled` |
| `snapping.isEnabled` | `options.get()` | `snapping.enabled` |
| `snapping.setKindEnabled` | `options.update` | `snapping.kinds` |
| `snapping.isKindEnabled` | `options.get()` | `snapping.kinds` |
| `snapping.setDatasetsEnabled` | `options.update` | `snapping.datasets` |
| `snapping.isDatasetsEnabled` | `options.get()` | `snapping.datasets` |
| `snapping.setGuideStep` | `options.update` | `snapping.guideStepDegrees` |
| `snapping.getOptions` | `options.get().snapping` | |
| `snapping.getResult` | The event `snap.changed` | Its `result` |
| `snapping.resolve` | `ModeContext.snap(point)` | In a mode |
| `tracing` | `options` | |
| `tracing.setEnabled` | `options.update` | `tracing.enabled` |
| `tracing.isEnabled` | `options.get()` | `tracing.enabled` |
| `topology` | `options` | |
| `topology.setSharedVertexDrag` | `options.update` | See `TopologyOptions` |
| `topology.isSharedVertexDrag` | `options.get()` | See `TopologyOptions` |
| `input` | `drawing` | Drives a drawing mode |
| `input.click` | `drawing.addVertex` | No snapping |
| `input.move` | `drawing.moveTo` | No snapping |
| `input.key` | (removed) | `drawing.finish`, `drawing.cancel` |
| `input.setPointerHold` | (removed) | |
| `input.isPointerHeld` | (removed) | |
| `addPlugin` | `extensions.plugins.add` | |
| `getPluginApi` | `extensions.plugins.getApi` | |
| `registerMode` | `extensions.modes.add` | |
| `registerFeatureHandler` | `extensions.featureTypes.add` | |
| `addOverlayRenderer` | `extensions.overlays.add` | |
| `registerAuxiliaryHandleProvider` | `extensions.handleProviders.add` | |
| `registerFeatureCompanionProvider` | `extensions.companionProviders.add` | |

The operations of `geometry` used the selection when no ID was given;
the methods of `features` take the IDs (`selection.get().ids`). The
`vertexSelection.get()` of 2.0 has `vertices` in place of
`vertexIndices`. `deleteVertices` deletes the selected vertices, so
select them with `vertexSelection.set` first.

#### Events

A plugin of 1.0 subscribed to the same names without `draw.`
(`feature.create`); in 2.0 apps and plugins use the same names.

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `draw.feature.create` | `feature.created` | |
| `draw.feature.update` | `feature.updated` | With `intermediate` |
| `draw.feature.delete` | `feature.deleted` | |
| `draw.features.change` | `document.changed` | Only a change of the document |
| `draw.layer.create` | `layer.created` | |
| `draw.layer.update` | `layer.updated` | |
| `draw.layer.delete` | `layer.deleted` | |
| `draw.layer.reorder` | `layer.reordered` | |
| `draw.group.create` | `group.created` | |
| `draw.group.update` | `group.updated` | |
| `draw.group.delete` | `group.deleted` | |
| `draw.metadata.change` | `metadata.updated` | |
| `draw.selection.change` | `selection.changed` | `{ selection, previous }` |
| `draw.mode.change` | `mode.changed` | `previousMode` is `previous` |
| `draw.image.request` | `image.requested` | `{ lngLat, zoom, layerId }` |
| `draw.geometry.applied` | (removed) | The methods return the result |
| `draw.snap.change` | `snap.changed` | `{ result }` |
| `draw.dataset.click` | `dataset.clicked` | `row` and `rowIndex` |
| `draw.dataset.add` | `dataset.added` | `{ dataset }` |
| `draw.dataset.remove` | `dataset.removed` | |
| `draw.dataset.reorder` | `dataset.reordered` | With `previous` |
| `draw.map.click` | `map.clicked` | `{ lngLat, point, hit }` |
| `draw.renderslots.change` | `layerStack.changed` | `{ entries }` |
| `draw.load.error` | `error` | `{ error, source, featureId? }` |
| (none) | `feature.moved` | Between layers and groups |
| (none) | `document.loaded` | `{ result, source }` |
| (none) | `vertexSelection.changed` | |
| (none) | `hidden.changed` | `{ ids }`, the whole set |
| (none) | `readOnly.changed` | `{ readOnly }` |
| (none) | `interactionLock.changed` | `{ locked }` |
| The hook `drag:start` | `drag.started` | |
| The hook `drag:end` | `drag.ended` | With `cancelled` |

Every event of the document (`feature.*`, `layer.*`, `group.*`,
`metadata.updated`, `document.loaded`) carries `source`. In
`document.changed` the `source` is optional, and an update in progress
is marked by the `isIntermediate` of that update.

#### Options

`Options` is `DrawOptions`, and the options that can change while the
instance runs are `RuntimeOptions`, changed with `draw.options.update`.

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `defaultMode` | `defaultMode` | |
| `clickTolerance` | `clickTolerance` | |
| `dragThreshold` | `dragThreshold` | |
| `style` | `style` | A `FeatureStyle` per type |
| `style.point` | `style.point` | |
| `style.lineString` | `style.line` | |
| `style.polygon` | `style.polygon` | |
| (none) | `style.circle`, `style.image` | |
| `style.tentative` | `previewStyle` | A `Partial<FeatureStyle>` |
| `selectionStyle` | `selectionStyle` | CSS colors |
| `renderingStyle` | `rendering` | |
| `renderingStyle.storeRetained` | `rendering.cacheGeometry` | |
| `renderingStyle.timeSlicing` | `rendering.timeSlicing` | |
| `renderingStyle.boxSelectionStyle` | `selectionStyle.boxSelection` | |
| `pixelRatio` | `rendering.pixelRatio` | A number |
| (none) | `rendering.renderScale` | |
| `autoName` | `autoName` | `AutoNameOptions` or `false` |
| `autoName.enabled` | (removed) | `autoName: false` |
| `scaleWithZoom` | `scaleWithZoom` | |
| `snap` | `snapping` | The same fields |
| `trace` | `tracing` | |
| `topology` | `topology` | |
| `store` | `store` | A `Store` |
| `initDefaultLayer` | `initDefaultLayer` | |
| `isExternalEntry` | `isExternalEntry` | Takes an ID of the stack |
| `messages` | `messages` | |

#### Model

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `Feature.coordinates` | `Feature.geometry` | A GeoJSON geometry |
| `Feature.properties` | `Feature.properties` | Library keys are prefixed |
| `Feature.style?` | `Feature.style` | Always present, `{}` at least |
| `FeatureInput.coordinates` | `FeatureInput.geometry` | |
| (none) | `FeatureInput.groupId` | |
| `Partial<Feature>` | `FeaturePatch` | Without `id`, `type`, `layerId` |
| `Partial<Layer>` | `LayerPatch` | For `layers.update` |
| `Partial<Group>` | `GroupPatch` | For `groups.update` |
| `properties.createdZoom` | `maplibre-gl-draw:createdZoom` | |
| `properties.rotation` | `maplibre-gl-draw:rotation` | |
| `properties.scale` | `maplibre-gl-draw:scale` | |
| `properties.radiusMeters` | `maplibre-gl-draw:radiusMeters` | |
| `properties.radiusHandleAngle` | `maplibre-gl-draw:radiusHandleAngle` | |
| `properties.imageFileId` | `maplibre-gl-draw:imageFileId` | |
| `properties.imageWidth` | `maplibre-gl-draw:imageWidth` | |
| `properties.imageHeight` | `maplibre-gl-draw:imageHeight` | |
| `ImageStyle` | `FeatureStyle` | |
| `ImageStyle.width` | `maplibre-gl-draw:imageWidth` | |
| `ImageStyle.height` | `maplibre-gl-draw:imageHeight` | |
| `ImageStyle.rotation` | `maplibre-gl-draw:rotation` | Added to it |
| `ImageStyle.opacity` | `FeatureStyle.imageOpacity` | |
| (none) | `FeatureStyle.pointOpacity` | |
| `Layer.order` | `Layer.items` | Changed with `move` |
| (none) | `Group.layerId` | |
| `VertexSelection.vertexIndices` | `VertexSelection.vertices` | |
| `Coordinate`, `LngLat` | `Position` | GeoJSON `[lng, lat]` |
| `Data` | `DrawDocument` | |
| `Data.version` `2.0.0` | `3.0.0` | Upgraded on load |
| `LoadOptions.coordinate` | `LoadOptions.coordinate` | A `Position` |
| (none) | `LoadOptions.mode` | `replace` or `merge` |
| Plain `Error` | `DrawError` | `code` |

#### Extensions

The `Plugin`:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `onInstall(ctx)` | `onAdd(ctx)` | Required |
| `onUninstall` | `onRemove` | |
| `hooks` | `ctx.on` | See the hooks below |
| `modes` | `ctx.extensions.modes.add` | |
| `api` | `api` | `Plugin<Api>` |
| `onKeyDown` | `input.onKeyDown` | `DrawKeyEvent` |
| `onMouseMove` | `input.onPointerMove` | `DrawPointerEvent` |
| `onDragMove` | `input.onDrag` | |
| `onMouseLeave` | `input.onPointerLeave` | |
| `filterSelection` | `interaction.filterSelection` | |
| `onFeatureClick(id)` | `interaction.onFeatureClick` | Takes the `Feature` |
| `onFeatureDoubleClick(id)` | `interaction.onFeatureDoubleClick` | |
| `onFeatureCreated` | `interaction.onDrawCommit` | Takes the `Feature` |
| `isInteracting` | `interaction.isBusy` | |
| `finishInteraction` | `interaction.finish` | |
| `cancelInteraction` | `interaction.cancel` | |
| `getInteractionContainer` | `interaction.container` | |

The hooks of `Plugin.hooks`:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `feature:afterCreate` | `feature.created` | Or `document.changed` |
| `feature:afterUpdate` | `feature.updated` | |
| `feature:afterDelete` | `feature.deleted` | |
| `group:afterCreate` | `group.created` | |
| `group:afterUpdate` | `group.updated` | |
| `group:afterDelete` | `group.deleted` | |
| `layer:afterCreate` | `layer.created` | |
| `layer:afterUpdate` | `layer.updated` | |
| `layer:afterDelete` | `layer.deleted` | |
| `selection:afterChange` | `selection.changed` | |
| `drag:start` | `drag.started` | |
| `drag:end` | `drag.ended` | |
| `MutationContext.source` | `source` of the payload | |
| `MutationContext.batchId` | `document.changed` | Once per transaction |

The `PluginContext`. Its writes took a `source`; in 2.0 wrap them in
`ctx.draw.transact(fn, { source })`.

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `draw` | `draw` | A `Draw` |
| `getStore()` | `store` | A `StoreView`; write with `draw` |
| `autoNameGenerator` | `names` | `next(type)` |
| `getFeature`, `getAllFeatures` | `draw.features.get`, `list` | |
| `getGroup`, `getAllGroups` | `draw.groups.get`, `list` | |
| `getLayer`, `getAllLayers` | `draw.layers.get`, `list` | |
| `getLayerOrder`, `getLayerIds` | `draw.layers.list()` | Their `id` |
| `getSelection`, `getSelectedIds` | `draw.selection.get()` | |
| `getMode`, `setMode` | `draw.getMode`, `draw.setMode` | |
| `addFeatures(features, source)` | `draw.features.createMany` | |
| `updateFeature` | `draw.features.update` | |
| `deleteFeatures` | `draw.features.deleteMany` | |
| `createGroup` | `draw.groups.create` | |
| `updateGroup`, `deleteGroup` | `draw.groups.update`, `delete` | |
| `createLayer` | `draw.layers.create` | |
| `updateLayer`, `deleteLayer` | `draw.layers.update`, `delete` | |
| `addFeatureToGroup` | `draw.features.move` | `{ groupId, index }` |
| `removeFeatureFromGroup` | `draw.features.move` | `{ groupId: null }` |
| `addToLayer`, `removeFromLayer` | `draw.features.move` | `{ layerId }` |
| `moveItemToLayer` | `features.move`, `groups.move` | |
| `setLayerItemOrder` | `features.move`, `groups.move` | `index` |
| `findGroupForFeature` | `Feature.groupId` | |
| `findLayerForFeature` | `Feature.layerId` | |
| `setSelection` | `draw.selection.set` | |
| `emit` | (removed) | Plugins talk through `api` |
| `on`, `off` | `on`, `off`, `once` | Ended with the plugin |
| `batch(fn)` | `draw.transact(fn, options)` | |
| `notifyStateReset` | (removed) | The Store reports it |
| `undoVertex`, `redoVertex` | `drawing.undoVertex`, `redoVertex` | |
| (none) | `drawing.isDrawing`, `drawing.cancel` | |
| (none) | `drawing.addVertex`, `moveTo`, `finish`, `isActive` | |
| `invalidateFeatures(type)` | `invalidate({ type })` | |
| `projectAnchor(lng, lat)` | `terrain.project([lng, lat])` | |
| `anchorElevationMeters` | `terrain.elevation` | |
| `getAnchorElevationGeneration` | `terrain.generation` | |
| `computeBoundingBox` | `screen.bounds` | `{ min, max }` or `null` |

The `ModeHandler` and the `ModeContext`:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `ModeFactory` `() => handler` | `(ctx: ModeContext) => handler` | |
| `modeName` | (removed) | The name given to `add` |
| `onStart(context)` | `onEnter()` | The factory has the context |
| `onStop` | `onExit` | |
| `onMouseDown`, `onMouseUp` | `onPointerDown`, `onPointerUp` | |
| `onMouseMove` | `onPointerMove` | |
| `onClick`, `onDoubleClick` | `onClick`, `onDoubleClick` | |
| `onDragMove` | `onDrag` | |
| `onDragStart`, `onDragEnd` | `onDragStart`, `onDragEnd` | |
| `onDragCancel` | `onDragCancel` | |
| `onKeyDown`, `onKeyUp` | `onKeyDown`, `onKeyUp` | `DrawKeyEvent` |
| `onExternalStateChange` | `ctx.on('document.changed')` | |
| `onSelectionChange` | `ctx.on('selection.changed')` | |
| (none) | `onCancel` | Escape |
| `writesFeatures` | `writes` | |
| `undoVertex`, `redoVertex` | `onUndoVertex`, `onRedoVertex` | |
| `getSnapPreference` | `snapPreference` | A `SnapPreference` |
| `isSnapEnabledFor` | `snapPreference` | |
| `ctx.map` | `ctx.draw.getMap()` | |
| `ctx.store` | `ctx.store`, `ctx.draw` | Read and write |
| `ctx.spatialIndex` | `ctx.hitTest` | |
| `ctx.hitTestService` | `ctx.hitTest` | |
| `ctx.hitTestTopmost` | `ctx.hitTest` | |
| `ctx.getDatasetFeature` | `ctx.hitTest` | Rows of datasets are hits |
| `ctx.getDatasetTraceFeatures` | `ctx.listTraceRows(bbox)` | |
| `ctx.featureCompanions` | (removed) | Companions are hits |
| `ctx.boxSelectionRegistry` | (removed) | |
| `ctx.selectionScope` | (removed) | |
| `ctx.eventEmitter` | `ctx.on`, `off`, `once` | |
| `ctx.selectionStyle` | `ctx.selectionStyle` | |
| `ctx.topology`, `trace` | `ctx.draw.options.get()` | |
| `ctx.snapOptions` | `ctx.draw.options.get()` | `snapping` |
| `ctx.autoNameGenerator` | `ctx.names` | |
| `ctx.pluginManager` | `extensions.plugins.getApi` | |
| `ctx.setMode` | `ctx.setMode` | Returns a boolean |
| `ctx.generateFeatureId` | `ctx.commitFeature(input)` | |
| `ctx.getCurrentLayerId` | `ctx.commitFeature(input)` | |
| `ctx.scaleWithZoom` | `ctx.commitFeature(input)` | |
| `ctx.getSnapResult` | `ctx.snap(point)` | |
| `store.setTentative` | `ctx.preview.set`, `clear` | |
| (none) | `ctx.cursor.set`, `reset` | |

`commitFeature` gives the feature its ID, its layer, its automatic name
and its reference zoom by the rules of the built-in modes. The receivers
of a mode and of `Plugin.input` consume the event by returning true.

The renderers and their `RenderContext`:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `CustomRendererDrawContext` | `RenderContext` | |
| `shaderData` | `shader` | |
| `mainMatrixArray` | `projection` | MapLibre's `ProjectionData` |
| `centerLngLat` | `offset` | Computed `OffsetUniforms` |
| `pixelRatio` | `pixelRatio` | |
| `terrain` | `terrain` | `TerrainAnchors` |
| `opacity` | `opacity` | |
| `sdfLineRenderer` | `line` | `LineRenderer` |
| `fillShaderManager` | `fill` | `FillRenderer` |
| `pointShapeRenderer` | `point` | `PointRenderer` |
| (none) | `gl`, `zoom` | |
| `onAdd(gl, map)` | `onAdd(map, gl)` | The arguments swap |
| `onRemove()` | `onRemove(map, gl)` | |
| Feature `draw(...)` | `draw(feature, ctx)` | |
| Overlay `draw(data, zoom, ctx)` | `draw(ctx)` | |
| `LayerAwareOverlayRenderer` | `OverlayRenderer` | `drawForLayer` |
| Overlay `order` | `order` | A number |
| Overlay `drawVertices` | `drawVertices(ctx)` | |

The custom feature type, `CustomFeatureHandler` in 1.0 and
`FeatureTypeDefinition` in 2.0:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `type` | `type` | |
| (none) | `geometry` | The kind of GeoJSON geometry |
| `renderer` | `renderer` | A `FeatureRenderer` |
| `hitTest` (a strategy) | `hitTest(feature, ctx)` | |
| `boxSelection` | `boxSelect(feature, box, ctx)` | |
| `getBoundingBox` | `bbox(feature)` | `[west, south, east, north]` |
| `getSelectionBoundingBox` | `bounds` or `outline(feature, ctx)` | |
| `getPointFrameExtent` | `bounds(feature, ctx)` | |
| `getAdditionalResizeHandles` | `handles(feature, ctx)` | |
| `computeCustomResize` | `onHandleDrag` | Returns a `FeaturePatch` |
| `getSnapTargets` | `snapCandidates(feature, ctx)` | |
| `resizeStrategy` | (removed) | `handles` and `onHandleDrag` |
| `candidateReachPx` | `hitPaddingPx` | |

The providers:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `AuxiliaryHandleProvider` | `HandleProvider` | |
| `id` | `name` | |
| `getHandles` | `handles(feature, ctx)` | |
| `onHandleDragStart` | `onDragStart` | `false` refuses the drag |
| `onHandleDragMove` | `onDrag` | Returns a `FeaturePatch` |
| `onHandleDragEnd` | `onDragEnd` | After the last `onDrag` |
| `getGlobalHandles` | `globalHandles(ctx)` | |
| `FeatureCompanionProvider` | `CompanionProvider` | |
| `id` | `name` | |
| `draw` | `draw(feature, ctx)` | |
| `hitTest(feature, point, ctx)` | `hitTest(feature, ctx)` | |
| `has` | `has(feature)` | |
| `onCompanionClick` | `onClick(feature, hit, event)` | |
| `SnapProvider.candidates` | `candidates(ctx)` | No `bbox` argument |

The registration:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `addPlugin` | `extensions.plugins.add` | |
| `registerMode` | `extensions.modes.add` | |
| `registerFeatureHandler` | `extensions.featureTypes.add` | |
| `addOverlayRenderer` | `extensions.overlays.add` | |
| `snapping.register` | `extensions.snapProviders.add` | |
| `registerAuxiliaryHandleProvider` | `extensions.handleProviders.add` | |
| `registerFeatureCompanionProvider` | `extensions.companionProviders.add` | |
| `Plugin.modes` | `ctx.extensions.modes.add` | |

The Store contract:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `DocumentStore`, `UiState` | `Store` | |
| `getAllFeatures` | `listFeatures` | |
| `getOrderedFeatures` | `listFeaturesInOrder` | |
| `getAllLayers` | `listLayers` | |
| `getAllGroups` | `listGroups` | |
| `getAllFiles` | `listFiles` | |
| `getSelectedVertices` | `getVertexSelection` | |
| `isLocallyHidden` | `isHidden` | |
| `getLocallyHidden` | `listHidden` | |
| `subscribe` | `subscribe` | Receives `DocumentChange` |
| `StateChanges` | `DocumentChange` | |
| `getTentative`, `setTentative` | (removed) | |
| `getBoxSelection`, `setBoxSelection` | (removed) | |
| `getDragState`, `setDragState` | (removed) | |
| `getFollowedVertices` | (removed) | |
| `setFollowedVertices` | (removed) | |

#### Main entry

Every export of the main entry of 1.0 that does not keep its name, and
the two types of layer 2 that stay in the main entry. The
building blocks for custom shaders are in
`@sakuzu/maplibre-gl-draw/webgl`, with no promise across minor
releases.

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `createMapLibreGLDraw` | `createDraw` | |
| `MapLibreGLDraw` | `Draw` | |
| `Options` | `DrawOptions` | |
| `EventPayloads` | `DrawEvents` | |
| `EventMap` | `DrawEvents` | The same names as the app |
| `EventListener` | `DrawEventListener` | |
| `FeaturesChangePayload` | `DocumentChange` | |
| `StateChanges` | `DocumentChange` | |
| `Data` | `DrawDocument` | |
| `Coordinate` | `Position` | From GeoJSON |
| `LngLat` | `Position` | |
| `FeatureCoordinates` | `Geometry` of GeoJSON | `Feature.geometry` |
| `RenderSlot` | `LayerStackEntry` | |
| `SnapOptions` | `SnappingOptions` | |
| `TraceOptions` | `TracingOptions` | |
| `TraceConfig` | `TracingOptions` | |
| `TopologyConfig` | `TopologyOptions` | |
| `RenderingConfig` | `RenderingOptions` | |
| `SelectionUIConfig` | `SelectionStyleOptions` | |
| `AutoNameConfig` | `AutoNameOptions` | No `enabled` |
| `FeatureStyleConfig` | `DrawOptions.style` | |
| `PointFeatureStyle` | `FeatureStyle` | |
| `LineStringFeatureStyle` | `FeatureStyle` | |
| `PolygonFeatureStyle` | `FeatureStyle` | |
| `ImageStyle` | `FeatureStyle` | Folded (model table) |
| `ImageProperties` | `DrawProperties` | |
| `Color` | `string` | A CSS color |
| `BoundingBoxStyle` | `SelectionStyleOptions` | `boundingBox` |
| `ResizeHandleStyle` | `SelectionStyleOptions` | `resizeHandle` |
| `RotateHandleStyle` | `SelectionStyleOptions` | `rotateHandle` |
| `VertexHandleStyle` | `SelectionStyleOptions` | `vertexHandle` |
| `MidpointHandleStyle` | `SelectionStyleOptions` | `midpointHandle` |
| `RadiusHandleStyle` | `SelectionStyleOptions` | `radiusHandle` |
| `CenterMarkerStyle` | `SelectionStyleOptions` | `centerMarker` |
| `RadiusLineStyle` | `SelectionStyleOptions` | `radiusLine` |
| `PointStyle`, `StrokeStyle` | `SelectionStyleOptions` | Its fields |
| `SnapDisableKey` | `SnappingOptions` | `disableKey` |
| `SnapTargetKind` | `SnappingOptions` | The keys of `kinds` |
| `ResolvedSnapOptions` | `options.get().snapping` | |
| `AutoNameType` | `AutoNameOptions` | The keys of `typeNames` |
| `PixelRatioInput`, `PixelRatioProvider` | `RenderingOptions` | `pixelRatio` |
| `DocumentStore`, `UiState` | `Store` | |
| `AutoNameGenerator` | `NameGenerator` | `ctx.names` |
| `CustomFeatureHandler` | `FeatureTypeDefinition` | |
| `CustomFeatureRenderer` | `FeatureRenderer` | |
| `CustomOverlayRenderer` | `OverlayRenderer` | |
| `LayerAwareOverlayRenderer` | `OverlayRenderer` | `drawForLayer` |
| `CustomRendererDrawContext` | `RenderContext` | |
| `AuxiliaryHandleProvider` | `HandleProvider` | |
| `AuxiliaryHandle`, `HandleInfo` | `Handle` | |
| `AdditionalHandleInfo` | `Handle` | |
| `HandleType` | `Handle` | `kind` |
| `AuxiliaryHandleContext` | `ScreenContext` | |
| `AuxiliaryHandleHit`, `CompanionHit` | `Hit` | |
| `HitTestResult`, `FeatureCompanionHitResult` | `Hit` | |
| `CompanionHitContext` | `HitTestContext` | |
| `FeatureCompanionProvider` | `CompanionProvider` | |
| `SnapProviderContext` | `SnapContext` | |
| `SnapPointCandidate`, `SnapSegmentCandidate` | `SnapCandidate` | |
| `SnapTarget`, `SnapTargetSegment` | `SnapResult` | `target` |
| `SnapLngLat` | `Position` | |
| `NormalizedEvent`, `MouseNormalizedEvent` | `DrawPointerEvent` | |
| `DragNormalizedEvent`, `HoverEvent` | `DrawPointerEvent` | |
| `PointerType` | `DrawPointerEvent` | `pointerType` |
| `PointerOriginalEvent` | `DrawPointerEvent` | `original` |
| `KeyNormalizedEvent` | `DrawKeyEvent` | |
| `ModifierKeys` | `Modifiers` | |
| `MouseLeaveEvent` | `InputHandlers` | `onPointerLeave` |
| `DatasetFeatureInput` | `DatasetRow` | |
| `DatasetFeatureProvider` | `DatasetProvider` | |
| `DatasetEventMap` | `DatasetEvents` | |
| `DatasetClickPayload` | `DatasetEvents` | `clicked` |
| `DatasetHoverPayload` | `DatasetEvents` | `hovered` |
| `DatasetChangePayload` | `DatasetEvents` | `changed` |
| `DatasetClickEventPayload` | `DrawEvents` | `dataset.clicked` |
| `MapClickEventPayload` | `DrawEvents` | `map.clicked` |
| `LoadErrorPayload` | `DrawEvents` | `error` |
| `DragStartData`, `DragEndData` | `DrawEvents` | `drag.started`, `drag.ended` |
| `Hooks`, `MutationContext` | `DrawEvents` | The payload has `source` |
| `ResolvedCollisionThinning` | `DatasetCollisionThinning` | `Required<>` |
| `DatasetColumn` | `Column` | `/table` |
| `DatasetColumnarGeometry` | `TableGeometry` | `/table` |
| `DatasetColumnarGeometryType` | `GeometryType` | `/table` |
| `DatasetColumnarInput` | `Table` | `/table` |
| `DatasetColumnarMixedGeometry` | `TableMixedGeometry` | `/table` |
| `DatasetColumnarPrepared` | `PreparedTable` | `/table` |
| `DatasetDictionaryColumn` | `DictionaryColumn` | `/table` |
| `DatasetDictionaryCodes` | `DictionaryColumn` | `codes`, `/table` |
| `resolveFeatureStyle` | `features.getAppliedStyle` | |
| `getCreatedZoom`, `setCreatedZoom` | `maplibre-gl-draw:createdZoom` | |
| `getRotation`, `setRotation` | `maplibre-gl-draw:rotation` | |
| `getScale` | `maplibre-gl-draw:scale` | A key of `properties` |
| `HitTestStrategy` | `FeatureTypeDefinition` | `hitTest` |
| `BoxSelectionStrategy` | `FeatureTypeDefinition` | `boxSelect` |
| `CustomBoundingBoxCalculator` | `FeatureTypeDefinition` | `bounds` |
| `PointFrameExtent` | `FeatureTypeDefinition` | `bounds` |
| `PointFrameExtentProvider` | `FeatureTypeDefinition` | `bounds` |
| `AdditionalResizeHandlesCalculator` | `FeatureTypeDefinition` | `handles` |
| `CustomResizeCalculator` | `FeatureTypeDefinition` | `onHandleDrag` |
| `CustomResizeResult` | `FeaturePatch` | What `onHandleDrag` returns |
| `ResizeStrategy` | `FeatureTypeDefinition` | `onHandleDrag` |
| `HitTestOptions` | `ModeContext` | `hitTest` |
| `HitTestService`, `HitTestTopmost` | `ModeContext` | `hitTest` |
| `TopHit`, `TopmostHitTestOptions` | `ModeContext` | `hitTest` |
| `SpatialQuery` | `ModeContext` | `hitTest` |
| `TentativeState` | `ModeContext` | `preview` |
| `EventEmitter` | `ExtensionContext` | `on`, `off`, `once` |
| `PluginManager` | `extensions.plugins` | |
| `AuxiliaryHandleRegistry` | `extensions.handleProviders` | |
| `FeatureCompanionRegistry` | `extensions.companionProviders` | |
| `createFeatureCompanionRegistry` | `extensions.companionProviders` | |
| `SDFLineRenderer` | `LineRenderer` | |
| `FillShaderManager` | `FillRenderer` | |
| `PointShapeRenderer` | `PointRenderer` | |
| `UnprojectFunction` | `ScreenContext` | `unproject` |
| `computeBoundingBox` | `ScreenContext` | `bounds` |
| `BoundingBoxCoords` | `ScreenContext` | What `bounds` returns |
| `resolvePixelRatio` | `ScreenContext` | `pixelRatio` |
| `TerrainRenderDiagnostics` | `TerrainDiagnostics` | Its fields |
| `TerrainDrapeDebug` | `TerrainDiagnostics` | Its fields |
| `anchorElevationMeters` | `TerrainAnchors` | `elevation` |
| `anchorGhostOpacity` | `TerrainAnchors` | `ghostOpacity` |
| `getAnchorElevationGeneration` | `TerrainAnchors` | `generation` |
| `calculateOffsetUniforms` | `RenderContext` | `offset` |
| `getProjectionTransitionUniform` | `RenderContext` | `projection` |
| `GeometryOperations`, `GeometryApi` | `features` | `union` and the rest |
| `GeometryApiDeps`, `createGeometryApi` | `features` | |
| `GeometryBufferOptions` | `features.buffer` | Its options |
| `SnappingOperations` | `options` | `snapping` |
| `TracingOperations` | `options` | `tracing` |
| `TopologyOperations` | `options` | `topology` |
| `ExportFormat`, `ExportResult` | `document` | `toJSON`, `toGeoJSON` |
| `BoundingBox` | `BBox` | `/geometry` |
| `metersToDegreesLat`, `metersToDegreesLng` | `metersToDegrees` | `/geometry` |
| `generateCirclePolygon` | `circle` | `/geometry` |
| `getSelectedFeatureIds` | `selection.get().ids` | |
| `getStrokeDashPattern` | `dashPattern` | `/webgl` |
| `getTerrainTessellationStep` | `terrainTessellationStep` | `/webgl` |
| `ShaderData`, `OffsetUniforms` | Main entry | Now under semver |
| `applyDrawBlendState`, `BlendCapableGL` | `/webgl` | |
| `calculateLngLatOffset`, `computeQuadVertices` | `/webgl` | |
| `createProgram`, `DashSegment` | `/webgl` | |
| `DEFAULT_TILE_SIZE`, `densifyPath` | `/webgl` | |
| `DrapeQuadCorners`, `drawBillboardsWithoutDepth` | `/webgl` | |
| `drawQuadSurfaceOnTerrain`, `MercatorRect` | `/webgl` | |
| `OFFSET_MODE_GLSL`, `PointHitTestStrategy` | `/webgl` | |
| `ProjectionUniformLocations`, `ProjectionUniformManager` | `/webgl` | |
| `QUAD_GLYPH_STRIDE`, `QuadDrapeColor` | `/webgl` | |
| `QuadDrapeFill`, `QuadDrapeGlyphs` | `/webgl` | |
| `QuadDrapeSurface`, `QuadShader` | `/webgl` | |
| `QuadVertices`, `SDFStrokeOptions` | `/webgl` | |
| `SDFStrokeStyle`, `splitIntoDashes` | `/webgl` | |
| `TerrainContext`, `TerrainRenderState` | (removed) | `RenderContext` |
| `TessellationStep`, `TessellationTiling` | `/webgl` | |
| `WidthUnit` | `/webgl` | |
| `ExportOptions` | (removed) | Export every feature |
| `GeometryAppliedPayload` | (removed) | The methods return the result |
| `GeometryOperationName` | (removed) | |
| `InputOperations`, `SyntheticInputOptions` | (removed) | No synthetic input |
| `SyntheticKeyOptions`, `SyntheticLngLat` | (removed) | |
| `SyntheticModifiers`, `SnapInputType` | (removed) | |
| `UpdateFeatureOptions` | (removed) | `isIntermediate` in changes |
| `BoxSelection`, `DragState` | (removed) | Internal state |
| `DragOperationType`, `RotateInfo` | (removed) | |
| `BoundingBoxCoordsSimple`, `ResizeState` | (removed) | |
| `VertexHit`, `SnapExcludeVertex` | (removed) | |
| `HookName` | (removed) | |
| `FeatureLockStore`, `InteractionGateStore` | (removed) | Read `locked` |
| `isFeatureLocked`, `isGroupLocked` | `features.isEditable` | Read-only too |
| `isInteractionBlocked` | (removed) | `isInteractionLocked` |
| `MemoryStore` | (removed) | Leave `store` out |
| `MESSAGES_EN` | (removed) | Pass only your words |
| `createGuideSnapProvider` | (removed) | Guides are built in |
| `GuideSnapProviderDeps`, `GuideSnapProviderOptions` | (removed) | |
| `DEFAULT_SNAP_GUIDE_LINE_STYLE` | `snapping.guideLine` | An option |
| `DEFAULT_SNAP_INDICATOR_STYLES` | `snapping.indicator` | An option |
| `SnapIndicatorStyles` | `snapping.indicator` | |
| `buildTraceGraph`, `findTracePath` | (removed) | Tracing is built in |
| `TraceGraph`, `TraceGraphEdge` | (removed) | |
| `TraceGraphEndpoint`, `TraceGraphNode` | (removed) | |
| `applyRuleColor`, `resolveRuleColor` | (removed) | `evaluateStyleRule` |
| `StyleRuleChannel` | (removed) | |
| `BoxSelectionStrategyRegistry` | (removed) | |
| `SelectionExtensionRegistry`, `SelectionScope` | (removed) | |
| `createSelectionExtensionRegistry` | (removed) | |
| `metersToMercatorScale`, `lngLatToMercator` | (removed) | Keep your own |
| `MercatorCoord`, `OBB`, `OBBCorners` | (removed) | |
| `createOBB`, `distanceToOBB`, `getOBBAABB` | (removed) | |
| `rectangleIntersectsOBB`, `hasZeroArea` | (removed) | |
| `pixelsToDegreesLat`, `pixelsToDegreesLng` | (removed) | |
| `getContrastColor`, `getExpandedViewportBounds` | (removed) | |
| `DEFAULT_VIEWPORT_EXPANSION_FACTOR` | (removed) | |
| `DEFAULT_POINT_FRAME_SIZE` | (removed) | |
| `TentativeStyle` | (removed) | `DrawOptions.previewStyle` |
| `BoxSelectionStyleConfig` | (removed) | `boxSelection` |
| `FillStyle` | (removed) | `boxSelection` |

#### Geometry

`@sakuzu/maplibre-gl-draw/geometry` goes from 60 exports to 31. The
functions take GeoJSON geometries or features and return geometries;
lengths are in meters.

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `haversineDistanceMeters` | `distance` | |
| `initialBearingDegrees` | `bearing` | |
| `destinationPoint` | `destination` | |
| `getPointAtAngle` | `destination` | |
| (none) | `midpoint`, `along` | |
| (none) | `nearestPointOnLine` | |
| `geodesicLength` | `length` | |
| `sphericalArea` | `area` | |
| (none) | `perimeter` | |
| `centroid` | `centroid` | A `Point` or `null` |
| `pointOnSurface` | `pointOnSurface` | A `Point` or `null` |
| `generateCirclePolygon` | `circle` | |
| `buffer` | `buffer` | |
| `BufferOptions` | (removed) | `{ segments }` |
| `DEFAULT_BUFFER_SEGMENTS` | (removed) | |
| `union(a, b)` | `union([a, b])` | |
| `unionAll` | `union` | |
| `intersection(a, b)` | `intersection([a, b])` | |
| `intersectionAll` | `intersection` | |
| `clip` | `intersection` | |
| `difference(a, b)` | `difference(a, [b])` | |
| `differenceAll` | `difference` | |
| `splitArea` | `split` | |
| `pointInPolygon` | `pointInPolygon` | |
| `intersects` | `overlaps` | Touching is false |
| `contains` | `contains` | |
| `within(a, b)` | `contains(b, a)` | |
| `bboxIntersects` | `bboxIntersects` | |
| `bboxContains` | `bboxContains` | |
| `normalizeArea` | `makeValid` | |
| `normalizeRingOrientation` | `rewind` | |
| `normalizePolygonOrientation` | `rewind` | |
| `normalizeMultiPolygonOrientation` | `rewind` | |
| `isRingClockwise` | `rewind` | |
| `simplify` | `simplify` | Tolerance in meters |
| `boundingBox`, `coordinatesBBox` | `bbox` | Throws when empty |
| `metersToDegreesLat` (main) | `metersToDegrees` | |
| `metersToDegreesLng` (main) | `metersToDegrees` | |
| `BBox` | `BBox` | |
| `EARTH_RADIUS_METERS` | `EARTH_RADIUS_METERS` | 6371008.8 |
| `GeometryError` | `GeometryError` | |
| `GeometryErrorCode` | `GeometryErrorCode` | |
| `GeometryOperation` | `GeometryError` | `operation` |
| `closeRing`, `isRingClosed` | (removed) | |
| `flattenAreaCoordinates` | (removed) | |
| `isMultiPolygonCoordinates` | (removed) | |
| `toMultiPolygonCoordinates` | (removed) | |
| `signedRingArea` | (removed) | |
| `segmentIntersection` | (removed) | |
| `toDegrees`, `toRadians` | (removed) | |
| `Coordinate`, `Ring` | GeoJSON `Position` | |
| `AreaCoordinates` | GeoJSON `Polygon` | |
| `PolygonCoordinates` | GeoJSON `Polygon` | |
| `MultiPolygonCoordinates` | GeoJSON `MultiPolygon` | |
| `GeometryInput` | GeoJSON `Geometry` | |
| `PointGeometry` | GeoJSON `Point` | |
| `MultiPointGeometry` | GeoJSON `MultiPoint` | |
| `LineStringGeometry` | GeoJSON `LineString` | |
| `MultiLineStringGeometry` | GeoJSON `MultiLineString` | |
| `PolygonGeometry` | GeoJSON `Polygon` | |
| `MultiPolygonGeometry` | GeoJSON `MultiPolygon` | |

#### Table

`@sakuzu/maplibre-gl-draw/columnar` is `@sakuzu/maplibre-gl-draw/table`.

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `prepareDatasetColumnar` | `prepareTable` | Returns the table with it |
| `columnarTransferables` | `transferList` | |
| `DatasetColumnarInput` | `Table` | |
| `DatasetColumnarPrepared` | `PreparedTable` | |
| `DatasetColumnarGeometry` | `TableGeometry` | |
| `DatasetColumnarMixedGeometry` | `TableMixedGeometry` | |
| `DatasetColumnarGeometryType` | `GeometryType` | |
| `DatasetColumn` | `Column` | |
| `DatasetDictionaryColumn` | `DictionaryColumn` | |
| `DatasetDictionaryCodes` | `DictionaryColumn` | `codes` |
| (none) | `tableFromFeatures` | |
| (none) | `createTableBuilder`, `TableBuilder` | |

The members of a dataset:

| 1.0 | 2.0 | Note |
| --- | --- | --- |
| `DatasetOptions.features` | `DatasetOptions.rows` | |
| `columnar`, `prepared` | `DatasetOptions.table` | Either form |
| `DatasetOptions.provider` | `DatasetOptions.provider` | |
| `setFeatures` | `setRows` | |
| `setColumnar(input, prepared)` | `setTable(table)` | |
| `getFeatures` | `listRows` | |
| `collectVisible` | `listVisibleRows` | |
| `collectDrawnRows` | `listDrawnRows` | |
| `getRowFeature` | `getRow` | |
| `getVisibleFeatureIds` | `listVisibleRowIds` | |
| `getSelectedIds` | `getSelectedRowIds` | |
| `setSelectedIds` | `setSelectedRowIds` | |
| `invalidateProviderCache` | `refresh` | |
| `remove()` | `draw.datasets.remove(id)` | |
| The events `click`, `hover` | `clicked`, `hovered` | |
| The event `change` | `changed` | Reason `features` is `rows` |

## [1.0.0] - 2026-09-27

First public release, under AGPL-3.0-only. A commercial license is
available from Kasika, Inc.

### Added in 1.0.0

- Drawing points, lines, polygons, circles and freehand lines with the
  mouse, touch, a pen or the keyboard, and placing images on the map.
- Selecting features with a click or a box, and moving, resizing and
  rotating them.
- Editing vertices, including the parts of multi-part features and the
  holes of polygons.
- Snapping to vertices, edges, their intersections and angle guides, and
  tracing along an existing boundary.
- Union, subtract, intersect, split and buffer, and distance, length and
  area, as plain functions in `@sakuzu/maplibre-gl-draw/geometry` that
  also run outside the browser.
- Styles, and style rules that color features by the value of a property.
- Layers and groups that can be reordered, hidden, locked and faded, with
  MapLibre's own layers placed between them.
- Drawing and editing on tilted and rotated maps, on the globe, across
  the antimeridian and on 3D terrain.
- A drawing of 200,000 features that stays editable.
- Datasets that show large data fast without making it editable: passed
  at once or fetched by the area in view, from features or from columns
  (GeoParquet and Arrow tables, read in a Worker if needed), styled by
  the same style rules and clickable.
- Export and load in the native format and as GeoJSON, a replaceable
  store, and an event for every change.
- A read-only mode and an interaction lock.
- Plugins, custom modes and custom feature types.

[Unreleased]: https://github.com/sakuzu/maplibre-gl-draw/compare/v3.3.1...HEAD
[3.3.1]: https://github.com/sakuzu/maplibre-gl-draw/compare/v3.3.0...v3.3.1
[3.3.0]: https://github.com/sakuzu/maplibre-gl-draw/compare/v3.2.0...v3.3.0
[3.2.0]: https://github.com/sakuzu/maplibre-gl-draw/compare/v3.1.1...v3.2.0
[3.1.1]: https://github.com/sakuzu/maplibre-gl-draw/compare/v3.1.0...v3.1.1
[3.1.0]: https://github.com/sakuzu/maplibre-gl-draw/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/sakuzu/maplibre-gl-draw/compare/v2.2.0...v3.0.0
[2.2.0]: https://github.com/sakuzu/maplibre-gl-draw/compare/v2.1.4...v2.2.0
[2.1.4]: https://github.com/sakuzu/maplibre-gl-draw/compare/v2.1.3...v2.1.4
[2.1.3]: https://github.com/sakuzu/maplibre-gl-draw/compare/v2.1.2...v2.1.3
[2.1.2]: https://github.com/sakuzu/maplibre-gl-draw/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/sakuzu/maplibre-gl-draw/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/sakuzu/maplibre-gl-draw/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/sakuzu/maplibre-gl-draw/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/sakuzu/maplibre-gl-draw/releases/tag/v1.0.0
