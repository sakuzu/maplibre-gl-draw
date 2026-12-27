// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The styles of the rows of a layer, resolved once per number of style, type of feature and color
 * of the style rule (`RowStyleSlots`), through the same resolver the features use
 */

import type { FeatureStyle, FeatureType, Layer, StyleRule } from '../../shared/types/model.js';
import type { Color } from '../../shared/types/style.js';
import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { Feature } from '../../store/types.js';
import { toPackedPointStyle } from '../renderers/batch-manager.js';
import { toLineInstanceColor } from '../renderers/line/line-geometry.js';
import type { SDFStrokeStyle } from '../renderers/line/line-types.js';
import { type PointShape, toInstancedPointShape } from '../renderers/point/point-instance.js';
import type { RetainedStyleResolver } from '../renderers/retained.js';
import { evaluateStyleRuleValue, layeredStyle } from '../style-rule.js';
import type { RowsToDraw } from './rows-to-draw.js';

/** The style of a point for one style, type and rule color */
export interface PointSlot {
  /** The instanced shape (null: the shape is drawn at once) */
  readonly shape: PointShape | null;
  /** The packed style (`toPackedPointStyle`) */
  readonly packed: Float64Array;
}

/** The style of a line */
export interface LineSlot {
  readonly stroke: SDFStrokeStyle;
  /** The instance color (`toLineInstanceColor`) */
  readonly color: Color;
}

/** The style of a polygon */
export interface PolygonSlot {
  /** The fill color */
  readonly fillColor: Color;
  /** The color of the outline, its alpha 0 when it is not drawn */
  readonly strokeColor: Color;
  /** Whether the outline is drawn (visible and wider than 0) */
  readonly hasStroke: boolean;
  /** Whether the outline is visible and not solid */
  readonly dashedStroke: boolean;
  /** The width of the outline in CSS px */
  readonly strokeWidth: number;
  /** The pattern of the outline */
  readonly lineStyle: 'solid' | 'dashed' | 'dotted';
  /** The color a dashed outline is drawn with, as the lines draw it */
  readonly dashedColor: Color;
  /** The styles as the resolver gives them for the feature of the row */
  readonly resolved: ReturnType<RetainedStyleResolver['getPolygonStyles']>;
}

/** What is resolved of one number of style, by type of feature and rule color */
interface StyleSlots {
  /** The epoch of the number it was resolved for */
  readonly epoch: number;
  readonly points: ByTypeAndColor<PointSlot>;
  readonly lines: ByTypeAndColor<LineSlot>;
  readonly polygons: ByTypeAndColor<PolygonSlot>;
}

/**
 * Values by type of feature and rule color, read without making a key of the two (they are read for
 * every row packed)
 *
 * @internal
 */
export class ByTypeAndColor<V> {
  private readonly types = new Map<string, Map<string | null, V>>();

  get(type: string, color: string | null): V | undefined {
    return this.types.get(type)?.get(color);
  }

  set(type: string, color: string | null, value: V): void {
    let colors = this.types.get(type);
    if (!colors) {
      colors = new Map();
      this.types.set(type, colors);
    }
    colors.set(color, value);
  }

  delete(type: string, color: string | null): void {
    const colors = this.types.get(type);
    if (colors?.delete(color) && colors.size === 0) this.types.delete(type);
  }

  get empty(): boolean {
    return this.types.size === 0;
  }
}

/**
 * Decides the style a row is drawn with, from its own style (undefined for none) and the color the
 * style rule gives it (null without a rule), for its type
 *
 * @internal
 */
export type RowStyleDecision = (
  own: Readonly<FeatureStyle> | undefined,
  ruleColor: string | null,
  type: FeatureType,
) => Readonly<FeatureStyle> | undefined;

/**
 * How the styles of the rows of a layer are decided: their own over the color of its rule over its
 * base style
 *
 * @internal
 */
export function styleDecisionOf({ baseStyle }: Pick<Layer, 'baseStyle'>): RowStyleDecision {
  return (own, ruleColor, type) => layeredStyle(own, ruleColor, baseStyle, type);
}

/**
 * The styles of the rows of a layer, resolved once per number of style, type of feature and
 * color of the style rule
 *
 * @internal
 */
export class RowStyleSlots<G extends object = RowGroup> {
  private readonly byStyle = new Map<number, StyleSlots>();
  /** The rule color of each value of the attribute the rule reads */
  private readonly ruleColors = new Map<unknown, string>();

  /**
   * @param resolver The resolution of the styles of the features
   * @param rows The rows the styles are numbers of
   * @param rule The style rule of the layer (none when undefined)
   * @param decide Decides the style of a row from its own and the color of the rule
   */
  constructor(
    readonly resolver: RetainedStyleResolver,
    private readonly rows: Pick<RowsToDraw<G>, 'attributeOf' | 'styleOf' | 'styleEpochOf'>,
    readonly rule: StyleRule | undefined,
    private readonly decide: RowStyleDecision,
  ) {}

  /**
   * The color the style rule of the layer gives a row (null without a rule), read from the
   * column of the attribute the rule reads
   */
  ruleColorOf(group: G, row: number): string | null {
    const rule = this.rule;
    if (!rule) return null;
    const value =
      rule.kind === 'single' ? undefined : this.rows.attributeOf(group, row, rule.property);
    const cacheable = value === null || typeof value !== 'object';
    if (cacheable) {
      const cached = this.ruleColors.get(value);
      if (cached !== undefined) return cached;
    }
    const color = evaluateStyleRuleValue(rule, value);
    if (cacheable) this.ruleColors.set(value, color);
    return color;
  }

  point(style: number, type: string, ruleColor: string | null): PointSlot {
    const slots = this.slotsOf(style).points;
    let slot = slots.get(type, ruleColor);
    if (!slot) {
      const resolved = this.resolver.getPointStyle(this.probe(style, type, ruleColor));
      slot = { shape: toInstancedPointShape(resolved.shape), packed: toPackedPointStyle(resolved) };
      slots.set(type, ruleColor, slot);
    }
    return slot;
  }

  line(style: number, type: string, ruleColor: string | null): LineSlot {
    const slots = this.slotsOf(style).lines;
    let slot = slots.get(type, ruleColor);
    if (!slot) {
      const stroke = this.resolver.getLineStringStrokeStyle(this.probe(style, type, ruleColor));
      slot = { stroke, color: toLineInstanceColor(stroke.color, stroke.opacity) };
      slots.set(type, ruleColor, slot);
    }
    return slot;
  }

  polygon(style: number, type: string, ruleColor: string | null): PolygonSlot {
    const slots = this.slotsOf(style).polygons;
    let slot = slots.get(type, ruleColor);
    if (!slot) {
      const resolved = this.resolver.getPolygonStyles(this.probe(style, type, ruleColor));
      const { fillColor, strokeStyle } = resolved;
      const hasStroke = strokeStyle.opacity > 0 && strokeStyle.width > 0;
      slot = {
        fillColor: [fillColor[0], fillColor[1], fillColor[2], fillColor[3]],
        strokeColor: [
          strokeStyle.color[0],
          strokeStyle.color[1],
          strokeStyle.color[2],
          strokeStyle.color[3] * (hasStroke ? 1 : 0),
        ],
        hasStroke,
        dashedStroke: strokeStyle.opacity > 0 && strokeStyle.lineStyle !== 'solid',
        strokeWidth: strokeStyle.width,
        lineStyle: strokeStyle.lineStyle,
        dashedColor: toLineInstanceColor(strokeStyle.color, strokeStyle.opacity),
        resolved,
      };
      slots.set(type, ruleColor, slot);
    }
    return slot;
  }

  /**
   * What is resolved of a number of style: made again when the number was given to another
   * style since (its epoch changed)
   */
  private slotsOf(style: number): StyleSlots {
    const epoch = this.rows.styleEpochOf(style);
    let slots = this.byStyle.get(style);
    if (!slots || slots.epoch !== epoch) {
      slots = {
        epoch,
        points: new ByTypeAndColor(),
        lines: new ByTypeAndColor(),
        polygons: new ByTypeAndColor(),
      };
      this.byStyle.set(style, slots);
    }
    return slots;
  }

  /**
   * A feature that carries the style a row gets: the one decided from its own and the color of the
   * rule (the resolver is given no layer, so it applies no rule and no base style of its own)
   */
  private probe(style: number, type: string, ruleColor: string | null): Feature {
    return {
      id: '',
      type: type as FeatureType,
      geometry: { type: 'Point', coordinates: [0, 0] },
      layerId: '',
      groupId: undefined,
      properties: {},
      style: this.decide(this.rows.styleOf(style), ruleColor, type) ?? {},
      locked: false,
      visible: true,
    };
  }
}
