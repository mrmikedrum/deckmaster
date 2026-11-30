// The gathering (§2.8, `clash`): combat as one picture. In the clash (a focus: I am attacked, my attackers are blocked,
// or a fight between opponents whose duels do not fit the middle) every fighter leaves its place and stands upright on a plane carried toward
// the eye, over the shade, between the plaques and my field row (never on it). All attackers stand in one rank across,
// in the order they stood, grouped into wings by what they attack; a blocker stands on its controller's side of its
// attacker (mine below, an opponent's above), toe to toe with it, so a fight at me is attackers over blockers, my attack
// is my attackers under theirs, and an attack on me and an opponent at once is three rows. An unblocked attacker's slot
// (on its defender's side) is empty: the chrome brands it with the attacker's power. One tier: the largest step at which
// every column fits; past that the rest wait in one "more" column. In the table form, unblocked attackers fight from
// their places, lit (the scene) and laned; each blocked fight stands as a duel in a row across the middle, at table
// size (the attacker, then its blockers), in the room the parted mats open (`planTable`). Pure.
import type { Reservations } from "../reservations";
import { fightUnits, fighters } from "../combat";
import type { CombatPairs } from "../combat";
import type { Projector } from "../projector";
import type { SeatPlan, Unit, UnitId } from "../seat";
import { bounds, seatShapes } from "../shape";
import type { Quad } from "../shape";
import { CH, CW } from "../geometry";
import type { CardId, Point, SeatId, V3 } from "../types";
import { S_TABLE } from "./scale";
import { LEAN } from "./frame";

/** How the combat is shown: the clash (a focus over the shaded table), or the table form (fighters at home). */
export type CombatForm = "clash" | "table";

/** What a defender is: a player, or a planeswalker (or battle) by its card. */
export type Defender = { readonly seat: SeatId } | { readonly card: CardId };

export interface GatherInput {
  readonly combat: CombatPairs;
  readonly plans: readonly SeatPlan[];
  readonly perspective: SeatId;
  readonly projector: Projector;
  readonly reserve: Reservations;
  readonly u: number;
  readonly form: CombatForm;
  /** My field row's tops on screen (px): the clash ends above it. */
  readonly fieldTop: number;
  /** A card's current power (null: none known). */
  readonly power: (id: CardId) => number | null;
  /** A card's look key: unblocked attackers alike in every fact share a column (`twins`). */
  readonly twin?: (id: CardId) => string;
  /** Attackers that have had a blocker this combat (one whose blockers left stays blocked). */
  readonly blocked?: ReadonlySet<CardId>;
  /** The attackers' order kept from the combat's first clash (where they stood then); others follow where they stand. */
  readonly order?: readonly CardId[];
  /** Whether a card is tapped (a fighter taken out of a summary). */
  readonly tapped: (id: CardId) => boolean;
  /** An attachment's host at rest, including attachments on attachments. */
  readonly attachedTo?: ReadonlyMap<CardId, CardId>;
  /** In the table form, stand each blocked attacker and its blockers as a duel in a row across the middle: their feet
   *  at screen height `foot` (px), the row centred on `mid`. The caller parts the mats so the row has room. */
  readonly duels?: { readonly foot: number; readonly mid: number };
}

/** One attacker (or a stack of twins) and its slot. Screen px. */
export interface ClashColumn {
  /** The attacker's unit (the twins' first). */
  readonly unit: UnitId;
  readonly attackers: readonly CardId[];
  readonly blockers: readonly CardId[];
  /** Its x on screen, and its width. */
  readonly x: number;
  readonly w: number;
  /** The empty slot where its blocker would stand (an unblocked attacker's brand), or null when blocked. */
  readonly slot: Quad | null;
  /** Where the attacker and its blockers meet (the clasp), when blocked. */
  readonly clasp: Point | null;
  /** The attackers' current power, summed (an unblocked column's figure). */
  readonly power: number;
  readonly blocked: boolean;
}

export interface ClashWing {
  /** Whose attack. */
  readonly attacker: SeatId;
  readonly defender: Defender;
  /** The player who defends (a planeswalker's controller). */
  readonly defenderSeat: SeatId | null;
  /** The wing's middle and top on screen: the plaque stands centred over it. */
  readonly plaque: Point;
  readonly w: number;
  /** The summed power of its unblocked attackers. */
  readonly unblocked: number;
  readonly columns: readonly ClashColumn[];
  /** An attacked planeswalker standing at the end of its wing: its unit, and its top middle on screen (its tally). */
  readonly walker?: { readonly unit: UnitId; readonly card: CardId; readonly x: number; readonly top: number };
  /** Where a planeswalker's tally stands when its wing waits whole in "more" (over that column), so it is never lost. */
  readonly tallyAt?: Point;
}

export interface Gathering {
  /** The seats with their fighters moved into the clash (`fighting`); in the table form, unchanged. */
  readonly plans: SeatPlan[];
  readonly form: CombatForm;
  /** The clash's area on screen (px), when it is up. */
  readonly area: { readonly l: number; readonly r: number; readonly t: number; readonly b: number } | null;
  /** What the picture covers on screen (px): its columns and slots, from the top row's tops to the bottom row's feet. */
  readonly extent: { readonly l: number; readonly t: number; readonly r: number; readonly b: number } | null;
  /** The step it stands at: how much nearer than the table (1: the table form). */
  readonly step: number;
  /** Every wing, in order (also in the table form: the plates' tallies read them; columns then carry no geometry). */
  readonly wings: readonly ClashWing[];
  /** Fighters with no column (past the one tier): they wait on their pages, counted by the "more" column. */
  readonly more: readonly CardId[];
  /** The "more" column's place on screen, when there is one. */
  readonly moreAt: Quad | null;
  /** It is a focus (the clash is up): drawn over the shaded table. */
  readonly focus: boolean;
  /** Fighters that fight from their pages (the table form, or no room). */
  readonly left: readonly CardId[];
  /** The duels' row on screen (px), when the table form stands blocked fights in the middle. */
  readonly duels: { readonly l: number; readonly r: number; readonly t: number; readonly b: number } | null;
}

/** The steps a clash tries, largest first (one tier at each). */
export const CLASH_STEPS = [1.8, 1.6, 1.5, 1.3, 1.2, 1.1] as const;
/** Duels in the middle, design px: the space between an attacker and its blockers (the clasp sits on it), and between
 *  two duels. */
export const DUEL = { inside: 6, apart: 18 } as const;
/** The duels' row, design px: its feet this far above my field row's tops (as the clash stops: `CLASH.foot`), and its
 *  tops at least this far under every opponent's feet. */
export const DUEL_ROW = { foot: 6, clear: 3 } as const;
/** A table card standing in a duel: square across the table, leaning back from the normal as a leaf's do. */
const TABLE_RIGHT: V3 = { x: 1, y: 0, z: 0 };
const LEANING: V3 = { x: 0, y: Math.cos(LEAN), z: -Math.sin(LEAN) };
/** The clash's area, design px: its top (under the plaques), and how far above my field row it stops. */
export const CLASH = { top: 88, plaqueTop: 58, plaqueH: 22, foot: 8, gap: 10, columnGap: 14, wingGap: 64, maxColumns: 13, wingMin: 320 } as const;

interface Formation {
  readonly ks: Unit[];
  readonly from: SeatId;
  readonly bs: Unit[];
  readonly defender: Defender;
  readonly defSeat: SeatId | null;
  readonly blocked: boolean;
}

const add = (a: V3, b: V3, k: number): V3 => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });
const defKey = (d: Defender): string => ("seat" in d ? `s${d.seat}` : `c${d.card}`);

/** Which form a combat takes by itself: the clash when I am attacked or my attackers are blocked (now, or by Forge's
 *  verdict after their blockers left: `blocked`); the table form otherwise, a fight between opponents included (its
 *  blocked fights stand as duels in the parted middle; `planTable` raises the clash when they do not fit). */
export function combatFormOf(combat: CombatPairs | null, perspective: SeatId, seatOf: (card: CardId) => SeatId | undefined, blocked: ReadonlySet<CardId> = new Set()): CombatForm {
  if (!combat || !combat.attacks.length) return "table";
  const atMe = combat.attacks.some((a) => ("seat" in a.defender ? a.defender.seat : (a.defending ?? seatOf(a.defender.card))) === perspective);
  const mineBlocked = combat.attacks.some((a) => seatOf(a.attacker) === perspective && (blocked.has(a.attacker) || combat.blocks.some((b) => b.attacker === a.attacker)));
  return atMe || mineBlocked ? "clash" : "table";
}

export function gathering(input: GatherInput): Gathering {
  const { combat, plans, projector: proj, perspective, u } = input;
  const want = fighters(combat);
  const units = fightUnits(plans, want);
  const seatOf = (card: CardId) => plans.find((p) => p.units.some((un) => un.members.includes(card) || un.dressing.includes(card)))?.seat;
  const clash = input.form === "clash";
  const duelling = !clash && !!input.duels;
  // A fighter (or an attacked planeswalker) held in a unit of several (a pile, the engine's entry summary) stands in the
  // clash as its own.
  const attacked = new Set(combat.attacks.flatMap((a) => ("card" in a.defender ? [a.defender.card] : [])));
  const walkerUnits = new Map<CardId, { unit: Unit; seat: SeatId }>();
  const carved = new Map<UnitId, { readonly from: UnitId; readonly seat: SeatId }>();
  if (clash || duelling)
    for (const id of [...want, ...(clash ? attacked : [])])
      for (const p of plans) {
        const walker = attacked.has(id) && !want.has(id);
        const own = p.units.find((un) => un.members.length === 1 && un.members[0] === id);
        if (walker && own) walkerUnits.set(id, { unit: own, seat: p.seat });
        const holder = own ? undefined : p.units.find((un) => un.members.length > 1 && un.members.includes(id));
        if (!holder) continue;
        const dressing = holder.dressing.filter((d) => input.attachedTo?.get(d) === id);
        const unit: Unit = { id: `fight:${id}`, role: walker ? "walker" : "creature", kind: "card", members: [id], dressing, top: id, title: null, mixed: false, acting: true, tapped: input.tapped(id), placement: holder.placement };
        if (walker) walkerUnits.set(id, { unit, seat: p.seat });
        else units.set(id, { unit, seat: p.seat });
        carved.set(unit.id, { from: holder.id, seat: p.seat });
      }
  const none: Gathering = { plans: [...plans], form: input.form, area: null, extent: null, step: 1, wings: [], more: [], moreAt: null, focus: false, left: [...want], duels: null };
  if (!units.size) return none;
  const powerOf = (un: Unit) => un.members.reduce((t, id) => t + (want.has(id) ? Math.max(0, input.power(id) ?? 0) : 0), 0);

  // Formations: one per attacking unit, its blockers' units with it.
  const forms: Formation[] = [];
  for (const a of combat.attacks) {
    const f = units.get(a.attacker);
    if (!f) continue;
    let fm = forms.find((x) => x.ks.includes(f.unit));
    if (!fm) {
      const defSeat = "seat" in a.defender ? a.defender.seat : (a.defending ?? seatOf(a.defender.card) ?? null);
      const blocked = combat.blocks.some((b) => b.attacker === a.attacker) || !!input.blocked?.has(a.attacker);
      forms.push((fm = { ks: [f.unit], from: f.seat, bs: [], defender: a.defender, defSeat, blocked }));
    }
    for (const b of combat.blocks)
      if (b.attacker === a.attacker) {
        const fb = units.get(b.blocker);
        if (fb && !fm.ks.includes(fb.unit) && !forms.some((x) => x.bs.includes(fb.unit)) && !fm.bs.includes(fb.unit)) fm.bs.push(fb.unit);
      }
  }
  if (!forms.length) return none;
  // In the order they stood; wings by defender: mine first, then the defenders' plates left to right (the seats' order),
  // a planeswalker's after its controller's.
  const stood = (un: Unit): number => proj.project(un.placement.pos).x;
  const order = plans.map((p) => p.seat);
  const rank = (f: Formation) => {
    const s = f.defSeat === null ? order.length : (order.indexOf(f.defSeat) + order.length) % order.length;
    return s * 2 + ("card" in f.defender ? 1 : 0);
  };
  const kept0 = (f: Formation): number => {
    const i = input.order?.indexOf(f.ks[0]!.top) ?? -1;
    return i < 0 ? Infinity : i;
  };
  forms.sort((x, y) => rank(x) - rank(y) || defKey(x.defender).localeCompare(defKey(y.defender)) || kept0(x) - kept0(y) || stood(x.ks[0]!) - stood(y.ks[0]!) || (x.ks[0]!.id < y.ks[0]!.id ? -1 : 1));
  // Twins: unblocked attackers alike (the same look, the same defender) share one column, a stack with its count.
  if (input.twin) {
    const twin = input.twin;
    for (let i = 0; i < forms.length; i++) {
      const f = forms[i]!;
      if (f.blocked || f.bs.length || f.ks.length !== 1 || f.ks[0]!.members.length !== 1) continue;
      const key = twin(f.ks[0]!.top);
      for (let j = i + 1; j < forms.length; j++) {
        const g = forms[j]!;
        if (g.blocked || g.bs.length || g.ks.length !== 1 || g.ks[0]!.members.length !== 1 || defKey(g.defender) !== defKey(f.defender)) continue;
        if (twin(g.ks[0]!.top) !== key) continue;
        f.ks.push(g.ks[0]!);
        forms.splice(j--, 1);
      }
    }
  }
  // An attacked planeswalker leaves its page for the end of its wing (when it is a unit of its own).
  const walkers = new Map<string, { unit: Unit; seat: SeatId }>();
  for (const [card, w] of walkerUnits) walkers.set(`c${card}`, w);
  const wingsOf = (fs: readonly Formation[]) => {
    const out: { key: string; fs: Formation[] }[] = [];
    for (const f of fs) {
      const k = `${f.from}>${defKey(f.defender)}`, w = out.at(-1);
      if (w && w.key === k) w.fs.push(f);
      else out.push({ key: k, fs: [f] });
    }
    return out;
  };
  const tableWings = (): ClashWing[] =>
    wingsOf(forms).map((w) => ({
      attacker: w.fs[0]!.from,
      defender: w.fs[0]!.defender,
      defenderSeat: w.fs[0]!.defSeat,
      plaque: { x: 0, y: 0 },
      w: 0,
      unblocked: w.fs.filter((f) => !f.blocked).reduce((t, f) => t + f.ks.reduce((s, k) => s + powerOf(k), 0), 0),
      columns: w.fs.map((f) => ({ unit: f.ks[0]!.id, attackers: f.ks.flatMap((k) => k.members), blockers: f.bs.flatMap((b) => b.members), x: 0, w: 0, slot: null, clasp: null, power: f.ks.reduce((s, k) => s + powerOf(k), 0), blocked: f.blocked })),
    }));
  if (!clash && !input.duels) return { ...none, wings: tableWings() };
  /** Fighters moved to their places: they leave the units that held them, and stand there (`fighting`). */
  const settle = (placed: ReadonlyMap<UnitId, V3>, upright: boolean): SeatPlan[] => {
    // In the clash a fighter stands upright, square to the eye; in a duel it stands from the table as every table card
    // does (leaning back, a tapped one turned a quarter in its own plane).
    const standing = (un: Unit): Unit => {
      const { turn: _turn, ...rest } = un;
      void _turn;
      return upright
        ? { ...rest, tapped: false, fighting: true, placement: { pos: placed.get(un.id)!, scale: S_TABLE, posture: "stand" as const } }
        : { ...rest, fighting: true, placement: { pos: placed.get(un.id)!, scale: S_TABLE, posture: "stand" as const, frame: { right: TABLE_RIGHT, up: LEANING } } };
    };
    return plans.map((p) => {
      const out = [...units.values(), ...walkerUnits.values()].filter((f) => f.seat === p.seat && carved.has(f.unit.id) && placed.has(f.unit.id)).map((f) => f.unit);
      if (!out.length && !p.units.some((un) => placed.has(un.id))) return p;
      // the carved fighters leave the units that held them (an emptied one is gone)
      const gone = new Map<UnitId, Set<CardId>>();
      for (const un of out) {
        const from = carved.get(un.id)!.from;
        gone.set(from, new Set([...(gone.get(from) ?? []), un.top, ...un.dressing]));
      }
      const units2: Unit[] = [];
      for (const un of p.units) {
        const gn = gone.get(un.id);
        if (!gn) units2.push(placed.has(un.id) ? standing(un) : un);
        else {
          const members = un.members.filter((id) => !gn.has(id));
          if (members.length) {
            const dressing = un.dressing.filter((id) => !gn.has(id));
            const reach = un.reach?.filter((id) => !gn.has(id));
            units2.push({ ...un, members, dressing, ...(reach ? { reach } : {}), top: gn.has(un.top) ? members[0]! : un.top, title: un.kind === "summary" ? `All ${members.length}` : un.title });
          }
        }
      }
      units2.push(...out.map(standing));
      const home = new Map(p.home);
      for (const un of out) for (const id of [...un.members, ...un.dressing]) home.set(id, un.id);
      return { ...p, units: units2, home };
    });
  };
  if (!clash) {
    // The table form: blocked fights stand as duels in a row across the middle, at table size: the attacker, then its
    // blockers, each duel apart from the next; unblocked attackers stay home (laned).
    const d = input.duels!, wings0 = tableWings();
    const duels = forms.filter((f) => f.bs.length > 0);
    if (!duels.length) return { ...none, wings: wings0 };
    // A duel's cards stand from the table, leaning back as the leaves' do. On the table posture stays fact: a tapped
    // fighter is turned a quarter, so its place is a card's height wide.
    const foot0 = proj.onTable(d.mid, d.foot, 0), corner = (a: number, b: number) => proj.project(add(add(foot0, TABLE_RIGHT, a * CW * S_TABLE), LEANING, b * CH * S_TABLE));
    const one = { w: corner(0.5, 0).x - corner(-0.5, 0).x, h: corner(0, 0).y - corner(0, 1).y }, inside = DUEL.inside * u, apart = DUEL.apart * u;
    const wide = (un: Unit): number => (un.tapped ? (one.w * CH) / CW : one.w);
    const widths = duels.map((f) => [...f.ks, ...f.bs].reduce((t, un) => t + wide(un), 0) + (f.ks.length + f.bs.length - 1) * inside);
    const total = widths.reduce((t, w) => t + w, 0) + apart * (duels.length - 1);
    let x = d.mid - total / 2;
    const placedD = new Map<UnitId, V3>(), cols = new Map<UnitId, { x: number; w: number; clasp: Point }>();
    duels.forEach((f, i) => {
      const x0 = x;
      [...f.ks, ...f.bs].forEach((un, j) => {
        placedD.set(un.id, proj.onTable(x + wide(un) / 2, d.foot, 0));
        x += wide(un) + inside;
        if (j === f.ks.length - 1) cols.set(f.ks[0]!.id, { x: x0 + widths[i]! / 2, w: widths[i]!, clasp: { x: x - inside / 2, y: d.foot - one.h / 2 } });
      });
      x = x0 + widths[i]! + apart;
    });
    const wings = wings0.map((w) => ({ ...w, columns: w.columns.map((c) => (cols.has(c.unit) ? { ...c, ...cols.get(c.unit)! } : c)) }));
    const inside2 = new Set(duels.flatMap((f) => [...f.ks, ...f.bs]).flatMap((un) => un.members));
    return { ...none, plans: settle(placedD, false), wings, left: [...want].filter((id) => !inside2.has(id)), duels: { l: d.mid - total / 2, r: d.mid + total / 2, t: d.foot - one.h, b: d.foot } };
  }

  // The area: under the plaques, above my field row, inside the safe area.
  const safe = input.reserve.safe;
  const area = { l: safe.left + 16 * u, r: safe.right - 16 * u, t: safe.top + CLASH.top * u, b: Math.min(input.fieldTop, safe.bottom) - CLASH.foot * u };
  // The rows, top to bottom: an opponent's blockers (far), the attackers, mine (near). A row is there when a wing's
  // defender is on that side (its slot is there, blocked or not).
  const nearRow = forms.some((f) => f.defSeat === perspective) || forms.some((f) => f.bs.some((b) => units.get(b.top)?.seat === perspective));
  const farRow = forms.some((f) => f.defSeat !== perspective) || forms.some((f) => f.bs.some((b) => units.get(b.top)?.seat !== perspective));
  const side = (f: Formation): "near" | "far" => (f.defSeat === perspective ? "near" : "far");
  const blockSide = (b: Unit): "near" | "far" => (units.get(b.top)?.seat === perspective ? "near" : "far");

  const planeAt = (step: number): number => {
    const c = proj.onTable((area.l + area.r) / 2, (area.t + area.b) / 2, 0), e = proj.eye;
    return e.y + (c.y - e.y) / step;
  };
  const cx0 = (area.l + area.r) / 2;
  /** On the plane at height h: a card's width and height on screen with its foot at screen height y (upright). */
  const measure = (h: number) => {
    const wide = (y: number): number => {
      const c = proj.onTable(cx0, y, h);
      return Math.abs(proj.project(add(c, proj.right, (CW * S_TABLE) / 2)).x - proj.project(add(c, proj.right, (-CW * S_TABLE) / 2)).x);
    };
    const tall = (y: number): number => {
      const c = proj.onTable(cx0, y, h), up = { x: 0, y: Math.cos(proj.pitch), z: -Math.sin(proj.pitch) };
      return Math.abs(proj.project(c).y - proj.project(add(c, up, CH * S_TABLE)).y);
    };
    return { wide, tall };
  };
  interface Laid {
    readonly step: number;
    readonly h: number;
    readonly feet: { readonly far: number; readonly atk: number; readonly near: number };
    readonly m: ReturnType<typeof measure>;
  }
  const g = CLASH.gap * u;
  /** The rows' feet at a step, or null when they do not fit the area's height. */
  const rows = (step: number): Laid | null => {
    const h = planeAt(step), m = measure(h);
    let y = area.b;
    const near = y;
    if (nearRow) y = y - m.tall(y) - g;
    const atk = y;
    y = y - m.tall(y);
    const far = y - g;
    if (farRow) y = far - m.tall(far) - 14 * u; // a far row allows one attachment strip over it
    return y >= area.t - 2 * u ? { step, h, feet: { far, atk, near }, m } : null;
  };
  /** A column's width at a layout: its widest row. */
  const span = (l: Laid, f: Formation): number => {
    const { m, feet } = l;
    const atkW = m.wide(feet.atk) * (1 + 0.12 * (f.ks.length > 1 ? 1 : 0));
    const slots = { near: 0, far: 0 };
    for (const b of f.bs) slots[blockSide(b)] += m.wide(feet[blockSide(b)]) + (slots[blockSide(b)] ? g : 0);
    const own = slots[side(f)] || m.wide(feet[side(f)]);
    return Math.max(atkW, own, slots.near, slots.far);
  };
  /** The width a wing's planeswalker adds at its end (on its controller's side). */
  const walkerSpan = (l: Laid, d: Defender): number => {
    const wk = walkers.get(defKey(d));
    return wk ? CLASH.columnGap * u + l.m.wide(l.feet[wk.seat === perspective ? "near" : "far"]) : 0;
  };
  /** A wing's columns' width, and the width it takes: with more than one wing, at least a plaque wide (`wingMin`), so
   *  each plaque stands over its own wing. */
  const colsWidth = (l: Laid, w: { fs: readonly Formation[] }): number =>
    w.fs.reduce((s, f) => s + span(l, f), 0) + CLASH.columnGap * u * (w.fs.length - 1) + walkerSpan(l, w.fs[0]!.defender);
  const wingWidth = (l: Laid, w: { fs: readonly Formation[] }, n: number): number => Math.max(colsWidth(l, w), n > 1 ? CLASH.wingMin * u : 0);
  const widthOf = (l: Laid, fs: readonly Formation[], extra = 0): number => {
    const ws = wingsOf(fs);
    return ws.reduce((t, w) => t + wingWidth(l, w, ws.length), 0) + CLASH.wingGap * u * (ws.length - 1) + extra;
  };
  let laid: Laid | null = null, kept = forms, more: Formation[] = [];
  for (const step of CLASH_STEPS) {
    const l = rows(step);
    if (l && forms.length <= CLASH.maxColumns && widthOf(l, forms) <= area.r - area.l) {
      laid = l;
      break;
    }
  }
  if (!laid) {
    // Past one tier at the smallest step: as many columns as fit, then one "more" column for the rest.
    const l = rows(CLASH_STEPS.at(-1)!) ?? rows(1);
    if (!l) return { ...none, wings: tableWings() };
    laid = l;
    const extra = l.m.wide(l.feet.atk) + CLASH.wingGap * u;
    let n = Math.min(forms.length - 1, CLASH.maxColumns - 1);
    while (n > 0 && widthOf(l, forms.slice(0, n), extra) > area.r - area.l) n--;
    kept = forms.slice(0, n);
    more = forms.slice(n);
  }
  const { m, feet, h } = laid;
  const at = (sx: number, sy: number) => proj.onTable(sx, sy, h);
  const placed = new Map<string, V3>();
  const quadAt = (x: number, foot: number, w: number, tall: number): Quad => [
    { x: x - w / 2, y: foot - tall },
    { x: x + w / 2, y: foot - tall },
    { x: x + w / 2, y: foot },
    { x: x - w / 2, y: foot },
  ];
  const width = widthOf(laid, kept, more.length ? m.wide(feet.atk) + CLASH.wingGap * u : 0);
  const visible = wingsOf(kept);
  const left = cx0 - width / 2;
  let x = left;
  if (kept.length >= 4 && !more.length) {
    // Slide a wide formation as a unit so it takes the least room over the cards still on their pages.
    const occupied = plans.filter((p) => p.seat !== perspective).flatMap((p) => seatShapes(proj, p, false))
      .filter((s) => s.kind !== "plate" && !s.members.every((id) => want.has(id) || attacked.has(id)))
      .map((s) => bounds(s.face));
    const covers: ReturnType<typeof bounds>[] = [];
    const cover = (x: number, y: number, w: number) => covers.push(bounds(quadAt(x, y, w, m.tall(y))));
    let at = left;
    for (const w of visible) {
      const ww = wingWidth(laid, w, visible.length), start = at;
      at += (ww - colsWidth(laid, w)) / 2;
      for (const f of w.fs) {
        const sw = span(laid, f), mid = at + sw / 2;
        cover(mid, feet.atk, m.wide(feet.atk));
        for (const row of ["near", "far"] as const) {
          const n = f.bs.filter((b) => blockSide(b) === row).length;
          if (n) cover(mid, feet[row], n * m.wide(feet[row]) + (n - 1) * g);
        }
        at += sw + CLASH.columnGap * u;
      }
      at = start + ww + CLASH.wingGap * u;
    }
    const score = (dx: number) => occupied.reduce((sum, b) => sum + covers.reduce((loss, c) => {
      const overlap = Math.max(0, Math.min(b.r, c.r + dx) - Math.max(b.l, c.l + dx)) * Math.max(0, Math.min(b.b, c.b) - Math.max(b.t, c.t));
      return loss + overlap / ((b.r - b.l) * (b.b - b.t));
    }, 0), 0);
    let best = score(0);
    for (let d = 8 * u; left - d >= area.l || left + d + width <= area.r; d += 8 * u)
      for (const dx of [-d, d]) {
        if (left + dx < area.l || left + dx + width > area.r) continue;
        const loss = score(dx) + 0.003 * d / u;
        if (loss < best) [best, x] = [loss, left + dx];
      }
  }
  // Each wing's total counts every one of its attackers, those waiting in "more" too.
  const wingKey = (f: Formation) => `${f.from}>${defKey(f.defender)}`;
  const totals = new Map<string, number>();
  for (const f of forms) totals.set(wingKey(f), (totals.get(wingKey(f)) ?? 0) + (f.blocked ? 0 : f.ks.reduce((s, k) => s + powerOf(k), 0)));
  const plaqueY = (top: number) => Math.min(top, safe.top + (CLASH.plaqueTop + CLASH.plaqueH / 2) * u);
  const wings: ClashWing[] = [];
  for (const w of visible) {
    const x0 = x, columns: ClashColumn[] = [];
    const ww0 = wingWidth(laid, w, visible.length);
    x += (ww0 - colsWidth(laid, w)) / 2;
    w.fs.forEach((f, i) => {
      if (i) x += CLASH.columnGap * u;
      const sw = span(laid, f), cx = x + sw / 2;
      // twins: a small stack, each a little up and right of the one under it
      f.ks.forEach((k, j) => placed.set(k.id, at(cx + j * 0.06 * m.wide(feet.atk), feet.atk - j * 0.04 * m.tall(feet.atk))));
      const bys = { near: f.bs.filter((b) => blockSide(b) === "near"), far: f.bs.filter((b) => blockSide(b) === "far") };
      for (const s of ["near", "far"] as const) {
        const bw = m.wide(feet[s]), tot = bys[s].length * bw + g * Math.max(0, bys[s].length - 1);
        bys[s].forEach((b, j) => placed.set(b.id, at(cx - tot / 2 + bw / 2 + j * (bw + g), feet[s])));
      }
      const own = side(f), sy = feet[own];
      const slot = !f.blocked ? quadAt(cx, sy, m.wide(sy), m.tall(sy)) : null;
      const clasp = f.blocked ? { x: cx, y: own === "near" ? feet.atk + g / 2 : feet.far + g / 2 } : null;
      columns.push({ unit: f.ks[0]!.id, attackers: f.ks.flatMap((k) => k.members), blockers: f.bs.flatMap((b) => b.members), x: cx, w: sw, slot, clasp, power: f.ks.reduce((s, k) => s + powerOf(k), 0), blocked: f.blocked });
      x += sw;
    });
    const wk = walkers.get(defKey(w.fs[0]!.defender));
    let walker: ClashWing["walker"];
    if (wk) {
      const row = wk.seat === perspective ? "near" : "far", ww = m.wide(feet[row]);
      x += CLASH.columnGap * u;
      placed.set(wk.unit.id, at(x + ww / 2, feet[row]));
      walker = { unit: wk.unit.id, card: wk.unit.top, x: x + ww / 2, top: feet[row] - m.tall(feet[row]) };
      x += ww;
    }
    x = x0 + ww0;
    const top = (farRow ? feet.far - m.tall(feet.far) : feet.atk - m.tall(feet.atk)) - 6 * u;
    wings.push({
      attacker: w.fs[0]!.from,
      defender: w.fs[0]!.defender,
      defenderSeat: w.fs[0]!.defSeat,
      plaque: { x: (x0 + x) / 2, y: plaqueY(top) },
      w: x - x0,
      unblocked: totals.get(w.key) ?? 0,
      columns,
      ...(walker ? { walker } : {}),
    });
    x += CLASH.wingGap * u;
  }
  const moreAt = more.length ? quadAt(x + m.wide(feet.atk) / 2, feet.atk, m.wide(feet.atk), m.tall(feet.atk)) : null;
  // A wing whose attackers all wait in "more" keeps its plaque (over that column) and its defender's tally; each
  // planeswalker's tally its own place along the column's top.
  const hiddenWalkers = wingsOf(more).filter((w) => "card" in w.fs[0]!.defender && !wings.some((x) => defKey(x.defender) === defKey(w.fs[0]!.defender)));
  for (const w of wingsOf(more)) {
    if (wings.some((x) => x.attacker === w.fs[0]!.from && defKey(x.defender) === defKey(w.fs[0]!.defender))) continue;
    const mx = x + m.wide(feet.atk) / 2;
    wings.push({
      attacker: w.fs[0]!.from,
      defender: w.fs[0]!.defender,
      defenderSeat: w.fs[0]!.defSeat,
      plaque: { x: mx, y: plaqueY(feet.atk - m.tall(feet.atk) - 6 * u) },
      w: m.wide(feet.atk),
      unblocked: totals.get(w.key) ?? 0,
      columns: [],
      ...("card" in w.fs[0]!.defender
        ? { tallyAt: { x: mx + (hiddenWalkers.findIndex((h) => h.key === w.key) - (hiddenWalkers.length - 1) / 2) * 0.5 * m.wide(feet.atk), y: feet.atk - m.tall(feet.atk) } }
        : {}),
    });
  }

  const moved = settle(placed, true);
  const inside = new Set(kept.flatMap((f) => [...f.ks, ...f.bs]).flatMap((un) => un.members));
  const cols = wings.flatMap((w) => w.columns);
  const walkerXs = wings.flatMap((w) => (w.walker ? [w.walker.x - m.wide(feet.near) / 2, w.walker.x + m.wide(feet.near) / 2] : []));
  const extent = {
    l: Math.min(...cols.map((c) => c.x - c.w / 2), ...walkerXs, ...(moreAt ? [moreAt[0].x] : [])),
    r: Math.max(...cols.map((c) => c.x + c.w / 2), ...walkerXs, ...(moreAt ? [moreAt[1].x] : [])),
    t: farRow ? feet.far - m.tall(feet.far) : feet.atk - m.tall(feet.atk),
    b: nearRow ? feet.near : feet.atk,
  };
  return {
    plans: moved,
    form: "clash",
    area,
    extent,
    step: laid.step,
    wings,
    more: more.flatMap((f) => [...f.ks, ...f.bs].flatMap((un) => un.members)),
    moreAt,
    focus: true,
    left: [...want].filter((id) => !inside.has(id)),
    duels: null,
  };
}
