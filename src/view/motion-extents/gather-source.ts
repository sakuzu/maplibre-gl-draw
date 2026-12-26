// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the gathering pass of the extents gathers (`extent-gather.ts`, 6.8): the aggregates with a
 * row a sketch moves, the instances of the rows of each, the set each leans with (6.3), and the
 * boxes of the rows no sketch moves, which the CPU gives what draws the aggregates
 *
 * - The selection of many features: the instances its frames are drawn from, of every row of the
 *   groups that hold a row selected; the pass reads which are selected from the state of the rows.
 *   Those this client alone hides are among them (`boxedBySelection`), as in the box at rest
 * - The selection of a few features: instances of the rows of it a sketch moves, made here, and the
 *   box of the others (`readFewSelected`)
 * - A set framed in a color, whether its rows are framed or not: instances of its rows a sketch
 *   moves, made here, and the box of the others (`SetBoxes.moving`)
 *
 * A row drawn from its feature (an image, a custom type, a row drawn at once) has no instance: its
 * box comes from its feature (`DrawnShapes.frameBoxes`), where the aggregate is drawn
 * (`layer/frame-aggregates.ts`, which is told those rows here). An aggregate none of whose rows
 * has an instance is not in the plan (6.10): what is known of it is told all the same (`selection`,
 * `sets`), its box is drawn and read from its features, and with no other there is no plan.
 *
 * There is nothing to gather (and nothing is made, or held) unless a sketch moves a row of one of
 * them. What is read of the rows is kept until something it was read from changed, so a move of a
 * set alone reads no row again.
 *
 * @internal
 */

import type { RowGroup } from '../../store/built-in/drawn-rows.js';
import type { GpuLedger } from '../gpu-ledger.js';
import type { HighlightSet } from '../highlight-sets.js';
import type { DrawnGroups } from '../layer/frame-render.js';
import type { DrawnRowGroup } from '../layer/table-group-cache.js';
import { drawnRowBox } from '../layer/table-partition.js';
import { boxedBySelection, framedBySelection } from '../layer/table-row-state.js';
import { MOTION_SETS } from '../renderers/row-motion.js';
import { ROW_STATE_HIDDEN } from '../renderers/row-state.js';
import type { DrawnShapes, PlacedRows } from '../sketch/drawn-shapes.js';
import type { BulkFramesRenderer } from '../ui/bulk-frames.js';
import { buildFrameInstancesOf } from '../ui/bulk-frames-instances.js';
import { waitedRows } from '../ui/bulk-frames-motion.js';
import { type FewSelected, type ManySelectionRows, readFewSelected } from '../ui/bulk-selection.js';
import type { SelectionDocument } from '../ui/helper.js';
import type { MovingSet, SetBoxes } from '../ui/set-boxes.js';
import {
  type GatherAggregate,
  GatherInstances,
  type GatherPart,
  type GatherPlan,
  type GatherRows,
  type MadeInstances,
  type RowsByGroup,
  sameValues,
} from './extent-gather.js';
import { type ExtentMotions, tiltingSet } from './extent-motions.js';
import { AGGREGATE_LINE, aggregateLineOfSet } from './extent-targets.js';

/**
 * What the aggregates are read from, in a frame or outside one
 *
 * @internal
 */
export interface GatherInput {
  readonly motion: ExtentMotions;
  readonly store: SelectionDocument;
  readonly drawn: Pick<DrawnShapes, 'drawsElsewhereRow'>;
  /** Whether many features are selected (`manySelectedRows`) */
  many(): boolean;
  /** The row groups drawn in the last frame (null without the drawing of the rows) */
  groups(reader: PlacedRows): DrawnGroups | null;
  readonly frames: Pick<BulkFramesRenderer, 'framesOf' | 'heldOf'>;
  readonly setBoxes: Pick<SetBoxes, 'moving'> | null;
  /** How the box of a row whose box is that of its feature is read */
  readonly boxes: Pick<ManySelectionRows, 'featureOf' | 'boxedByFeature' | 'extensions'>;
}

/**
 * What moved the rows of an aggregate as it was gathered: while none of it does, no sketch moves a
 * row of it any more, which is told without its rows being read
 *
 * @internal
 */
export interface Movers {
  /** The sets of motion rows of it were in, held by a sketch (bit s for set s) */
  readonly sets: number;
  /**
   * Rows of it sketches without a set moved, by their references: every one, or one of them alone
   * for a selection of many features
   */
  readonly loose: readonly number[];
}

/** What is selected, as the Store gives it: the same list while the selection stands */
type SelectionOf = Pick<ReturnType<SelectionDocument['getSelection']>, 'type' | 'ids'>;

/**
 * The aggregates of the selection as they were gathered last: the set each of its two boxes leans
 * with (the box of all of it, and that of the features with an area, which leans with the first for
 * a selection of many features), and, for a selection of a few
 * features, the boxes of the rows no sketch moves and whether one has an area (null for a selection
 * of many features, whose rows are all gathered; `ManySelection.hasArea`)
 *
 * @internal
 */
export interface GatheredSelection extends SelectionOf {
  readonly tilts: readonly [number, number];
  readonly few: FewSelected | null;
  /** Whether the line of the selection holds its rows with an instance (else it is not read) */
  readonly gathered: boolean;
  /** Whether none of the rows to gather has an instance: its box is that of its features */
  readonly none: boolean;
  readonly movers: Movers;
  /** The rows of it framed from their features, which the line does not hold */
  readonly without: RowsByGroup;
}

/**
 * The aggregate of a set framed in a color as it was gathered last: its line of the target, the
 * set it leans with (0 for a level box), and the box of its rows that are not gathered (`[west,
 * south, east, north]`; null for none)
 *
 * @internal
 */
export interface GatheredSet {
  readonly set: HighlightSet;
  readonly line: number;
  readonly tilt: number;
  readonly others: readonly number[] | null;
  /** Whether its line holds its rows moved with an instance (else it is not read) */
  readonly gathered: boolean;
  /** Whether none of its rows moved has an instance: its box is that of its features */
  readonly none: boolean;
  readonly movers: Movers;
  /** Its rows moved framed from their features, which the line does not hold */
  readonly without: RowsByGroup;
}

/**
 * The instances of the rows of a selection of a few features a sketch moves, and the groups drawn
 *
 * @internal
 */
export interface FewInstances {
  readonly made: MadeInstances;
  readonly groups: DrawnGroups;
}

/** The rows of an aggregate, and what tells their instances from others (`GatherAggregate`) */
interface Gathered extends Pick<GatherAggregate, 'rows' | 'made'> {
  /** Whether none of its rows has an instance to draw (false while the instances are to be made) */
  readonly none: boolean;
}

/** The rows of a set gathered, whether all of them with an instance are, and those without one */
type GatheredList = Gathered & Pick<GatheredSet, 'gathered' | 'without'>;

/** The rows of a set gathered, with what moves them */
type GatheredSetRows = GatheredList & Pick<GatheredSet, 'movers'>;

/** The selection gathered: its rows, and what it is drawn with besides the target */
type GatheredRows = Gathered & { readonly selection: GatheredSelection };

/** A value read, with the key it was read for */
interface Kept<T> {
  readonly key: readonly unknown[];
  readonly value: T;
}

/** What the aggregates are read with in one reading */
interface Reading extends GatherInput {
  readonly placed: PlacedRows;
  readonly drawnGroups: DrawnGroups;
  /** The row groups drawn, by their groups */
  readonly entries: ReadonlyMap<RowGroup, DrawnRowGroup>;
  /** The sets a sketch holds, and those whose stack turns (`ExtentMotions.held`) */
  readonly held: { readonly sets: number; readonly turns: number };
  readonly without: ReadonlyMap<RowGroup, Int32Array>;
  /** Whether the instances are made when they are not up to date (else nothing is made) */
  readonly make: boolean;
}

/** The holder of the instances of a selection of a few features */
const SELECTION = 'selection';

/** The holder of the instances of a set framed in a color */
const holderOf = (set: HighlightSet): string => `set:${set.id}`;

/**
 * Reads what there is to gather, and keeps the instances made for it
 *
 * @internal
 */
export class GatherSource {
  /** The instances made for the pass alone */
  readonly instances: GatherInstances;
  /** The selection as the pass gathered it last (null for none gathered) */
  selection: GatheredSelection | null = null;
  /** The sets framed in a color as the pass gathered them last */
  sets: readonly GatheredSet[] = [];
  /** What was read of the rows, by the holder it was read for (`SELECTION`, or a set), then by what */
  private readonly kept = new Map<string, Map<string, Kept<unknown>>>();
  /** The instances of the frames of a selection of many features last gathered, by their groups */
  private readonly manyMade = new Map<RowGroup, object>();

  constructor(gl: WebGL2RenderingContext, ledger: GpuLedger) {
    this.instances = new GatherInstances(gl, ledger);
  }

  /** How many holders what was read is kept for, for the tests */
  get keptHolders(): number {
    return this.kept.size;
  }

  /**
   * What there is to gather now (null when no sketch moves a row of the selection or of a set that
   * has an instance)
   *
   * @param make Whether the instances are made where they are not up to date, for a run of the
   *   pass; else nothing is made, and instances to be made stand as others than those gathered
   */
  plan(input: GatherInput, make: boolean): GatherPlan | null {
    const aggregates: GatherAggregate[] = [];
    let selection: GatheredSelection | null = null;
    const sets: GatheredSet[] = [];
    const holders = new Set<string>();
    // What is read of the sets is kept while they stand, with no row of theirs moved too
    const read = new Set([SELECTION]);
    const reading = readingOf(input, make);
    if (reading) {
      const gathered = input.many() ? this.manyOf(reading) : this.fewOf(reading, holders);
      if (gathered) {
        selection = gathered.selection;
        const { tilts } = gathered.selection;
        const { rows, made, none } = gathered;
        if (!none) aggregates.push({ line: AGGREGATE_LINE.selection, tilts, rows, made });
      }
      for (const moving of input.setBoxes?.moving() ?? []) {
        read.add(holderOf(moving.set));
        const gathered = this.setOf(reading, moving);
        if (!gathered) continue;
        const { set, bySet, others } = moving;
        holders.add(holderOf(set));
        const tilt = tiltingSet(bySet, reading.held.turns);
        const line = aggregateLineOfSet(set.number);
        const { rows, made, none, gathered: whole, without, movers } = gathered;
        if (!none) aggregates.push({ line, tilts: [tilt, tilt], rows, made });
        sets.push({ set, line, tilt, others, gathered: whole, none, without, movers });
      }
    }
    if (make) {
      this.selection = selection;
      this.sets = sets;
      this.instances.keepOnly(holders);
      for (const holder of this.kept.keys()) if (!read.has(holder)) this.kept.delete(holder);
      if (!selection && sets.length === 0) {
        this.kept.clear();
        this.manyMade.clear();
      }
    }
    return reading && aggregates.length > 0
      ? { reader: reading.placed, motion: input.motion, aggregates }
      : null;
  }

  /**
   * The instances of a selection of a few features as its rows are drawn now, at the end of a frame
   * (made again when a chunk of them came since the pass ran; null when no sketch moves a row of
   * it): what the frames of those rows are drawn from. The pass takes them in at its next run
   */
  fewNow(input: GatherInput): FewInstances | null {
    const reading = input.many() ? null : readingOf(input, true);
    if (!reading || !this.fewOf(reading, new Set())) return null;
    const made = this.instances.of(SELECTION);
    return made?.buffer ? { made, groups: reading.drawnGroups } : null;
  }

  /**
   * A list as it was read, or the one kept of the same values: what is made from it is made again
   * when its values change only
   */
  private steady<T>(holder: string, what: string, list: readonly T[]): readonly T[] {
    const of = this.keptOf(holder);
    const kept = of.get(what)?.key;
    if (kept && sameValues(kept, list)) return kept as readonly T[];
    of.set(what, { key: list, value: null });
    return list;
  }

  /** A value read for a key, kept until it is read for another one */
  private read<T>(holder: string, what: string, key: readonly unknown[], read: () => T): T {
    const of = this.keptOf(holder);
    const kept = of.get(what);
    if (kept && sameValues(kept.key, key)) return kept.value as T;
    const value = read();
    of.set(what, { key, value });
    return value;
  }

  /** What is kept for a holder */
  private keptOf(holder: string): Map<string, Kept<unknown>> {
    let kept = this.kept.get(holder);
    if (!kept) {
      kept = new Map();
      this.kept.set(holder, kept);
    }
    return kept;
  }

  /** The selection of many features (null when no sketch moves a row of it drawn) */
  private manyOf(reading: Reading): GatheredRows | null {
    const { store, drawnGroups, held, without, frames, make, motion } = reading;
    const groups: Array<[DrawnRowGroup, ArrayLike<number>]> = [];
    let sets = 0;
    for (const entry of drawnGroups.groups) {
      const { selected } = entry;
      if (!selected || !entry.texture || !holdsAny(selected)) continue;
      groups.push([entry, selected]);
      for (let set = 1; set <= MOTION_SETS; set++) {
        if (selected[set] > 0) sets |= held.sets & (1 << set);
      }
    }
    if (groups.length === 0) return null;
    const loose =
      without.size > 0
        ? this.read(SELECTION, 'loose', [without, motion.gatherStates], () => selectedOf(reading))
        : [];
    if (sets === 0 && loose.length === 0) return null;
    const rows: GatherRows[] = [];
    const made: unknown[] = [];
    const read: GroupRows[] = [];
    for (const [entry] of groups) {
      const { group, texture } = entry;
      const instances = make ? frames.framesOf(entry, drawnGroups.rows) : frames.heldOf(group);
      read.push({ entry, without: instances?.without ?? [] });
      // Let go of since they were gathered: they are made again when the pass runs
      const stands = instances ?? this.manyMade.get(group) ?? {};
      if (make) this.manyMade.set(group, stands);
      made.push(stands, texture);
      const buffer = instances?.buffer;
      if (!texture || !instances || !buffer) continue;
      const { data, count, origin, second } = instances;
      rows.push({ group, state: texture, buffer, data, at: 0, count, origin, second });
    }
    const waits = groups.map(([{ waiting }]) => waiting?.changes ?? 0);
    const tilts = this.read(
      SELECTION,
      'tilts',
      [held.turns, motion.gatherStates, ...waits, ...made],
      () => manyTilts(reading, read),
    );
    const atOnce = this.read(SELECTION, 'atOnce', [motion.gatherStates, ...made], () =>
      rowsWith(
        motion,
        read.map(({ entry, without }) => [entry.group, without]),
        boxedBySelection,
      ),
    );
    const { type, ids } = store.getSelection();
    // None of the rows selected has an instance, whatever the other rows of their groups
    const none = countOf(groups.map(([, selected]) => selected)) <= rowsOf(atOnce);
    const gathered = rows.length > 0 && !none;
    return {
      selection: {
        ...{ type, ids, tilts, few: null, gathered, none },
        ...{ without: atOnce, movers: { sets, loose } },
      },
      rows,
      made,
      none,
    };
  }

  /** The selection of a few features (null when no sketch moves a row of it drawn) */
  private fewOf(reading: Reading, holders: Set<string>): GatheredRows | null {
    const { store, drawn, placed, motion, boxes, entries, held } = reading;
    const { type, ids } = store.getSelection();
    if (type === null) return null;
    const key = [
      type,
      ids,
      placed.revision,
      placed.setsGeneration,
      motion.gatherStates,
      ...keyOfGroups(reading),
    ];
    const movedBy = (ref: number, group: RowGroup, row: number): number | null => {
      const waiting = entries.get(group)?.waiting;
      // Drawn from where it was before it was written, moved by its set, until its chunk is written
      if (waiting?.crossed.has(row)) return waiting.get(row) ?? 0;
      return placed.motionOfRow(ref) || (drawn.drawsElsewhereRow(ref) ? 0 : null);
    };
    const few = this.read(SELECTION, 'few', key, () =>
      readFewSelected(
        store,
        { reader: placed, ...boxes },
        (group, row) => framedBySelection(motion.byteOf(group, row)),
        movedBy,
      ),
    );
    if (few.moved.length === 0) return null;
    holders.add(SELECTION);
    // Read again for any write and any sketch: the instances are made again for those of its rows
    const signs = this.read(SELECTION, 'signs', [few], () =>
      this.steady(SELECTION, 'steady', signsOf(reading, few.moved)),
    );
    const list = this.rowsOf(reading, SELECTION, [signs], few.moved);
    const { rows, made, none, gathered } = list;
    const { turns } = held;
    const tilts = [tiltingSet(few.bySet, turns), tiltingSet(few.areasBySet, turns)] as const;
    const without = this.read(SELECTION, 'without', [motion.gatherStates, list.without], () =>
      rowsWith(motion, list.without, framedBySelection),
    );
    const loose = this.read(SELECTION, 'loose', [few, placed.setsGeneration], () =>
      few.moved.filter((ref) => placed.motionOfRow(ref) === 0),
    );
    const movers = { sets: setsOf(few.bySet), loose };
    const selection = { type, ids, tilts, few, gathered, none, without, movers };
    return { selection, rows, made, none };
  }

  /** The rows of a set framed in a color a sketch moves (null for none) */
  private setOf(reading: Reading, moving: MovingSet): GatheredSetRows | null {
    const { placed, without, drawn } = reading;
    const { set, changes, bySet } = moving;
    const holder = holderOf(set);
    // A set put again is another one of the same ID, whose changes are counted from 0 again: each
    // key holds the set with them.
    // The rows without a set are listed again at every write of the document and every move of such
    // a sketch, whatever its rows: those of the set are taken out of them first
    const listed = this.read(holder, 'listed', [set, changes, without], () => {
      const out: number[] = [];
      for (const [group, rows] of without) {
        for (const row of rows) {
          const ref = placed.refOf(group, row);
          if (moving.has(ref) && drawn.drawsElsewhereRow(ref)) out.push(ref);
        }
      }
      return this.steady(holder, 'others', out);
    });
    const key = [set, changes, placed.setsGeneration, listed, ...Array.from(bySet)];
    const refs = this.read(holder, 'refs', key, () =>
      this.steady(holder, 'steady', [...moving.moved(), ...listed]),
    );
    if (refs.length === 0) return null;
    const list = this.rowsOf(reading, holder, [set, changes, listed, refs], refs);
    const { motion } = reading;
    // The pass leaves the hidden rows with an instance out: those without one are left out here
    const atOnce = this.read(holder, 'without', [motion.gatherStates, list.without], () =>
      rowsWith(motion, list.without, (byte) => (byte & ROW_STATE_HIDDEN) === 0),
    );
    return { ...list, without: atOnce, movers: { sets: setsOf(bySet), loose: listed } };
  }

  /**
   * The rows of a holder of instances: its instances, made again when what `signs` holds of its rows
   * changed (lists by their identity, `steady`), or a group its rows are in
   */
  private rowsOf(
    reading: Reading,
    holder: string,
    signs: readonly unknown[],
    refs: readonly number[],
  ): GatheredList {
    const { make, entries } = reading;
    const { instances } = this;
    const from = instances.of(holder)?.from ?? null;
    let kept = instances.heldFor(holder, [...signs, ...keyOfGroups(reading, from)]);
    if (!kept && !make) return { rows: [], made: [{}], none: false, gathered: false, without: [] };
    if (!kept) {
      const { parts, whole } = this.build(reading, holder, refs);
      const groups = whole ? parts.map(({ group }) => group) : null;
      const key = [...signs, ...keyOfGroups(reading, groups)];
      kept = instances.put(holder, key, parts, groups);
    }
    return drawnRowsOf(kept, entries);
  }

  /** Makes the instances of rows, by the groups they are in, and whether each is in a group drawn */
  private build(
    reading: Reading,
    holder: string,
    refs: readonly number[],
  ): { parts: readonly GatherPart[]; whole: boolean } {
    const { placed, entries, drawnGroups } = reading;
    const lists = new Map<RowGroup, number[]>();
    let whole = true;
    for (const ref of refs) {
      const place = placed.placeOf(ref);
      if (!place || !entries.has(place.group)) {
        whole = false;
        continue;
      }
      const list = lists.get(place.group);
      if (list) list.push(place.row);
      else lists.set(place.group, [place.row]);
    }
    const parts: GatherPart[] = [];
    for (const [group, list] of lists) {
      const entry = entries.get(group) as DrawnRowGroup;
      const waiting = waitedRows(entry.waiting, this.instances.before(holder, group));
      const drawnAtOnce = (row: number) => entry.drawnAtOnce(row);
      const built = buildFrameInstancesOf(group, drawnGroups.rows, list, drawnAtOnce, waiting);
      parts.push({ group, built });
    }
    return { parts, whole };
  }

  /** Releases everything it holds on the GPU */
  dispose(): void {
    this.instances.keepOnly(new Set());
    this.kept.clear();
    this.manyMade.clear();
    this.selection = null;
    this.sets = [];
  }
}

/** What the aggregates are read with now (null when no sketch moves a row, or no row is drawn) */
function readingOf(input: GatherInput, make: boolean): Reading | null {
  const { motion } = input;
  const { placed } = motion;
  if (!placed) return null;
  const held = motion.held();
  const without = motion.rowsWithoutSet();
  if (held.sets === 0 && without.size === 0) return null;
  const drawnGroups = input.groups(placed);
  if (!drawnGroups) return null;
  const entries = new Map(drawnGroups.groups.map((entry) => [entry.group, entry]));
  return { ...input, placed, drawnGroups, entries, held, without, make };
}

/**
 * What the instances made of listed rows are made from besides the rows: the groups drawn, or those
 * of `from` alone (a group no longer drawn has no generation)
 */
function keyOfGroups(
  { drawnGroups, entries }: Reading,
  from: readonly RowGroup[] | null = null,
): unknown[] {
  const key: unknown[] = [from ? drawnGroups.framing : drawnGroups.classification];
  for (const group of from ?? entries.keys()) {
    const entry = entries.get(group);
    key.push(group, entry?.generation, entry?.waiting?.changes ?? 0);
  }
  return key;
}

/**
 * What the instance of each of the rows listed is made from, one after the other: its place, its
 * type, its style, its box as placed, and the sketch without a set that moves it with its box in the
 * document, which that sketch moves (the rows written that wait for their chunks are told by their
 * group, `keyOfGroups`)
 */
function signsOf({ placed }: Reading, refs: readonly number[]): readonly unknown[] {
  const signs: unknown[] = [];
  const box = new Float64Array(4);
  for (const ref of refs) {
    const place = placed.placeOf(ref);
    if (!place) continue;
    const { group, row } = place;
    const style = placed.styleNumberOf(group, row);
    signs.push(group, row, placed.typeOf(group, row), style, placed.styleEpochOf(style));
    if (drawnRowBox(placed, group, row, box)) signs.push(...box);
    else signs.push(null);
    const sketch = placed.movingSketchOf(group, row);
    signs.push(sketch);
    if (sketch && placed.documentBoxOf(group, row, box)) signs.push(...box);
  }
  return signs;
}

/** The rows of the instances of a holder the pass draws */
function drawnRowsOf(
  instances: MadeInstances,
  entries: ReadonlyMap<RowGroup, DrawnRowGroup>,
): GatheredList {
  const { parts, buffer, without } = instances;
  const rows: GatherRows[] = [];
  const made: unknown[] = [instances];
  for (const [group, { built, at }] of parts) {
    const state = entries.get(group)?.texture;
    made.push(state);
    if (!state || !buffer) continue;
    const { data, origin, second, count } = built;
    rows.push({ group, state, buffer, data, at, count, origin, second });
  }
  // A group whose state has no texture yet leaves its rows out: the line does not hold them all
  const gathered = rows.length > 0 && rows.length === parts.size;
  return { rows, made, none: parts.size === 0, gathered, without };
}

/** The rows of groups whose byte is as asked (a group with none left out) */
function rowsWith(
  motion: ExtentMotions,
  rows: RowsByGroup,
  holds: (byte: number) => boolean,
): RowsByGroup {
  return rows
    .map(
      ([group, list]) => [group, list.filter((row) => holds(motion.byteOf(group, row)))] as const,
    )
    .filter(([, list]) => list.length > 0);
}

/** How many rows some counts by their sets hold */
function countOf(counts: readonly ArrayLike<number>[]): number {
  let count = 0;
  for (const each of counts) for (let set = 0; set <= MOTION_SETS; set++) count += each[set];
  return count;
}

/** How many rows are listed by their groups */
function rowsOf(rows: RowsByGroup): number {
  return rows.reduce((sum, [, list]) => sum + list.length, 0);
}

/** Whether a count of rows by their sets holds one */
function holdsAny(counts: ArrayLike<number>): boolean {
  for (let set = 0; set <= MOTION_SETS; set++) if (counts[set] > 0) return true;
  return false;
}

/** The sets of motion (bit s for set s) some counts of rows by their sets hold rows of */
function setsOf(counts: ArrayLike<number>): number {
  let sets = 0;
  for (let set = 1; set <= MOTION_SETS; set++) if (counts[set] > 0) sets |= 1 << set;
  return sets;
}

/**
 * A row the box of a selection of many holds that a sketch without a set moves, by its reference:
 * the first found (none when there is none)
 */
function selectedOf({ without, placed, drawn, motion }: Reading): readonly number[] {
  for (const [group, rows] of without) {
    for (const row of rows) {
      if (!boxedBySelection(motion.byteOf(group, row))) continue;
      const ref = placed.refOf(group, row);
      if (drawn.drawsElsewhereRow(ref)) return [ref];
    }
  }
  return [];
}

/** A group of rows with a row selected, and the rows of it without an instance */
interface GroupRows {
  readonly entry: DrawnRowGroup;
  readonly without: readonly number[];
}

/**
 * The sets the two aggregates of a selection of many features lean with: from the rows selected by
 * their sets, counted as the bytes of the rows are written. The box of the features with an area is
 * not drawn apart: it leans with the selection whole, and the rows with an area are not counted
 */
function manyTilts(
  { held, motion }: Reading,
  groups: readonly GroupRows[],
): readonly [number, number] {
  if (held.turns === 0) return [0, 0];
  const all = new Int32Array(MOTION_SETS + 1);
  for (const { entry } of groups) {
    for (let set = 0; set <= MOTION_SETS; set++) all[set] += entry.selected?.[set] ?? 0;
    // A row written that waits for its chunk stands where it was written: its set moves it no more
    for (const [row, set] of entry.waiting ?? []) {
      if (set === 0 || entry.waiting?.crossed.has(row)) continue;
      if (!boxedBySelection(motion.byteOf(entry.group, row))) continue;
      all[set]--;
      all[0]++;
    }
  }
  const whole = tiltingSet(all, held.turns);
  return [whole, whole];
}
