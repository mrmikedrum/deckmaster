// The battle focus, laid out: pure geometry from the combat view and the room it has. Position says who is doing what:
// my creatures on the bottom and an opponent's on top, so my attack flows up and an attack on me flows down; a fight
// between opponents stays on the table.
//
// Their line and my line frame the marks. While I pick, leave the table's creature rows in reach below my line.
// Non-blockers and the stack stand in the wing on the right.
import type { CardId } from "../protocol";
import type { BattleSpell, CombatFighter, CombatFront, CombatPairing, BattleView } from "./view";

export interface Pt {
  readonly x: number;
  readonly y: number;
}
export interface Box extends Pt {
  readonly w: number;
  readonly h: number;
}
export type Flow = "up" | "down";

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
   * theirs that may yet block, standing in their line.
   * ready: an eligible creature of mine without an assignment.
   * aside: one of theirs out of the fight, small in the wing.
   */
  readonly role: "attacker" | "blocker" | "walker" | "stand" | "ready" | "aside";
  readonly box: Box;
  /** Identical tokens standing behind this one. */
  readonly copies: readonly CombatFighter[];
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
  /** The blocker at the end of this strike, when it has one. */
  readonly blocker?: CardId;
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
  readonly piles: readonly BattlePile[];
  /** The stack in the wing, top first. */
  readonly stack: readonly { readonly spell: BattleSpell; readonly box: Box }[];
  /** The wing's sign: what stands in it. */
  readonly sign: { readonly text: string; readonly at: Pt } | null;
}

export interface BattlePile {
  readonly key: string;
  readonly label: string;
  readonly cards: readonly CombatFighter[];
  readonly box: Box;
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

export function fableFights(view: BattleView): FableFight[] {
  const by = new Map<string, FableFight>();
  for (const f of view.fronts) {
    const seat = f.targetSeat ?? f.key;
    const at = by.get(seat);
    const player = f.targetCard ? null : f;
    by.set(seat, {
      seat,
      name: at?.name ?? f.name,
      order: f.seatOrder,
      mine: f.incoming,
      fronts: [...(at?.fronts ?? []), f],
      unblocked: (at?.unblocked ?? 0) + (player?.unblocked ?? 0),
      dealt: (at?.dealt ?? 0) + (player?.dealt ?? 0),
    });
  }
  return [...by.values()].sort((a, b) => a.order - b.order);
}

interface Col {
  readonly pair: CombatPairing;
  readonly copies: readonly CombatFighter[];
  readonly power: number;
}
interface Grp {
  readonly front: CombatFront;
  readonly cols: readonly Col[];
  readonly walker: CombatFighter | null;
}

const twin = (a: CombatFighter): string => JSON.stringify([a.name, a.image, a.stats, a.statInk, a.keywords, a.tapped]);

/** Identical unblocked copies share a face and count. Distinct assignments keep their own columns. */
function columnsOf(front: CombatFront, resolved: boolean): Col[] {
  const out: Col[] = [];
  const twins = new Map<string, number>();
  for (const pair of front.pairings) {
    const a = pair.attacker;
    const plain = !resolved && !pair.blocked && a.copy && !a.damage && !a.fallen;
    const key = plain ? twin(a) + (a.mark ?? "") : null;
    const at = key === null ? undefined : twins.get(key);
    const power = a.gone ? 0 : Math.max(0, a.power ?? 0);
    if (at !== undefined) {
      const c = out[at]!;
      out[at] = { ...c, copies: [...c.copies, a], power: c.power + power };
    } else {
      if (key !== null) twins.set(key, out.length);
      out.push({ pair, copies: [a], power });
    }
  }
  return out;
}

/** `walkers`: the planeswalker attacked stands opposite its unblocked attackers (once blocks are in; before that it
 *  stands in its controller's line with their other cards). */
const groupsOf = (fight: FableFight, resolved: boolean, walkers: boolean): Grp[] =>
  fight.fronts.map((front) => {
    const cols = columnsOf(front, resolved);
    return {
      front,
      // An unblocked attacker lands on the planeswalker it attacks: those columns go last, the walker opposite them.
      cols,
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
}
interface PlacedGrp {
  readonly grp: Grp;
  readonly cols: readonly PlacedCol[];
  readonly walkerC: number | null;
}

function placeLine(groups: readonly Grp[], m: Metrics): { extent: number; groups: PlacedGrp[] } {
  let c = 0;
  const out: PlacedGrp[] = [];
  groups.forEach((grp, gi) => {
    if (gi) c += m.gg;
    const cols: PlacedCol[] = [];
    grp.cols.forEach((col, i) => {
      if (i) c += m.g;
      const k = Math.max(1, col.pair.blockers.length);
      const span = k * m.cc + (k - 1) * m.g;
      const lane = !m.raised && hasLane(col.pair, m.resolved) ? m.lane + m.g * 0.5 : 0;
      const c0 = c;
      cols.push({
        col,
        ca: c0 + span / 2,
        cbs: col.pair.blockers.map((_, j) => c0 + m.cc / 2 + j * (m.cc + m.g)),
        cl: lane ? c0 + span + m.g * 0.5 + m.lane / 2 : null,
      });
      c += span + lane;
    });
    let walkerC: number | null = null;
    if (grp.walker) {
      const hit = cols.filter((p) => !p.col.pair.blocked);
      if (hit.length) walkerC = hit[0]!.ca;
      else {
        if (cols.length) c += m.g;
        walkerC = c + m.cc / 2;
        c += m.cc;
      }
    }
    out.push({ grp, cols, walkerC });
  });
  return { extent: c, groups: out };
}

const flowLength = (m: Metrics): number => 2 * m.cf + m.G;

interface Sink {
  cards: FableCard[];
  strikes: Strike[];
}

/** One line of groups onto the screen: `origin` is the line's corner at cross 0, flow 0 for "down" and "right", and at
 *  cross 0, flow F for "up" and "left" (the flow runs toward smaller y or x). */
function emit(line: { groups: PlacedGrp[] }, m: Metrics, flow: Flow, origin: Pt, out: Sink): void {
  const F = flowLength(m);
  const pt = (c: number, f: number): Pt => {
    return { x: origin.x + c, y: origin.y + (flow === "down" ? f : F - f) };
  };
  const box = (c: number, f0: number): Box => {
    const a = pt(c - m.cc / 2, f0),
      b = pt(c + m.cc / 2, f0 + m.cf);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  };
  const root = m.cf + 2,
    rank = m.cf + m.G,
    s = m.s,
    sh = s * 1.1,
    r = Math.max(12, s * 0.62);
  const edge = flow === "down" ? m.cf + m.G * 0.58 : F - 3;
  const figureAt = (across: number, fraction: number): Pt =>
    pt(across, flow === "down" ? m.cf + m.G * 0.44 : rank + m.cf * fraction);
  line.groups.forEach((pg) => {
    if (pg.grp.walker && pg.walkerC !== null)
      out.cards.push({
        id: pg.grp.walker.id,
        fighter: pg.grp.walker,
        role: "walker",
        box: box(pg.walkerC, rank),
        copies: [pg.grp.walker],
      });
    for (const pc of pg.cols) {
      const p = pc.col.pair,
        a = p.attacker,
        key = `a${a.id}`;
      const heads = a.keywords.includes("Double strike") ? 2 : 1;
      const strike = a.keywords.find((k) => k === "Double strike" || k === "First strike");
      const tag = strike
        ? { label: { at: pt(pc.ca + s * 0.5 + 9, m.cf + Math.min(16, m.G * 0.22)), text: strike, along: false } }
        : {};
      out.cards.push({ id: a.id, fighter: a, role: "attacker", box: box(pc.ca, 0), copies: pc.col.copies });
      p.blockers.forEach((b, j) =>
        out.cards.push({ id: b.id, fighter: b, role: "blocker", box: box(pc.cbs[j]!, rank), copies: [b] }),
      );
      // A creature that has left the fight strikes nothing: its place is kept, its mark is not.
      if (a.gone && !(m.resolved && (p.dealt > 0 || p.blockers.some((b) => b.damage > 0)))) continue;
      if (m.raised) {
        // Declared and unopposed so far: a raised point over the attacker, its power on it, and the planeswalker it
        // is aimed at when it is not at the player.
        out.strikes.push({
          key,
          group: key,
          state: "raised",
          heads,
          width: s,
          ...tag,
          pts: [pt(pc.ca, root), pt(pc.ca, m.cf + Math.min(m.G - 8, s * 2.9))],
          figure: { at: pt(pc.ca, m.cf + r * 1.25), n: pc.col.power, dealt: false, r },
          ...(pg.grp.front.targetCard ? { aimed: pg.grp.front.targetCard } : {}),
        });
        continue;
      }
      if (!p.blocked) {
        const dealt = m.resolved;
        const n = dealt ? p.dealt : pc.col.power;
        const state = dealt ? "dealt" : "set";
        if (pg.walkerC !== null) {
          // Onto the planeswalker it attacks: straight when it stands opposite, else by a yoke through the gap.
          const straight = Math.abs(pc.ca - pg.walkerC) < 1,
            mid = m.cf + m.G * 0.56;
          out.strikes.push({
            key,
            group: key,
            state,
            heads,
            width: s,
            ...tag,
            pts: straight
              ? [pt(pc.ca, root), pt(pc.ca, rank - 3)]
              : [pt(pc.ca, root), pt(pc.ca, mid), pt(pg.walkerC, mid), pt(pg.walkerC, rank - 3)],
            figure: { at: pt(pc.ca, m.cf + (straight ? m.G * 0.36 : m.G * 0.27)), n, dealt, r },
          });
        } else
          out.strikes.push({
            key,
            group: key,
            state,
            heads,
            width: s,
            ...tag,
            pts: [pt(pc.ca, root), pt(pc.ca, edge)],
            figure: { at: figureAt(pc.ca, 0.4), n, dealt, r },
          });
        continue;
      }
      // Blocked: the mark meets each blocker at a shield. A blocker that has left still leaves its shield.
      const tip = rank - sh - 2,
        shield = rank - sh / 2,
        yoke = m.cf + m.G * 0.34;
      const targets = pc.cbs.length ? pc.cbs : [pc.ca];
      targets.forEach((cb, j) =>
        out.strikes.push({
          key: `${key}b${j}`,
          group: key,
          state: m.resolved && (p.blockers[j]?.damage ?? 0) > 0 ? "dealt" : "set",
          heads,
          width: s,
          ...(j === 0 ? tag : {}),
          ...(j ? { branch: true } : {}),
          pts:
            Math.abs(cb - pc.ca) < 1
              ? [pt(pc.ca, root), pt(cb, tip)]
              : [pt(pc.ca, root), pt(pc.ca, yoke), pt(cb, yoke), pt(cb, tip)],
          ...(p.blockers[j] ? { blocker: p.blockers[j].id } : {}),
          shield: { at: pt(cb, shield), size: sh },
        }),
      );
      if (pc.cl !== null) {
        // Past the blockers, down a lane of its own: only possible until Forge reports what went through.
        const dealt = m.resolved,
          bend = m.cf + m.G * (targets.length > 1 ? 0.34 : 0.3);
        out.strikes.push({
          key: `${key}t`,
          group: key,
          branch: true,
          state: dealt ? "dealt" : "possible",
          heads: 1,
          width: Math.max(13, s * 0.78),
          pts: [pt(pc.ca, bend), pt(pc.cl, bend), pt(pc.cl, edge)],
          ...(dealt
            ? { figure: { at: figureAt(pc.cl, 0.46), n: p.dealt, dealt: true, r: r * 0.92 } }
            : { label: { at: figureAt(pc.cl, 0.46), text: "Trample", along: true } }),
        });
      }
    }
  });
}

const metrics = (w: number, G: number, dense: boolean, resolved: boolean, raised: boolean, u: number): Metrics => {
  const h = w * RATIO,
    g = (dense ? 10 : 14) * u;
  return {
    w,
    cc: w,
    cf: h,
    g,
    gg: g * 2.4,
    G,
    lane: w * 0.36,
    s: Math.max(15, Math.min(26 * u, w * 0.19)),
    resolved,
    raised,
  };
};

type CopyGroup = { fighter: CombatFighter; copies: CombatFighter[] };

function row(fighters: readonly CombatFighter[]): CopyGroup[] {
  const out: CopyGroup[] = [];
  const twins = new Map<string, CopyGroup>();
  for (const fighter of fighters) {
    const key = fighter.copy ? twin(fighter) + (fighter.mark ?? "") : null;
    const group = key === null ? undefined : twins.get(key);
    if (group) group.copies.push(fighter);
    else {
      const next = { fighter, copies: [fighter] };
      if (key !== null) twins.set(key, next);
      out.push(next);
    }
  }
  return out;
}

const LIMIT = 7;
const important = (a: CombatFighter, b: CombatFighter): number =>
  Number(b.mark === "selected") - Number(a.mark === "selected") || b.importance - a.importance || a.id - b.id;

/** Use importance to choose who stays out, leaving those cards in their existing order. */
function visible<T>(items: readonly T[], fighter: (item: T) => CombatFighter, cap: number): Set<T> {
  return new Set([...items].sort((a, b) => important(fighter(a), fighter(b))).slice(0, cap));
}

/** The wing on the right: their creatures out of the fight, small at its top, and the stack standing in its middle. */
const WING = 146,
  WING_GAP = 14;

export interface FablePage {
  readonly fights: readonly FableFight[];
  readonly seat: string | null;
}

/** Keep an eligible group in the same slot throughout the decision. Assignments change its mark and links. */
function layChoices(
  out: Sink, view: BattleView, slots: readonly CopyGroup[], cap: number, boxAt: (slot: number) => Box,
): CombatFighter[] {
  const picked = new Set(view.fronts.flatMap((front) => front.pairings.flatMap((pair) =>
    view.outgoing ? [pair.attacker.id] : pair.blockers.map((b) => b.id))));
  const role = view.outgoing ? "attacker" : "blocker";
  const own = out.cards.filter((c) => c.role === role);
  const overflow: CombatFighter[] = [];
  const moved = new Map<CardId, Pt>();
  const hidden = new Set<CardId>();
  const waiting: FableCard[] = [];
  const free: number[] = slots.some((slot) => slot.copies.length > 1) ? [Math.min(cap, slots.length)] : [];
  const place = (card: FableCard, i: number) => {
    const box = boxAt(i);
    moved.set(card.id, { x: box.x + box.w / 2 - card.box.x - card.box.w / 2, y: box.y - card.box.y });
    out.cards[out.cards.indexOf(card)] = { ...card, box };
  };
  for (const [i, slot] of slots.entries()) {
    const ids = new Set(slot.copies.map((c) => c.id));
    const assigned = own.filter((c) => ids.has(c.id));
    const available = slot.copies.filter((c) => !picked.has(c.id));
    if (i >= cap) {
      waiting.push(...assigned);
      overflow.push(...available);
      continue;
    }
    if (available[0]) {
      const fighter = available[0];
      out.cards.push({ id: fighter.id, fighter, box: boxAt(i), role: "ready", copies: available });
      waiting.push(...assigned);
    } else if (assigned[0]) {
      place(assigned[0], i);
      waiting.push(...assigned.slice(1));
    } else free.push(i);
  }
  for (const [i, card] of waiting.entries()) {
    if (free[i] !== undefined) place(card, free[i]!);
    else {
      hidden.add(card.id);
      overflow.push(...card.copies);
    }
  }
  out.cards = out.cards.filter((c) => c.role !== role || !hidden.has(c.id));
  out.strikes = out.strikes.flatMap((strike) => {
    const id = (view.outgoing ? Number(strike.group.slice(1)) : strike.blocker) as CardId | undefined;
    if (id === undefined) return [strike];
    if (hidden.has(id)) return [];
    const delta = moved.get(id);
    if (!delta) return [strike];
    const shift = (p: Pt): Pt => ({ x: p.x + delta.x, y: p.y + delta.y });
    if (view.outgoing) return [{
      ...strike,
      pts: strike.pts.map(shift),
      ...(strike.figure ? { figure: { ...strike.figure, at: shift(strike.figure.at) } } : {}),
      ...(strike.label ? { label: { ...strike.label, at: shift(strike.label.at) } } : {}),
    }];
    const end = shift(strike.pts.at(-1)!);
    return [{
      ...strike,
      pts: [strike.pts[0]!, end],
      ...(strike.shield ? { shield: { ...strike.shield, at: shift(strike.shield.at) } } : {}),
    }];
  });
  return overflow;
}

/** A page of the battle, in the room. */
export function layoutFable(view: BattleView, page: FablePage, room: FableRoom): FableLayout {
  const { vw, vh, u } = room,
    fights = page.fights;
  const flow = view.outgoing ? "up" : "down";
  const out: Sink = { cards: [], strikes: [] };
  const piles: BattlePile[] = [];
  const choosingOnTable = !view.choiceCards && (view.choosing || (view.targeting && view.sides.some((s) => s.mine && s.others.some((f) => f.mark))));
  const bottom = choosingOnTable ? Math.min(vh * 0.49, vh - 254 * u) : vh - 315 * u,
    wMax = 150 * u,
    wMin = 54 * u;

  const resolved = view.resolved;
  // The wing: the stack stands in it, level with the gap between the lines.
  const wingX = vw - (24 + WING) * u,
    wingW = WING * u;
  const stackOf = (): FableLayout["stack"] => {
    const h = wingW * RATIO,
      n = view.stack.length;
    const top = bottom - h - 80 * u;
    const step = Math.min(26 * u, Math.max(0, top - 112 * u) / Math.max(n - 1, 1));
    const y0 = top - (n - 1) * step;
    // (top first: the top stands in front, lowest, the ones under it showing their heads above)
    return view.stack.map((spell, i) => ({ spell, box: { x: wingX, y: y0 + (n - 1 - i) * step, w: wingW, h } }));
  };
  let sign: FableLayout["sign"] = null;
  const pile = (key: string, label: string, cards: readonly CombatFighter[], x: number, y: number, w: number): void => {
    if (cards.length)
      piles.push({
        key,
        label,
        cards: [...cards].sort((a, b) => b.importance - a.importance || a.id - b.id),
        box: { x, y, w, h: 32 * u },
      });
  };
  // Up or down. The lines keep clear of the corner chips unless they need the whole width, when they start beneath
  // them; they keep clear of the wing always.
  const hi = wingX - WING_GAP * u;
  const under = { top: 112 * u, lo: 24 * u };
  const rooms =
    flow === "down" ? (room.seals ? [under] : [{ top: 66 * u, lo: 166 * u }, under]) : [{ ...under, top: 108 * u }];
  // Before blocks are in, my attack faces their line as it stands: everyone of theirs who may yet block, and the
  // planeswalkers there (attacked, or mine to attack). After, their blockers stand opposite what they block.
  const raised = flow === "up" && view.stage === "attackers";
  const them = view.sides.find((s) => s.seat === page.seat);
  const attacked = fights.flatMap((f) => f.fronts.flatMap((fr) => (fr.targetCard ? [fr.targetCard] : [])));
  const otherPage = fights.length === 0 && view.choosing !== "attack";
  const standing =
    raised || otherPage
      ? row([
          ...attacked,
          ...(them?.others ?? []).filter((f) => f.walker || (!f.tapped && f.creature) || (otherPage && f.mark)),
        ])
      : [];
  const stood = new Set(standing.flatMap((x) => x.copies.map((f) => f.id)));
  const resolvedGroups = fights.flatMap((f) => groupsOf(f, resolved, !raised));
  const columns = resolvedGroups.flatMap((g) => g.cols);
  const walkers = resolvedGroups.flatMap((g) => g.walker ?? []);
  const cap = Math.max(1, Math.min(LIMIT, Math.floor((hi - under.lo) / (125 * u))));
  const slots = row(view.choiceCards?.map((f) => ({ ...f, mark: null })) ?? []);
  const spacing = 14 * u;
  // Leave one slot for a copy that steps out of a group that remains in the line.
  const ownSlots = Math.max(1, Math.min(cap, slots.length) + Number(slots.some((slot) => slot.copies.length > 1)));
  const slotW = Math.min(125 * u, (hi - under.lo - (ownSlots - 1) * spacing) / ownSlots);
  const slotH = slotW * RATIO;
  const clearance = (h: number): number => slots.length ? Math.max(0, slotH - h) : 0;
  const shown = visible(columns, (c) => c.pair.attacker, cap);
  const allBlocks = columns.flatMap((c) => c.pair.blockers);
  // A blocker whose attacker folded goes into the other side's pile too.
  const blockers = visible(
    columns.filter((c) => shown.has(c)).flatMap((c) => c.pair.blockers),
    (f) => f,
    Math.max(0, cap - walkers.length),
  );
  const lines = [
    resolvedGroups
      .map((g) => ({
        ...g,
        cols: g.cols
          .filter((c) => shown.has(c))
          .map((c) => ({
            ...c,
            pair: { ...c.pair, blockers: c.pair.blockers.filter((b) => blockers.has(b)) },
          })),
      }))
      .filter((g) => g.cols.length || g.walker),
  ];
  const standVisible = visible(standing, (x) => x.fighter, cap);
  const dense = shown.size >= 6;
  let pick: { w: number; m: Metrics; top: number; lo: number } | null = null;
  for (const rm of rooms) {
    for (let w = wMax; w >= wMin; w -= 1) {
      const G = Math.max(58 * u, Math.min(74 * u, w * 0.54));
      const m = metrics(w, G, dense, resolved, raised, u);
      const wide = lines.reduce((n, l) => n + placeLine(l, m).extent, 0);
      const stand = standVisible.size * (w + m.g) - m.g;
      if (Math.max(wide, stand) <= hi - rm.lo && flowLength(m) + clearance(m.cf) <= bottom - rm.top) {
        if (!pick || w > pick.w) pick = { w, m, top: rm.top, lo: rm.lo };
        break;
      }
    }
  }
  if (!pick) return { flow, cardW: 0, cards: [], strikes: [], piles, stack: stackOf(), sign };
  const m = pick.m,
    cardW = pick.w,
    h = cardW * RATIO,
    F = flowLength(m),
    lo = pick.lo;
  const y0 = bottom - F - clearance(h);
  const line = placeLine(lines[0]!, m);
  const centre = (seat: string | null): number => room.plateX(seat) ?? (lo + hi) / 2;
  const x0 = flow === "up" ? lo : Math.max(lo, Math.min(hi - line.extent, centre(view.me) - line.extent / 2));
  emit(line, m, flow, { x: x0, y: y0 }, out);
  standing
    .filter((x) => standVisible.has(x))
    .forEach((x, i) =>
      out.cards.push({
        id: x.fighter.id,
        fighter: x.fighter,
        role: x.fighter.walker ? "walker" : "stand",
        box: { x: lo + i * (cardW + m.g), y: y0, w: cardW, h },
        copies: x.copies,
      }),
    );

  const choicesOver = slots.length ? layChoices(out, view, slots, cap, (i) => ({
    x: under.lo + i * (slotW + spacing), y: bottom - slotH, w: slotW, h: slotH,
  })) : [];
  const stack = stackOf();
  const stackTop = stack.length ? Math.min(...stack.map((s) => s.box.y)) : y0 + m.cf + m.G + 48 * u;
  const asideAll = row((them?.others ?? []).filter((f) => !stood.has(f.id)));
  const wingTop = Math.max(112 * u, y0),
    signH = 26 * u,
    gap = 8 * u;
  const w = (wingW - gap) / 2,
    peek = w * 0.62;
  const rows = Math.max(0, Math.floor((stackTop - wingTop - 36 * u - signH) / (peek + gap)));
  const theirLine = (flow === "up" ? blockers.size + walkers.length : shown.size) + standVisible.size;
  const asideShown = visible(asideAll, (x) => x.fighter, Math.max(0, Math.min(rows * 2, cap - theirLine)));
  const word = raised ? "Out of position" : flow === "down" ? "Not attacking" : "Not blocking";
  if (asideShown.size) sign = { text: word, at: { x: wingX + wingW / 2, y: wingTop + signH / 2 } };
  asideAll
    .filter((x) => asideShown.has(x))
    .forEach((x, i) =>
      out.cards.push({
        id: x.fighter.id,
        fighter: x.fighter,
        role: "aside",
        box: { x: wingX + (i % 2) * (w + gap), y: wingTop + signH + Math.floor(i / 2) * (peek + gap), w, h: peek },
        copies: x.copies,
      }),
    );
  const extraAttackers = columns.filter((c) => !shown.has(c)).flatMap((c) => c.copies);
  const extraBlockers = allBlocks.filter((b) => !blockers.has(b));
  const extraMine = [...(flow === "up" ? extraAttackers : extraBlockers), ...choicesOver];
  const extraTheirs = [
    ...(flow === "up" ? extraBlockers : extraAttackers),
    ...standing.filter((x) => !standVisible.has(x)).flatMap((x) => x.copies),
    ...asideAll.filter((x) => !asideShown.has(x)).flatMap((x) => x.copies),
  ];
  pile("mine", "More of yours", extraMine, wingX, bottom - 32 * u, wingW);
  pile(
    "theirs",
    "More of theirs",
    extraTheirs,
    wingX,
    Math.max(
      wingTop + (asideShown.size ? signH + Math.ceil(asideShown.size / 2) * (peek + gap) : 0),
      Math.min(stackTop - 36 * u, y0 + m.cf + m.G + 12 * u),
    ),
    wingW,
  );
  return { flow, cardW, cards: out.cards, strikes: out.strikes, piles, stack, sign };
}

/** Each opponent has a page while declaring or choosing a target. Otherwise page through involved opponents. */
export function fablePages(view: BattleView, fights: readonly FableFight[], seats: readonly string[]): FablePage[] {
  if (view.choosing === "attack" || view.targeting || view.stackSeats.size)
    return seats
      .filter(
        (seat) =>
          seat !== view.me &&
          (view.choosing === "attack" ||
            view.targeting ||
            view.stackSeats.has(seat) ||
            (view.outgoing ? fights.some((f) => f.seat === seat) : view.sourceSeat === seat)),
      )
      .map((seat) => ({
        seat,
        fights: fights.filter((f) => (view.outgoing ? f.seat === seat : view.sourceSeat === seat)),
      }));
  return view.outgoing ? fights.map((f) => ({ fights: [f], seat: f.seat })) : [{ fights, seat: view.sourceSeat }];
}
