// The battle focus, laid out: pure geometry from the combat view and the room it has. Position says who is doing what:
// my creatures on the bottom and an opponent's on top, so my attack flows up and an attack on me flows down; a fight
// between two opponents flows sideways, from the attacker's side of the top row toward the defender's.
//
// One geometry holds through a combat's states, so nothing jumps: their line and my line with the marks' gap between
// them, my reserve (my other creatures, as heads) under my line, their creatures out of the fight in the wing on the
// right, where the stack also stands. What moves, once each: a creature of mine steps up from the reserve when it
// attacks or blocks, and their blockers walk out of their line to face the attackers they block.
import type { CardId } from "../protocol";
import type { BattleSpell, CombatFighter, CombatFront, CombatPairing, CombatPrototypeView } from "./view";

export interface Pt {
  readonly x: number;
  readonly y: number;
}
export interface Box extends Pt {
  readonly w: number;
  readonly h: number;
}
export type Flow = "up" | "down" | "left" | "right";

/** One defending player's share of the combat (their planeswalkers with them): a tab. */
export interface FableFight {
  readonly seat: string;
  readonly name: string;
  readonly order: number;
  readonly mine: boolean;
  readonly fronts: readonly CombatFront[];
  /** Unblocked power headed at the player, and the damage Forge has reported dealt to them. */
  readonly unblocked: number;
  readonly dealt: number;
}

export interface FableCard {
  readonly id: CardId;
  readonly fighter: CombatFighter;
  /**
   * attacker, blocker: in the lines, engaged. walker: a planeswalker attacked (or one I may attack). stand: one of
   * theirs that may yet block, standing in their line. bench: one of mine out of the fight, a head in my reserve.
   * aside: one of theirs out of the fight, small in the wing.
   */
  readonly role: "attacker" | "blocker" | "walker" | "stand" | "bench" | "aside";
  readonly box: Box;
  /** Identical tokens standing behind this one. */
  readonly count: number;
  /** A creature of mine attacking a defender on another page: whose. */
  readonly away?: string;
  /** The next card overlaps its right side: its figures keep to the left. */
  readonly lapped?: boolean;
}

/** An attack's mark: from an attacker toward what it meets. */
export interface Strike {
  readonly key: string;
  /** The marks of one attacker are drawn as one. */
  readonly group: string;
  /** A branch off another mark of its group: it has no root of its own. */
  readonly branch?: boolean;
  /**
   * raised: declared, nothing yet stands against it (my attack before blocks). set: it runs to what it meets.
   * possible: trample that may yet go through. dealt: Forge reported its damage.
   */
  readonly state: "raised" | "set" | "possible" | "dealt";
  readonly pts: readonly Pt[];
  readonly width: number;
  readonly heads: 1 | 2;
  /** The power it carries, or the damage it dealt. */
  readonly figure?: { readonly at: Pt; readonly n: number; readonly dealt: boolean; readonly r: number };
  /** It is stopped here by a blocker. */
  readonly shield?: { readonly at: Pt; readonly size: number };
  readonly label?: { readonly at: Pt; readonly text: string; readonly along: boolean };
  /** The planeswalker it is aimed at, while that planeswalker does not yet stand opposite it. */
  readonly aimed?: CombatFighter;
}

export interface FableLayout {
  readonly flow: Flow;
  readonly cardW: number;
  readonly cards: readonly FableCard[];
  readonly strikes: readonly Strike[];
  readonly dividers: readonly (readonly [Pt, Pt])[];
  /** Where the flow ends for each fight shown: under a defender's plate, or over mine. */
  readonly ends: readonly { readonly seat: string; readonly at: Pt }[];
  /** The stack in the wing, top first. */
  readonly stack: readonly { readonly spell: BattleSpell; readonly box: Box }[];
  /** The bottom of everything of mine (the reserve): the total over my plate starts under it. */
  readonly floor: number;
  /** The wing's sign: what stands in it. */
  readonly sign: { readonly text: string; readonly at: Pt } | null;
}

export interface FableRoom {
  readonly vw: number;
  readonly vh: number;
  readonly u: number;
  /** The middle of a seat's nameplate, CSS px, or null before it is measured. */
  readonly plateX: (seat: string | null) => number | null;
  /** An opponent's plate carries a seal (a fight on another tab): the top row starts beneath it. */
  readonly seals?: boolean;
}

const RATIO = 88 / 63;

export function fableFights(view: CombatPrototypeView): FableFight[] {
  const by = new Map<string, FableFight>();
  for (const f of view.fronts) {
    const seat = f.targetSeat ?? f.key;
    const at = by.get(seat);
    const player = f.targetCard ? null : f;
    by.set(seat, {
      seat,
      name: at?.name ?? f.crest.name,
      order: f.seatOrder,
      mine: f.incoming,
      fronts: [...(at?.fronts ?? []), f],
      unblocked: (at?.unblocked ?? 0) + (player?.unblocked ?? 0),
      dealt: (at?.dealt ?? 0) + (player?.dealt ?? 0),
    });
  }
  return [...by.values()].sort((a, b) => a.order - b.order);
}

/** Which way a fight flows on screen. */
export function flowOf(view: CombatPrototypeView, fight: FableFight): Flow {
  if (view.outgoing) return "up";
  if (fight.mine) return "down";
  return fight.order >= view.sourceOrder ? "right" : "left";
}

interface Col {
  readonly pair: CombatPairing;
  readonly count: number;
  readonly power: number;
}
interface Grp {
  readonly front: CombatFront;
  readonly cols: readonly Col[];
  readonly walker: CombatFighter | null;
}

const twin = (a: CombatFighter): string => JSON.stringify([a.name, a.image, a.stats, a.keywords, a.tapped]);

/** Identical unblocked tokens share a printed face and a count once the fight is crowded; anything blocked, marked,
 *  damaged or named keeps its own column. */
function columnsOf(front: CombatFront, merge: boolean, resolved: boolean): Col[] {
  const out: Col[] = [];
  const twins = new Map<string, number>();
  for (const pair of front.pairings) {
    const a = pair.attacker;
    const plain = merge && !resolved && !pair.blocked && a.token && !a.mark && !a.damage && !a.fallen;
    const key = plain ? twin(a) : null;
    const at = key === null ? undefined : twins.get(key);
    const power = a.gone ? 0 : Math.max(0, a.power ?? 0);
    if (at !== undefined) {
      const c = out[at]!;
      out[at] = { ...c, count: c.count + 1, power: c.power + power };
    } else {
      if (key !== null) twins.set(key, out.length);
      out.push({ pair, count: 1, power });
    }
  }
  return out;
}

/** `walkers`: the planeswalker attacked stands opposite its unblocked attackers (once blocks are in; before that it
 *  stands in its controller's line with their other cards). */
const groupsOf = (fight: FableFight, merge: boolean, resolved: boolean, walkers: boolean): Grp[] =>
  fight.fronts.map((front) => {
    const cols = columnsOf(front, merge, resolved);
    return {
      front,
      // An unblocked attacker lands on the planeswalker it attacks: those columns go last, the walker opposite them.
      cols: front.targetCard && walkers ? [...cols.filter((c) => c.pair.blocked), ...cols.filter((c) => !c.pair.blocked)] : cols,
      walker: walkers ? front.targetCard : null,
    };
  });

interface Metrics {
  /** A card's size across the flow and along it. */
  readonly cc: number;
  readonly cf: number;
  readonly w: number;
  readonly g: number;
  readonly gg: number;
  /** The gap between the lines, where the marks live. */
  readonly G: number;
  readonly lane: number;
  readonly s: number;
  readonly resolved: boolean;
  /** Nothing is opposite yet (my attack before blocks): the marks are raised, not run. */
  readonly raised: boolean;
}

const hasLane = (p: CombatPairing, resolved: boolean): boolean =>
  p.blocked && !p.attacker.gone && (resolved ? p.dealt > 0 : p.attacker.keywords.includes("Trample"));

interface PlacedCol {
  readonly col: Col;
  readonly ca: number;
  readonly cbs: readonly number[];
  readonly cl: number | null;
  readonly c0: number;
  readonly c1: number;
}
interface PlacedGrp {
  readonly grp: Grp;
  readonly c0: number;
  readonly c1: number;
  readonly cols: readonly PlacedCol[];
  readonly walkerC: number | null;
}

function placeLine(groups: readonly Grp[], m: Metrics): { extent: number; groups: PlacedGrp[] } {
  let c = 0;
  const out: PlacedGrp[] = [];
  groups.forEach((grp, gi) => {
    if (gi) c += m.gg;
    const g0 = c;
    const cols: PlacedCol[] = [];
    grp.cols.forEach((col, i) => {
      if (i) c += m.g;
      const k = Math.max(1, col.pair.blockers.length);
      const span = k * m.cc + (k - 1) * m.g;
      const lane = !m.raised && hasLane(col.pair, m.resolved) ? m.lane + m.g * 0.5 : 0;
      const c0 = c;
      cols.push({
        col,
        c0,
        c1: c0 + span + lane,
        ca: c0 + span / 2,
        cbs: col.pair.blockers.map((_, j) => c0 + m.cc / 2 + j * (m.cc + m.g)),
        cl: lane ? c0 + span + m.g * 0.5 + m.lane / 2 : null,
      });
      c += span + lane;
    });
    let walkerC: number | null = null;
    if (grp.walker) {
      const hit = cols.filter((p) => !p.col.pair.blocked);
      if (hit.length) walkerC = (hit[0]!.c0 + hit[hit.length - 1]!.c1) / 2;
      else {
        if (cols.length) c += m.g;
        walkerC = c + m.cc / 2;
        c += m.cc;
      }
    }
    out.push({ grp, c0: g0, c1: c, cols, walkerC });
  });
  return { extent: c, groups: out };
}

const flowLength = (m: Metrics): number => 2 * m.cf + m.G;

interface Sink {
  cards: FableCard[];
  strikes: Strike[];
  dividers: (readonly [Pt, Pt])[];
}

/** One line of groups onto the screen: `origin` is the line's corner at cross 0, flow 0 for "down" and "right", and at
 *  cross 0, flow F for "up" and "left" (the flow runs toward smaller y or x). */
function emit(line: { groups: PlacedGrp[] }, m: Metrics, flow: Flow, origin: Pt, out: Sink): void {
  const F = flowLength(m);
  const vertical = flow === "up" || flow === "down";
  const pt = (c: number, f: number): Pt => {
    const along = flow === "down" || flow === "right" ? f : F - f;
    return vertical ? { x: origin.x + c, y: origin.y + along } : { x: origin.x + along, y: origin.y + c };
  };
  const box = (c: number, f0: number): Box => {
    const a = pt(c - m.cc / 2, f0), b = pt(c + m.cc / 2, f0 + m.cf);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  };
  const root = m.cf + 2, rank = m.cf + m.G, s = m.s, sh = s * 1.1, r = Math.max(12, s * 0.62);
  line.groups.forEach((pg, gi) => {
    if (gi) {
      const mid = (line.groups[gi - 1]!.c1 + pg.c0) / 2;
      out.dividers.push([pt(mid, m.cf * 0.1), pt(mid, m.raised ? m.cf : F - m.cf * 0.1)]);
    }
    if (pg.grp.walker && pg.walkerC !== null)
      out.cards.push({ id: pg.grp.walker.id, fighter: pg.grp.walker, role: "walker", box: box(pg.walkerC, rank), count: 1 });
    for (const pc of pg.cols) {
      const p = pc.col.pair, a = p.attacker, key = `a${a.id}`;
      const heads = a.keywords.includes("Double strike") ? 2 : 1;
      const strike = a.keywords.find((k) => k === "Double strike" || k === "First strike");
      const tag = strike ? { label: { at: pt(pc.ca + s * 0.5 + 9, m.cf + Math.min(16, m.G * 0.22)), text: strike, along: false } } : {};
      out.cards.push({ id: a.id, fighter: a, role: "attacker", box: box(pc.ca, 0), count: pc.col.count });
      p.blockers.forEach((b, j) => out.cards.push({ id: b.id, fighter: b, role: "blocker", box: box(pc.cbs[j]!, rank), count: 1 }));
      // A creature that has left the fight strikes nothing: its place is kept, its mark is not.
      if (a.gone) continue;
      if (m.raised) {
        // Declared and unopposed so far: a raised point over the attacker, its power on it, and the planeswalker it
        // is aimed at when it is not at the player.
        out.strikes.push({
          key, group: key, state: "raised", heads, width: s, ...tag,
          pts: [pt(pc.ca, root), pt(pc.ca, m.cf + Math.min(m.G - 8, s * 2.9))],
          figure: { at: pt(pc.ca, m.cf + r * 1.25), n: pc.col.power, dealt: false, r },
          ...(pg.grp.front.targetCard ? { aimed: pg.grp.front.targetCard } : {}),
        });
        continue;
      }
      if (!p.blocked) {
        const dealt = m.resolved && p.dealt > 0;
        const n = dealt ? p.dealt : pc.col.power;
        const state = dealt ? "dealt" : "set";
        if (pg.walkerC !== null) {
          // Onto the planeswalker it attacks: straight when it stands opposite, else by a yoke through the gap.
          const straight = Math.abs(pc.ca - pg.walkerC) < 1, mid = m.cf + m.G * 0.56;
          out.strikes.push({
            key, group: key, state, heads, width: s, ...tag,
            pts: straight ? [pt(pc.ca, root), pt(pc.ca, rank - 3)] : [pt(pc.ca, root), pt(pc.ca, mid), pt(pg.walkerC, mid), pt(pg.walkerC, rank - 3)],
            figure: { at: pt(pc.ca, m.cf + (straight ? m.G * 0.36 : m.G * 0.27)), n, dealt, r },
          });
        } else
          out.strikes.push({
            key, group: key, state, heads, width: s, ...tag,
            pts: [pt(pc.ca, root), pt(pc.ca, F - 3)],
            figure: { at: pt(pc.ca, rank + m.cf * 0.4), n, dealt, r },
          });
        continue;
      }
      // Blocked: the mark meets each blocker at a shield. A blocker that has left still leaves its shield.
      const tip = rank - sh - 2, shield = rank - sh / 2, yoke = m.cf + m.G * 0.34;
      const targets = pc.cbs.length ? pc.cbs : [pc.ca];
      targets.forEach((cb, j) =>
        out.strikes.push({
          key: `${key}b${j}`, group: key, state: "set", heads, width: s, ...(j === 0 ? tag : {}), ...(j ? { branch: true } : {}),
          pts: Math.abs(cb - pc.ca) < 1 ? [pt(pc.ca, root), pt(cb, tip)] : [pt(pc.ca, root), pt(pc.ca, yoke), pt(cb, yoke), pt(cb, tip)],
          shield: { at: pt(cb, shield), size: sh },
        }),
      );
      if (pc.cl !== null) {
        // Past the blockers, down a lane of its own: only possible until Forge reports what went through.
        const dealt = m.resolved, bend = m.cf + m.G * (targets.length > 1 ? 0.34 : 0.3);
        out.strikes.push({
          key: `${key}t`, group: key, branch: true, state: dealt ? "dealt" : "possible", heads: 1, width: Math.max(13, s * 0.78),
          pts: [pt(pc.ca, bend), pt(pc.cl, bend), pt(pc.cl, F - 3)],
          ...(dealt
            ? { figure: { at: pt(pc.cl, rank + m.cf * 0.46), n: p.dealt, dealt: true, r: r * 0.92 } }
            : { label: { at: pt(pc.cl, rank + m.cf * 0.46), text: "Trample", along: true } }),
        });
      }
    }
  });
}

const metrics = (w: number, vertical: boolean, G: number, dense: boolean, resolved: boolean, raised: boolean, u: number): Metrics => {
  const h = w * RATIO, g = (dense ? 10 : 14) * u;
  return { w, cc: vertical ? w : h, cf: vertical ? h : w, g, gg: g * 2.4, G, lane: w * 0.36, s: Math.max(15, Math.min(26 * u, w * 0.19)), resolved, raised };
};

/** Left-to-right spans kept in order, each as near its wanted middle as the others and the room allow. */
function spread(wanted: readonly number[], widths: readonly number[], lo: number, hi: number, gap: number): number[] {
  const x = wanted.map((c, i) => c - widths[i]! / 2);
  for (let i = 0; i < x.length; i++) x[i] = Math.max(i ? x[i - 1]! + widths[i - 1]! + gap : lo, x[i]!);
  for (let i = x.length - 1; i >= 0; i--) x[i] = Math.min(i < x.length - 1 ? x[i + 1]! - widths[i]! - gap : hi - widths[i]!, x[i]!);
  return x;
}

/** Cards in a row of one size, overlapping when they would not fit: identical tokens share a face and a count. */
function row(fighters: readonly CombatFighter[], merge: boolean): { fighter: CombatFighter; count: number }[] {
  const out: { fighter: CombatFighter; count: number }[] = [];
  const twins = new Map<string, number>();
  for (const f of fighters) {
    const key = merge && f.token ? twin(f) + (f.mark ?? "") : null;
    const at = key === null ? undefined : twins.get(key);
    if (at !== undefined) out[at] = { ...out[at]!, count: out[at]!.count + 1 };
    else {
      if (key !== null) twins.set(key, out.length);
      out.push({ fighter: f, count: 1 });
    }
  }
  return out;
}

/** The wing on the right: their creatures out of the fight, small at its top, and the stack standing in its middle. */
const WING = 146, WING_GAP = 14;

export interface FablePage {
  /** The fights shown together (several only when my attack on several players fits side by side). */
  readonly fights: readonly FableFight[];
  /** The opponent whose side the page shows: the defender of my attack, the attacker of an attack on me. Null for a
   *  fight between opponents, and for my attack shown side by side. */
  readonly seat: string | null;
}

/** A page of the battle, in the room. */
export function layoutFable(view: CombatPrototypeView, page: FablePage, room: FableRoom): FableLayout {
  const { vw, vh, u } = room, fights = page.fights;
  const flow = fights[0] ? flowOf(view, fights[0]) : "up";
  const out: Sink = { cards: [], strikes: [], dividers: [] };
  const ends: { seat: string; at: Pt }[] = [];
  const bottom = vh - 228 * u, wMax = 150 * u, wMin = 54 * u;
  const columns = fights.reduce((n, f) => n + f.fronts.reduce((k, fr) => k + fr.pairings.length, 0), 0);
  const resolved = view.resolved;
  // The wing: the stack stands in it, level with the gap between the lines.
  const wingX = vw - (24 + WING) * u, wingW = WING * u;
  const stackOf = (mid: number): FableLayout["stack"] => {
    const h = wingW * RATIO, step = 26 * u, n = view.stack.length;
    const y0 = Math.max(118 * u, Math.min(bottom - h - (n - 1) * step, mid - h / 2));
    // (top first: the top stands in front, lowest, the ones under it showing their heads above)
    return view.stack.map((spell, i) => ({ spell, box: { x: wingX, y: y0 + (n - 1 - i) * step, w: wingW, h } }));
  };
  let sign: FableLayout["sign"] = null;
  /** Theirs out of the fight: heads two abreast down the wing, under a sign saying why they stand apart. */
  const aside = (seat: string | null, skip: ReadonlySet<CardId>, top: number, height: number, word: string): void => {
    const side = view.sides.find((x) => x.seat === seat);
    const all = (side?.others ?? []).filter((f) => !skip.has(f.id));
    if (!all.length || height < 70 * u) return;
    const gap = 6 * u, w = (wingW - gap) / 2, h = w * 0.62, signH = 26 * u;
    // (a few rows at most: the sign says how many there are, and the table behind still shows them all)
    const rows = Math.max(1, Math.min(4, Math.floor((height - signH) / (h + gap))));
    const list = row(all, true).slice(0, rows * 2);
    sign = { text: `${all.length} ${word}`, at: { x: wingX + wingW / 2, y: top + signH / 2 } };
    list.forEach((x, i) => out.cards.push({ id: x.fighter.id, fighter: x.fighter, role: "aside", box: { x: wingX + (i % 2) * (w + gap), y: top + signH + 4 * u + Math.floor(i / 2) * (h + gap), w, h }, count: x.count }));
  };

  if (flow === "left" || flow === "right") {
    // Between opponents: pairs read sideways, stacked in files. The most room for the cards wins; fewer files on a tie.
    const top = 108 * u, lo = 26 * u, hi = wingX - WING_GAP * u, fight = fights[0]!;
    const dense = columns > 6, groups = groupsOf(fight, dense, resolved, true);
    const flat = groups.flatMap((grp) => grp.cols.map((col) => ({ grp, col })));
    const weigh = (c: Col): number => Math.max(1, c.pair.blockers.length) + (hasLane(c.pair, resolved) ? 0.3 : 0);
    const total = flat.reduce((n, x) => n + weigh(x.col), 0);
    const filesOf = (count: number): Grp[][] => {
      const files: Grp[][] = [];
      let at = 0, used = 0;
      for (let f = 0; f < count; f++) {
        const target = (total * (f + 1)) / count;
        const file: Grp[] = [];
        while (at < flat.length && (f === count - 1 || used + weigh(flat[at]!.col) / 2 <= target || !file.length)) {
          const { grp, col } = flat[at]!;
          const last = file[file.length - 1];
          const closing = flat.slice(at + 1).every((x) => x.grp !== grp);
          if (last && last.front === grp.front) file[file.length - 1] = { ...last, cols: [...last.cols, col], walker: closing ? grp.walker : null };
          else file.push({ front: grp.front, cols: [col], walker: closing ? grp.walker : null });
          used += weigh(col);
          at++;
        }
        if (file.length) files.push(file);
      }
      return files;
    };
    const fileGap = 64 * u;
    let best: { w: number; files: Grp[][]; m: Metrics } | null = null;
    for (let count = 1; count <= Math.min(4, flat.length || 1); count++) {
      const files = filesOf(count);
      for (let w = wMax; w >= wMin; w -= 2) {
        const m = metrics(w, false, Math.max(58 * u, Math.min(78 * u, w * 0.52)), dense, resolved, false, u);
        const tall = Math.max(...files.map((f) => placeLine(f, m).extent));
        if (tall <= bottom - top && files.length * flowLength(m) + (files.length - 1) * fileGap <= hi - lo) {
          if (!best || w > best.w + 1) best = { w, files, m };
          break;
        }
      }
    }
    let cardW = 0;
    if (best) {
      const { m, files } = best, F = flowLength(m);
      cardW = best.w;
      const wide = files.length * F + (files.length - 1) * fileGap;
      const x0 = Math.max(lo, Math.min(hi - wide, (lo + hi) / 2 - wide / 2));
      files.forEach((file, i) => {
        const line = placeLine(file, m);
        // Files fill from the attacker's side, so the first is nearest the attacker.
        const slot = flow === "right" ? i : files.length - 1 - i;
        const fx = x0 + slot * (F + fileGap);
        emit(line, m, flow, { x: fx, y: top + Math.max(0, (bottom - top - line.extent) / 2) * 0.5 }, out);
        if (slot) out.dividers.push([{ x: fx - fileGap / 2, y: top }, { x: fx - fileGap / 2, y: bottom }]);
      });
      ends.push({ seat: fight.seat, at: { x: flow === "right" ? x0 + wide : x0, y: top } });
    }
    return { flow, cardW, cards: out.cards, strikes: out.strikes, dividers: out.dividers, ends, stack: stackOf((top + bottom) / 2), floor: bottom, sign };
  }

  // Up or down. The lines keep clear of the corner chips unless they need the whole width, when they start beneath
  // them; they keep clear of the wing always.
  const hi = wingX - WING_GAP * u;
  const under = { top: 112 * u, lo: 24 * u };
  const rooms = flow === "down" ? (room.seals ? [under] : [{ top: 66 * u, lo: 166 * u }, under]) : [{ ...under, top: 108 * u }];
  // Before blocks are in, my attack faces their line as it stands: everyone of theirs who may yet block, and the
  // planeswalkers there (attacked, or mine to attack). After, their blockers stand opposite what they block.
  const raised = flow === "up" && view.stage === "attackers";
  const them = view.sides.find((s) => s.seat === page.seat);
  const attacked = fights.flatMap((f) => f.fronts.flatMap((fr) => (fr.targetCard ? [fr.targetCard] : [])));
  const standing = raised && page.seat !== null
    ? row([...attacked, ...(them?.others ?? []).filter((f) => (f.walker ? view.choosing === "attack" : !f.tapped))], true)
    : [];
  const stood = new Set(standing.map((x) => x.fighter.id));
  const dense = columns > 6, fightGap = 44 * u;
  const lines = fights.map((f) => groupsOf(f, dense, resolved, !raised));
  let pick: { w: number; m: Metrics; top: number; lo: number } | null = null;
  for (const rm of rooms) {
    for (let w = wMax; w >= wMin; w -= 1) {
      const h = w * RATIO, G = Math.max(58 * u, Math.min(74 * u, w * 0.54));
      const m = metrics(w, true, G, dense, resolved, raised, u);
      const wide = lines.reduce((n, l) => n + placeLine(l, m).extent, 0) + (lines.length - 1) * fightGap;
      // (their line as it stands may overlap, each card keeping a finger's width; the reserve's room is kept whether
      // or not anyone is in it, so the lines never move for it)
      const stand = standing.length ? w + (standing.length - 1) * 46 * u : 0;
      if (Math.max(wide, stand) <= hi - rm.lo && flowLength(m) + h * 0.38 + 10 * u <= bottom - rm.top) {
        if (!pick || w > pick.w) pick = { w, m, top: rm.top, lo: rm.lo };
        break;
      }
    }
  }
  if (!pick) return { flow, cardW: 0, cards: [], strikes: [], dividers: [], ends, stack: stackOf((112 * u + bottom) / 2), floor: bottom, sign };
  const m = pick.m, cardW = pick.w, h = cardW * RATIO, F = flowLength(m), lo = pick.lo;
  const benchH = h * 0.38;
  const y0 = bottom - benchH - 10 * u - F;
  const placed = lines.map((l) => placeLine(l, m));
  const centre = (seat: string | null, i = 0, n = 1): number => room.plateX(seat) ?? (lo + ((hi - lo) * (i + 1)) / (n + 1));
  // My attack sits under the plate of whoever it is at; an attack on me sits over my own plate, where it ends.
  // (A single attack of mine fills from the left, so an attacker never moves as others join it.)
  const xs = flow === "up" && fights.length < 2
    ? placed.map(() => lo)
    : spread(fights.map((f, i) => centre(f.seat, i, fights.length)), placed.map((p) => p.extent), lo, hi, fightGap);
  placed.forEach((line, i) => {
    emit(line, m, flow, { x: xs[i]!, y: y0 }, out);
    ends.push({ seat: fights[i]!.seat, at: { x: xs[i]! + line.extent / 2, y: flow === "down" ? y0 + F : y0 } });
  });
  if (standing.length) {
    // Their line as it stands, under their plate: overlapping when there are more than fit.
    const n = standing.length, step = n > 1 ? Math.min(cardW + m.g, (hi - lo - cardW) / (n - 1)) : 0;
    const wide = step * (n - 1) + cardW, x0 = lo;
    standing.forEach((x, i) => out.cards.push({ id: x.fighter.id, fighter: x.fighter, role: x.fighter.walker ? "walker" : "stand", box: { x: x0 + i * step, y: y0, w: cardW, h }, count: x.count, ...(step < cardW && i < n - 1 ? { lapped: true } : {}) }));
    if (!fights.length) ends.push({ seat: page.seat!, at: { x: x0 + wide / 2, y: y0 } });
  }
  // My reserve: my creatures out of this fight, as heads under my line. While I declare attackers it also holds the
  // ones I have sent at someone on another page.
  const mine = view.sides.find((s) => s.mine);
  const here = new Set(out.cards.map((c) => c.id));
  const elsewhere = view.choosing === "attack"
    ? fableFights(view).filter((f) => !fights.some((x) => x.seat === f.seat)).flatMap((f) => f.fronts.flatMap((fr) => fr.pairings.map((p) => ({ fighter: p.attacker, away: f.name }))))
    : [];
  const others = (mine?.others ?? []).filter((f) => !f.walker && !here.has(f.id));
  const reserve = [...elsewhere.map((e) => ({ ...e, count: 1 })), ...row(others, others.length + elsewhere.length > 7).map((x) => ({ ...x, away: undefined }))];
  if (reserve.length) {
    const n = reserve.length, gap = 8 * u;
    const bw = Math.min(cardW, (hi - lo - (n - 1) * gap) / n);
    const w = Math.max(bw, 76 * u), step = bw >= 76 * u ? bw + gap : (hi - lo - w) / Math.max(1, n - 1);
    const wide = step * (n - 1) + w;
    const x0 = flow === "down" ? Math.max(lo, Math.min(hi - wide, centre(view.me) - wide / 2)) : lo;
    reserve.forEach((r, i) => out.cards.push({ id: r.fighter.id, fighter: r.fighter, role: "bench", box: { x: x0 + i * step, y: y0 + F + 10 * u, w, h: benchH }, count: r.count, ...(r.away ? { away: r.away } : {}), ...(step < w && i < n - 1 ? { lapped: true } : {}) }));
  }
  // Theirs out of the fight, in the wing's top.
  const gapMid = y0 + m.cf + m.G / 2;
  const stack = stackOf(gapMid);
  const stackTop = stack.length ? Math.min(...stack.map((s) => s.box.y)) : bottom;
  aside(page.seat, stood, 116 * u, stackTop - 126 * u, raised ? "tapped" : flow === "down" ? "not attacking" : "not blocking");
  return { flow, cardW, cards: out.cards, strikes: out.strikes, dividers: out.dividers, ends, stack, floor: bottom, sign };
}

/** The pages of a combat: one per opponent. While I declare attackers every opponent has a page (their side is what I
 *  am reading); after that, one per defending player, except that my attack on several shows side by side when the
 *  cards stay legible and blocks are in. */
export function fablePages(view: CombatPrototypeView, fights: readonly FableFight[], seats: readonly string[], room: FableRoom): FablePage[] {
  const pageOf = (f: FableFight): FablePage => ({ fights: [f], seat: flowOf(view, f) === "up" ? f.seat : flowOf(view, f) === "down" ? view.sourceSeat : null });
  if (view.choosing === "attack")
    return seats.filter((s) => s !== view.me).map((seat) => ({ fights: fights.filter((f) => f.seat === seat), seat }));
  if (fights.length < 2) return fights.map(pageOf);
  const together: FablePage = { fights, seat: null };
  if (view.outgoing && view.stage !== "attackers" && layoutFable(view, together, room).cardW >= 118 * room.u) return [together];
  // A fight at me comes first.
  return [...fights].sort((a, b) => Number(b.mine) - Number(a.mine)).map(pageOf);
}
