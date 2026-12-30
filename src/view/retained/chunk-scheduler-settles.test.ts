// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Tests that a chunk settles on an origin near the view in the frames its building asks for, and
 * asks for none after them
 *
 * A frame is drawn only when the one before it left work, or when the camera moved, as a map that
 * stands still draws. Each frame is a pass for each copy of the world in view. The chunks hold
 * parts of rows (their first and last longitude), packed on turns about the origin or as stored.
 */

import type { BBox } from '@sakuzu/geo-shapes/coordinates';
import { describe, expect, it } from 'vitest';
import { turnOf } from '../../shared/math/longitude.js';
import {
  type PackedExtent,
  RETAINED_ORIGIN_TOLERANCE_PX,
  retainedOriginErrorPx,
} from '../shaders/retained-origin.js';
import {
  copyShares,
  frameRangeOf,
  splitLongitudeCopies,
  turnRange,
  turnReach,
  type ViewRange,
} from '../viewport.js';
import {
  advanceChunkBuilds,
  type ChunkSchedulerHost,
  createChunkBuildBudget,
  newRetainedChunkState,
  type RetainedChunkState,
} from './chunk-scheduler.js';

type Parts = ReadonlyArray<readonly [west: number, east: number]>;
type Batch = PackedExtent;
type State = RetainedChunkState<Batch>;

/** Where a camera looks: the edges of what it shows, and the zoom */
interface View {
  readonly west: number;
  readonly east: number;
  readonly zoom: number;
  /** The center of the camera (the middle when omitted) */
  readonly center?: number;
}

const GLOBE = { minX: -180, minY: -90, maxX: 180, maxY: 90 };

/** The view of an expanded screen of 1,280 px about a longitude */
function about(lng: number, zoom: number): View {
  const half = (1_280 * 360) / (512 * 2 ** zoom);
  return { west: lng - half, east: lng + half, zoom };
}

function rangeOf({ west, east, center }: View): ViewRange {
  const middle = Math.fround(center ?? (west + east) / 2);
  return frameRangeOf({ west, east, south: -1, north: 1 }, middle, 0, GLOBE);
}

/** Where parts are packed about an origin */
function pack(parts: Parts, origin: readonly [number, number]): Batch {
  const moved = parts.map(([west, east]) => {
    const shift = 360 * turnOf((west + east) / 2, Math.fround(origin[0]));
    return [west + shift, east + shift];
  });
  return {
    packedBounds: Float64Array.of(
      Math.min(...moved.map((p) => p[0])),
      -5,
      Math.max(...moved.map((p) => p[1])),
      5,
    ),
    partHalfWidth: Math.max(...parts.map(([west, east]) => (east - west) / 2)),
  };
}

/** A map that stands still between the views it is moved to, with one chunk */
class StillMap {
  readonly state: State;
  /** The origins built about, in order */
  readonly origins: Array<readonly [number, number]> = [];
  private view: View | null = null;
  private asked = false;

  /**
   * @param onTurns Whether the parts are packed on turns
   * @param steps The steps a build takes (a frame does one)
   * @param ranged Whether the frames say what the whole frame shows
   */
  constructor(
    private readonly parts: Parts,
    private readonly onTurns: boolean,
    private readonly steps = 1,
    private readonly ranged = true,
  ) {
    const lngs = parts.flat();
    this.state = newRetainedChunkState<Batch>([Math.min(...lngs), -5, Math.max(...lngs), 5]);
  }

  private readonly host: ChunkSchedulerHost<State, Batch> = {
    isStale: () => false,
    startJob: (_state, origin) => {
      let left = this.steps;
      return {
        step: () => --left <= 0,
        take: () => {
          this.origins.push(origin);
          return pack(this.parts, origin);
        },
        dispose: () => {},
      };
    },
    adoptJob: () => {},
    disposeBatches: () => {},
    draw: () => true,
    packedOf: (state) => (this.onTurns ? state.batches : null),
    turnsOf: (state, { range, shift }) => {
      if (!this.onTurns || !range || range.mode === 'once') return null;
      const share = copyShares(range).find((each) => each.shift === shift);
      if (!share) throw new Error('no copy');
      const box = state.batches?.packedBounds ?? state.bounds;
      const met = turnRange(box, share.west, share.east, share.side < 0 ? 'west' : 'both');
      const [first, last] = turnReach(range, shift);
      const out: number[] = [];
      for (let t = Math.max(met?.[0] ?? 1, first); t <= Math.min(met?.[1] ?? 0, last); t++) {
        out.push(t);
      }
      return out;
    },
  };

  /** Moves the camera, which draws one frame */
  move(view: View): void {
    this.view = view;
    this.frame();
  }

  /** Whether the last frame asked for another */
  get asks(): boolean {
    return this.asked;
  }

  frame(): void {
    const view = this.view as View;
    const range = rangeOf(view);
    // One step of work a frame
    const budget = createChunkBuildBudget(0, () => 0);
    this.asked = false;
    for (const { lngShift, minX, maxX } of splitLongitudeCopies(view.west, view.east)) {
      const bounds: BBox = [minX, -1, maxX, 1];
      const frame = { bounds, zoom: view.zoom, settled: true, budget };
      const told = this.ranged ? { ...frame, range, shift: lngShift } : frame;
      if (advanceChunkBuilds([this.state], told, this.host)) this.asked = true;
    }
  }

  /** Draws the frames asked for, and tells how many there were */
  settle(): number {
    let frames = 0;
    while (this.asked) {
      if (++frames > 60) throw new Error('frames are asked for without end');
      this.frame();
    }
    return frames;
  }

  /** The error the origin leaves, in CSS px, where the part of the view at a longitude is drawn */
  errorAt(lng: number): number {
    const origin = this.state.origin as [number, number];
    const near = this.onTurns ? lng + 360 * turnOf(lng, origin[0]) : lng;
    const region = { minX: near, minY: -1, maxX: near, maxY: 1 };
    return retainedOriginErrorPx(origin, region, (this.view as View).zoom);
  }
}

const TOKYO = 139.7;
/** An area in Tokyo and one at 100 degrees west */
const FAR_APART: Parts = [
  [139.6999, 139.7001],
  [-100.0001, -99.9999],
];
/** Rows on both sides of the antimeridian */
const BOTH_SIDES: Parts = [
  [179.9999, 179.9999],
  [-179.9998, -179.9998],
];
/** A row around the world, and one at 100 degrees east */
const WIDE: Parts = [
  [-180, 180],
  [100, 101],
];

const PACKINGS = [
  ['packed on turns', true],
  ['packed as stored', false],
] as const;

describe.each(PACKINGS)('a chunk %s', (_name, onTurns) => {
  it('built first about the center of its extent is built again about the view', () => {
    const map = new StillMap(FAR_APART, onTurns);
    map.move(about(TOKYO, 18));
    expect(map.origins[0][0]).toBeCloseTo(19.85, 6);
    expect(map.asks).toBe(true);
    expect(map.settle()).toBe(1);
    expect(map.origins).toHaveLength(2);
    expect(map.errorAt(TOKYO)).toBeLessThanOrEqual(RETAINED_ORIGIN_TOLERANCE_PX);
    // No frame is asked for, and one drawn for another reason builds nothing
    map.frame();
    expect(map.asks).toBe(false);
    expect(map.origins).toHaveLength(2);
  });

  it('does so in frames that tell their box alone', () => {
    const map = new StillMap(FAR_APART, onTurns, 1, false);
    map.move(about(TOKYO, 18));
    map.settle();
    expect(map.origins).toHaveLength(2);
    expect(map.origins[1][0]).toBeCloseTo(TOKYO, 2);
    map.frame();
    expect(map.asks).toBe(false);
  });

  it('asks for no frame when the first origin is near enough', () => {
    const map = new StillMap(FAR_APART, onTurns);
    map.move(about(TOKYO, 5));
    expect(map.asks).toBe(false);
    expect(map.origins).toHaveLength(1);
  });

  it('whose view moves away while it is built settles about the last view', () => {
    const map = new StillMap(FAR_APART, onTurns, 3);
    map.move(about(TOKYO, 18));
    map.settle();
    const before = map.origins.length;
    // The build for the other area starts, and the camera jumps back in the next frame
    map.move(about(-100, 18));
    map.move(about(TOKYO, 18));
    map.settle();
    expect(map.origins.length).toBe(before + 2);
    expect(map.origins[before][0]).toBeCloseTo(-100, 2);
    expect(map.errorAt(TOKYO)).toBeLessThanOrEqual(RETAINED_ORIGIN_TOLERANCE_PX);
    map.frame();
    expect(map.asks).toBe(false);
  });

  it('whose build ends in a frame of a camera that moves settles once it stops', () => {
    const map = new StillMap([[100, 170]], onTurns, 3);
    // The last frame of the move is the one the first build ends in, then the one after it
    for (const frames of [3, 4]) {
      for (let i = 0; i < frames; i++) map.move(about(110 + i * 15, 18));
      const last = 110 + (frames - 1) * 15;
      map.settle();
      expect(map.errorAt(last)).toBeLessThanOrEqual(RETAINED_ORIGIN_TOLERANCE_PX);
      map.frame();
      expect(map.asks).toBe(false);
    }
  });

  it.each([
    ['rows on both sides of it', BOTH_SIDES],
    ['a row wider than half the world', WIDE],
  ])('settles across the antimeridian with %s', (_rows, parts) => {
    for (const zoom of [8, 11, 12, 14, 18, 22]) {
      for (const lng of [180, 180.00005, 179.99995, -180, -180.00005]) {
        const map = new StillMap(parts, onTurns);
        const view = about(lng, zoom);
        expect(splitLongitudeCopies(view.west, view.east), 'copies').toHaveLength(2);
        map.move(view);
        map.settle();
        const built = map.origins.length;
        expect(built, `${lng} at zoom ${zoom}`).toBeLessThanOrEqual(2);
        for (let frame = 0; frame < 3; frame++) map.frame();
        expect(map.asks).toBe(false);
        expect(map.origins).toHaveLength(built);
      }
    }
  });

  it('settles in two builds after a move, whatever its rows and the view', () => {
    let seed = 11;
    const random = (): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    let rebuilt = 0;
    for (let chunk = 0; chunk < 400; chunk++) {
      const parts: Array<[number, number]> = Array.from({ length: 1 + (chunk % 4) }, () => {
        const west = -200 + random() * 380;
        const width = random() < 0.3 ? random() * 380 : random() < 0.5 ? random() : 0;
        return [west, west + width];
      });
      const map = new StillMap(parts, onTurns);
      for (let move = 0; move < 8; move++) {
        // At a part, or on the antimeridian, or anywhere
        const [west, east] = parts[Math.floor(random() * parts.length)];
        const at = random();
        const lng =
          at < 0.5 ? west + random() * (east - west) : at < 0.8 ? 180 : random() * 720 - 360;
        const zoom = 1 + random() * 21;
        const { west: from, east: to } = about(lng, zoom);
        const before = map.origins.length;
        const first = map.state.batches === null;
        map.move({ west: from, east: to, zoom });
        map.settle();
        const built = map.origins.length - before;
        rebuilt += built;
        // The first build is about the center of the extent
        expect(built, `chunk ${chunk}, move ${move}`).toBeLessThanOrEqual(first ? 3 : 2);
        map.frame();
        expect(map.asks).toBe(false);
        expect(map.origins.length - before).toBe(built);
      }
    }
    expect(rebuilt).toBeGreaterThan(400);
  });
});

describe('a chunk whose seam comes into the view', () => {
  /** Rows all over the world */
  const WORLD: Parts = [
    [-180, -179],
    [-20, -19],
    [19, 20],
    [179, 180],
  ];

  it('is built again about the center of its extent, once, when it is packed on turns', () => {
    const map = new StillMap(WORLD, true);
    map.move(about(179.5, 18));
    map.settle();
    expect(map.origins.at(-1)?.[0]).toBeCloseTo(179.5, 2);
    const before = map.origins.length;
    map.move({ west: -30, east: 30, zoom: 5 });
    map.settle();
    expect(map.origins.slice(before)).toEqual([[0, 0]]);
  });

  it('is kept when it is packed as stored', () => {
    const map = new StillMap(WORLD, false);
    map.move(about(179.5, 18));
    map.settle();
    const before = map.origins.length;
    map.move({ west: -30, east: 30, zoom: 5 });
    expect(map.asks).toBe(false);
    expect(map.origins).toHaveLength(before);
  });
});
