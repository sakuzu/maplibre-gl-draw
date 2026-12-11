// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Import of image files (creates an Image feature)
 */

import { drawProperties } from '../../../shared/properties.js';
import { processImageFile } from '../../../shared/utils/image.js';
import type { AutoNameGenerator } from '../../../shared/utils/name-generator.js';
import type { Feature, LoadOptions } from '../../../store/types.js';
import { DrawError } from '../../errors.js';
import { keepsOfDocument } from './geojson-import.js';
import { LAYER_DELETED, type LoadTally, type PreparedLoad } from './types.js';

/**
 * Decodes an image file for a load that creates an Image feature: what is left is to write its
 * items (see `PreparedLoad`), one file and one feature. The layer is decided when the head is
 * written; the IDs and the automatic name are taken when the items are written, so that a load
 * that fails before takes nothing. The feature written is selected at the end of the load
 *
 * @param load - Whether the load replaces the document (it keeps what a GeoJSON keeps), and the
 *   group the image goes into, created by the load (`LoadOptions.group`)
 */
export async function prepareImage(
  file: File,
  options: LoadOptions,
  deps: {
    autoNameGenerator: AutoNameGenerator;
    generateFeatureId: () => string;
    getCurrentLayerId: () => string;
  },
  load: { readonly replace?: boolean; readonly groupId?: string } = {},
): Promise<PreparedLoad> {
  const coordinate = options.coordinate;
  if (!coordinate) {
    throw new DrawError('invalidInput', 'Image files require coordinate option');
  }

  const { autoNameGenerator, generateFeatureId, getCurrentLayerId } = deps;
  let processed: Awaited<ReturnType<typeof processImageFile>>;
  try {
    processed = await processImageFile(file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DrawError('unsupportedFormat', `The image cannot be read: ${message}`, {
      cause: error,
    });
  }

  const tally: LoadTally = { changedCount: 0, featureIds: [], skipped: [] };
  /** The layer of the image, decided when the head is written */
  let layerId = '';
  /** The ID of the file of the image, taken when it is written */
  let fileId: string | undefined;

  return {
    format: 'image',
    replace: load.replace === true,
    tally,
    keeps: keepsOfDocument,
    head(document, _writes, currentLayerId) {
      layerId =
        options.layerId && document.getLayer(options.layerId)
          ? options.layerId
          : (currentLayerId ?? getCurrentLayerId());
    },
    targetLayerId: () => layerId,
    targetsAt: (isThere, current) => [
      options.layerId && isThere(options.layerId) ? options.layerId : current,
    ],
    fileCount: 1,
    writeFiles(document, writes) {
      const id = generateFeatureId();
      if (
        writes.note(
          document.createFile({ id, mimeType: processed.mimeType, dataURL: processed.dataUrl }),
        )
      ) {
        fileId = id;
      }
      return 1;
    },
    groupCount: 0,
    writeGroups: () => 0,
    featureCount: 1,
    writeFeatures(document, writes) {
      if (!document.getLayer(layerId)) {
        tally.skipped.push({ index: 0, reason: LAYER_DELETED });
        return 1;
      }
      const featureId = generateFeatureId();
      const autoName = autoNameGenerator.generateName('Image');
      // The group of the load, when it is there in the layer of the image
      const { groupId } = load;
      const inGroup = groupId !== undefined && document.getGroup(groupId)?.layerId === layerId;
      const feature: Feature = {
        groupId: inGroup ? groupId : undefined,
        id: featureId,
        type: 'Image',
        geometry: { type: 'Point', coordinates: coordinate },
        layerId,
        properties: {
          ...drawProperties({
            imageFileId: fileId ?? '',
            imageWidth: processed.width,
            imageHeight: processed.height,
            createdZoom: options.zoom ?? 1,
          }),
          ...(autoName !== undefined && { name: autoName }),
        },
        locked: false,
        visible: true,
        style: {},
      };
      if (writes.note(document.createFeature(feature))) {
        tally.featureIds.push(featureId);
        tally.changedCount += 1;
      }
      return 1;
    },
    indexOf: () => 0,
    failure: () => undefined,
    end(document) {
      const [featureId] = tally.featureIds;
      if (featureId !== undefined && document.hasFeature(featureId)) {
        document.setSelection('feature', [featureId]);
      }
    },
  };
}
