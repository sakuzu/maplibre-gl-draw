// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The turns of the parts of the rows in their drawing
 *
 * - The shifts of the origin a draw writes, one for each turn a part may be packed on: all the one
 *   from the base camera to the origin of the pass where the chunk is drawn as it is packed, and
 *   the turn of the part taken back on a frame drawn once; with no camera, the origin of the pass
 *   is the center
 * - A row on another turn that a set of motion moves is drawn, on a frame drawn once, within a tenth
 *   of a pixel of where the built-in computation writes it (the formulas of the shader, each step
 *   rounded to float32)
 * - A draw without a pass leaves nothing of the pass drawn before it
 * - Each of the four drawings of the vertex shader gives the longitude its fragments are kept by
 */

import type { ProjectionData } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { applyBuiltInTransform } from '../../../shared/math/enu-transform.js';
import { turnOf } from '../../../shared/math/longitude.js';
import type { TransformOperation } from '../../../shared/types/model.js';
import { createCountingGL } from '../../../test-utils.js';
import { GpuLedger } from '../../gpu-ledger.js';
import { RowsDraft } from '../../layer/rows-draft.js';
import { calculateOffsetUniforms } from '../../shaders/helpers.js';
import { INACTIVE_TERRAIN_STATE } from '../../terrain/state.js';
import { NEUTRAL_DRAW_FACTORS } from '../draw-factors.js';
import { MotionUniformValues, motionFrameOf, moveOffsetFloat32 } from '../row-motion.js';
import type { RowStateTexture } from '../row-state.js';
import { ROWS_KIND, ROWS_STYLE_FLOATS, RowsPalette } from './rows-format.js';
import { RowsRenderer } from './rows-renderer.js';
import { buildRowsVertexSource } from './rows-shader.js';
import type { RowsPass } from './rows-turns.js';
import { NO_ROWS_MOTION } from './rows-uniforms.js';

type LngLat = [number, number];

const f = Math.fround;
/** Every turn a part may be packed on */
const TURNS = [-4, -3, -2, -1, 0, 1, 2, 3];
const ZOOM = 14;
const MATRIX = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const PROJECTION = {
  mainMatrix: MATRIX,
  tileMercatorCoords: [0, 0, 1, 1],
  clippingPlane: [0, 0, 0, 0],
  projectionTransition: 0,
  fallbackMatrix: MATRIX,
} as unknown as ProjectionData;

/** The origin of the chunk, and the centers of the stored copy and of the copy east of it */
const ORIGIN: LngLat = [-179.9, 35.25];
const CENTER: LngLat = [180.1, 35.5];
const COPY_CENTER: LngLat = [CENTER[0] - 360, CENTER[1]];

/** A pass drawn from the camera of the stored copy */
function passOf(fields: Partial<RowsPass> = {}): RowsPass {
  return {
    origin: [ORIGIN[0] + 360, ORIGIN[1]],
    mode: 'copies',
    b: 0.1,
    kMinusB: 0.1,
    side: 1,
    baseCamera: {
      projectionData: PROJECTION,
      offsetUniforms: calculateOffsetUniforms(CENTER, MATRIX),
      terrainState: INACTIVE_TERRAIN_STATE,
    },
    ...fields,
  };
}

/**
 * A renderer drawing a copy of the world, with a chunk of one point written, on a GL that keeps the
 * values last written to each uniform
 *
 * @param camera Whether it has the camera of the copy (each chunk is its own center without it)
 */
function drawing(camera = true) {
  const written = new Map<string, number[]>();
  const counting = createCountingGL().gl as unknown as Record<string, unknown>;
  const gl = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'getUniformLocation') return (_program: unknown, name: string) => ({ name });
        if (typeof prop === 'string' && /^uniform\d/.test(prop)) {
          return (location: { name: string }, ...values: unknown[]) => {
            written.set(
              location.name,
              prop.endsWith('v')
                ? Array.from(values[0] as ArrayLike<number>)
                : (values as number[]).slice(),
            );
          };
        }
        return counting[prop as string];
      },
    },
  ) as unknown as WebGL2RenderingContext;
  const rows = new RowsRenderer(gl, new GpuLedger());
  rows.ensureShader({ variantName: 'mercator', vertexShaderPrelude: '', define: '' });
  if (camera) rows.setOffsetUniforms(calculateOffsetUniforms(COPY_CENTER, MATRIX));
  const palette = new RowsPalette();
  const draft = new RowsDraft(1, 0, undefined, palette);
  draft.setRowStyle(0, palette.add(new Float32Array(ROWS_STYLE_FLOATS)));
  draft.instance(ROWS_KIND.point, 0, draft.coord(0, 0), -1, -1, -1);
  draft.rowFirst[1] = draft.instanceCount;
  draft.coordFirst[1] = draft.coordCount;
  const chunk = rows.createChunk(draft.finish(ORIGIN, palette));
  rows.flushUploads();
  const state = { texture: {} } as unknown as RowStateTexture;
  /** Draws the chunk, and gives the uniforms as they are after it */
  const draw = (pass?: RowsPass): Map<string, number[]> => {
    expect(
      rows.drawRange(
        chunk,
        0,
        1,
        ZOOM,
        PROJECTION,
        state,
        NEUTRAL_DRAW_FACTORS,
        false,
        false,
        NO_ROWS_MOTION,
        pass,
      ),
    ).toBe(true);
    return written;
  };
  return { draw };
}

/** The shifts of the origin written for every turn, the longitudes and the latitudes */
function shiftsOf(written: Map<string, number[]>): { lng: number[]; lat: number[] } {
  const values = written.get('u_origin_shifts') as number[];
  expect(values).toHaveLength(16);
  return {
    lng: values.filter((_, i) => i % 2 === 0),
    lat: values.filter((_, i) => i % 2 === 1),
  };
}

describe('the shifts of the origin of the turns', () => {
  const [kLng, kLat] = [f(CENTER[0]), f(CENTER[1])];
  const same = (value: number) => TURNS.map(() => value);

  it('are all from the base camera to the origin of the pass on a copy of the world', () => {
    const { draw } = drawing();
    const pass = passOf();
    const written = draw(pass);
    const { lng, lat } = shiftsOf(written);
    expect(lng).toEqual(same(f(pass.origin[0] - kLng)));
    expect(lat).toEqual(same(f(pass.origin[1] - kLat)));
    expect((written.get('u_origin_shift') as number[]).map(f)).toEqual([lng[0], lat[0]]);
    expect(written.get('u_center_lnglat')).toEqual([kLng, kLat]);
  });

  it('take the turn of each part back on a frame drawn once', () => {
    const { draw } = drawing();
    const written = draw(passOf({ origin: [...ORIGIN], mode: 'once', side: 0, b: 0, kMinusB: 0 }));
    const { lng, lat } = shiftsOf(written);
    expect(lng).toEqual(TURNS.map((k) => f(ORIGIN[0] - 360 * k - kLng)));
    expect(lat).toEqual(same(f(ORIGIN[1] - kLat)));
    // The shift the shared GLSL reads is the one of the turn 0
    expect((written.get('u_origin_shift') as number[]).map(f)).toEqual([lng[4], lat[4]]);
    expect(written.get('u_turn_pass')).toEqual([0, 0, 1, 0]);
  });

  it('are from the origin of the pass without a camera', () => {
    const { draw } = drawing(false);
    const pass = passOf();
    const copies = draw(pass);
    expect(shiftsOf(copies)).toEqual({ lng: same(0), lat: same(0) });
    expect(copies.get('u_center_lnglat')).toEqual(pass.origin.map(f));
    const once = draw(passOf({ mode: 'once', side: 0 }));
    expect(shiftsOf(once)).toEqual({
      lng: TURNS.map((k) => (k === 0 ? 0 : -360 * k)),
      lat: same(0),
    });
  });
});

describe('a draw without a pass', () => {
  it('leaves nothing of the pass drawn before it', () => {
    const { draw } = drawing();
    const before = draw(passOf({ mode: 'once', side: -1, b: 0.25, kMinusB: 0.5 }));
    expect(before.get('u_turn_pass')).toEqual([0.25, 0.5, 1, 0]);
    expect(before.get('u_turn_side')).toEqual([-1]);
    const after = draw();
    expect(after.get('u_turn_pass')).toEqual([0, 0, 0, 0]);
    expect(after.get('u_turn_side')).toEqual([0]);
    // From the camera of the copy, on every turn
    expect(after.get('u_center_lnglat')).toEqual(COPY_CENTER.map(f));
    const { lng, lat } = shiftsOf(after);
    expect(lng).toEqual(TURNS.map(() => f(ORIGIN[0] - f(COPY_CENTER[0]))));
    expect(lat).toEqual(TURNS.map(() => f(ORIGIN[1] - f(COPY_CENTER[1]))));
  });
});

/** The position the built-in computation writes for a point */
function writtenAt(point: LngLat, operation: TransformOperation): LngLat {
  const coordinates = new Float64Array(2);
  applyBuiltInTransform(
    operation,
    {
      operationId: 1,
      featureCount: 1,
      coordinates: Float64Array.from(point),
      valuesPerPosition: 2,
      positionStarts: Int32Array.of(0, 1),
      rotationDegrees: null,
      bearingDegrees: null,
      size: null,
      isScaledUniformly: null,
    },
    { coordinates, rotationDegrees: null, bearingDegrees: null, size: null },
  );
  return [coordinates[0] as number, coordinates[1] as number];
}

/** Web Mercator world coordinates (0 to 1 over a turn) */
function world([lng, lat]: LngLat): LngLat {
  const s = Math.sin((lat * Math.PI) / 180);
  return [(lng + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}

describe('a row on another turn moved on a frame drawn once', () => {
  /** A zoom at which the whole world is in view of a screen 2,048 pixels wide */
  const zoom = 2;
  const center: LngLat = [f(12.3), f(20.7)];
  const scenes: Array<[string, TransformOperation]> = [
    ['a move', { kind: 'translate', from: [170, 10], to: [176.5, 14] }],
    ['a rotation', { kind: 'rotate', center: [175, 5], counterclockwiseDegrees: 20 }],
  ];
  for (const [name, operation] of scenes) {
    for (const [k, origin, from] of [
      [1, [f(170), f(10)], -179.7],
      [-1, [f(-170), f(10)], 160.3],
    ] as Array<[number, LngLat, number]>) {
      it(`is drawn where it is written: ${name}, the turn ${k}`, () => {
        const values = new MotionUniformValues();
        const frame = motionFrameOf(operation, false, center, origin);
        if (!frame) throw new Error('no motion');
        values.writeFrame(0, frame);
        values.writeOrigin(origin);
        let worst = 0;
        for (let i = 0; i < 200; i++) {
          const point: LngLat = [from + (i % 20), -30 + (i * 60) / 200];
          expect(turnOf(point[0], origin[0])).toBe(k);
          // As it is packed, on its turn, and moved as `rowMotionOffset` moves it
          const offset: LngLat = [
            f(point[0] - (origin[0] - 360 * k)),
            f(point[1] - (origin[1] as number)),
          ];
          const moved = moveOffsetFloat32(values, 0, offset);
          // `rowsTurnedBack`, for a moved row and turns taken back
          const back = f(f(f(360 * f(k)) * 1) * f(1 - 0));
          const drawn = world([center[0] + f(moved[0] - back), center[1] + moved[1]]);
          const wanted = world(writtenAt(point, operation));
          const pixels = Math.hypot(drawn[0] - wanted[0], drawn[1] - wanted[1]) * 512 * 2 ** zoom;
          worst = Math.max(worst, pixels);
        }
        expect(worst).toBeLessThan(0.1);
      });
    }
  }
});

describe('the vertex shader of the rows', () => {
  const source = buildRowsVertexSource('', '').replace(/\/\/.*$/gm, '');

  /** The body of a function of the source */
  function bodyOf(name: string): string {
    const start = source.indexOf(`void ${name}(`);
    expect(start, name).toBeGreaterThanOrEqual(0);
    return source.slice(start, source.indexOf('\n}\n', start));
  }

  it.each([
    ['drawPoint', 'offset.x', 'v_geom = vec4('],
    ['drawSegment', 'currentOffset.x', 'v_geom = vec4('],
    ['drawOutline', 'pos.x', 'v_geom = vec4('],
    // (a fill writes nothing else into it: it is given once its position is known)
    ['drawFill', 'pos.x', 'vec2 pos = rowsCoord('],
  ])('gives the longitude the fragments are kept by: %s', (name, x, after) => {
    const body = bodyOf(name);
    const given = `v_geom.w = rowsFromLine(${x});`;
    expect(body.split('v_geom.w =')).toHaveLength(2);
    expect(body.split('v_geom =').length).toBe(name === 'drawFill' ? 1 : 2);
    expect(body.indexOf(after)).toBeGreaterThanOrEqual(0);
    expect(body.indexOf(given)).toBeGreaterThan(body.indexOf(after));
  });

  it('gives it nowhere else', () => {
    expect(source.split('v_geom.w =')).toHaveLength(5);
  });
});
