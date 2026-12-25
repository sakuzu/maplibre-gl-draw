# Plugins

An extension adds behavior to a draw instance: a plugin, a mode, a
feature type, an overlay or a provider. This guide covers the plugin,
which bundles the others with its own state, and the mode, which
receives the input while it is active. Feature types, overlays and
providers are in [custom types](custom-types.md).

## The smallest example

A plugin that logs every feature created, changed and deleted:

```ts
import type { Plugin } from '@sakuzu/maplibre-gl-draw';

const logger: Plugin = {
  name: 'logger',
  onAdd(ctx) {
    ctx.on('feature.created', ({ feature, source }) => {
      console.log('created', feature.id, feature.type, source);
    });
    ctx.on('feature.updated', ({ feature }) => {
      console.log('changed', feature.id);
    });
    ctx.on('feature.deleted', ({ feature }) => {
      console.log('deleted', feature.id);
    });
  },
};

const removeLogger = draw.extensions.plugins.add(logger);
```

Draw a feature and the console shows `created`. `removeLogger()` takes
the plugin back, and the log stops: the subscriptions made through
`ctx.on` end with the plugin.

## Kinds of extension

Every kind of extension has a collection under `draw.extensions`:

| Collection | What it holds |
| --- | --- |
| `plugins` | Bundles of other extensions and state |
| `modes` | Ways of receiving the input, entered with `draw.setMode` |
| `featureTypes` | Feature types with their own drawing and hit testing |
| `overlays` | Drawing above the features or between the layers |
| `snapProviders` | Snapping candidates of your own |
| `handleProviders` | Handles of your own on the selected features |
| `companionProviders` | Things drawn and clicked one step below a feature |
| `fileProviders` | The images the document names and does not hold |

The collections share the same methods: `add` and `addMany` register,
`remove(name)` and `removeMany(names)` take back, and `get`, `list`,
`count` and `has` look up by name. `add` returns the function that
removes what it added.

A name that is taken throws a `DrawError` with the code
`alreadyExists`, and `remove` with a name that is not there throws
`notFound`. `addMany` and `removeMany` do all of it or none.

## The Plugin object

A plugin is a plain object. `name` and `onAdd` are required, and the
name must be unique in the instance.

| Member | Use |
| --- | --- |
| `onAdd(ctx)` | Receives the context; subscribe and add extensions here |
| `onRemove()` | Releases what the plugin holds outside the context |
| `api` | What other code reads with `draw.extensions.plugins.getApi(name)` |
| `input` | Receivers of the input, called before those of the mode |
| `interaction` | Hooks of the select mode and an exclusive interaction |

### Offering an API

`api` is how a plugin offers functions to the page or to another
plugin. The type parameter of `Plugin` names its shape:

```ts
import type { Plugin } from '@sakuzu/maplibre-gl-draw';

interface CounterApi {
  count(): number;
}

function createCounter(): Plugin<CounterApi> {
  let created = 0;
  return {
    name: 'counter',
    api: { count: () => created },
    onAdd(ctx) {
      ctx.on('feature.created', () => {
        created += 1;
      });
    },
  };
}

draw.extensions.plugins.add(createCounter());
const counter = draw.extensions.plugins.getApi<CounterApi>('counter');
console.log(counter?.count());
```

Passing one plugin to another through its factory is simpler when you
build both; `getApi` is for code that only knows the name.

## What the context gives

`onAdd` receives a `PluginContext`, the only way a plugin reaches the
instance:

- `draw`, the whole public API. A plugin reads and writes the document
  through it, as an application does
- `store`, a read-only view of the document and of the state of this
  client, with `subscribe` for every change
- `on`, `off` and `once` for the events. What a plugin subscribes to
  here ends when the plugin is removed
- `extensions`, the same collections as `draw.extensions`. What a
  plugin adds here is removed with the plugin
- `names`, the automatic names of the instance. `names.next('Layer')`
  gives the next name the way the `autoName` option says
  ([automatic names](drawing.md#automatic-names))
- `screen`, the conversion between positions and points on the screen,
  the zoom and the pixel ratio, and the extent (`getBounds`) and the four
  corners of the selection frame (`getOutline`) of any feature on the
  screen, turned as the shape is, without the margin the frame is drawn
  with
- `terrain`, the positions and heights on the terrain of this instance
  ([terrain](terrain.md))
- `invalidate`, which asks for features to be drawn again when
  something outside the document changed their look
- `drawing`, the same object as `draw.drawing`: it places a vertex,
  moves the preview and finishes the shape as the input of the map
  would (`addVertex`, `moveTo`, `finish`), removes the last vertex and
  puts it back (`undoVertex`, `redoVertex`), cancels the shape as an
  Escape does, without leaving the mode (`cancel`), and tells whether a
  drawing mode is drawing (`isActive`, `isDrawing`)
  ([Drawing and editing](drawing.md#driving-a-drawing-mode-from-code))
- `hitTest(point)`, the topmost feature or dataset row at a point on the
  screen, and `snap(point)`, where that point snaps to. Both read the
  features as they are drawn, moved by a drag or by a sketch
  ([below](#showing-features-moved-without-writing-them)). `snap`, as
  the pointer does, leaves out what this user is dragging: the features
  a drag of the selection moves, and the vertex a drag of a vertex
  holds (the other vertices of its feature stay candidates). The options
  of `hitTest` leave features out with `exceptIds`, their companions
  too, so that what lies under them is hit, and the rows of the
  datasets with `datasets: false`. `snap` only asks: it changes neither
  the snap symbol on the map nor `snap.changed`. Once the plugin is
  removed, `hitTest` returns `null` and `snap` gives the position of the
  point itself

### Writing to the document

A plugin writes with the same methods as an application. Wrap several
writes in `transact` to make them one change, and give it a `source`
so that listeners can tell where the change came from:

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
-->

```ts
ctx.draw.transact(
  () => {
    const layer = ctx.draw.layers.create({ name: ctx.names.next('Layer') });
    if (layer) {
      ctx.draw.features.create({
        type: 'Point',
        geometry: { type: 'Point', coordinates: [139.767, 35.681] },
        layerId: layer.id,
      });
    }
  },
  { source: 'my-plugin' },
);
```

The rules are those of the instance. A wrong argument, such as an ID
that no longer exists, throws a `DrawError`. A write refused because
the drawing is read-only or locked returns `null` or `false`. Either
way nothing changes. A plugin that reacts to a change after it
happened checks with `has` first, because the target may be gone.

A plugin that applies changes again from a record of its own, such as
an undo, has to write to features that were locked after the change.
Give `ignoreLocks: true` to `transact`: its writes then ignore the locks
of the features, groups and layers. Read-only still refuses them, and
the user still cannot move a locked feature.

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const id: string;
-->

```ts
ctx.draw.transact(
  () => ctx.draw.features.update(id, { properties: { name: 'Before' } }),
  { source: 'my-plugin', ignoreLocks: true },
);
```

### Events

A plugin reacts to changes through the events, with the same names as
`draw.on` ([events](../reference/events.md)). They arrive after the
change, for every write whatever made it: the API, a drawing mode, a
drag, the Delete key, a load, another plugin, or a Store you supplied.

- `document.changed` arrives once per transaction that changed the
  document, with everything it changed and its `source`
- A drag writes nothing while it goes on: `feature.updated` arrives
  once, when it is released
- `drag.started`, `drag.changed` and `drag.ended` follow every drag of
  the select mode (a move, a resize, a rotation, a drag of vertices or
  of a handle); its write arrives after `drag.ended`, and `drag.written`
  tells when the write is over
- A listener cannot stop or rewrite a change. To keep a change from
  happening, lock the feature or the layer, or make the drawing
  read-only ([read-only](read-only.md))

A plugin that works on every dataset follows them with
`dataset.added` and `dataset.removed`. Datasets can already be there
when the plugin is added, so it also reads `draw.datasets.list()` in
`onAdd`:

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare function follow(datasetId: string): void;
declare function forget(datasetId: string): void;
-->

```ts
for (const dataset of ctx.draw.datasets.list()) follow(dataset.id);
ctx.on('dataset.added', ({ dataset }) => follow(dataset.id));
ctx.on('dataset.removed', ({ datasetId }) => forget(datasetId));
```

### Framing sets of features in a color

A plugin can frame features in a color of its own, to show which
features something outside the selection points at, such as the
features a check found or the features of a step of a guide. Each
feature of a set gets a frame of the color of the set, outside the
frame of the selection. `ctx.draw.highlights.set` draws a set, or
replaces the set of the same ID, and `remove` stops drawing it:

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const found: string[];
-->

```ts
ctx.draw.highlights.set({
  id: 'my-plugin:found',
  target: found,
  color: '#ff8800',
});
// Later, when the features no longer need the frames
ctx.draw.highlights.remove('my-plugin:found');
```

The frames have the width of the frame of the selection and are drawn
2 pixels outside it, solid, on the terrain and on the globe too. A
feature in several sets takes the color of the set set last. Once that
set is removed, the feature takes the color of the set left that was
set last. The target is read once, when the set is set: a feature added
afterwards to a layer of a `{ layerIds }` target is not framed, while an
ID that names no feature yet is framed once its feature is drawn. A
feature deleted or hidden gets no frame until it is drawn again.

A set of two features drawn or more is also drawn in a dashed box of
its color around them, as wide as the frame of the selection and 2
pixels outside the frames of the set. The frames and the box follow the
features where they are drawn, during a drag too. With `frames: false`,
a set gets its box only, for one feature drawn too, and a feature in it
keeps the frame of another set. `getBBox` gives the box of a set as it
is drawn now, `[west, south, east, north]` in degrees, also when no box
is drawn for it, and null when none of its features is drawn:

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const found: string[];
-->

```ts
ctx.draw.highlights.set({
  id: 'my-plugin:area',
  target: found,
  color: '#0088ff',
  frames: false,
});
const box = ctx.draw.highlights.getBBox('my-plugin:area');
```

Some things to know:

- At most `capacity` sets are drawn at once. A new set beyond them
  throws a `DrawError` with the code `tooManyItems`: remove a set
  first, or show those features another way
- The features drawn one at a time (images, custom types, features
  with companions) get frames only up to a number the instance holds,
  over every set. Points, lines and areas get theirs whatever their
  number when the layers are drawn from their rows (the default, with
  `rendering.cacheGeometry` on and a Store that hands out rows);
  otherwise every feature counts toward that number
- A set changes neither the document nor the selection, fires no
  event, and is not saved. It lasts until it is removed or the instance
  is destroyed
- `{ selection: true }` is not a target of a set: give the IDs of the
  selection instead

The types are in the reference:
[HighlightsCollection](../api/maplibre-gl-draw/interfaces/HighlightsCollection.md)
and [Highlight](../api/maplibre-gl-draw/interfaces/Highlight.md).

### Showing features moved without writing them

A drag writes nothing while it goes on: the features are drawn moved,
and written once when the pointer is let go of. A plugin can draw
features the same way, to show features as another program moves
them, for instance. `ctx.draw.sketches.add` adds a sketch: it names
features of the document and says how to draw them, and the features
themselves are drawn so, in their place among the others, without a
copy and without a write. `remove` takes the sketch back:

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const from: import('@sakuzu/maplibre-gl-draw').Position;
declare const to: import('@sakuzu/maplibre-gl-draw').Position;
-->

```ts
ctx.draw.sketches.add({
  id: 'my-plugin:move',
  edit: {
    kind: 'transform',
    target: [featureId],
    operation: { kind: 'translate', from, to },
  },
  style: { strokeColor: '#e11d48', lineStyle: 'dashed' },
});
// Later, when the move has ended
ctx.draw.sketches.remove('my-plugin:move');
```

A sketch has one of three kinds of `edit`:

- `transform` moves, turns or scales the features of its `target` (IDs,
  an `IdSet`, or `{ layerIds, exceptIds }` for whole layers but a few)
  as `features.translate`, `rotate` and `scale` would write them
- `placeVertices` puts vertices at other positions, or adds vertices,
  each named by its feature and its place in the geometry
- `update` draws one feature with a patch over it, as
  `features.update` would write it

Adding a sketch with the ID of one shown replaces it, which is how a
sketch follows a move as it goes on, once per frame say. Its `style` is
drawn over the look of its features. The positions are in the
coordinates of the document, and when sketches of different kinds name
one feature, they are stacked in a fixed order whatever the order they
were added in: the patch, then the vertices put, then the move. So a
feature one program moves while another moves one of its vertices is
drawn moved, with that vertex moved along.

Of the sketches of one kind that name a feature, the one added last is
applied, and adding a sketch again with its ID keeps its place in that
order. So a sketch of a plugin added after the sketch of the same kind
of a drag of this user wins over it, though the drag changes its own on
every move. The vertices put by sketches of vertices are the
exception: those of different vertices are all applied, and for one
vertex the one added last.

A move is the other exception. A move added while an earlier move
marked as being written has not written a feature yet is stacked on
it: it moves that feature from where the earlier one draws it, its
operation over the earlier one. When the earlier write arrives, the
document holds the feature there and the later move goes on from
there, so the feature does not jump. This holds for the sketches of
the select mode and of plugins alike. Whether a move is stacked is
decided when it is first added: added again with its ID, it keeps
that, so remove a move added before the earlier one was marked, and
add it again, to stack it.

What else to know:

- The hit test, the box selection and the snapping find a feature
  where it is drawn: a click on a feature drawn moved selects it there,
  and a click where it was does not
- A locked feature is drawn as the document holds it. A feature deleted
  or hidden is not drawn. A sketch is shown while the drawing is
  read-only too
- The drags of the select mode are sketches too, listed by
  `draw.sketches.list()` with IDs that start with `maplibre-gl-draw:`,
  which an extension cannot give
- Once the moves a sketch shows are being written, add it again with
  its ID and `isBeingWritten: true`: a feature whose geometry is written
  after that is drawn without the sketch, so that it does not move
  twice while the write arrives
- A sketch stays until it is removed, also after the plugin that added
  it is removed: remove the sketches of a plugin in its `onRemove` at
  the latest
- When another program takes a feature over that this user is dragging,
  `ctx.draw.drag.remove([id])` takes it out of the drag: the drag no
  longer draws it moved nor writes it, and goes on with the others
- `ctx.draw.drag.remove([id], { write: true })` writes it first where the
  drag shows it, as an operation of its own, so that the moves made so
  far are kept. Until that write arrives, a sketch of the select mode
  marked as being written draws it there, and a move added over it
  afterwards moves it from there (a placement of one of the vertices
  taken out added afterwards replaces it). When it is all the drag
  changes, the drag ends as when it is let go of: written as its
  operation, `drag.ended` not cancelled, then `drag.written`
- Called from a listener of a drag event, that write starts, and
  `drag.ended` is told, once the event has reached every listener:
  `draw.waitForWrites()` in the same listener does not wait for it.
  Wait for the change of its operation, or for `drag.written`

A key of the look that the library does not know is kept and handed to
the renderers of the feature types, in the `style` of the feature that
`FeatureRenderer.draw` receives. The values of a sketch may come from
another program. A renderer uses them as values of its drawing only,
never as HTML or CSS: not in `innerHTML`, not in a `style` attribute
and not in a URL.

### Reading the shapes as they are drawn

`draw.features` gives the features as the document holds them, which
is what a write reads. What is drawn with a feature, such as a label
beside it or a box of HTML over it, reads `draw.rendered` instead: the
features as they are drawn, with the sketches applied, so that it
follows a feature during a drag before anything is written.
`get(id)` gives one feature and `getMany(ids)` several, `undefined`
for a feature that is not there or not drawn:

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const label: HTMLElement;
-->

```ts
const place = () => {
  const drawn = ctx.draw.rendered.get(featureId);
  if (drawn?.geometry.type !== 'Point') return;
  const [x, y] = ctx.screen.project(drawn.geometry.coordinates);
  label.style.transform = `translate(${x}px, ${y}px)`;
};
// On every frame of the map, and at each move of a drag of this user
ctx.draw.getMap().on('render', place);
ctx.on('drag.changed', place);
```

The sketch of a drag of this user changes before each `drag.changed`,
so the shape read in that event is the shape of that move. Once the
pointer is let go of and the write arrives, the feature is drawn as the
document holds it and `draw.rendered` gives that shape, so the label
does not jump. Set the text of such an element as text
(`textContent`), not as markup.

## Input

`input` receives the pointer and the keys before the mode does, in
whatever mode is active. The receivers are those of a mode
(`onPointerDown`, `onPointerMove`, `onClick`, `onDragStart`,
`onKeyDown` and the rest), and returning true consumes the event: the
plugins added later and the mode do not get it.

A plugin that turns keys into modes:

```ts
import type { Plugin, PluginContext } from '@sakuzu/maplibre-gl-draw';

function createShortcuts(): Plugin {
  let ctx: PluginContext | null = null;
  return {
    name: 'shortcuts',
    onAdd(context) {
      ctx = context;
    },
    onRemove() {
      ctx = null;
    },
    input: {
      onKeyDown(event) {
        if (!ctx || event.modifiers.ctrl || event.modifiers.meta) return false;
        if (event.key === 'p') return ctx.draw.setMode('drawPoint');
        if (event.key === 'l') return ctx.draw.setMode('drawLine');
        return false;
      },
    },
  };
}

draw.extensions.plugins.add(createShortcuts());
```

- The plugins receive the input in the order they were added
- A consumed press does not reach the map, so the map does not pan. A
  consumed double click does not zoom the map, and while a mode with
  `writes: true` is the current mode no double click does
- A consumed key still reaches the map. To stop the map from also
  using it (the arrows, `+`, `-`), call `event.original.preventDefault()`
- `onPointerLeave` arrives when the pointer leaves the map
- In `select` only the drags snap. A click or a move there carries
  `snapped.lngLat` equal to `lngLat`

## Hooks of the select mode

`interaction` lets a plugin take part in what the select mode does:

- `filterSelection(candidateIds)` is asked before a click or a box
  selects, and returns the IDs that may be selected
- `onFeatureClick(feature, event)` is called when a selected feature
  is clicked again; returning true means the plugin handled the click
- `onFeatureDoubleClick(feature, event)` is called when a feature is
  double-clicked, after it is selected
- `onDrawCommit(feature)` is called when a drawing mode created a
  feature: each commit of `ctx.commitFeature` (the built-in drawing modes
  use it too), and the image the load after an `image.requested` places

A filter keeps some features out of the selection:

```ts
import { createIdSet, type Plugin, type PluginContext } from '@sakuzu/maplibre-gl-draw';

function createBackgroundFilter(): Plugin {
  let ctx: PluginContext | null = null;
  return {
    name: 'background',
    onAdd(context) {
      ctx = context;
    },
    interaction: {
      filterSelection(candidateIds) {
        return createIdSet(
          [...candidateIds.iterate()].filter(
            (id) => ctx?.draw.features.get(id)?.properties.background !== true,
          ),
        );
      },
    },
  };
}
```

### An exclusive interaction

A plugin can hold an interaction of its own on a feature, such as a
form it shows over the map. While `isBusy()` returns true, the select
mode stays still: it does not drag or select, and it ignores the keys
but Escape.

- A press inside the element that `getContainer()` returns is left to the
  plugin, and the map does not pan
- A click outside that element calls `finish()`, and then goes on as
  an ordinary click: it selects the feature under it, or clears the
  selection on the empty map. A click on the feature that is already
  selected does not call `onFeatureClick`, so the click that finishes
  an interaction does not start another
- Escape calls `cancel()`
- Leaving the select mode calls `finish()`

## Modes

A mode receives the input while it is active. Add one with
`draw.extensions.modes.add(name, factory)`, or with
`ctx.extensions.modes.add` from a plugin so it goes with the plugin,
and enter it with `draw.setMode(name)`.

The factory receives a `ModeContext` and returns a `ModeHandler`. It
runs each time the mode is entered, so the state it keeps in its
closure starts fresh, and what the mode subscribes to through its
context ends when the mode is left.

A mode that draws a rectangle from two clicks:

```ts
import type { FeatureInput, ModeFactory, Position } from '@sakuzu/maplibre-gl-draw';

function rectangle(a: Position, b: Position): FeatureInput {
  return {
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [[a, [b[0], a[1]], b, [a[0], b[1]], a]],
    },
  };
}

const drawRectangle: ModeFactory = (ctx) => {
  let first: Position | null = null;
  const reset = () => {
    first = null;
    ctx.preview.clear();
  };

  return {
    writes: true,
    onEnter: () => ctx.cursor.set('crosshair'),
    onExit() {
      ctx.cursor.reset();
      reset();
    },
    onCancel: reset,
    onPointerMove(event) {
      if (first) ctx.preview.set(rectangle(first, event.snapped.lngLat));
    },
    onClick(event) {
      if (!first) {
        first = event.snapped.lngLat;
        return true;
      }
      const feature = ctx.commitFeature(rectangle(first, event.snapped.lngLat));
      reset();
      if (feature) ctx.draw.selection.set('feature', [feature.id]);
      return true;
    },
    // Two quick clicks are two corners; the map does not zoom
    onDoubleClick: () => true,
    onKeyDown(event) {
      if (event.key !== 'Escape') return false;
      if (first) reset();
      else ctx.setMode('select');
      return true;
    },
  };
};

draw.extensions.modes.add('draw_rectangle', drawRectangle);
draw.setMode('draw_rectangle');
```

The first click places a corner, the pointer shows the rectangle, and
the second click creates it. Escape drops the rectangle being drawn,
and a second Escape returns to `select`.

### The handler

Every member of a `ModeHandler` is optional:

| Member | Use |
| --- | --- |
| `onEnter`, `onExit` | The mode is entered and left |
| `onCancel` | Drop what is being drawn and stay in the mode |
| The input receivers | As in `input`; true consumes the event |
| `writes` | Enter only while a layer can take new features |
| `snapPreference` | Which inputs snap, and what to prefer |
| `onUndoVertex`, `onRedoVertex` | Remove the last vertex, put it back |

`onCancel` arrives on an Escape that neither a plugin nor the mode
consumed, and when the Store replaces its whole document (a notification
with `reset: true`). The mode drops what it was drawing and stays the
current mode.

### What the context adds

A `ModeContext` has everything of the context of a plugin but
`extensions`, and adds what a mode needs:

- `commitFeature(input)` creates a feature the way the built-in modes
  do: in the layer that can take it, with a new ID, the automatic name
  and the reference zoom. It returns `null` when the write is refused
- `preview.set(feature, options)` shows the shape being drawn, and
  `preview.clear()` hides it. `confirmedVertices` draws the line up to
  that vertex solid and the rest dashed, and `highlightVertex` marks a
  vertex, such as the first one that closes an area
- `cursor.set(cursor)` and `cursor.reset()` change the cursor of the
  map; `reset` goes back to the cursor the mode set in `onEnter`, and
  the cursor the mode set is taken back when it is left
- `getWritableLayer()` returns the layer a new feature goes into, or
  `null` when no layer can take one
- `listTraceRows(bbox)` returns the rows of datasets that a shape can
  trace along
- `setMode(mode)` changes the mode, and `selectionStyle` gives the look
  of the selection

`hitTest` and `snap` come with the context of every extension
([above](#what-the-context-gives)). Those of a mode answer while it is
the current mode: once it is left, `hitTest` returns `null` and `snap`
gives the position of the point itself.

A layer can stop taking features while the mode is active: it is
deleted, locked or hidden. `commitFeature` then drops the shape being
drawn, returns to `select` and returns `null`.

### Snapping

The pointer events carry `lngLat`, where the pointer is, and
`snapped.lngLat`, where it snaps to. Use `snapped` for positions that
become vertices. `snapPreference` narrows the snapping:

- `unsnapped` names the receivers whose positions are not snapped. A
  stroke drawn by dragging leaves out `onDrag`, so that its inner
  points follow the pointer while its ends still snap
- `prefer` names the feature to prefer when candidates are at the same
  distance, such as the boundary a trace started along

A mode whose preference changes while it draws declares
`snapPreference` as a getter; it is read before every input.

The snap belongs to the input of the mode. The engine takes it back
when the mode is left or receives `onCancel`, and for an input that
`unsnapped` leaves out, so no symbol stays on the map and `snap.changed`
fires with `null`.

### Drags

A mode that draws by dragging turns off the pan of the map when the
pointer goes down, and turns it on again when the drag ends:

- Call `ctx.draw.getMap().dragPan.disable()` in `onPointerDown`, and
  draw in `onDragStart`, `onDrag` and `onDragEnd`
- `onDragCancel` arrives when a press ends without a release (a second
  finger, a cancelled touch). Create nothing and drop what the press
  started
- Turn the pan on again in `onDragEnd`, `onDragCancel` and `onExit`

## Images kept outside the document

The library embeds the images it loads in the document. To keep them in a
storage of your own, create the Image features with the ID of the file and
its size in pixels, and add a file provider that gives the content:

<!-- docs-check:
declare const storage: { download(id: string): Promise<Blob | undefined> };
-->

```ts
draw.extensions.fileProviders.add({
  name: 'storage',
  getFile: (id) => storage.download(id),
});

draw.features.create({
  type: 'Image',
  geometry: { type: 'Point', coordinates: [139.767, 35.681] },
  properties: {
    'maplibre-gl-draw:imageFileId': 'photo-1',
    'maplibre-gl-draw:imageWidth': 1200,
    'maplibre-gl-draw:imageHeight': 800,
  },
});
```

- Only the images on the screen are asked for. A gray box is drawn in their
  place until their files arrive
- A PNG, JPEG, WebP or GIF image is taken. For anything else, for
  `undefined` and for a promise that is rejected, the next provider is asked
- What arrives is not written to the document: no `document.changed`
  arrives, and `draw.document.toJSON()` does not write it. To write a file
  with its images, use the `getFile` of `draw.document.stringify`
- When no provider has a file, `image.failed` arrives for each of its
  features with the code `notFound`. `ctx.invalidate({ type: 'Image' })` in
  a plugin asks again, for example when the network is back
- The library keeps 256 files and 128 MB at most, and may ask for the same
  file again later, so keep a cache of your own if a download is expensive

## Taking extensions back

The function that `add` returns removes what it added, and calling it
again does nothing. `remove(name)` does the same by name.

- Removing a plugin calls its `onRemove`, then removes what it added
  through `ctx.extensions` and ends its subscriptions
- Removing the active mode enters `select` first
- The names of the built-in modes and feature types are taken, so
  `add` throws `alreadyExists` for them
- Extensions belong to the instance they are added to. Another draw
  instance on the page never sees them
- `draw.destroy()` removes the plugins first, then every other
  extension

## Related example

- [Plugins](../examples/plugins.md) adds a plugin with a mode of its
  own, an event it listens to and an API, and a tool and a section of
  the standard UI for it; a key removes them all and adds them again
- [Labels that follow a drag](../examples/follow-drag.md) places
  labels of HTML from the shapes as they are drawn, and adds a sketch
  that shows a feature moved, which a click selects where it is drawn

## Reference

- [Plugin](../api/maplibre-gl-draw/interfaces/Plugin.md) and
  [PluginContext](../api/maplibre-gl-draw/interfaces/PluginContext.md)
- [ExtensionContext](../api/maplibre-gl-draw/interfaces/ExtensionContext.md)
- [ExtensionsCollections](../api/maplibre-gl-draw/interfaces/ExtensionsCollections.md)
  and [PluginsCollection](../api/maplibre-gl-draw/interfaces/PluginsCollection.md)
- [ModeFactory](../api/maplibre-gl-draw/type-aliases/ModeFactory.md),
  [ModeHandler](../api/maplibre-gl-draw/interfaces/ModeHandler.md) and
  [ModeContext](../api/maplibre-gl-draw/interfaces/ModeContext.md)
- [InputHandlers](../api/maplibre-gl-draw/interfaces/InputHandlers.md),
  [DrawPointerEvent](../api/maplibre-gl-draw/interfaces/DrawPointerEvent.md)
  and [DrawKeyEvent](../api/maplibre-gl-draw/interfaces/DrawKeyEvent.md)
- [SnapPreference](../api/maplibre-gl-draw/interfaces/SnapPreference.md)
- [SketchesCollection](../api/maplibre-gl-draw/interfaces/SketchesCollection.md),
  [RenderedResource](../api/maplibre-gl-draw/interfaces/RenderedResource.md)
  and [DragResource](../api/maplibre-gl-draw/interfaces/DragResource.md)
- [DrawEvents](../api/maplibre-gl-draw/interfaces/DrawEvents.md) for
  the names of the events
