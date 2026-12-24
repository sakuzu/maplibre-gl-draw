// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Time slicing of the triangulation of huge polygons
 *
 * Among the polygon data that goes onto a dataset there are features with over
 * a million vertices on their own (coastlines, large bodies of water). The triangulation
 * (earcut) takes tens of seconds at that scale, and calling it synchronously freezes the main
 * thread for the whole time.
 *
 * Here the triangulation is cut into "slices of 8 ms each" and advanced across frames, and each
 * polygon is reflected into the GPU batches as it finishes. While it is in progress the fill of
 * that polygon is not shown (its outline comes out first through the existing path). The
 * geometry is never touched (nothing is simplified; principle 1 of
 * docs/dense-features-design.md).
 *
 * No Worker is used. core is a library, and bundling a Worker would depend on the build setup of
 * the host application (the same trap as the worker separation of maplibre v6).
 *
 * A polygon smaller than the threshold is triangulated synchronously as before, so that the
 * behaviour of ordinary data (hundreds of thousands of buildings of 5 vertices each, say) does
 * not change.
 */

import earcut from 'earcut';
import { EarcutCache } from '../view/cache/earcut.js';
import { EARCUT_SLICE_ITERATIONS, SlicedEarcut } from '../view/renderers/polygon/earcut-sliced.js';
import type {
  PolygonTriangulator,
  TriangulationRequest,
} from '../view/renderers/polygon/triangulator.js';

/**
 * Threshold of the vertex count that goes to the asynchronous path
 *
 * Triangulating 10,000 vertices takes about 100 ms in measurements (around 10 μs per vertex),
 * which does not fit in a frame but is bearable. Only what exceeds it is sliced. Ordinary data
 * (points, buildings, annotations) never reaches this at all.
 *
 * @internal
 */
export const ASYNC_TRIANGULATION_VERTEX_THRESHOLD = 10_000;

/**
 * Target time of one slice (ms)
 *
 * @internal
 */
export const TRIANGULATION_SLICE_MS = 8;

/**
 * External dependencies of the scheduler (a test replaces the clock and the launching of slices)
 *
 * @internal
 */
export interface TriangulationSchedulerDeps {
  /** The current time (ms) */
  now(): number;
  /** Schedules the next slice */
  schedule(run: () => void): void;
  /** Budget of one slice (ms). 8 by default */
  sliceMs?: number;
  /** Threshold of the vertex count that goes to the asynchronous path (10,000 by default; for
   * tests) */
  vertexThreshold?: number;
}

/**
 * A triangulation job
 */
interface TriangulationJob {
  readonly key: string;
  readonly featureId: string;
  readonly partIndex: number;
  /** Fingerprint of the geometry (used to match the cache) */
  readonly signature: string;
  readonly job: SlicedEarcut;
  /** The callers waiting for the completion */
  readonly listeners: Set<() => void>;
}

/**
 * The default clock (it works even when the test environment has no performance)
 */
function defaultNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * The default launching of a slice
 *
 * It advances only in frames where there is rendering (it stops in a background tab). The
 * triangulation is background work after all, so there is no point in advancing it while the
 * rendering is stopped.
 */
function defaultSchedule(run: () => void): void {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => run());
    return;
  }
  setTimeout(run, 0);
}

/**
 * Builds the fingerprint of a geometry
 *
 * The feature id of a dataset is rebuilt on every fetch (the row number of
 * `<data id>#<row number>` moves with the range that was loaded). Keying on the id alone could
 * grab the triangulation result of a different feature. A fingerprint is therefore built in O(1)
 * from the vertex count, the positions of the inner rings and a sample of the coordinates, and
 * used to match the cache.
 *
 * It does not walk every vertex, because the situation where the cache hits (rebuilding the
 * display band) is exactly the situation that should be light. A mix-up where the fingerprints
 * match but the contents differ is limited to the case where the id is the same, the vertex
 * count is the same, and all 34 sampled points agree.
 *
 * @internal
 */
export function polygonSignature(flatCoords: number[], holeIndices: number[]): string {
  const length = flatCoords.length;
  const parts: string[] = [`${length}`, holeIndices.join('.')];

  // About 32 points are picked, per coordinate pair (2 elements)
  const stride = Math.max(2, Math.floor(length / 64) * 2);
  for (let i = 0; i + 1 < length; i += stride) {
    parts.push(`${flatCoords[i]},${flatCoords[i + 1]}`);
  }
  if (length >= 2) parts.push(`${flatCoords[length - 2]},${flatCoords[length - 1]}`);

  return parts.join('|');
}

/**
 * The scheduler of the time slicing
 *
 * It holds a queue of jobs and advances them from the front for the budget of one slice. The
 * budget is one for the whole scheduler (however many datasets or chunks there are, the time
 * spent in one frame does not change).
 *
 * @internal
 */
export class TriangulationScheduler {
  private readonly deps: TriangulationSchedulerDeps;
  private readonly sliceMs: number;
  private vertexThreshold: number;

  /** key -> the job being run */
  private readonly jobs = new Map<string, TriangulationJob>();
  /** The order of execution (advanced from the front) */
  private queue: TriangulationJob[] = [];
  /** Whether the next slice is already scheduled */
  private scheduled = false;
  /**
   * The finished triangulations of this scheduler, keyed by feature id, part and geometry
   * signature (a draw instance creates its own scheduler, so nothing is shared between
   * instances; the signature keeps a rebuilt row number from picking up another geometry)
   */
  readonly cache = new EarcutCache();

  constructor(deps: Partial<TriangulationSchedulerDeps> = {}) {
    this.deps = {
      now: deps.now ?? defaultNow,
      schedule: deps.schedule ?? defaultSchedule,
    };
    this.sliceMs = deps.sliceMs ?? TRIANGULATION_SLICE_MS;
    this.vertexThreshold = deps.vertexThreshold ?? ASYNC_TRIANGULATION_VERTEX_THRESHOLD;
  }

  /**
   * Turns the slicing on or off: when off, every polygon is triangulated on the spot, as
   * rendering that draws complete frames needs
   */
  setSlicing(enabled: boolean): void {
    this.vertexThreshold = enabled
      ? ASYNC_TRIANGULATION_VERTEX_THRESHOLD
      : Number.POSITIVE_INFINITY;
  }

  /** The number of jobs waiting or running */
  get pendingCount(): number {
    return this.queue.length;
  }

  /**
   * Requests a triangulation
   *
   * A polygon at or below the threshold is triangulated on the spot and returned. For one that
   * exceeds it, the cache is looked up and, if there is nothing, a job is queued and null is
   * returned (the caller skips the fill of that polygon). onReady is called once it is done.
   */
  request(request: TriangulationRequest, onReady: () => void): number[] | null {
    const { featureId, partIndex, flatCoords, holeIndices } = request;
    const vertexCount = flatCoords.length / 2;

    // A small polygon and a polygon without an id are triangulated synchronously as before
    // (without an id, neither the cache nor the identity of a job can be decided)
    if (vertexCount <= this.vertexThreshold || !featureId) {
      return earcut(flatCoords, holeIndices);
    }

    const signature = polygonSignature(flatCoords, holeIndices);
    const cached = this.cache.get(featureId, partIndex, signature);
    if (cached) return cached;

    const key = `${featureId}\0${partIndex}`;
    let entry = this.jobs.get(key);
    if (entry && entry.signature !== signature) {
      // The geometry changed under the same id. What was done so far is thrown away and rebuilt
      this.drop(entry);
      entry = undefined;
    }
    if (!entry) {
      entry = {
        key,
        featureId,
        partIndex,
        signature,
        job: new SlicedEarcut(flatCoords, holeIndices),
        listeners: new Set(),
      };
      this.jobs.set(key, entry);
      this.queue.push(entry);
    }
    entry.listeners.add(onReady);
    this.ensureScheduled();

    return null;
  }

  /**
   * Advances the triangulation by one slice
   *
   * It yields to the next frame once the budget is exceeded. If a job finished within the budget,
   * the callers waiting for it are told on the spot (a caller rebuilds its retained batches and
   * shows the fill).
   */
  runSlice(): void {
    this.scheduled = false;
    const deadline = this.deps.now() + this.sliceMs;

    while (this.queue.length > 0) {
      const entry = this.queue[0];
      const done = entry.job.step(EARCUT_SLICE_ITERATIONS);
      if (done) {
        this.queue.shift();
        this.finish(entry);
      }
      if (this.deps.now() >= deadline) break;
    }

    if (this.queue.length > 0) this.ensureScheduled();
  }

  /**
   * Takes a receiver of the completion notification off
   *
   * A job nobody waits for any more is thrown away (the triangulation is not kept running after a
   * dataset has been removed). It must not be called on a rebuild of the retained batches.
   * Throwing away the work in progress between rebuilds would keep it from ever finishing.
   */
  forget(onReady: () => void): void {
    for (const entry of [...this.jobs.values()]) {
      if (!entry.listeners.delete(onReady)) continue;
      if (entry.listeners.size === 0) this.drop(entry);
    }
  }

  /** Whether a receiver waits for a job that is not finished */
  awaits(onReady: () => void): boolean {
    for (const { listeners } of this.jobs.values()) if (listeners.has(onReady)) return true;
    return false;
  }

  /**
   * Throws away every waiting job (called when the map is disposed)
   */
  cancelAll(): void {
    this.jobs.clear();
    this.queue = [];
  }

  /**
   * Puts a finished job into the cache and tells the waiting side
   */
  private finish(entry: TriangulationJob): void {
    this.jobs.delete(entry.key);
    this.cache.set(entry.featureId, entry.job.triangles, entry.partIndex, entry.signature);

    for (const listener of [...entry.listeners]) {
      try {
        listener();
      } catch (error) {
        console.error('TriangulationScheduler: exception in the completion notification', error);
      }
    }
    entry.listeners.clear();
  }

  /**
   * Throws away a job in progress
   */
  private drop(entry: TriangulationJob): void {
    this.jobs.delete(entry.key);
    const at = this.queue.indexOf(entry);
    if (at >= 0) this.queue.splice(at, 1);
  }

  /**
   * Schedules the next slice (it is never scheduled twice)
   */
  private ensureScheduled(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.deps.schedule(() => this.runSlice());
  }
}

/**
 * The default scheduler of a dataset created outside a draw instance
 *
 * A draw instance creates its own scheduler (in its engine) and hands it to its
 * datasets, so this one is used only by datasets built on their own (tests, a host that
 * uses the dataset classes directly). Those datasets share it on purpose: they belong to no
 * instance that could own one.
 *
 * @internal
 */
export const globalTriangulationScheduler = new TriangulationScheduler();

/**
 * The receiver of the triangulation for a single chunk
 *
 * It is thrown away after the build of the retained batches. It remembers whether there was even
 * one polygon whose triangulation did not make it in time, so the building side does not mistake
 * a result of "not a single triangle to fill" for a failure (the shaders not being initialized).
 *
 * @internal
 */
export interface ChunkTriangulator extends PolygonTriangulator {
  /** Whether there was a polygon waiting for triangulation */
  hasDeferred(): boolean;
}

/**
 * Creates the receiver for a chunk
 *
 * @param onReady Called when the triangulation is finished (the signal to rebuild the retained
 *   batches)
 * @param scheduler The scheduler to use (the global one by default)
 *
 * @internal
 */
export function createChunkTriangulator(
  onReady: () => void,
  scheduler: TriangulationScheduler = globalTriangulationScheduler,
): ChunkTriangulator {
  let deferred = false;

  return {
    triangulate(request: TriangulationRequest): number[] | null {
      const indices = scheduler.request(request, onReady);
      if (indices === null) deferred = true;
      return indices;
    },
    hasDeferred(): boolean {
      return deferred;
    },
  };
}
