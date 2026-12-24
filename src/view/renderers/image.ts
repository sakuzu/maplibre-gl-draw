// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * ImageRenderer
 *
 * A renderer that draws image features.
 * It draws images using TextureCache and QuadShader.
 * The image data is obtained from the FileData of the Store, or else from the file providers
 * (`ExternalFiles`). While an image has no texture to be
 * drawn from, a gray frame is drawn in its place.
 */

import type { Map as MapLibreMap, ProjectionData } from 'maplibre-gl';
import {
  getMetersPerPixel,
  metersToDegreesLat,
  metersToDegreesLng,
} from '../../shared/math/index.js';
import type { ImageProperties } from '../../shared/types/model.js';
import { coordinatesOf } from '../../shared/utils/coordinates.js';
import { getTileSize, isGlobeProjection } from '../../shared/utils/map.js';
import { type PixelRatioInput, resolveContentPixelRatio } from '../../shared/utils/pixel-ratio.js';
import { getImageProperties } from '../../shared/utils/property.js';
import type { Coordinate, Feature, FileData } from '../../store/types.js';
import type { ImageScaleFn, ImageSource, TextureCache } from '../cache/texture.js';
import type { ExternalFiles } from '../external-files.js';
import { computeQuadVertices, type QuadShader, type QuadVertices } from '../shaders/quad.js';

/**
 * The most an image is taken to be larger than on a flat map seen from above: near the camera of a
 * pitched map, and near the poles of a globe, it grows without a bound
 */
const MAX_ENLARGEMENT = 4;

/**
 * The type of the function that obtains file data
 *
 * @internal
 */
export type GetFileDataFn = (fileId: string) => FileData | undefined;

/**
 * The type of the function told that the image of an Image feature failed to load
 *
 * It is called once per feature and image: every feature that draws an image that failed is
 * reported, even when several features share the image, and a feature is not reported again
 * every frame (a failed image is not retried).
 *
 * @internal
 */
export type ImageErrorFn = (featureId: string, error: Error) => void;

/**
 * ImageRenderer
 *
 * @internal
 */
export class ImageRenderer {
  private map: MapLibreMap;
  private textureCache: TextureCache;
  private quadShader: QuadShader;
  private getFileData: GetFileDataFn;
  private onError: ImageErrorFn | undefined;
  private pixelRatio: PixelRatioInput | undefined;
  private files: ExternalFiles | null;
  /** The image each feature was last reported for, by feature ID */
  private reportedFailures = new Map<string, ImageSource>();
  /** The images whose failure was logged */
  private loggedFailures = new Set<ImageSource>();

  constructor(
    map: MapLibreMap,
    _gl: WebGL2RenderingContext,
    textureCache: TextureCache,
    quadShader: QuadShader,
    getFileData: GetFileDataFn,
    onError?: ImageErrorFn,
    pixelRatio?: PixelRatioInput,
    files: ExternalFiles | null = null,
  ) {
    this.map = map;
    this.textureCache = textureCache;
    this.quadShader = quadShader;
    this.getFileData = getFileData;
    this.onError = onError;
    this.pixelRatio = pixelRatio;
    this.files = files;
  }

  /**
   * Get the tile size
   */
  private getMapTileSize(): number {
    return getTileSize(this.map);
  }

  /**
   * Draw an image feature
   *
   * @param feature The image feature
   * @param projectionData MapLibre's ProjectionData
   * @param zoom The current zoom level
   * @param opacityFactor Multiplied into the opacity of the image (the opacity of its layer)
   */
  draw(feature: Feature, projectionData: ProjectionData, zoom: number, opacityFactor = 1): void {
    if (feature.type !== 'Image') return;

    const properties = getImageProperties(feature);
    if (!properties.imageFileId) return;

    const coord = coordinatesOf(feature) as Coordinate;
    const { imageFileId, imageWidth, imageHeight } = properties;
    const embedded = this.getFileData(imageFileId)?.dataURL;
    const file = embedded === undefined ? this.files?.use(imageFileId) : undefined;
    const src: ImageSource | undefined = embedded ?? file;
    const image =
      src === undefined
        ? null
        : this.textureCache.acquireImageTexture(
            src,
            this.scaleOf(coord, properties, zoom),
            file && imageWidth && imageHeight ? { width: imageWidth, height: imageHeight } : null,
          );
    if (src !== undefined && !image) this.reportFailure(feature.id, imageFileId, src);
    // A file no provider gives is an ordinary state (in a shared document the feature can arrive
    // before its file), so nothing is logged
    const missing = file && this.files?.takeFailure(file, feature.id);
    if (missing) this.tellFailure(feature.id, missing);

    // The size in pixels at the created zoom: the size of the feature, or else of the image. The
    // frame of an image with neither is not drawn
    const width = imageWidth || image?.width;
    const height = imageHeight || image?.height;
    if (!width || !height) return;
    const texture = image?.texture ?? this.textureCache.acquireFrameTexture();
    if (!texture) return;

    const vertices = this.computeVertices(coord, properties, width, height, zoom);
    const opacity = (feature.style.imageOpacity ?? 1.0) * opacityFactor;
    this.quadShader.draw(vertices, texture, opacity, projectionData, zoom);
  }

  /**
   * The corners of an image of a size in pixels at its created zoom
   */
  private computeVertices(
    coord: Coordinate,
    properties: ImageProperties,
    width: number,
    height: number,
    zoom: number,
  ): QuadVertices {
    const latitude = coord[1];

    // Scale relative to how it is displayed at createdZoom
    // At createdZoom the image is displayed at its original pixel size
    const createdZoom = properties.createdZoom || zoom;
    const scale = properties.scale || 1;

    // Pixel -> meter conversion at createdZoom
    const metersPerPixel = getMetersPerPixel(latitude, createdZoom, this.getMapTileSize());

    // Convert meters -> degrees
    const widthDeg = metersToDegreesLng(width * scale * metersPerPixel, latitude);
    const heightDeg = metersToDegreesLat(height * scale * metersPerPixel);

    // Rotation angle (degrees -> radians)
    const rotationRad = ((properties.rotation || 0) * Math.PI) / 180;
    return computeQuadVertices(coord[0], coord[1], widthDeg, heightDeg, rotationRad);
  }

  /**
   * How large an image is drawn, in pixels of the screen per pixel of the image
   */
  private scaleOf(coord: Coordinate, properties: ImageProperties, zoom: number): ImageScaleFn {
    return (size) => {
      const width = properties.imageWidth || size.width;
      const height = properties.imageHeight || size.height;
      const enlargement = (properties.scale || 1) * 2 ** (zoom - (properties.createdZoom || zoom));
      let shownWidth = width * enlargement;
      let shownHeight = height * enlargement;
      if (isGlobeProjection(this.map)) {
        // The globe has the scale of the flat map at the latitude of its center only
        const cosine = (latitude: number) => Math.cos((latitude * Math.PI) / 180);
        const larger = cosine(coord[1]) / Math.max(cosine(this.map.getCenter().lat), 1e-6);
        const factor = Math.min(Math.max(larger, 1), MAX_ENLARGEMENT);
        shownWidth *= factor;
        shownHeight *= factor;
      }
      if (this.map.getPitch?.() > 0) {
        // On a pitched map an image is larger near the camera, and smaller far from it
        const corners = this.computeVertices(coord, properties, width, height, zoom);
        const [topLeft, topRight, bottomLeft, bottomRight] = [
          corners.topLeft,
          corners.topRight,
          corners.bottomLeft,
          corners.bottomRight,
        ].map((corner) => this.map.project(corner));
        // maplibre brings a corner behind the camera near the view, which shortens the sides. An
        // image that reaches out of the view is taken to be no smaller than on the flat map
        const { clientWidth, clientHeight } = this.map.getCanvas();
        const inView = [topLeft, topRight, bottomLeft, bottomRight].every(
          ({ x, y }) => x >= 0 && y >= 0 && x <= clientWidth && y <= clientHeight,
        );
        const longer = (flat: number, one: number, other: number) =>
          Math.min(Math.max(one, other, inView ? 0 : flat), flat * MAX_ENLARGEMENT);
        shownWidth = longer(shownWidth, topLeft.dist(topRight), bottomLeft.dist(bottomRight));
        shownHeight = longer(shownHeight, topLeft.dist(bottomLeft), topRight.dist(bottomRight));
      }
      // The size follows the zoom: the factor of a pulled back camera is in it already
      const pixelRatio = resolveContentPixelRatio(this.pixelRatio);
      return Math.max(shownWidth / size.width, shownHeight / size.height) * pixelRatio;
    };
  }

  /** Reports a feature whose image has failed, once per image */
  private reportFailure(featureId: string, fileId: string, src: ImageSource): void {
    const error = this.textureCache.getImageError(src);
    if (!error || this.reportedFailures.get(featureId) === src) return;
    this.reportedFailures.set(featureId, src);
    if (!this.loggedFailures.has(src)) {
      this.loggedFailures.add(src);
      console.error(`Failed to load image: ${fileId}`, error);
    }
    this.tellFailure(featureId, error);
  }

  /** Tells of a failure after the frame: what the application does then does not run in it */
  private tellFailure(featureId: string, error: Error): void {
    queueMicrotask(() => this.onError?.(featureId, error));
  }

  /**
   * Compute the bounding box of an image (in degrees)
   *
   * @param feature The image feature
   * @param zoom The current zoom level
   * @returns The bounding box { minX, minY, maxX, maxY }
   */
  computeBounds(
    feature: Feature,
    zoom: number,
  ): { minX: number; minY: number; maxX: number; maxY: number } | null {
    if (feature.type !== 'Image') return null;

    const properties = getImageProperties(feature);
    if (!properties.imageFileId) return null;

    const coord = coordinatesOf(feature) as Coordinate;
    const { imageWidth, imageHeight } = properties;
    const vertices = this.computeVertices(coord, properties, imageWidth, imageHeight, zoom);

    // Compute the bounding box
    const lngs = [
      this.mercatorToLng(vertices.topLeft[0]),
      this.mercatorToLng(vertices.topRight[0]),
      this.mercatorToLng(vertices.bottomLeft[0]),
      this.mercatorToLng(vertices.bottomRight[0]),
    ];
    const lats = [
      this.mercatorToLat(vertices.topLeft[1]),
      this.mercatorToLat(vertices.topRight[1]),
      this.mercatorToLat(vertices.bottomLeft[1]),
      this.mercatorToLat(vertices.bottomRight[1]),
    ];

    return {
      minX: Math.min(...lngs),
      minY: Math.min(...lats),
      maxX: Math.max(...lngs),
      maxY: Math.max(...lats),
    };
  }

  /**
   * Convert a Mercator X coordinate to longitude
   */
  private mercatorToLng(x: number): number {
    return x * 360 - 180;
  }

  /**
   * Convert a Mercator Y coordinate to latitude
   */
  private mercatorToLat(y: number): number {
    const n = Math.PI - 2 * Math.PI * y;
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }
}
