// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the chunks of rows are cut with on the terrain and on the globe, and the check of their rows
 * against a newer surface (`RowChunks`)
 *
 * A chunk drawn in one draw is packed for the surface (`RowsSurface` of `table-collect.ts`): its
 * fills and outlines cut with the step of the surface, its points with the elevations of the ground
 * under them. Each chunk keeps what it was cut with and the fingerprint of the cut of each row
 * (`ChunkCut`). When the surface changes (the step of the terrain, its tiles, the cells of the
 * globe) or the elevations do, a chunk in view checks its rows again within the budget of the
 * frames, a slice at a time, packs again the rows whose fingerprint changed, and writes them into
 * their places once all of them are packed (it draws as it was until then).
 */

import { getSurfaceTessellationStep } from '../globe-subdivision.js';
import type { PolygonTriangulator } from '../renderers/polygon/triangulator.js';
import type { RowsChunk, RowsRenderer } from '../renderers/rows/rows-renderer.js';
import type { ChunkBuildBudget } from '../retained/chunk-scheduler.js';
import { getAnchorElevationGeneration } from '../terrain/anchor.js';
import type { TerrainContext } from '../terrain/context.js';
import { reportTerrainCoarsening } from '../terrain/state.js';
import type { TessellationStep } from '../terrain/tessellation.js';
import { RowsDraft } from './rows-draft.js';
import type { RowsToDraw } from './rows-to-draw.js';
import {
  collectRow,
  type RowsPackContext,
  type RowsStyles,
  type RowsSurface,
  rowFillCells,
  rowSurfaceKey,
  surfaceFillStep,
} from './table-collect.js';

/** The rows a chunk checks against a new surface between two looks at the clock */
const RECUT_SLICE_ROWS = 64;

/**
 * The surface the rows are drawn on in a frame: a flat map (pitched or not), the terrain or the
 * globe, and whether the polygons and the lines are on the analytic drape
 *
 * @internal
 */
export interface TableLayerSurface {
  readonly kind: 'flat' | 'terrain' | 'globe';
  readonly draped: boolean;
}

/**
 * What the rows of a chunk drawn in one draw were cut with on the terrain or the globe: the
 * surface, its generation and the generation of the elevations, the step of its fills, the
 * fingerprint of the cut of each row (`rowSurfaceKey`), and the check against a newer surface in
 * progress
 *
 * @internal
 */
export interface ChunkCut {
  readonly kind: TableLayerSurface['kind'];
  generation: number;
  anchor: number;
  step: TessellationStep | null;
  /** Whether it holds, or held since it was built, a row whose fills are cut with the step */
  filled: boolean;
  readonly keys: Int32Array;
  /** The longest segment of the run of lines of each line (`RowsDraft.spreadRuns`) */
  readonly runMeters: Float32Array;
  readonly runMercator: Float32Array;
  check: CutCheck | null;
}

/** A check of the rows of a chunk against a newer surface, a slice at a time */
interface CutCheck {
  readonly generation: number;
  readonly anchor: number;
  /** The cells of the fills counted so far (while `step` is undefined) */
  cells: number;
  /** The step of the fills on the new surface (undefined until the cells are counted) */
  step: TessellationStep | null | undefined;
  /** The next row (of the count of the cells, then of the check) */
  at: number;
  /** The rows packed again, written into their places once every row is checked */
  readonly patches: Array<{ local: number; key: number; draft: RowsDraft }>;
}

/** What a build of a chunk packs its rows for, as the surface is when it starts */
export interface SurfaceAtStart {
  readonly kind: TableLayerSurface['kind'];
  readonly generation: number;
  readonly anchor: number;
  /** The step of the surface for the fills, before the coarsening for the chunk */
  readonly base: TessellationStep | null;
}

/** What the rows of a chunk are checked with */
interface CheckedRows<G extends object> {
  readonly gpu: RowsChunk;
  readonly group: G;
  /** The rows as the chunk is packed from them */
  readonly rows: RowsToDraw<G>;
  readonly styles: RowsStyles<G>;
  /** Triangulates the fills of the rows packed again (on the spot when omitted) */
  readonly triangulator?: PolygonTriangulator;
}

/**
 * What the chunks of rows are cut with on the surfaces
 *
 * @internal
 */
export class RowChunkCuts {
  /** What the rows of each chunk drawn in one draw were cut with (none on a flat map) */
  readonly held = new WeakMap<RowsChunk, ChunkCut>();
  /** The surface of the frame */
  private surface: TableLayerSurface = { kind: 'flat', draped: false };
  /** What the surface of the frame is, and the generation that advances when it changes */
  private key = 'flat';
  private generation = 0;

  /**
   * @param terrain The terrain state of the instance
   * @param stats Counts the rows packed
   */
  constructor(
    readonly terrain: TerrainContext | undefined,
    private readonly stats: { rowsPacked: number },
  ) {}

  /** The kind of the surface of the frame */
  get kind(): TableLayerSurface['kind'] {
    return this.surface.kind;
  }

  /** Sets the surface the rows are drawn on in this frame */
  setSurface(surface: TableLayerSurface): void {
    this.surface = surface;
    const terrain = this.terrain;
    const key =
      surface.kind === 'flat' || !terrain
        ? surface.kind
        : `${surface.kind}|${terrain.renderState.generation}|${terrain.globeGeneration}`;
    if (key === this.key) return;
    this.key = key;
    this.generation++;
  }

  /** The surface the rows are packed for with a step of the fills */
  surfaceOf(step: TessellationStep | null): RowsSurface | null {
    const terrain = this.terrain;
    return terrain ? { terrain, fill: step } : null;
  }

  /** The step of the fills of the surface of the frame (none on a flat map) */
  baseFillStep(): TessellationStep | null {
    const terrain = this.terrain;
    if (!terrain || this.surface.kind === 'flat') return null;
    return getSurfaceTessellationStep(terrain, 'fill');
  }

  /** The surface of the frame, for a build that starts in it (null on a flat map) */
  start(): SurfaceAtStart | null {
    const terrain = this.terrain;
    const { kind } = this.surface;
    if (kind === 'flat' || !terrain) return null;
    return {
      kind,
      generation: this.generation,
      anchor: getAnchorElevationGeneration(terrain),
      base: this.baseFillStep(),
    };
  }

  /** Keeps what the rows of a chunk built were cut with */
  keep(
    gpu: RowsChunk,
    start: SurfaceAtStart,
    step: TessellationStep | null,
    filled: boolean,
    draft: RowsDraft,
  ) {
    this.held.set(gpu, {
      kind: start.kind,
      generation: start.generation,
      anchor: start.anchor,
      step,
      filled,
      keys: draft.keys,
      runMeters: draft.runMeters,
      runMercator: draft.runMercator,
      check: null,
    });
  }

  /** Whether a chunk was cut for an older surface of its kind, or for older elevations */
  outdated(gpu: RowsChunk): boolean {
    const cut = this.held.get(gpu);
    if (!cut || cut.kind !== this.surface.kind) return false;
    const anchor = getAnchorElevationGeneration(this.terrain as TerrainContext);
    return cut.generation !== this.generation || cut.anchor !== anchor;
  }

  /**
   * Tells the bias of the depth how coarse the fills of a chunk being drawn are for the surface of
   * the frame: one cut for an older surface is drawn as it was until its rows are checked, which
   * waits for the camera to stop. A chunk without fills tells nothing: the bias would only let
   * other drawings show through the terrain
   */
  reportCoarsening(gpu: RowsChunk): void {
    const cut = this.held.get(gpu);
    if (!cut?.step || !cut.filled || cut.generation === this.generation) return;
    if (cut.kind !== this.surface.kind) return;
    const base = this.baseFillStep();
    if (!base || !(base.grid > 0)) return;
    const factor = (cut.step.grid * (cut.step.coarsen ?? 1)) / base.grid;
    reportTerrainCoarsening(this.terrain as TerrainContext, factor);
  }

  /**
   * Checks the rows of an outdated chunk against the surface of the frame, one step of the budget:
   * the cells of its fills are counted for the step of the new surface, then each row whose
   * fingerprint changed is packed again; once every row is checked, they are written into their
   * places
   *
   * @returns `later` when rows are left for a later frame; `unfit` when a row does not fit its place
   *   (the chunk is to be built again); `changed` when rows were written; `same` when none was
   */
  check<G extends object>(
    { gpu, group, rows: read, styles, triangulator }: CheckedRows<G>,
    rows: RowsRenderer,
    budget: ChunkBuildBudget,
  ): 'later' | 'unfit' | 'changed' | 'same' {
    const cut = this.held.get(gpu) as ChunkCut;
    const terrain = this.terrain as TerrainContext;
    const generation = this.generation;
    const anchor = getAnchorElevationGeneration(terrain);
    if (!budget.canStep()) return 'later';
    if (cut.check && (cut.check.generation !== generation || cut.check.anchor !== anchor)) {
      this.drop(gpu);
    }
    cut.check ??= {
      generation,
      anchor,
      cells: 0,
      // The step stays when only the elevations changed
      step: cut.generation === generation ? cut.step : undefined,
      at: 0,
      patches: [],
    };
    const check = cut.check;
    const data = gpu.data;
    const contextOf = (surface: RowsSurface | null): RowsPackContext<G> => ({
      rows: read,
      slots: styles.slots,
      rowsStyles: styles,
      surface,
      triangulator,
    });
    const done = budget.step((deadline) => {
      const base = this.baseFillStep();
      if (check.step === undefined) {
        // The cells of the fills of the chunk, for the coarsening of the step of the new surface
        const context = contextOf(null);
        while (check.at < data.rows) {
          if (base) check.cells += rowFillCells(group, data.rowBase + check.at, context, base);
          check.at++;
          if (check.at % RECUT_SLICE_ROWS === 0 && budget.now() >= deadline) return false;
        }
        check.step = base ? surfaceFillStep(terrain, base, check.cells) : null;
        check.at = 0;
      }
      const context = contextOf(this.surfaceOf(check.step));
      // The fingerprints of the polygons follow the surface, those of the points the elevations
      const polygons = cut.generation !== generation;
      const points = cut.anchor !== anchor;
      while (check.at < data.rows) {
        const local = check.at;
        const row = data.rowBase + local;
        const type = read.hasGeometry(group, row) ? read.typeOf(group, row) : '';
        const point = type === 'Point' || type === 'MultiPoint';
        const polygon = type === 'Polygon' || type === 'MultiPolygon' || type === 'Circle';
        if (point ? points : polygon && polygons) {
          const key = rowSurfaceKey(group, row, context);
          if (key !== cut.keys[local]) {
            const draft = new RowsDraft(1, row, undefined, styles.palette);
            collectRow(group, row, 0, draft, data.origin, context);
            check.patches.push({ local, key, draft });
            this.stats.rowsPacked++;
          }
        }
        check.at++;
        if (check.at % RECUT_SLICE_ROWS === 0 && budget.now() >= deadline) return false;
      }
      return true;
    });
    if (!done) return 'later';
    cut.check = null;
    for (let i = 0; i < check.patches.length; i++) {
      const { local, key, draft } = check.patches[i];
      if (rows.patchRows(gpu, local, draft.finish(data.origin, data.palette))) {
        cut.keys[local] = key;
        continue;
      }
      // A row that does not fit its place: the chunk builds again (drawn until then)
      for (let j = i; j < check.patches.length; j++) check.patches[j].draft.releaseStyles();
      return 'unfit';
    }
    cut.generation = generation;
    cut.anchor = anchor;
    cut.step = check.step ?? null;
    return check.patches.length > 0 ? 'changed' : 'same';
  }

  /** Drops the check of the rows of a chunk in progress (its rows packed again let go) */
  drop(gpu: RowsChunk): void {
    const cut = this.held.get(gpu);
    if (!cut?.check) return;
    for (const patch of cut.check.patches) patch.draft.releaseStyles();
    cut.check = null;
  }
}
