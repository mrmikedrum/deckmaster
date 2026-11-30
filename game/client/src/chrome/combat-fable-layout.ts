// The fable combat focus, laid out: pure geometry from the combat view and the room it has. Position says who is doing
// what: my creatures on the bottom and an opponent's on top, so my attack flows up and an attack on me flows down; a
// fight between two opponents flows sideways, from the attacker's side of the top row toward the defender's.
// Every flow is the same picture in (cross, flow) coordinates, mapped onto the screen at the end.
import type { CardId } from "../protocol";
import type { CombatFighter, CombatFront, CombatPairing, CombatPrototypeView } from "./view";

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
  readonly role: "attacker" | "blocker" | "walker" | "bench";
  readonly box: Box;
  /** Identical unblocked tokens standing behind this one. */
  readonly count: number;
}

export interface FableArrow {
  readonly key: string;
  /** The arrows of one attacker are drawn as one shape. */
  readonly group: string;
  /** A branch off another arrow of its group: it has no root of its own. */
  readonly branch?: boolean;
  /** strike: declared. dealt: Forge reported its damage. ghost: possible trample, nothing dealt yet. */
  readonly tone: "strike" | "dealt" | "ghost";
  readonly pts: readonly Pt[];
  readonly width: number;
  readonly heads: 1 | 2;
  readonly medal?: { readonly at: Pt; readonly n: number; readonly dealt: boolean; readonly r: number };
  readonly shield?: { readonly at: Pt; readonly size: number };
  readonly label?: { readonly at: Pt; readonly text: string; readonly along: boolean };
}

export interface FableLayout {
  readonly flow: Flow;
  readonly cardW: number;
  readonly cards: readonly FableCard[];
  readonly arrows: readonly FableArrow[];
  readonly dividers: readonly (readonly [Pt, Pt])[];
  /** Where the flow ends for each fight shown: under a defender's plate, or over mine. */
  readonly ends: readonly { readonly seat: string; readonly at: Pt }[];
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

/** Identical unblocked tokens share a printed face and a count once the fight is crowded; anything blocked, marked,
 *  damaged or named keeps its own column. */
function columnsOf(front: CombatFront, merge: boolean, resolved: boolean): Col[] {
  const out: Col[] = [];
  const twins = new Map<string, number>();
  for (const pair of front.pairings) {
    const a = pair.attacker;
    const plain = merge && !resolved && !pair.blocked && a.token && !a.mark && !a.damage && !a.fallen;
    const key = plain ? JSON.stringify([a.name, a.image, a.stats, a.keywords]) : null;
    const at = key === null ? undefined : twins.get(key);
    const power = Math.max(0, a.power ?? 0);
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

const groupsOf = (fight: FableFight, merge: boolean, resolved: boolean): Grp[] =>
  fight.fronts.map((front) => {
    const cols = columnsOf(front, merge, resolved);
    // An unblocked attacker lands on the planeswalker it attacks: those columns go last, the walker under them.
    return {
      front,
      cols: front.targetCard ? [...cols.filter((c) => c.pair.blocked), ...cols.filter((c) => !c.pair.blocked)] : cols,
      walker: front.targetCard,
    };
  });

interface Metrics {
  /** A card's size across the flow and along it. */
  readonly cc: number;
  readonly cf: number;
  readonly w: number;
  readonly g: number;
  readonly gg: number;
  /** The gap between the ranks, where the arrows live. */
  readonly G: number;
  readonly lane: number;
  readonly s: number;
  readonly defRank: boolean;
  readonly resolved: boolean;
}

const hasLane = (p: CombatPairing, resolved: boolean): boolean =>
  p.blocked && (resolved ? p.dealt > 0 : p.attacker.keywords.includes("Trample"));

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
      const lane = hasLane(col.pair, m.resolved) ? m.lane + m.g * 0.5 : 0;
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

const flowLength = (m: Metrics): number => (m.defRank ? 2 * m.cf + m.G : m.cf + m.G);

interface Sink {
  cards: FableCard[];
  arrows: FableArrow[];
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
  const root = m.cf + 3, rank = m.cf + m.G, s = m.s, sh = s * 1.12, r = Math.max(13, s * 0.66);
  line.groups.forEach((pg, gi) => {
    if (gi) {
      const mid = (line.groups[gi - 1]!.c1 + pg.c0) / 2;
      out.dividers.push([pt(mid, 0), pt(mid, F)]);
    }
    if (pg.grp.walker && pg.walkerC !== null)
      out.cards.push({ id: pg.grp.walker.id, fighter: pg.grp.walker, role: "walker", box: box(pg.walkerC, rank), count: 1 });
    for (const pc of pg.cols) {
      const p = pc.col.pair, a = p.attacker, key = `a${a.id}`;
      const heads = a.keywords.includes("Double strike") ? 2 : 1;
      const strike = a.keywords.find((k) => k === "Double strike" || k === "First strike");
      const tag = strike ? { label: { at: pt(pc.ca + s * 0.5 + 7, m.cf + Math.min(18, m.G * 0.2)), text: strike, along: false } } : {};
      out.cards.push({ id: a.id, fighter: a, role: "attacker", box: box(pc.ca, 0), count: pc.col.count });
      p.blockers.forEach((b, j) => out.cards.push({ id: b.id, fighter: b, role: "blocker", box: box(pc.cbs[j]!, rank), count: 1 }));
      if (!p.blocked) {
        const dealt = m.resolved && p.dealt > 0;
        const n = dealt ? p.dealt : pc.col.power;
        const tone = dealt ? "dealt" : "strike";
        if (pg.walkerC !== null) {
          // Onto the planeswalker it attacks: straight down when it stands over it, else by a yoke through the gap.
          const straight = Math.abs(pc.ca - pg.walkerC) < 1, mid = m.cf + m.G * 0.56;
          out.arrows.push({
            key, group: key, tone, heads, width: s, ...tag,
            pts: straight ? [pt(pc.ca, root), pt(pc.ca, rank - 4)] : [pt(pc.ca, root), pt(pc.ca, mid), pt(pg.walkerC, mid), pt(pg.walkerC, rank - 4)],
            medal: { at: pt(pc.ca, m.cf + (straight ? m.G * 0.36 : m.G * 0.27)), n, dealt, r },
          });
        } else
          out.arrows.push({
            key, group: key, tone, heads, width: s, ...tag,
            pts: [pt(pc.ca, root), pt(pc.ca, F - 4)],
            medal: { at: pt(pc.ca, m.defRank ? rank + m.cf * 0.36 : m.cf + m.G * 0.46), n, dealt, r },
          });
        continue;
      }
      // Blocked: the arrow meets each blocker at a shield. A blocker that has left still leaves its shield.
      const tip = rank - sh - 3, shield = rank - sh / 2 - 1, yoke = m.cf + m.G * 0.36;
      const targets = pc.cbs.length ? pc.cbs : [pc.ca];
      targets.forEach((cb, j) =>
        out.arrows.push({
          key: `${key}b${j}`, group: key, tone: "strike", heads, width: s, ...(j === 0 ? tag : {}), ...(j ? { branch: true } : {}),
          pts: Math.abs(cb - pc.ca) < 1 ? [pt(pc.ca, root), pt(cb, tip)] : [pt(pc.ca, root), pt(pc.ca, yoke), pt(cb, yoke), pt(cb, tip)],
          shield: { at: pt(cb, shield), size: sh },
        }),
      );
      if (pc.cl !== null) {
        // Past the blockers, down a lane of its own: dashed and named while it is only possible, solid with Forge's
        // figure once damage is dealt.
        const dealt = m.resolved, bend = m.cf + m.G * (targets.length > 1 ? 0.36 : 0.3), end = m.defRank ? F - 4 : rank;
        out.arrows.push({
          key: `${key}t`, group: key, branch: true, tone: dealt ? "dealt" : "ghost", heads: 1, width: Math.max(15, s * 0.78),
          pts: [pt(pc.ca, bend), pt(pc.cl, bend), pt(pc.cl, end)],
          ...(dealt
            ? { medal: { at: pt(pc.cl, rank + m.cf * 0.46), n: p.dealt, dealt: true, r: r * 0.92 } }
            : { label: { at: pt(pc.cl, rank + m.cf * 0.46), text: "Trample", along: true } }),
        });
      }
    }
  });
}

const metrics = (w: number, vertical: boolean, G: number, dense: boolean, defRank: boolean, resolved: boolean, u: number): Metrics => {
  const h = w * RATIO, g = (dense ? 11 : 15) * u;
  return { w, cc: vertical ? w : h, cf: vertical ? h : w, g, gg: g * 2.6, G, lane: w * 0.36, s: Math.max(17, Math.min(30 * u, w * 0.2)), defRank, resolved };
};

const gapFor = (w: number, u: number): number => Math.max(64 * u, Math.min(98 * u, w * 0.66));

/** Left-to-right spans kept in order, each as near its wanted middle as the others and the room allow. */
function spread(wanted: readonly number[], widths: readonly number[], lo: number, hi: number, gap: number): number[] {
  const x = wanted.map((c, i) => c - widths[i]! / 2);
  for (let i = 0; i < x.length; i++) x[i] = Math.max(i ? x[i - 1]! + widths[i - 1]! + gap : lo, x[i]!);
  for (let i = x.length - 1; i >= 0; i--) x[i] = Math.min(i < x.length - 1 ? x[i + 1]! - widths[i]! - gap : hi - widths[i]!, x[i]!);
  return x;
}

/** The fights shown together (several only when I attack several players), in the room. */
export function layoutFable(view: CombatPrototypeView, fights: readonly FableFight[], room: FableRoom): FableLayout {
  const { vw, vh, u } = room;
  const flow = fights[0] ? flowOf(view, fights[0]) : "up";
  const out: Sink = { cards: [], arrows: [], dividers: [] };
  const ends: { seat: string; at: Pt }[] = [];
  const bottom = vh - 228 * u, wMax = 152 * u, wMin = 56 * u;
  const columns = fights.reduce((n, f) => n + f.fronts.reduce((k, fr) => k + fr.pairings.length, 0), 0);
  const walkers = fights.some((f) => f.fronts.some((fr) => fr.targetCard));
  const defRank = view.choosing !== "attack" || walkers;
  const benchOf = (h: number): number => (view.bench.length && flow !== "left" && flow !== "right" ? h * 0.5 + 12 * u : 0);
  let cardW = wMax;

  if (flow === "left" || flow === "right") {
    // Between opponents: pairs read sideways, stacked in files. The most room for the cards wins; fewer files on a tie.
    const top = 108 * u, lo = 26 * u, hi = vw - 26 * u, fight = fights[0]!;
    const dense = columns > 6, groups = groupsOf(fight, dense, view.resolved);
    const flat = groups.flatMap((grp) => grp.cols.map((col) => ({ grp, col })));
    const weigh = (c: Col): number => Math.max(1, c.pair.blockers.length) + (hasLane(c.pair, view.resolved) ? 0.3 : 0);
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
    let best: { w: number; files: Grp[][]; m: Metrics } | null = null;
    for (let count = 1; count <= Math.min(4, flat.length || 1); count++) {
      const files = filesOf(count), fileGap = 72 * u;
      for (let w = wMax; w >= wMin; w -= 2) {
        const m = metrics(w, false, gapFor(w, u), dense, true, view.resolved, u);
        const tall = Math.max(...files.map((f) => placeLine(f, m).extent));
        if (tall <= bottom - top && files.length * flowLength(m) + (files.length - 1) * fileGap <= hi - lo) {
          if (!best || w > best.w + 1) best = { w, files, m };
          break;
        }
      }
    }
    if (best) {
      const { m, files } = best, F = flowLength(m), fileGap = 72 * u;
      cardW = best.w;
      const wide = files.length * F + (files.length - 1) * fileGap;
      const x0 = Math.max(lo, Math.min(hi - wide, vw / 2 - wide / 2));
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
    return { flow, cardW, cards: out.cards, arrows: out.arrows, dividers: out.dividers, ends };
  }

  // Up or down: one line of columns per fight. The top row keeps clear of the corner chips unless the line needs the
  // whole width, when it starts beneath them.
  const under = { top: 112 * u, lo: 24 * u, hi: vw - 24 * u };
  const rooms = flow === "down" ? (room.seals ? [under] : [{ top: 66 * u, lo: 166 * u, hi: vw - 88 * u }, under]) : [{ ...under, top: 108 * u }];
  const dense = columns > 6, fightGap = 46 * u;
  const lines = fights.map((f) => groupsOf(f, dense, view.resolved));
  let pick: { w: number; m: Metrics; room: (typeof rooms)[number] } | null = null;
  for (const rm of rooms) {
    for (let w = wMax; w >= wMin; w -= 1) {
      const h = w * RATIO;
      let G = gapFor(w, u);
      // (declaring attackers: no rank faces mine yet, so the arrows take the room up to the plates)
      if (!defRank) G = Math.max(G, Math.min(210 * u, bottom - rm.top - h - benchOf(h)));
      const m = metrics(w, true, G, dense, defRank, view.resolved, u);
      const wide = lines.reduce((n, l) => n + placeLine(l, m).extent, 0) + (lines.length - 1) * fightGap;
      if (wide <= rm.hi - rm.lo && flowLength(m) + benchOf(h) <= bottom - rm.top) {
        if (!pick || w > pick.w) pick = { w, m, room: rm };
        break;
      }
    }
  }
  if (!pick) return { flow, cardW: 0, cards: [], arrows: [], dividers: [], ends };
  cardW = pick.w;
  const rm = pick.room, h = cardW * RATIO, bench = benchOf(h);
  // Slack along the flow goes to the gap first (longer arrows), then the picture sits against the hand's edge when it
  // has a bench, against the plates otherwise.
  const slack = bottom - rm.top - (flowLength(pick.m) + bench);
  const m = { ...pick.m, G: pick.m.G + Math.min(slack, (dense ? 44 : 22) * u) };
  const F = flowLength(m);
  const y0 = bench ? bottom - bench - F : rm.top + Math.max(0, bottom - rm.top - F) * (flow === "down" ? 0.12 : 0.3);
  const placed = lines.map((l) => placeLine(l, m));
  // My attack sits under the plate of whoever it is at; an attack on me sits over my own plate, where it ends.
  const wanted = fights.map((f, i) => room.plateX(f.seat) ?? (vw * (i + 1)) / (fights.length + 1));
  const xs = spread(wanted, placed.map((p) => p.extent), rm.lo, rm.hi, fightGap);
  placed.forEach((line, i) => {
    emit(line, m, flow, { x: xs[i]!, y: y0 }, out);
    ends.push({ seat: fights[i]!.seat, at: { x: xs[i]! + line.extent / 2, y: flow === "down" ? y0 + F : y0 } });
  });
  if (bench) {
    // My creatures the decision still offers: a back row peeking up behind my rank, each a tap or a drag away.
    const n = view.bench.length, lo = 24 * u, hi = vw - 24 * u, gap = 9 * u;
    const bw = Math.min(cardW, (hi - lo - (n - 1) * gap) / n);
    const step = bw >= 62 * u ? bw + gap : (hi - lo - 62 * u) / Math.max(1, n - 1);
    const w = Math.max(bw, 62 * u), wide = step * (n - 1) + w;
    const x0 = Math.max(lo, Math.min(hi - wide, vw / 2 - wide / 2));
    view.bench.forEach((f, i) => out.cards.push({ id: f.id, fighter: f, role: "bench", box: { x: x0 + i * step, y: y0 + F + 12 * u, w, h: bench - 12 * u }, count: 1 }));
  }
  return { flow, cardW, cards: out.cards, arrows: out.arrows, dividers: out.dividers, ends };
}

/** The pages of a combat: one per defending player, except that my attack on several players shows them side by side
 *  under their plates when the cards stay legible. */
export function fablePages(view: CombatPrototypeView, fights: readonly FableFight[], room: FableRoom): string[][] {
  if (fights.length < 2) return fights.map((f) => [f.seat]);
  if (view.outgoing && layoutFable(view, fights, room).cardW >= 122 * room.u) return [fights.map((f) => f.seat)];
  // A fight at me comes first.
  return [...fights].sort((a, b) => Number(b.mine) - Number(a.mine)).map((f) => [f.seat]);
}
