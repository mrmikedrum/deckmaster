// The focus containers (§2.8): a seat's spread and a pile, each a sheet brought nearer. Every card stands square to the
// camera at the table's one mesh size (`S_TABLE`), carried toward the eye until it reads `step` times as large as a card
// square to the camera where it came from (§4.1, "Nearer"): moving in animates distance, never scale. The sheet is the
// largest step at which it fits the room it is given, each caption's tier (then each run the break rules make) starting
// a row of its own as far as the room allows, then paging at its smallest step. The order is the policy's
// (policies/sheet.ts); this only places. Pure.
import type { Projector } from "../projector";
import type { Quad } from "../shape";
import type { CardId, Point, Rect, V3 } from "../types";
import { BREAK_RULES, mayShare } from "./breaks";
import type { BreakRule } from "./breaks";
import type { CaptionKind, PickTarget } from "./contract";
import { CARD, NOTCH } from "./frame";
import type { SheetUnit } from "./policies/sheet";
import { S_TABLE } from "./scale";

/** The steps a sheet tries, largest first: how much larger than a table card where it came from it reads (§4.1). */
export const SHEET_STEPS = [2, 1.8, 1.6, 1.4, 1.2] as const;

/** Tapped prints lean by four degrees. The arranger reserves their full rotated bounds. */
export const PRINT_LEAN = 4;

/** Spacing, design px: between cards across, between rows, and a caption's line (designer §7.2: 24 CSS px, never
 *  scaled down) with the gap under it. */
export const SHEET_GAP = { x: 10, y: 12, caption: 24, under: 4 } as const;

export interface SheetInput {
  /** "spread:<seat>", "pile:<group>". */
  readonly id: string;
  readonly role: "spread" | "pile";
  /** In the policy's order. */
  readonly units: readonly SheetUnit[];
  readonly projector: Projector;
  /** Where the sheet may lie on screen, CSS px. */
  readonly area: Rect;
  /** Chrome on screen inside the area that no card may cover (the prompt in its corner): rows beside it are shorter. */
  readonly keepouts?: readonly Rect[];
  /** The design unit (CSS px per design px). */
  readonly u: number;
  /** How tall a table card square to the camera is on screen where the sheet's cards come from (my field line for mine,
   *  a leaf's front line for theirs), CSS px: the steps' reference. */
  readonly ref: number;
  readonly page: number;
  /** The decision up is choosing cards: an offered card's target selects it. */
  readonly choosing: boolean;
  readonly rules?: readonly BreakRule[];
  /** A printed set's fixed card height, aligned to the near or far edge of its room. */
  readonly prints?: { readonly height: number; readonly near: boolean };
}

export interface SheetPlace {
  readonly key: string;
  /** Its cards, the top first: more than one for a stack of copies. */
  readonly cards: readonly CardId[];
  readonly top: CardId;
  readonly tier: CaptionKind | null;
  readonly offered: boolean;
  /** Its face's middle in the world, and the card's own right and up: square to the camera, untapped. */
  readonly mid: V3;
  readonly right: V3;
  readonly up: V3;
  /** A tapped card lies a notch turned (designer §2), in the room its cell keeps for it. */
  readonly turn: "none" | "notch";
  /** Its face on screen. */
  readonly quad: Quad;
  /** A stack's count and its marker's anchor in the artwork, or null for a single card. */
  readonly count: { readonly n: number; readonly at: Point } | null;
}

export interface SheetCaption {
  readonly kind: CaptionKind;
  /** Its foot-left on screen, CSS px: over the top-left of the first unit under it. */
  readonly at: Point;
  /** Its tier began on an earlier row or page. */
  readonly more: boolean;
}

export interface Sheet {
  readonly id: string;
  readonly role: "spread" | "pile";
  readonly step: number;
  /** The card mesh's scale: the table's, always. */
  readonly scale: number;
  /** How far from the eye the sheet stands, along the camera's axis (world units). */
  readonly depth: number;
  /** This page's places, in order. */
  readonly places: readonly SheetPlace[];
  readonly captions: readonly SheetCaption[];
  /** What this page covers on screen, CSS px: its cards and captions. */
  readonly box: Rect;
  readonly pages: { readonly count: number; readonly current: number; readonly offeredOn: readonly number[] };
  /** In pick precedence, highest first: each place's face. */
  readonly targets: readonly PickTarget[];
  /** How its rows were kept apart: "apart" (every tier and break run), "tiers" (every tier), "some" (as many tiers, then
   *  runs, as the room allows), or "shared". */
  readonly rows: Mode;
}

type Mode = "apart" | "tiers" | "some" | "shared";

interface Row {
  readonly units: SheetUnit[];
  /** Captions in this row: at which unit index each starts. */
  readonly captions: { readonly at: number; readonly kind: CaptionKind; readonly more: boolean }[];
  /** Its top on screen (its caption's line first), and the span across it may use. */
  readonly y: number;
  readonly lo: number;
  readonly hi: number;
  /** How far in from the sheet's left edge its cards start: a tier that began mid-row goes on under its own caption. */
  indent: number;
}

const add = (a: V3, b: V3, k = 1): V3 => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const unit = (a: V3): V3 => {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};

/** The camera's axis (from the eye into the screen) and its focal length in CSS px. */
function lens(proj: Projector): { fwd: V3; f: number } {
  const fwd = cross(proj.up, proj.right);
  const p = add(proj.eye, fwd);
  const f = Math.abs(proj.project(add(p, proj.up, 0.5)).y - proj.project(add(p, proj.up, -0.5)).y);
  return { fwd, f };
}

/** How tall a card of the table's mesh, square to the camera, stands on screen at `at` (CSS px): a sheet's reference. */
export function referenceHeight(proj: Projector, at: V3): number {
  const { fwd, f } = lens(proj);
  return (f * CARD.h * S_TABLE) / Math.max(1e-6, dot(sub(at, proj.eye), fwd));
}

/** The point at screen (x, y) that lies `depth` from the eye along the camera's axis. */
function atDepth(proj: Projector, fwd: V3, x: number, y: number, depth: number): V3 {
  const dir = unit(sub(proj.onTable(x, y, 0), proj.eye));
  return add(proj.eye, dir, depth / Math.max(1e-6, dot(dir, fwd)));
}

interface Geometry {
  readonly h: number;
  readonly w: number;
  /** A tapped card's room: turned a notch, its corners reach wider and taller. */
  readonly turn: number;
  readonly cell: number | null;
  readonly tw: number;
  readonly th: number;
  readonly gx: number;
  readonly gy: number;
  readonly cap: number;
}

function geometry(input: SheetInput, step: number): Geometry {
  const { u } = input, h = step * input.ref, w = CARD.w * h;
  const turn = input.prints ? PRINT_LEAN * Math.PI / 180 : NOTCH;
  const tw = w * Math.cos(turn) + h * Math.sin(turn), th = h * Math.cos(turn) + w * Math.sin(turn);
  const cap = input.role === "spread" ? SHEET_GAP.caption + SHEET_GAP.under * u : 0;
  return { h, w, turn, cell: input.prints ? tw : null, tw, th, gx: SHEET_GAP.x * u, gy: SHEET_GAP.y * u, cap };
}

const cellW = (g: Geometry, x: SheetUnit): number => g.cell ?? (x.tapped ? g.tw : g.w);
const cardsH = (g: Geometry, r: Row): number => (g.cell !== null || r.units.some((x) => x.tapped) ? g.th : g.h);
const rowH = (g: Geometry, r: Row): number => (r.captions.length ? g.cap : 0) + cardsH(g, r);
const rowW = (g: Geometry, r: Row): number => r.units.reduce((t, x) => t + cellW(g, x), 0) + Math.max(0, r.units.length - 1) * g.gx;

/** The span across a row from `top` may use: the area, less the chrome beside it (the prompt in the screen's corner). */
function span(input: SheetInput, g: Geometry, top: number): { lo: number; hi: number } {
  const a = input.area, bottom = top + g.cap + g.th, mid = (a.left + a.right) / 2;
  let lo = a.left, hi = a.right;
  for (const k of input.keepouts ?? [])
    if (k.top < bottom && k.bottom > top) {
      if ((k.left + k.right) / 2 >= mid) hi = Math.min(hi, k.left - g.gx);
      else lo = Math.max(lo, k.right + g.gx);
    }
  return { lo, hi };
}

/** Where a row may break in the policy's sequence (never reordered: a zone keeps its order, what is offered stays first):
 *  before each unit that starts a tier, and before each whose class may not share a row with the one before it. */
function boundaries(units: readonly SheetUnit[], rules: readonly BreakRule[]): { tiers: number[]; runs: number[] } {
  const tiers: number[] = [], runs: number[] = [];
  units.forEach((x, i) => {
    const prev = units[i - 1];
    if (!prev) return;
    if (prev.tier !== x.tier) tiers.push(i);
    else if (!mayShare(prev.cls, x.cls, rules)) runs.push(i);
  });
  return { tiers, runs };
}

/**
 * The units laid in rows from `y0` down, pages where the area ends: a row ends where its span does, and before each unit
 * in `breaks` (a tier's or a run's start). A caption stands over each tier's first unit; a tier going on at a new page's
 * top says so again; a row it wraps onto starts under that tier's caption (`indents`), or says it again where the tier
 * began mid-row and there is no room to start there. `onePage`: give up (null) rather than go past the area's foot.
 */
function pack(input: SheetInput, g: Geometry, units: readonly SheetUnit[], breaks: ReadonlySet<number>, y0: number, onePage: boolean, indents = true): Row[][] | null {
  const foot = input.area.bottom;
  const pages: Row[][] = [];
  let page: Row[] = [], cur: Row | null = null, used = 0, prev: SheetUnit | null = null;
  /** Where the tier being laid began, in from the sheet's left edge: a row it wraps onto starts there. */
  let tierAt = 0;
  const start = (y: number, lead: SheetUnit, goesOnTier: boolean): Row => {
    const goesOn = !page.length && pages.length > 0 && lead.tier !== null && prev?.tier === lead.tier;
    const r: Row = { units: [], captions: goesOn ? [{ at: 0, kind: lead.tier!, more: true }] : [], y, ...span(input, g, y), indent: 0 };
    // (wrapping on the same page: under its caption, where a card still fits there; else from the left edge, saying its
    // caption again if the tier began mid-row, so the row does not read as the tier before it)
    const wraps = goesOnTier && !goesOn && lead.tier !== null && prev?.tier === lead.tier;
    if (wraps && indents && r.hi - r.lo - tierAt >= cellW(g, lead)) r.indent = tierAt;
    else {
      if (wraps && tierAt > 0) r.captions.push({ at: 0, kind: lead.tier!, more: true });
      tierAt = 0;
    }
    page.push(r);
    used = 0;
    return r;
  };
  for (let i = 0; i < units.length; i++) {
    const x = units[i]!, tierStart = !prev || prev.tier !== x.tier;
    const broken = !!cur && cur.units.length > 0 && breaks.has(i);
    const wide = !!cur && cur.units.length > 0 && cur.indent + used + g.gx + cellW(g, x) > cur.hi - cur.lo;
    if (!cur || broken || wide) {
      let y = cur ? cur.y + (input.prints ? g.th : rowH(g, cur)) + g.gy : y0;
      if (cur && (y + g.cap + g.th > foot || (input.prints && page.length >= 2))) {
        if (onePage) return null;
        pages.push(page);
        page = [];
        y = y0;
      }
      // (a row that carries on the tier, whether it wrapped or a break run starts it)
      cur = start(y, x, !tierStart);
    }
    if (tierStart && x.tier) {
      cur.captions.push({ at: cur.units.length, kind: x.tier, more: false });
      tierAt = cur.indent + used + (cur.units.length ? g.gx : 0);
    }
    used += (cur.units.length ? g.gx : 0) + cellW(g, x);
    cur.units.push(x);
    prev = x;
  }
  if (page.length) pages.push(page);
  if (onePage) {
    const last = pages[0]?.at(-1);
    if (last && last.y + rowH(g, last) > foot) return null;
  }
  return pages;
}

/**
 * A sheet: the largest step at which its rows fit the area with every tier and break run on rows of their own ("apart"),
 * then every tier ("tiers"); where none does, as many tier breaks, then run breaks, as still fit at the smallest step
 * ("some": the break stage's rule, a break only where the space has a row for it); else pages at the smallest step, rows
 * kept by tier. Centred in the room it leaves.
 */
export function arrangeSheet(input: SheetInput): Sheet {
  const rules = input.rules ?? BREAK_RULES, a = input.area;
  if (input.prints) {
    const step = input.prints.height / input.ref, g = geometry(input, step);
    const breaks = new Set<number>();
    const oneRow = Math.max(a.top, a.bottom - g.th);
    const twoRows = Math.max(a.top, oneRow - g.th - g.gy);
    const start = !input.prints.near ? a.top
      : pack(input, g, input.units, breaks, oneRow, true) ? oneRow : twoRows;
    const pages = pack(input, g, input.units, breaks, start, false)!.map((rows) => {
      const [first, second] = rows;
      if (!first || !second) return rows;
      const units = [...first.units, ...second.units];
      const capacity = (r: Row): number => Math.floor((r.hi - r.lo + g.gx) / (g.tw + g.gx));
      const split = Math.max(units.length - capacity(second), Math.min(capacity(first), Math.ceil(units.length / 2)));
      return [{ ...first, units: units.slice(0, split) }, { ...second, units: units.slice(split) }];
    });
    return laid(input, step, g, "shared", pages, Math.max(0, Math.min(input.page, pages.length - 1)));
  }
  // (a tier wrapping goes on under its caption where the room allows that too; else from the left edge, rather than page)
  const one = (g: Geometry, units: readonly SheetUnit[], breaks: ReadonlySet<number>): Row[] | null => {
    for (const indents of [true, false]) {
      const top = pack(input, g, units, breaks, a.top, true, indents);
      if (!top) continue;
      if (!top[0]?.length) return [];
      const rows = top[0]!, last = rows.at(-1)!, free = a.bottom - (last.y + rowH(g, last));
      return (free > 0 ? pack(input, g, units, breaks, a.top + free / 2, true, indents)?.[0] : null) ?? rows;
    }
    return null;
  };
  const modes: Mode[] = input.role === "spread" ? ["apart", "tiers"] : ["apart"];
  for (const mode of modes)
    for (const step of SHEET_STEPS) {
      const g = geometry(input, step), units = input.units, b = boundaries(units, rules);
      const rows = one(g, units, new Set(mode === "apart" ? [...b.tiers, ...b.runs] : b.tiers));
      if (rows) return laid(input, step, g, mode, [rows], 0);
    }
  const step = SHEET_STEPS[SHEET_STEPS.length - 1]!, g = geometry(input, step);
  const units = input.units, b = boundaries(units, rules);
  if (one(g, units, new Set())) {
    // As many breaks as still fit, every tier's before any run's, each in order.
    const taken = new Set<number>();
    for (const i of [...b.tiers, ...b.runs]) {
      taken.add(i);
      if (!one(g, units, taken)) taken.delete(i);
    }
    return laid(input, step, g, taken.size ? "some" : "shared", [one(g, units, taken)!], 0);
  }
  const mode: Mode = input.role === "spread" ? "tiers" : "shared", paged = input.units;
  const pages = pack(input, g, paged, new Set(mode === "tiers" ? boundaries(paged, rules).tiers : []), a.top, false)!;
  return laid(input, step, g, mode, pages, Math.max(0, Math.min(pages.length - 1, input.page)));
}

function laid(input: SheetInput, step: number, g: Geometry, mode: Mode, pages: readonly (readonly Row[])[], current: number): Sheet {
  const proj = input.projector, { fwd, f } = lens(proj), depth = (f * CARD.h * S_TABLE) / g.h;
  const rows = pages[current] ?? [];
  const a = input.area, mid = (a.left + a.right) / 2;
  const widest = Math.max(0, ...rows.map((r) => r.indent + rowW(g, r)));
  // Keep print columns aligned even when the lower row sits beside the prompt.
  const lo = Math.max(a.left, ...rows.map((r) => r.lo));
  const hi = Math.min(a.right, ...rows.map((r) => r.hi - rowW(g, r)));
  const left = (r: Row): number => {
    const w = rowW(g, r);
    if (input.prints && lo <= hi) return Math.max(lo, Math.min(hi, mid - widest / 2));
    if (input.role === "pile" && !input.prints) return Math.max(r.lo, Math.min(r.hi - w, (r.lo + r.hi) / 2 - w / 2));
    return Math.max(r.lo, Math.min(r.hi - w - r.indent, mid - widest / 2)) + r.indent;
  };
  const places: SheetPlace[] = [], captions: SheetCaption[] = [];
  const c = Math.cos(-g.turn), s = Math.sin(-g.turn);
  for (const r of rows) {
    const top = r.y + (r.captions.length ? g.cap : 0), ch = cardsH(g, r);
    let x = left(r);
    const xs: number[] = [];
    for (const u of r.units) {
      xs.push(x);
      x += cellW(g, u) + g.gx;
    }
    for (const cap of r.captions) captions.push({ kind: cap.kind, at: { x: xs[cap.at]! + (cellW(g, r.units[cap.at]!) - g.w) / 2, y: top }, more: cap.more });
    r.units.forEach((u, i) => {
      const cx = xs[i]! + cellW(g, u) / 2, cy = top + ch / 2;
      // (a notch turns it clockwise as I see it: its right edge goes down)
      const k = u.tapped;
      const pt = (dx: number, dy: number): Point => ({ x: cx + (k ? dx * c - dy * s : dx), y: cy - (k ? dx * s + dy * c : dy) });
      const hw = g.w / 2, hh = g.h / 2;
      const quad: Quad = [pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)];
      places.push({
        key: u.key,
        cards: u.cards,
        top: u.cards[0]!,
        tier: u.tier,
        offered: u.offered,
        mid: atDepth(proj, fwd, cx, cy, depth),
        right: proj.right,
        up: proj.up,
        turn: k ? "notch" : "none",
        quad,
        count: u.cards.length > 1 ? { n: u.cards.length, at: pt(hw, -0.36 * hh) } : null,
      });
    });
  }
  const xs = [...places.flatMap((p) => p.quad.map((q) => q.x)), ...captions.map((k) => k.at.x)];
  const ys = [...places.flatMap((p) => p.quad.map((q) => q.y)), ...captions.map((k) => k.at.y - SHEET_GAP.caption)];
  const box = xs.length ? { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) } : { left: mid, top: a.top, right: mid, bottom: a.top };
  const offeredOn = pages.flatMap((p, i) => (i !== current && p.some((r) => r.units.some((x) => x.offered)) ? [i] : []));
  const targets: PickTarget[] = places
    .map((p, i): PickTarget => ({ id: `card:${p.top}`, piece: p.key, region: p.quad, order: i, members: p.cards, action: input.choosing && p.offered ? { select: p.top } : { inspect: p.top } }))
    .reverse();
  return { id: input.id, role: input.role, step, scale: S_TABLE, depth, places, captions, box, pages: { count: pages.length, current, offeredOn }, targets, rows: mode };
}
