# Saving and loading

A drawing is a document: its features, layers, groups, embedded files and
metadata. This guide covers writing the document out as GeoJSON or in the
library's own format, loading it back, what a load leaves out, images,
saving after each change, keeping the document in a store of your own,
and what a change carries.

## Minimal code

```ts
// Save: the whole document in the library's format
localStorage.setItem('drawing', JSON.stringify(draw.document.toJSON()));

// Restore: a document of the library replaces what is on the map
const saved = localStorage.getItem('drawing');
if (saved) await draw.document.load(saved);
```

## Two formats

| Format | Written by | `load` by default |
| --- | --- | --- |
| native | `document.toJSON()` | replaces the document |
| GeoJSON | `document.toGeoJSON()` | adds the features |

The native format holds the whole document: the layers and their order,
the groups, the features, the files and the metadata. GeoJSON holds one
`FeatureCollection` of the features.

Use the native format to save and restore a drawing as it was, with its
layers, groups, order, styles and images. Use GeoJSON to exchange features
with other tools. Both formats are specified in
[the data format reference](../reference/data-format.md).

A feature holds GeoJSON: `geometry` is a GeoJSON geometry and
`properties` are the GeoJSON properties. The values the library keeps on
a feature (its reference zoom, the radius of a circle, the size of an
image) are keys of `properties` that start with `maplibre-gl-draw:`;
every other key is an attribute of yours. Both formats write the
`properties` as they are.

## Writing the document out

`toJSON()` returns the document as an object (`DrawDocument`), and
`toGeoJSON()` a GeoJSON `FeatureCollection`. Turn them into text with
`JSON.stringify`, and name the file yourself:

```ts
const geojson = draw.document.toGeoJSON();
const title = draw.metadata.get().title || 'drawing';
const blob = new Blob([JSON.stringify(geojson)], {
  type: 'application/geo+json',
});

const link = document.createElement('a');
link.href = URL.createObjectURL(blob);
link.download = `${title}.geojson`;
link.click();
URL.revokeObjectURL(link.href);
```

- The native document carries the version of its format, `4.1.0`
- The GeoJSON follows RFC 7946: rings follow the right-hand rule,
  positions are rounded to 7 decimal places, and the `FeatureCollection`
  carries a `bbox`
- GeoJSON has a place for one height alone, above the ellipsoid of WGS 84
  (`axes.z` is `OGC:CRS84h`). The other heights, the measures and the names
  of the axes are written as a property with the prefix, which loading the
  file back reads and other programs do not. Tell the user when the file is
  for another program
  ([Heights and measures in GeoJSON](../reference/data-format.md#heights-and-measures-in-geojson))
- Hidden features are written too, with their `visible: false` kept in
  their properties, so a round trip keeps them hidden
- The fields of a feature that GeoJSON has no place for (its layer, group,
  style, lock, and a type such as `Circle`) are written as properties with
  the `maplibre-gl-draw:` prefix, so loading the file back restores them
- An image is embedded as a data URL, so the file stands on its own
- Set the title and the description with `draw.metadata.update({ title })`

A reader that wants only your attributes leaves out the keys of the
library:

```ts
import { isDrawProperty } from '@sakuzu/maplibre-gl-draw';

const rows = draw.document.toGeoJSON().features.map((f) =>
  Object.fromEntries(
    Object.entries(f.properties ?? {}).filter(([key]) => !isDrawProperty(key)),
  ),
);
```

To write features that are not in the drawing, or only some of its
features, pass them to `featuresToGeoJSON(features, { getFile })`. It
writes them in the order given, with the same rules as `toGeoJSON()`;
`featureToGeoJSON` writes one feature. `getFile` reads the file of an
image by its ID, for example `(id) => store.getFile(id)`; without it, an
image is written without its pixels.

### A large document

`toJSON()` and `toGeoJSON()` make the whole document at once: with
100,000 features, the page stops while they and the text are made.
`draw.document.stringify(format)` writes the same text a part at a time
instead, with a pause between two parts for the page to draw and to take
input. The parts joined are the text of
`JSON.stringify(draw.document.toJSON())` (`native`) or of
`JSON.stringify(draw.document.toGeoJSON())` (`geojson`):

```ts
const parts: string[] = [];
for await (const part of draw.document.stringify('geojson')) {
  parts.push(part);
}
const blob = new Blob(parts, { type: 'application/geo+json' });
```

- A part holds `featuresPerPart` features, 1,000 when it is left out
  (`stringify('native', { featuresPerPart: 500 })`). The size of a part
  is counted in features, not in time: for features of many vertices or
  many images, give a smaller number
- A format other than `native` and `geojson`, or a `featuresPerPart`
  that is not a whole number of 1 or more, throws a `DrawError` with the
  code `invalidInput` when `stringify` is called
- Stop early with `return()` on the iterator (a `break` out of
  `for await` does it)
- The pause between two parts is the one of the bulk edits, so in a tab
  that is not shown, where the browser slows its timers down, writing out
  takes longer

The document may change while it is written out. `stringify` starts when
the first part is asked for, not when it is called: a change made between
the two is in the text. It writes the features there are when it starts,
in their order then, each as it is when its part is written: a feature
deleted before then is left out, and one created afterwards is not
written. With `native`, the layers, their
order and the groups are written as they were when it started. A feature
that has moved since into a layer or a group created after it started, or
whose group has moved to another layer, would make the whole file
refused by a load, so `stringify` stops there: the iterator rejects with
a `DrawError` with the code `invalidState`. Do not keep the parts written
before it. With `geojson`, the `bbox` is that of the features as they
were first read.

When the file must hold one state of the document, wait for the writes
under way and keep the document read-only while it is written:

<!-- docs-check:
declare function save(parts: string[]): void;
-->

```ts
await draw.waitForWrites();
draw.setReadOnly(true);
try {
  const parts: string[] = [];
  for await (const part of draw.document.stringify('native')) {
    parts.push(part);
  }
  save(parts);
} finally {
  draw.setReadOnly(false);
}
```

## Loading

`draw.document.load(source, options?)` takes a `File` or a `Blob`, a JSON
string, a document of the library, or GeoJSON (a `FeatureCollection`, a
`Feature` or a geometry). It returns a promise of a `LoadResult`, or of
`null` when the document is read-only.

```ts
const input = document.querySelector<HTMLInputElement>('#file');
input?.addEventListener('change', async () => {
  const file = input.files?.[0];
  if (!file) return;
  try {
    const result = await draw.document.load(file);
    if (!result) return; // read-only
    console.log(result.format, result.featureIds.count(), result.replaced);
    for (const { index, reason } of result.skipped ?? []) {
      console.warn(`feature ${index} left out: ${reason}`);
    }
  } catch (error) {
    console.error('not loaded', error); // the document is unchanged
  }
});
```

- The format is read from the content: a document of the library, GeoJSON
  or an image file (below). Anything else rejects with a `DrawError` with
  the code `unsupportedFormat`
- `mode` chooses between replacing the document (`replace`, the default
  for a document of the library) and adding to it (`merge`, the default
  for GeoJSON). A document of the library can only replace; GeoJSON with
  `replace` takes the place of the features and groups and keeps the
  layers, their order, the metadata and the files
  ([Replacing](#replacing))
- The data is read and checked whole before the document changes, so a
  load that rejects leaves the drawing as it was
- Once the source is checked, the load is written as one bulk edit with
  the source `load`, whatever the format: one operation, in parts for
  many features, so that the page keeps responding
  ([While a load writes](#while-a-load-writes))
- A document of the library is rejected as a whole, with the code
  `invalidInput`, when something in it is malformed, refers to something
  missing, or has a major version the library cannot read. A document of
  an earlier major version is upgraded as it loads
- A GeoJSON feature whose geometry cannot be used (missing, unsupported,
  a number that is not finite, a line with one position, a ring that is
  not closed and so on) is left out and listed in `skipped` with its index
  and reason; the rest are loaded
- A style value of the wrong type or form (a color that is not a CSS
  color, an opacity outside 0 to 1) is dropped, and the feature is kept.
  Of the style rule of a layer, the usable part is kept
- An embedded image that is not a PNG, JPEG, WebP or GIF data URL of its
  declared type, or whose pixels cannot be decoded, rejects the load with
  `invalidInput`. An image that has to be scaled down and that the
  browser cannot encode in one of those types rejects it with
  `unsupportedFormat`, as an image file does
- A GeoJSON feature whose ID is already taken gets a new ID, so a file
  written by `toGeoJSON()` can be loaded back into the same drawing
- GeoJSON features go into the layer of `options.layerId` when it is
  given, otherwise into the layer named by their `maplibre-gl-draw:layerId`
  when it exists, otherwise into the active layer
- `options.layer` (a `LayerInput`) creates a layer in the first part of
  the load and puts every feature into it; `LoadResult.layerId` is its
  ID. It cannot be given together with `layerId` (`invalidInput`)
- `options.group` (a `GroupInput` without `featureIds`) puts every
  feature read into one new group, created empty in the first part of the
  load, and the features are written into it. The features then all go
  into one layer (that of
  `layer` or `layerId`, else the active one) and leave any group a
  GeoJSON feature names. `LoadResult.groupId` is its ID; nothing read, no
  group. A document of the library, which brings its own layers and
  groups, takes neither `layer` nor `group`
- Multi geometries are kept as Multi features; `flattenMulti: true` splits
  them into single features. A `GeometryCollection` is folded into at most
  one Multi feature per geometry type
- Heights and measures are kept. A third value in GeoJSON is read as a
  height and a fourth as a measure, with the name `unknown` in the `axes`
  of the feature, as the file does not say what they are. GeoJSON written
  by this library brings its own names back
- `valuesLeftOutCount` is the number of features something of their
  positions was left out of, such as a fifth value. Tell the user when it
  is not 0

Each load that reads something emits `document.loaded` with the same
result, once its last part is written, and each feature it adds emits
`feature.created` with the part that writes it. To react once per load,
listen to `document.loaded` ([Events](../reference/events.md)).

### While a load writes

A load of many features is written in parts, with a pause between two
parts for the page to draw and to take input. Every part is a
`document.changed` with the `operationId` of the load; the last one has
no `hasMoreParts`. The parts are written in this order:

1. The first part. With `mode: 'replace'`, the document is cleared and
   what the replacement keeps is written again. Then come the layers and
   the order of a document of the library, its metadata, and the layer of
   `options.layer` and the group of `options.group`
2. The files, the groups and the features of each source, in the order
   of the sources

Loads and the other bulk edits of the instance are written one at a time,
in the order they were called. A load waits in that queue while it reads
and checks its source, and a bulk edit called after it waits until the
load is written. `draw.waitForWrites()` waits for a load that is
still being checked too. A load called inside `draw.transact` is not part
of that transaction: it is read first, so it is written as an operation
of its own.

The load reads the object it is given (a document of the library or
GeoJSON) while it checks it, with pauses. Leave the object as it is until
the promise settles; a change made before then may or may not be read.

Other writes may come between two parts: an edit of the user, a write of
an extension, a change written to the Store from outside the instance.
The load writes each part against the document as it is then.

- A feature whose layer was deleted before its part was written is not
  written. It is listed in `skipped` with the reason
  `layer deleted before write`, and the load goes on
- When another operation replaces the whole document (a replacing load,
  or a Store that takes in a document from elsewhere), a load that has
  begun to write stops there. The features it had not written are listed
  in `skipped` with the reason `document replaced before write`
- A load that the document turning read-only stops keeps the parts
  written, with `stopped: true`

The promise does not reject for these, so read `skipped` after a load
when every feature has to arrive. `skipped` holds the features left out
for their geometry too, with other reasons.

`featureIds` of the result is an `IdSet`: read it with `count()`, `has()`,
`iterate()` or `toArray()`. `toArray()` throws `tooManyItems` above 10,000
IDs, so read the IDs of a large load with `iterate()`:

<!-- docs-check:
declare const file: File;
-->

```ts
const result = await draw.document.load(file);
for (const id of result?.featureIds.iterate() ?? []) {
  console.log(id);
}
```

### Replacing

A replacement clears the document in its first part: that change has
`reset: true`. What the replacement keeps is written again in the same
part with the same IDs and values, so a listener sees it deleted and then
created, never updated.

- A document of the library becomes the document of the file. Its
  metadata is that of the file: a key of the metadata the file does not
  have is gone after the load. `default-layer` is kept when the file does
  not have it. A feature of the file may name the kept `default-layer`.
  When the positions of that layer have three values or more, a feature
  with positions that names it makes the load rejected with
  `invalidInput`
- GeoJSON and an image replace the features and the groups. The layers,
  their order, the metadata and the files are kept: they arrive deleted
  and created again with the same IDs

While the parts of a replacement are written, a selected feature that is
not written again yet stays selected. `draw.selection.get().ids` counts
it and `has` it, but `draw.features.get` returns `undefined` for it, and
`selection.set` or `add` with its ID throws `notFound`. When the
replacement ends, the selection keeps the features written again and
drops the others. The same holds for the features being edited and the
hidden ones.

### Several sources at once

`draw.document.loadMany(items)` reads every source first and then writes
all of them as one bulk edit, so that an import of several files is one
operation, with one `operationId`: its parts are one step to undo and
one edit to send. The items are written in order, each as `load` would
write it.

```ts
declare const files: File[];

const results = await draw.document.loadMany(
  files.map((file) => ({ source: file, options: { mode: 'merge' as const } })),
);
console.log(results?.length); // null while read-only
```

When one source cannot be read, the promise rejects with its `DrawError`
and nothing is written. `document.loaded` arrives once per item.

With `layer` and `group` in the options of the items, an import of a
folder, one layer per file and one group for the folder, is still one
operation: the new layers and groups of every item arrive in its first
part, and the features after them.

```ts
declare const folder: { name: string; files: File[] };

const results = await draw.document.loadMany(
  folder.files.map((file) => ({
    source: file,
    options: { layer: { name: file.name }, group: { name: folder.name } },
  })),
);
for (const result of results ?? []) console.log(result.layerId, result.groupId);
```

An item may name with `layerId` the layer an earlier item creates with
`layer`, so the files of one import can share a new layer, and a file
can put its features in a group of that layer, in the same operation:

```ts
declare const files: File[];

await draw.document.loadMany([
  { source: files[0], options: { layer: { id: 'survey', name: 'Survey' } } },
  {
    source: files[1],
    options: { layerId: 'survey', group: { name: 'second file' } },
  },
]);
```

### Reading without writing

`parseGeoJSON(input, options?)` and `parseNative(input, options?)` read a
source as a load reads it and write nothing. They need no drawing, and
give back a `ParsedDocument` (features, groups, files, layers and the
features left out) for the application to write where it chooses: in
parts, into another store, or after it has placed them. They are the
counterpart of `featuresToGeoJSON`.

```ts
import { parseGeoJSON } from '@sakuzu/maplibre-gl-draw';
import type { Store } from '@sakuzu/maplibre-gl-draw/store';

declare const geojson: GeoJSON.FeatureCollection;
declare const store: Store; // the Store given to createDraw, which keeps the files

const target = draw.layers.getActive()?.id;
const parsed = await parseGeoJSON(geojson, { layerId: target });
for (const { index, reason, detail } of parsed.skipped) {
  console.warn(`feature ${index} left out (${reason}): ${detail}`);
}
draw.transact(() => {
  for (const file of parsed.files) store.createFile(file);
  // The features first, then the groups that take them in. The features API
  // does not create a feature without a geometry (geometry null): it is left
  // out here
  draw.features.createMany(
    parsed.features.flatMap(({ groupId: _, geometry, ...rest }) =>
      geometry ? [{ ...rest, geometry }] : [],
    ),
  );
  draw.groups.createMany(parsed.groups);
});
```

- Every feature, group, layer and file gets a new ID; the IDs of the
  input are never kept. The references between them (the group of a
  feature, the members of a group, the file of an Image) name the new IDs
- A reference the library does not know, such as the ID of another
  feature that the application or an extension keeps in `properties`, is
  left as it is. `idMap` gives the new ID of each ID of the input, one
  map per kind (`features`, `groups`, `files` and `layers`), to rewrite
  it; an ID that was not read is not in it
- `layerId` puts every feature into one layer. Without it, the features
  of GeoJSON have an empty `layerId`, and those of a document of the
  library the ID of their layer in `layers`, which lists the layers of
  the document from the back, for the application to create
- The GeoJSON features that name the same `maplibre-gl-draw:groupId` form
  one new group. `flattenMulti` splits Multi geometries as it does for a
  load
- No feature is given a name, and the features keep the order of the
  input
- A GeoJSON feature of the geometry `null`, and a feature of a document
  of the library written without a geometry, is read with the geometry
  `null` (a `DocumentFeature`). A load writes it as a row without a
  geometry; `features.create` does not take it, so an application writes
  it through the Store (`createRows` of the `/store` entry) or leaves it
  out
- A feature that a load would leave out, and one whose embedded image
  cannot be imported, is left out and listed in `skipped` with its index,
  the code (`invalidInput`, or `unsupportedFormat` for an image the
  browser cannot encode) and the reason. Only an input that is not of the
  format (`unsupportedFormat`) and a document of the library that a load
  would refuse (`invalidInput`) reject the promise

With `idMap`, an application rewrites its own references before it
writes the features. Here a feature keeps the ID of another one in
`properties.target`:

```ts
import type { ParsedDocument } from '@sakuzu/maplibre-gl-draw';

declare const parsed: ParsedDocument;

for (const feature of parsed.features) {
  const target = feature.properties.target;
  if (typeof target === 'string') {
    feature.properties.target = parsed.idMap.features[target];
  }
}
```

### The IDs of the application

By default the library makes a ULID for everything it creates. The
option `generateId` of `createDraw` replaces it: features drawn or
created without an ID, groups, layers, the files of images and the
results of the geometry operations take their IDs from it, and so does a
load for a GeoJSON feature that has no ID or one that is taken. It is
given only when the instance is created.

```ts
import { createDraw, parseGeoJSON } from '@sakuzu/maplibre-gl-draw';

declare const geojson: GeoJSON.FeatureCollection;

const generateId = () => crypto.randomUUID();
const app = createDraw(map, { generateId });
const parsed = await parseGeoJSON(geojson, { generateId });
console.log(app.features.count(), parsed.features.length);
```

The generator must return a non-empty string that is unique for the
lifetime of the document and never reused, also after the thing it named
was deleted. An ID the code gives, such as `id` of `features.create`, is
used as it is when `acceptsId` takes it. Give the same generator to
`parseGeoJSON` and `parseNative`, so that every ID of the document comes
from one place.

The option `acceptsId` is its counterpart: it decides whether an ID the
library did not make can be kept. It is asked before anything is written,
for the `id` given to `features.create`, `layers.create`,
`groups.create` and their `createMany`, for the ID of the shape a mode
commits, for `layer.id` and `group.id` of a load, and for the IDs a load
brings: every feature, group, layer and file of a document of the library,
and every GeoJSON feature. Only `true` takes the ID. A creation whose ID it
does not take throws `DrawError` with the code `invalidInput` and writes
nothing. A load gives such a feature, group, layer or file a new ID from
`generateId` instead, and the references to it (the layer and the group of
a feature, the layer of a group, the items of a layer, the members of a
group, the stacking order and the file of an Image) name the new ID; an
ID written in the values of the properties is left as it is. When it
throws, a creation throws that error, and a load rejects with
`invalidState`, the error as its cause. Neither writes anything.

```ts
import { createDraw } from '@sakuzu/maplibre-gl-draw';

/** The IDs this application made, as a database of its own would keep them */
const mine = new Set<string>();
const generateId = () => {
  const id = crypto.randomUUID();
  mine.add(id);
  return id;
};
const owned = createDraw(map, { generateId, acceptsId: (id) => mine.has(id) });
console.log(owned.features.count());
```

Give a function that takes only the IDs the application made for this
document. An ID that comes from elsewhere, such as one of another
document, can have the same form as yours. An ID your `generateId` may
make later must not be taken now either: when it is, the generator can
return an ID the document already has, and its promise to be unique is
broken. The ID of the `default-layer`, the entries of the
stacking order that are not layers, the IDs the library makes,
`features.restore` and the writes to the Store directly are not asked.
Whatever `acceptsId` says, a document of the library that replaces the
document gives one of its layers a new ID when the document has a layer
with that ID whose positions have three values or more, the
`default-layer` included, which the layer of the file then replaces.
`layers.create` takes the ID of a layer of the instance that a change
deleted without asking, so that the layer can be created again before
`features.restore` brings its features back. The option is given only
when the instance is created.

## Files dropped on the map

The library does not take files dropped on the map: which files are
accepted, where they go and whether a native file may replace the drawing
are decisions of the application. To load dropped files, listen to the
drop on the map's container, turn the position into a coordinate with
`map.unproject` and pass each file to `draw.document.load`:

```ts
const container = map.getContainer();

// Without this the browser opens the file instead of dropping it
container.addEventListener('dragover', (event) => event.preventDefault());

container.addEventListener('drop', async (event) => {
  event.preventDefault();
  const rect = container.getBoundingClientRect();
  const { lng, lat } = map.unproject([
    event.clientX - rect.left,
    event.clientY - rect.top,
  ]);
  for (const file of event.dataTransfer?.files ?? []) {
    try {
      // The place is used by an image; a data file carries its own positions
      await draw.document.load(file, {
        coordinate: [lng, lat],
        zoom: map.getZoom(),
        layerId: draw.layers.getActive()?.id,
      });
    } catch (error) {
      console.error(`${file.name} was not loaded`, error);
    }
  }
});
```

The application decides the rest in the listener. It can refuse drops
while `draw.isReadOnly()` or `draw.isInteractionLocked()` is true, ask
before a native file replaces the drawing, or read a file itself and hand
the features to a dataset instead
([Showing large data](large-data.md)).

## Images

An image file needs a place:

<!-- docs-check:
declare const imageFile: File;
-->

```ts
await draw.document.load(imageFile, {
  coordinate: [139.767, 35.681],
  zoom: map.getZoom(),
  layerId: draw.layers.getActive()?.id,
});
```

The image is converted to WebP. When the browser cannot encode WebP, the
image is converted to JPEG if none of its pixels is transparent, and is
otherwise stored in the format the browser returns (such as PNG). It is
scaled down when a side exceeds 4096 px, stored once among the files of the
document and referenced by the new `Image` feature through its property
`maplibre-gl-draw:imageFileId`.
Embedded images in a loaded file are accepted only as
`data:image/(png|jpeg|webp|gif);base64,` data URLs that match their
declared type. See [Drawing and editing](drawing.md) for the `drawImage`
mode, which asks the application for a file with `image.requested`.

`normalizeImage` converts an image in the same way without adding it to
the document, for an application that stores the images on a server of its
own. It can be called in a Worker:

<!-- docs-check:
import { normalizeImage } from '@sakuzu/maplibre-gl-draw';
declare const imageFile: File;
declare function upload(image: Blob): Promise<void>;
-->

```ts
const { blob, width, height } = await normalizeImage(imageFile);
await upload(blob);
```

`width` and `height` are the size of the result in pixels. An image that
cannot be decoded throws a `DrawError` with the code `unsupportedFormat`.

## Saving as you go

`document.changed` arrives once per transaction that changed the
document, with everything that changed in it, so it is the place to save
after each edit. A change of the selection or of the mode alone does not
fire it:

```ts
let timer: ReturnType<typeof setTimeout> | undefined;

draw.on('document.changed', () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    localStorage.setItem('drawing', JSON.stringify(draw.document.toJSON()));
  }, 500);
});
```

A drag writes nothing while the pointer moves, and writes once when it is
released. Many writes in a row (a bulk edit written in parts, say) still
come as many changes, so debounce the save as above.

To make several writes of your own one change, wrap them in
`draw.transact`. They then arrive as one `document.changed`, with the
source you name:

```ts
draw.transact(
  () => {
    draw.features.update(featureId, { visible: false });
    draw.layers.update(layerId, { opacity: 0.5 });
  },
  { source: 'toolbar' },
);
```

`draw.isTransacting()` is true while the function of a `draw.transact`
runs, for code that must not run inside one and would rather wait.

## A store of your own

To keep the drawing in a database or on a server, following the changes
of the instance is often enough:

<!-- docs-check:
declare function sendToServer(change: unknown): void;
-->

```ts
draw.on('document.changed', ({ features, ...rest }) => {
  // The features come as sets of IDs, which JSON does not hold: read them
  const { created, updated, moved, deleted } = features;
  const ids = new Set([created, updated, moved].flatMap((set) => [...set.iterate()]));
  sendToServer({
    ...rest, // reset, layers, groups, metadata, files, source ...
    deleted: [...deleted.iterate()],
    written: [...ids].map((id) => ({
      feature: draw.features.get(id),
      position: draw.features.getPosition(id),
    })),
  });
});
```

A server that applies it empties its copy first when `reset` is true, and
deletes before it writes: a load that replaces the document can name an ID
in both. The `files` hold `Blob`s, which JSON does not hold either: send
them apart.

`draw.document.subscribe(listener)` delivers the same `DocumentChange`,
and with the option `previousValues` also what the features were before.

When the document itself has to live elsewhere, give the instance a store
with the option `store`, at creation:

```ts
import { createDraw } from '@sakuzu/maplibre-gl-draw';
import { createStore, type Store } from '@sakuzu/maplibre-gl-draw/store';

// The built-in store, with one of its writes taken over
const base = createStore();
const store: Store = {
  ...base,
  setMetadata: (metadata) =>
    metadata.title === '' ? false : base.setMetadata(metadata),
};
const draw = createDraw(map, { store });
```

The store holds the document: the features, as rows of columns, the
layers and their stacking order, the groups, the files and the metadata.
The instance writes the document only through the methods of `Store`,
subscribes to it and groups writes with its `transact`. The state of this
client (the selection, the mode, read-only, the hidden items), the shape
being drawn and the drag stay in the instance.

Wrap the store `createStore()` returns, as above, rather than writing
every method: it keeps the rules of the contract, such as unique IDs, one
notification per outermost transaction and writes that return whether they
were applied. They are written in full on
[`Store`](../api/maplibre-gl-draw/store/interfaces/Store.md) and
[`StoreView`](../api/maplibre-gl-draw/store/interfaces/StoreView.md).

The automatic names ("Point 3", "Layer 2") are numbered from the names
the store lists, and a number is never used twice while the document is
open. Another document in its place (`load` with `mode: 'replace'`, or
`store.clear()` and what is written after it) starts the numbers again,
after the largest one its names hold.

The document it holds is the one `document.toJSON()` writes; its shape is
in [the data format reference](../reference/data-format.md).

## What a change carries

Core keeps no history of changes. What a listener needs to follow the
document, or to put an earlier state of it back, comes with the
`DocumentChange`:

- `features` names the features created, updated, deleted and moved by
  their IDs. The updates of layers and groups carry the `previous`
  object, and their deletions the deleted object
- a subscriber of `draw.document.subscribe` that asks for `previousValues`
  is given what the features were before, the deleted ones included.
  `features.restore([change.previousValues])` writes it back
- one transaction is one change, so a geometry operation or a group comes
  as one step. A load, a drag and the other bulk edits are one operation,
  which comes in parts for many features; the parts share an `operationId`
- a change with `reset: true` took out the whole document: what it took
  out comes as deleted, and what was written again in it as created
- `source` tells where it came from: `'local'` for edits and calls of the
  API, `'load'` for a load of any format, `'remote'` for a store of your
  own, and any value you pass to `transact`
- a drag is written when it is released, as the operation that
  `drag.started` names; it writes nothing while it goes on

Layers, groups, and the group of a deleted feature come in the same change
as the features. A change you apply from a listener can carry a source of
your own, so that the listener can leave it out by that source.

## Examples

- [Save and load](../examples/save-and-load.md) loads a GeoJSON file
  and reports `skipped`, saves the native format in `localStorage` and
  loads it back, downloads both formats as files, opens a file from the
  disk, and loads files dropped on the map

## Reference

- [`DocumentResource`](../api/maplibre-gl-draw/interfaces/DocumentResource.md)
  and [`DrawDocument`](../api/maplibre-gl-draw/interfaces/DrawDocument.md)
- [`LoadOptions`](../api/maplibre-gl-draw/interfaces/LoadOptions.md),
  [`LoadResult`](../api/maplibre-gl-draw/interfaces/LoadResult.md) and
  [`SkippedFeature`](../api/maplibre-gl-draw/interfaces/SkippedFeature.md)
- [`isDrawProperty`](../api/maplibre-gl-draw/functions/isDrawProperty.md)
  and
  [`DrawProperties`](../api/maplibre-gl-draw/type-aliases/DrawProperties.md)
- [`Store`](../api/maplibre-gl-draw/store/interfaces/Store.md),
  [`StoreView`](../api/maplibre-gl-draw/store/interfaces/StoreView.md) and
  [`DocumentChange`](../api/maplibre-gl-draw/interfaces/DocumentChange.md)
- [Data format](../reference/data-format.md) and
  [Events](../reference/events.md)
