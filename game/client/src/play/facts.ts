// The table as play needs it, as plain data: what a TableModel says that a prompt, a mark or a tap reads, with the
// model's readings (threat, the sweep) computed once per snapshot. Kept in play's state, so the state stays
// JSON-serialisable while the model (maps, functions) does not.
import type { CardId, Decision } from "../protocol";
import { cardCopyKeys, contentHash } from "../protocol";
import type { Attack, SeatId, StackItem, TableModel, Zone } from "../model";
import { asides, isCreatureSweep, threatens, topOf } from "../model";

export interface CardFact {
  /** The card's identity (same-named cards are the same card): "Face-down" face down. */
  readonly name: string;
  /** What it is called on screen. */
  readonly display: string;
  readonly zone: Zone;
  readonly owner: SeatId;
  readonly controller: SeatId;
  readonly tapped: boolean;
  /** What sets it apart from others of its name, in words (model `asides`): "tapped", "owned by Atraxa", "with Rancor". */
  readonly asides: readonly string[];
  readonly commander: boolean;
  /** The permanent it is attached to (an Aura, an Equipment), or null. */
  readonly attachedTo: CardId | null;
  /** Braced. */
  readonly cost: string;
  readonly text: string;
  readonly catalogued: boolean;
}

export interface ItemFact extends StackItem {
  /** Someone else's, aimed at me or mine (readings `threatens`). */
  readonly threat: boolean;
  /** The creature sweep the old prompt turned red for (readings `isCreatureSweep`). */
  readonly sweep: boolean;
}

export interface Facts {
  readonly rev: string;
  readonly playerState: string;
  readonly gen: number;
  /** The perspective seat: whose plays, marks and threats. */
  readonly me: SeatId;
  readonly mayAnswer: boolean;
  readonly turn: number;
  readonly combat: number | null;
  readonly attacks: readonly Attack[];
  readonly phase: string;
  readonly active: SeatId | null;
  readonly over: boolean;
  readonly seats: readonly { readonly id: SeatId; readonly name: string; readonly out: boolean }[];
  readonly cards: Readonly<Record<number, CardFact>>;
  readonly copyKeys: TableModel["copyKeys"];
  /** My hand, in the engine's order. */
  readonly hand: readonly CardId[];
  /** My commander, wherever it is. */
  /** Bottom first. */
  readonly stack: readonly ItemFact[];
  /** Attackers aimed at me while attackers are declared. */
  readonly attackersAtMe: readonly CardId[];
  /** Who declared blockers, while blockers are declared. */
  readonly blockerSeats: readonly SeatId[];
  /** The top of the stack is someone else's and aims at me or mine (readings `threatens`). */
  readonly threat: boolean;
  /** The top of the stack is the creature sweep the old prompt turned red for (readings `isCreatureSweep`). */
  readonly sweep: boolean;
  /** My cards someone else's stack item aims at. */
  readonly danger: readonly CardId[];
  /** "2 {G} 1 {U}", or "" when nothing floats. */
  readonly floating: string;
}

export function factsOf(m: TableModel, decision: Decision | null): Facts {
  const me = m.viewer.perspective;
  const cards: Record<number, CardFact> = {};
  for (const c of m.cards.values()) {
    cards[c.id] = {
      name: c.name,
      display: c.face.name,
      zone: c.zone,
      owner: c.owner,
      controller: c.controller,
      tapped: c.tapped,
      asides: asides(m, c),
      commander: c.commander,
      attachedTo: c.attachedTo ?? null,
      cost: c.castCost ? ("mana" in c.castCost ? c.castCost.mana : "") : c.face.cost,
      text: c.face.text,
      catalogued: c.face.catalogued,
    };
  }
  const top = topOf(m);
  const danger = new Set<CardId>();
  for (const st of m.stack) {
    if (st.controller === null || st.controller === me) continue;
    for (const t of st.targets) if ("card" in t && m.cards.get(t.card)?.controller === me) danger.add(t.card);
  }
  const attackersAtMe =
    m.phase === "COMBAT_DECLARE_ATTACKERS"
      ? (m.combat?.attackers ?? []).filter((a) => a.defending === me).map((a) => a.attacker)
      : [];
  const blockerSeats =
    m.phase === "COMBAT_DECLARE_BLOCKERS"
      ? [...new Set((m.combat?.blockers ?? []).map((b) => m.cards.get(b.blocker)?.controller).filter((s): s is SeatId => !!s))]
      : [];
  const pool = m.seat(me)?.manaPool ?? {};
  return {
    rev: m.rev,
    playerState: m.playerState,
    gen: m.gen,
    me,
    mayAnswer: m.viewer.mayAnswer,
    turn: m.turn,
    combat: m.combat?.ordinal ?? null,
    attacks: m.combat?.attackers ?? [],
    phase: m.phase,
    active: m.active,
    over: m.over,
    seats: m.seats.map((s) => ({ id: s.id, name: s.name as string, out: s.out })),
    cards,
    copyKeys: decision === m.decision || contentHash(JSON.stringify(decision)) === m.decisionRev ? m.copyKeys : cardCopyKeys(m.view, decision),
    hand: m.zone(me, "hand"),
    stack: m.stack.map((s) => ({
      ...s,
      threat: threatens(s, m),
      sweep: isCreatureSweep(s, m),
    })),
    attackersAtMe,
    blockerSeats,
    threat: !!top && threatens(top, m),
    sweep: !!top && isCreatureSweep(top, m),
    danger: [...danger],
    floating: Object.entries(pool)
      .filter(([, n]) => n > 0)
      .map(([color, n]) => `${n} {${color}}`)
      .join(" "),
  };
}

export const topItem = (f: Facts): ItemFact | undefined => f.stack[f.stack.length - 1];
/** On the battlefield now: what attacks, blocks and is attacked (a card that has left is no candidate, whatever a late
 *  gesture says). */
export const inPlay = (f: Facts, id: CardId): boolean => f.cards[id]?.zone === "battlefield";
export const cardOf = (f: Facts, id: CardId | null | undefined): CardFact | undefined => (id == null ? undefined : f.cards[id]);
export const seatName = (f: Facts, id: SeatId | null): string => (id === null ? "" : (f.seats.find((s) => s.id === id)?.name ?? id));
export const hasSeat = (f: Facts, name: string): boolean => f.seats.some((s) => s.id === name);
