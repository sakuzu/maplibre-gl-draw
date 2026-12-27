# Bench

Measurement pages for contributors: they show whether a change to the
rendering keeps its frame rate. They are not examples of the API; see
[examples/](../examples/) for those.

Start them from the root of the repository.

```sh
npm install
npm run dev:bench   # opens perf.html at http://localhost:3002
```

## perf.html

A dataset of 50,000 polygons (about 5,000 in view) over
the OpenFreeMap basemap. It shows the live frame rate, and a button runs
a 10 second pan and zoom path and reports the average, p50, p90 and worst
frame times. The target is an average of 55 fps or more with a p90 of
20 ms or less.

## bench.html

The features are loaded into the Store with `draw.document.load()`, on a map
with a background layer only (no network), in a fixed 1280 x 800 map.
The address sets the conditions:

| Parameter | Meaning | Default |
| --- | --- | --- |
| `n` | Number of features | `50000` |
| `order` | `grouped` (by type) or `interleaved` | `grouped` |
| `retained` | `1` caches the geometry, `0` draws at once | `1` |
| `autoName` | `1` turns the automatic names on | `0` |

For automation, the page exposes `window.benchReady`, a Promise of the
load, and `window.runBench()`, which runs one measurement and returns the
statistics. Compare the same parameters on two branches.

## drape.html

Lines painted on the terrain by the analytic drape. Rows of zigzag lines
cover the view of a camera pitched 60 degrees at zoom 15 over a flat
terrain made in the page (no network), in a fixed 1280 x 800 map. The same
frame is drawn again and again, each one waiting for the GPU, so the time
of a frame is the time the drape takes to paint it.

| Parameter | Meaning | Default |
| --- | --- | --- |
| `edges` | Number of edges of the lines | `20000` |
| `style` | `solid`, `dashed` or `dotted` | `solid` |
| `width` | Line width in CSS pixels | `3` |
| `frames` | Number of frames measured | `60` |

For automation, the page exposes `window.drapeReady`, a Promise that
settles once the lines are on the drape, and `window.runDrapeBench()`,
which returns the statistics of the frame times and the diagnostics of
the drape. Compare `style=dashed` with `style=solid` at the same number of
edges, with a few edges (`edges=100`) as the cost of the frame without
lines.

## order.html

Points among areas on the terrain, under the camera of `drape.html`. The
drape paints the areas, and is cut where an area comes after a point, so
the order of the rows decides in how many sections it is painted. The
same frame is drawn again and again, and timed from the start of its
drawing until the GPU has finished it.

| Parameter | Meaning | Default |
| --- | --- | --- |
| `cuts` | Times areas come after points in an entry (below) | `1` |
| `entries` | Number of layers (or datasets) the rows are shared out to | `1` |
| `as` | `layer` or `dataset` | `layer` |
| `areas` | Number of areas | `2000` |
| `points` | Number of points | `10000` |
| `frames` | Number of frames measured | `30` |

`cuts=0` has the areas below the points, and `cuts=1` the points below the
areas. More parts both into as many runs, laid in turns. An entry with more
than 8 places is not cut inside: its points are drawn
over its areas (`cuts=9`). For automation, the page exposes
`window.orderReady`, a Promise that settles once the areas are on the
drape, and `window.runOrderBench()`, which returns the statistics of the
frame times, the bytes held on the GPU and the diagnostics of the drape.
The speed of a GPU changes with its load, so compare two branches in
turns, several times.

## dataset.html

Rows drawn as datasets, given as a table, on a map with a background layer
only, in a fixed 1280 x 800 map. The rows are read from a GeoJSON file or
are points made in the page (with small polygons in turn for `mixed`).

| Parameter | Meaning | Default |
| --- | --- | --- |
| `data` | Address of a GeoJSON file, `points` or `mixed` | `points` |
| `n` | Number of points made in the page | `10000` |
| `order` | `file`, `hilbert` or `shuffled` | `file` |
| `pictures` | Number of pictures the points are drawn with | `0` |
| `there` | `0` leaves every picture out of its texture | `1` |
| `split` | Number of datasets the rows are dealt to | `1` |
| `thinning` | `1` thins the points that overlap | `0` |
| `terrain` | `1` puts hills made in the page under the rows | `0` |
| `wait` | `1` waits for the GPU after each frame | `0` |

A button, or `window.runDatasetBench(name)`, runs one scene once and stops
within 20 seconds. `build` adds the rows and waits until all of them in
view are built, `pan` moves the map 6 px a frame, and `zoom` goes out by
two zooms and back. These two put the camera at a new place every frame,
so chunks are built in every frame; `gesture` zooms out and back with an
animation, during which nothing is built. Each is run over all of the rows
(`-whole`) or over a tenth of their width (`-tenth`), as in `pan-tenth`.
The table is prepared before the scenes. The result has the time that
took, the intervals and the drawing times of the frames, the draw calls of
the last frame, the bytes held on the GPU, and the drawing times of the
frames that entered another zoom band of the thinning. With `wait=1` the
drawing times hold the time of the GPU; read the intervals without it, as
the wait makes frames late that are not late without it.

## first-draw.html

The longest the page stands still while many features are drawn for the
first time, on a map with a background layer only, in a fixed 1280 x 800
map. A provider of companions and a type with `appliesTo` are registered,
as both may be asked about every feature.

| Parameter | Meaning | Default |
| --- | --- | --- |
| `n` | Number of features | `10000` |
| `vertices` | Vertices of a polygon | `4` |

A button, or `window.runFirstDraw(name)`, runs one scene once and stops
within 20 seconds. `filled` makes an instance on a Store that holds the
features, and `late` creates the features in an instance drawn empty. The
result has the time of that call, the time until every feature is drawn
and the three longest intervals of the frames, with the call
(`longestMs`) and after it (`longestAfterMs`).

## edit.html

The scenes of an edit on a document of `n` features, run one at a time,
on a map with a background layer only (no network), in a fixed 1280 x 800
map. The features are made in the page (`edit-document.ts`), the same on
every visit: one per cell of a square grid, half of them polygons (one in
five a regular 24-gon), three in ten lines and the rest points, in one
layer.

| Parameter | Meaning | Default |
| --- | --- | --- |
| `n` | Number of features (1 to 250,000) | `1000` |
| `limit` | Longest time a scene may take, preparation included (ms) | `20000` |
| `run` | Time a scene may run once it is prepared (ms) | none |
| `terrain` | `1` puts hills made in the page under the features | `0` |
| `dash` | `1` dashes one polygon in ten and one line in ten | `0` |
| `heights` | `all` features have heights, `some` (1 in 100), `none` | `none` |

With `dash=1` the polygons and the lines are counted apart, each kind in
the order of the document from 0, and those whose number is a multiple of
10 are dashed; the points are not.

The page links to 1,000, 10,000 and 100,000 features; start with the
fewest. Nothing runs until a scene is asked for. A button, or
`window.runEditBench(name)`, runs one scene once. The scene first puts
the page in the state it starts from (the document opened, the selection
made, the camera over the whole grid), which is not measured. Then it
makes the edit while every frame is drawn (`triggerRepaint` in every
animation frame), until the drawing has nothing left to do. A scene stops
after 20 seconds (or `limit`), preparation included, and nothing runs
after it: an edit written in parts is stopped at its next part (the page
makes the instance read-only, and writable again after the scene). With
`run`, a scene stops once it has run that long after its preparation
(which still has the `limit`): with `run=0`, an edit written in parts is
stopped before its first part.

| Scene | What it does |
| --- | --- |
| `open` | `draw.document.load` of a document of the library |
| `pan` | Pans the map 6 px a frame, 90 frames right and 90 back |
| `zoom` | Zooms the map 0.02 a frame, 60 frames in and 60 back out |
| `panWithSketch` | `pan` while a sketch moves the layer 100 m east |
| `panCompanioned` | `pan` with a companion on 1,000 features (`n=30000`) |
| `panInterleaved` | The same, over polygons, lines and points interleaved |
| `panTerrain` | The same over the terrain (`terrain=1`), pitched |
| `panAntimeridian` | `panInterleaved` across the antimeridian, at zoom 14 |
| `setStyleRule` | Changes the color of the style rule of the layer, 12 times |
| `setBaseStyle` | Changes the colors of the base style of the layer, 12 times |
| `addHigh` | Adds one line with heights |
| `selectAll` | Selects every feature with `draw.selection.set` |
| `boxSelect` | Draws a box over the view with Shift, a move a frame |
| `drag` | Drags every feature selected, a move a frame |
| `dragLayer` | Drags the layer selected, a move a frame |
| `pressLayer` | Presses on the layer selected and starts a drag |
| `releaseKept` | Drags the layer selected and lets go with it selected |
| `rotateLayer` | Turns the layer selected by its rotate handle, kept selected |
| `scaleLayer` | Scales the layer selected by a corner handle, kept selected |
| `dragUnoutlined` | `dragLayer` over fills without outline, lines and points |
| `sketchZoomedIn` | All selected, zoomed in by 4, moved by a sketch a frame |
| `sketchFewOfMany` | 1,025 selected over the layer, moved by a sketch a frame |
| `dragCompanioned` | Drags one area of 10,000 vertices with a companion |
| `translateAll` | Moves every feature selected 100 m east (`translate`) |
| `rotateAll` | Turns every feature selected 90 degrees (`rotate`) |
| `scaleAll` | Scales every feature selected by 2 (`scale`) |
| `restoreLayerMove` | Writes back a move of the layer with `features.restore` |
| `translateLayer` | Moves the features of the layer 100 m east, none selected |
| `delete` | Deletes every feature selected with `draw.selection.delete` |
| `deleteLayerFeatures` | `draw.features.deleteMany` of the layer |
| `deleteLayer` | `draw.layers.delete` of the layer with its features |
| `writeLayerFeatures` | `draw.features.updateAll` of the layer |
| `duplicateLayerFeatures` | `draw.features.duplicate` of the layer |
| `import` | `draw.document.load` of a GeoJSON `File` into the layer |
| `export` | `draw.document.toJSON` and `JSON.stringify` of the document |
| `stringifyNative` | `draw.document.stringify` of the document, `native` |
| `stringifyGeoJSON` | `draw.document.stringify` of the document, `geojson` |
| `gpuMemory` | Reads what the drawing holds on the GPU, per part, once open |

With `terrain=1` the map has hills from 0 m to 3,000 m over the whole
grid, made in the page (no network). `panTerrain` needs them: it puts the
camera over the middle of the grid at zoom 13, pitched 60 degrees, where
the drape paints the polygons and the lines, and notes whether the drape
painted the frames before and after the pan (`drapeBefore`,
`drapeAfter`).

`panAntimeridian` opens the interleaved document with the middle of its
grid on the antimeridian, so that the chunks hold rows of both sides. It
pans 45 frames left, 90 right and 45 back left about it, with two copies of
the world in view all along.

The scenes that move the layer (`dragLayer`, `rotateLayer`,
`scaleLayer` and `dragUnoutlined`) and those that move features by a
sketch (`sketchZoomedIn` and `sketchFewOfMany`) watch the edge pass, the
pass of the drawing that writes the extents of the rows moved, which the
frames of a selection of more than 1,024 features read. They note its runs
and draws (`edgeRuns`, `edgeDraws`) and whether the browser gives the
timer queries of the GPU (`edgeTimer`). With them, the scene also notes the
median and the worst GPU time of a run (`edgeGpuMedianMs`,
`edgeGpuWorstMs`). Chrome usually does not give them, so the scene always
notes the frames whose drawing ran the pass and those whose drawing did not,
and the median of their intervals (`edgeFrames`, `edgeFrameMedianMs`,
`plainFrames`, `plainFrameMedianMs`); the difference tells the time of the
pass. `sketchZoomedIn` and `sketchFewOfMany` are meant for `n=100000`:
the first draws the whole grid before it zooms in by 4, and the second
moves 1,025 features spread over the 100,000 rows.

`dragCompanioned` adds to the document an area of 10,000 vertices that has
a companion (a shape an extension draws beside a feature): compare its
frames with those of `drag`. The last long frame of either is that of the
write, after the button is let go of.

`open` and `import` start from a document with the layer and no
features. The box and the drag are made with the events of the mouse sent
to the canvas, as the select mode takes them from a hand; the drag starts
in the middle of the map. Each scene gives:

- the longest task: the longest time the main thread could do nothing
  else, the longest of the long tasks the browser reports (50 ms or more),
  the calls the scene timed and the drawings of the frames
- the frames: the median, the 95th percentile and the worst of their
  intervals, the median and the worst of the time
  the map took to draw each one, read until the GPU had finished it (a
  pixel is read back after each drawing), which shows differences below
  the refresh of the display
- the calls timed (how many, the longest), and for an edit done in parts,
  the number of parts and the longest one
- what the scene noted (the features selected, loaded or left, the bytes
  written)

`stringifyNative` and `stringifyGeoJSON` do not give parts: each part of
the text is made in a task of its own after a wait for that task, so the
time from asking for a part until it comes holds the wait and the frames
drawn meanwhile. Read the time of a part from the longest task. They
note:

- `parts`: the number of parts of the text
- `bytes`: the length of the text
- `totalMs`: the time from the call until the last part came, the waits
  included
- `firstPartMs` (`stringifyGeoJSON` only): the time until the first part
  came, the waits included. It holds the first reading, which converts the
  geometries alone a part at a time for the `bbox` and the order, and
  then the first part

The result of the last run of each scene is shown on the page and kept in
`window.editResults`, by the name of the scene. `window.editReady` settles
once the map is loaded. A scene is a name and two functions in
`edit-scenes.ts` (`prepare`, not measured, and `run`); a new scene is a
new entry of its list. The parts of the page that run without a map (the
documents and the list of the scenes) are tested with
`npx vitest run --root bench`.

## Test data

`npm run generate -w bench` writes native files of 1,000 and 10,000
random features around Tokyo into `bench/test-data/` (not committed).
Load them in the playground to try the editor on a large Store.
