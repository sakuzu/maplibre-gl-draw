# @sakuzu/geo-shapes

Geometry calculations on GeoJSON that need no map: lengths and areas,
buffers and circles, unions, intersections and differences, tests of points
and polygons, and the repair of shapes. They run in Node, in a page and in a
Worker, and give the same results in each.

The drawing library
[`@sakuzu/maplibre-gl-draw`](https://github.com/sakuzu/maplibre-gl-draw)
calculates with this package, and gives its functions again as
`@sakuzu/maplibre-gl-draw/geometry`.

## Install

```sh
npm install @sakuzu/geo-shapes
```

It needs Node 22 or later, or a browser of 2022 or later. The package is an
ES module and has its types.

## A first program

```ts
import { area, buffer, difference } from '@sakuzu/geo-shapes';

const stop = { type: 'Point' as const, coordinates: [139.767, 35.681] };
const near = buffer(stop, 300); // the area within 300 m
if (near) {
  console.log(Math.round(area(near))); // in square meters
  const rest = difference(near, [buffer(stop, 100) ?? near]); // a ring
  console.log(rest?.type);
}
```

## The rules

- A function takes GeoJSON geometries, or anything with one in a `geometry`
  field, such as a feature. It returns geometries, and changes none it is
  given
- Lengths, distances, radii and tolerances are in meters and areas in square
  meters, on a sphere of 6,371,008.8 m. Bearings and coordinates are in
  degrees, longitude first
- A result that is empty is `null`. An input that a function cannot take
  throws a `GeometryError`, whose `code` is `invalidInput`
- Edges are straight in longitude and latitude. Shapes over the ±180 degree
  meridian or around a pole are out of scope

## The functions

- To measure: `area`, `length`, `perimeter`, `distance`, `bearing`,
  `destination`, `midpoint`, `along`, `nearestPointOnLine`, `centroid`,
  `pointOnSurface`
- To create: `buffer`, `circle`
- To combine: `union`, `intersection`, `difference`, `split`
- To test: `contains`, `overlaps`, `pointInPolygon`, `bboxContains`,
  `bboxIntersects`
- To repair: `makeValid`, `rewind`, `simplify`
- Bounds and units: `bbox`, `metersToDegrees`, `EARTH_RADIUS_METERS`

Each is described in its types, and in
[the reference](https://sakuzu.github.io/maplibre-gl-draw/api/) of the
drawing library, under `geometry`.

The entry `@sakuzu/geo-shapes/coordinates` has functions on arrays of
coordinates, for programs that hold those and calculate often. They do not
check what they are given.

## License

Copyright 2026 SAKAIDA Atsushi. Licensed under the Apache License 2.0
([LICENSE](LICENSE)). The drawing library in the same repository is under
another license.
