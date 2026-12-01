// The table form of combat: fighters stay home, or stand as duels in the parted middle.
import { fighters } from "../combat";
import type { CombatPairs } from "../combat";
import type { Projector } from "../projector";
import type { SeatPlan, Unit, UnitId } from "../seat";
import { CH, CW } from "../geometry";
import type { CardId, Point, SeatId, V3 } from "../types";
import { S_TABLE } from "./scale";
import { LEAN } from "./frame";

/** What a defender is: a player, or a planeswalker (or battle) by its card. */
export type Defender = { readonly seat: SeatId } | { readonly card: CardId };

export interface GatherInput {
  readonly combat: CombatPairs;
  readonly plans: readonly SeatPlan[];
  readonly projector: Projector;
  readonly u: number;
  /** A card's current power (null: none known). */
  readonly power: (id: CardId) => number | null;
  /** A card's look key: unblocked attackers alike in every fact share a column (`twins`). */
  readonly twin?: (id: CardId) => string;
  /** Attackers that have had a blocker this combat (one whose blockers left stays blocked). */
  readonly blocked?: ReadonlySet<CardId>;
  /** Whether a card is tapped (a fighter taken out of a summary). */
  readonly tapped: (id: CardId) => boolean;
  /** An attachment's host at rest, including attachments on attachments. */
  readonly attachedTo?: (card: CardId) => CardId | undefined;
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
  /** The summed power of its unblocked attackers. */
  readonly unblocked: number;
  readonly columns: readonly ClashColumn[];
}

export interface Gathering {
  readonly plans: SeatPlan[];
  readonly wings: readonly ClashWing[];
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

export function gathering(input: GatherInput): Gathering {
  const { combat, plans, projector: proj, u } = input;
  const want = fighters(combat);
  const seatOf = (card: CardId) => plans.find((p) => p.home.has(card))?.seat;
  const units = new Map<CardId, { unit: Unit; seat: SeatId }>();
  // A fighter keeps its identity even when it shares a home and stays there in the table form.
  const carved = new Map<UnitId, UnitId>();
  for (const p of plans)
    for (const home of p.units)
      for (const id of home.members) {
        if (!want.has(id)) continue;
        let unit = home;
        if (home.members.length > 1) {
          const dressing = home.dressing.filter((d) => input.attachedTo?.(d) === id);
          const reachable = dressing.filter((d) => home.reach?.includes(d));
          unit = {
            id: `fight:${id}`,
            role: "creature",
            kind: "card",
            members: [id],
            dressing,
            ...(reachable.length ? { reach: [id, ...reachable] } : {}),
            top: id,
            title: null,
            mixed: false,
            acting: true,
            tapped: input.tapped(id),
            placement: home.placement,
          };
          carved.set(unit.id, home.id);
        }
        units.set(id, { unit, seat: p.seat });
      }
  const none: Gathering = { plans: [...plans], wings: [], duels: null };
  if (!units.size) return none;
  const powerOf = (un: Unit) =>
    un.members.reduce((t, id) => t + (want.has(id) ? Math.max(0, input.power(id) ?? 0) : 0), 0);
  const blocked = new Set([...(input.blocked ?? []), ...combat.blocks.map((b) => b.attacker)]);
  const wingKey = (from: SeatId, defender: Defender) => `${from}>${defKey(defender)}`;
  const totals = new Map<string, number>();
  for (const a of combat.attacks) {
    const seat = seatOf(a.attacker);
    if (seat === undefined || blocked.has(a.attacker)) continue;
    const key = wingKey(seat, a.defender);
    totals.set(key, (totals.get(key) ?? 0) + Math.max(0, input.power(a.attacker) ?? 0));
  }

  // Formations: one per attacking unit, its blockers' units with it.
  const forms: Formation[] = [];
  for (const a of combat.attacks) {
    const f = units.get(a.attacker);
    if (!f) continue;
    let fm = forms.find((x) => x.ks.includes(f.unit));
    if (!fm) {
      const defSeat = "seat" in a.defender ? a.defender.seat : (a.defending ?? seatOf(a.defender.card) ?? null);
      forms.push(
        (fm = { ks: [f.unit], from: f.seat, bs: [], defender: a.defender, defSeat, blocked: blocked.has(a.attacker) }),
      );
    }
    for (const b of combat.blocks)
      if (b.attacker === a.attacker) {
        const fb = units.get(b.blocker);
        if (fb && !fm.ks.includes(fb.unit) && !forms.some((x) => x.bs.includes(fb.unit)) && !fm.bs.includes(fb.unit))
          fm.bs.push(fb.unit);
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
  forms.sort(
    (x, y) =>
      rank(x) - rank(y) ||
      defKey(x.defender).localeCompare(defKey(y.defender)) ||
      stood(x.ks[0]!) - stood(y.ks[0]!) ||
      (x.ks[0]!.id < y.ks[0]!.id ? -1 : 1),
  );
  // Twins: unblocked attackers alike (the same look, the same defender) share one column, a stack with its count.
  if (input.twin) {
    const twin = input.twin;
    for (let i = 0; i < forms.length; i++) {
      const f = forms[i]!;
      if (f.blocked || f.bs.length || f.ks.length !== 1 || f.ks[0]!.members.length !== 1) continue;
      const key = twin(f.ks[0]!.top);
      for (let j = i + 1; j < forms.length; j++) {
        const g = forms[j]!;
        if (
          g.blocked ||
          g.bs.length ||
          g.ks.length !== 1 ||
          g.ks[0]!.members.length !== 1 ||
          defKey(g.defender) !== defKey(f.defender)
        )
          continue;
        if (twin(g.ks[0]!.top) !== key) continue;
        f.ks.push(g.ks[0]!);
        forms.splice(j--, 1);
      }
    }
  }
  const wingsOf = (fs: readonly Formation[]) => {
    const out: { key: string; fs: Formation[] }[] = [];
    for (const f of fs) {
      const k = wingKey(f.from, f.defender),
        w = out.at(-1);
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
      unblocked: totals.get(w.key) ?? 0,
      columns: w.fs.map((f) => ({
        unit: f.ks[0]!.id,
        attackers: f.ks.flatMap((k) => k.members),
        blockers: f.bs.flatMap((b) => b.members),
        x: 0,
        w: 0,
        clasp: null,
        power: f.ks.reduce((s, k) => s + powerOf(k), 0),
        blocked: f.blocked,
      })),
    }));
  if (!input.duels) return { ...none, wings: tableWings() };
  /** Fighters moved to their places: they leave the units that held them, and stand there (`fighting`). */
  const settle = (placed: ReadonlyMap<UnitId, V3>): SeatPlan[] => {
    const standing = (un: Unit): Unit => {
      const { turn: _turn, ...rest } = un;
      void _turn;
      return {
        ...rest,
        fighting: true,
        placement: {
          pos: placed.get(un.id)!,
          scale: S_TABLE,
          posture: "stand",
          frame: { right: TABLE_RIGHT, up: LEANING },
        },
      };
    };
    return plans.map((p) => {
      const out = [...units.values()]
        .filter((f) => f.seat === p.seat && carved.has(f.unit.id) && placed.has(f.unit.id))
        .map((f) => f.unit);
      if (!out.length && !p.units.some((un) => placed.has(un.id))) return p;
      // the carved fighters leave the units that held them (an emptied one is gone)
      const gone = new Map<UnitId, Set<CardId>>();
      for (const un of out) {
        const from = carved.get(un.id)!;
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
            units2.push({
              ...un,
              members,
              dressing,
              ...(reach ? { reach } : {}),
              top: gn.has(un.top) ? members[0]! : un.top,
              title: un.kind === "summary" ? `All ${members.length}` : un.title,
            });
          }
        }
      }
      units2.push(...out.map(standing));
      const home = new Map(p.home);
      for (const un of out) for (const id of [...un.members, ...un.dressing]) home.set(id, un.id);
      return { ...p, units: units2, home };
    });
  };

  // The table form: blocked fights stand as duels in a row across the middle, at table size: the attacker, then its
  // blockers, each duel apart from the next; unblocked attackers stay home (laned).
  const d = input.duels!,
    wings0 = tableWings();
  const duels = forms.filter((f) => f.bs.length > 0);
  if (!duels.length) return { ...none, wings: wings0 };
  // A duel's cards stand from the table, leaning back as the leaves' do. On the table posture stays fact: a tapped
  // fighter is turned a quarter, so its place is a card's height wide.
  const foot0 = proj.onTable(d.mid, d.foot, 0),
    corner = (a: number, b: number) =>
      proj.project(add(add(foot0, TABLE_RIGHT, a * CW * S_TABLE), LEANING, b * CH * S_TABLE));
  const one = { w: corner(0.5, 0).x - corner(-0.5, 0).x, h: corner(0, 0).y - corner(0, 1).y },
    inside = DUEL.inside * u,
    apart = DUEL.apart * u;
  const wide = (un: Unit): number => (un.tapped ? (one.w * CH) / CW : one.w);
  const widths = duels.map(
    (f) => [...f.ks, ...f.bs].reduce((t, un) => t + wide(un), 0) + (f.ks.length + f.bs.length - 1) * inside,
  );
  const total = widths.reduce((t, w) => t + w, 0) + apart * (duels.length - 1);
  let x = d.mid - total / 2;
  const placedD = new Map<UnitId, V3>(),
    cols = new Map<UnitId, { x: number; w: number; clasp: Point }>();
  duels.forEach((f, i) => {
    const x0 = x;
    [...f.ks, ...f.bs].forEach((un, j) => {
      placedD.set(un.id, proj.onTable(x + wide(un) / 2, d.foot, 0));
      x += wide(un) + inside;
      if (j === f.ks.length - 1)
        cols.set(f.ks[0]!.id, {
          x: x0 + widths[i]! / 2,
          w: widths[i]!,
          clasp: { x: x - inside / 2, y: d.foot - one.h / 2 },
        });
    });
    x = x0 + widths[i]! + apart;
  });
  const wings = wings0.map((w) => ({
    ...w,
    columns: w.columns.map((c) => (cols.has(c.unit) ? { ...c, ...cols.get(c.unit)! } : c)),
  }));
  return {
    ...none,
    plans: settle(placedD),
    wings,
    duels: { l: d.mid - total / 2, r: d.mid + total / 2, t: d.foot - one.h, b: d.foot },
  };
}
