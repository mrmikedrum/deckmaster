// Declaring attackers on the board, for the two decisions that do it: `attack` itself, and a `play` stop the engine
// merged with it (its `ahead`). Tap a creature to pick it up, then tap what it attacks; or drag it there. A pile of
// twins counts up a tap at a time, and a drag sends all of it. Tapping an assigned creature takes it back and picks it up
// afresh; a tap on anything that cannot be attacked then puts everything down. What may attack and what may be attacked
// are the refs' and nothing else's.
import type { AttackRef, CardId } from "../../protocol";
import { seatId } from "../../model";
import type { Target as ModelTarget } from "../../model";
import type { Facts } from "../facts";
import { cardOf, inPlay } from "../facts";
import { aimAt, assignedOf, attackersOf, everyone, isTarget, pickUp, targetsOf } from "../interactions/declare";
import type { Reached } from "../reach";
import type { Draft } from "../state";
import { shortCard } from "../text";
import type { CombatDraft, DeclareCues } from "../types";
import { btn } from "./kind";
import type { Btn, MarkSink, Reaction } from "./kind";

export interface Declare {
  readonly refs: readonly AttackRef[];
  readonly f: Facts;
  readonly draft: Draft;
}

/** A player a ref names who is still in the game: one who has left is no target. */
const seated = (f: Facts, name: string): boolean => f.seats.some((s) => s.id === name && !s.out);
const defenderOf = (to: string | number): ModelTarget => (typeof to === "number" ? { card: to as CardId } : { seat: seatId(to) });
const mineIn = (x: Declare, ids: readonly CardId[]): CardId[] => ids.filter((id) => inPlay(x.f, id) && x.refs.some((r) => r.card === id));
const CANT = (n: number, all: boolean): string => (n === 1 ? (all ? "It can't attack there" : "One of them can't attack there") : all ? "They can't attack there" : `${n} of them can't attack there`);

/** Aim `cards` at `to`: those that may attack it are assigned; the rest stay picked up, with a word. */
function aim(x: Declare, cards: readonly CardId[], to: string | number, keep: readonly CardId[]): Reaction {
  const { sel, missed } = aimAt(x.draft, x.refs, cards, to);
  return {
    draft: { ...x.draft, sel, held: [...keep.filter((id) => !cards.includes(id)), ...missed.filter((id) => keep.includes(id))] },
    ...(missed.length ? { toast: CANT(missed.length, missed.length === cards.length) } : {}),
  };
}

/** What a tap or a drop landed on that can be attacked: a seat, or a permanent a ref names. */
function targetAt(x: Declare, at: Reached): string | number | null {
  if (at.seat !== null) return isTarget(x.refs, at.seat) && seated(x.f, at.seat) ? at.seat : null;
  return at.ids.find((id) => inPlay(x.f, id) && isTarget(x.refs, id)) ?? null;
}

/** Null: not a declaring tap (the kind's own tap, or the app's default, applies). */
export function declareTap(x: Declare, at: Reached): Reaction | null {
  const { draft, refs } = x;
  const mine = mineIn(x, at.ids);
  if (mine.length) return { draft: { ...draft, ...pickUp(draft, refs, mine) } };
  if (!draft.held.length) return null;
  const to = targetAt(x, at);
  // Not something that can be attacked: the creatures are put down, and stay unassigned.
  return to === null ? { draft: { ...draft, held: [] } } : aim(x, draft.held, to, draft.held);
}

/** Null: the drag did not start on a creature that may attack. A pile dragged sends every one of it that may. */
export function declareDrag(x: Declare, from: Reached, onto: Reached): Reaction | null {
  const mine = mineIn(x, from.ids);
  if (!mine.length) return null;
  const to = targetAt(x, onto);
  return to === null ? {} : aim(x, mine, to, x.draft.held);
}

export function declareMarks(x: Declare, m: MarkSink): void {
  const on = assignedOf(x.draft.sel, x.refs);
  for (const id of attackersOf(x.refs)) if (!on.has(id)) m.card(id, x.draft.held.includes(id) ? "selected" : "option");
  for (const to of targetsOf(x.refs)) {
    if (typeof to === "string" && seated(x.f, to)) m.seat(seatId(to), "option");
    // (with creatures picked up, a permanent they may attack is the choice now: lit as one, in a pile opened too)
    else if (typeof to === "number" && x.draft.held.length && inPlay(x.f, to as CardId)) m.card(to as CardId, "option");
  }
}

export function declareHint(x: Declare): string | null {
  const { draft } = x, n = draft.held.length;
  if (n === 1) return `${shortCard(cardOf(x.f, draft.held[0])?.display ?? "")}: tap what it attacks`;
  if (n > 1) return `${n} creatures: tap what they attack`;
  return draft.sel.length ? null : "Tap a creature, then what it attacks · or drag it there";
}

/** "All attack", "Clear" and "Plan", each only while it would do something. */
export function declareButtons(x: Declare): Btn[] {
  const { draft, refs } = x, out: Btn[] = [];
  const all = everyone(draft, refs);
  if (all.some((id) => !draft.held.includes(id))) out.push(btn("everyone", "All attack", () => ({ draft: { ...draft, held: all } })));
  if (draft.sel.length || draft.held.length) out.push(btn("clear", "Clear", () => ({ draft: { ...draft, sel: [], held: [], then: null } }), { role: "clear" }));
  if (draft.sel.length) out.push(btn("plan", "Plan", () => ({ draft: { ...draft, held: [] }, plan: true }), { role: "plan" }));
  return out;
}

export function declareCombat(x: Declare): CombatDraft | null {
  if (!x.draft.sel.length) return null;
  return {
    attacks: x.draft.sel.flatMap((o) => {
      const r = x.refs[o - 1];
      return r ? [{ attacker: r.card, defender: defenderOf(r.to) }] : [];
    }),
    blocks: [],
  };
}

export function declareCues(x: Declare, acts: ReadonlySet<CardId> = new Set()): DeclareCues {
  const on = assignedOf(x.draft.sel, x.refs);
  const tos = targetsOf(x.refs);
  return {
    free: new Set(attackersOf(x.refs).filter((id) => !on.has(id))),
    held: x.draft.held,
    targets: {
      cards: new Set(tos.filter((t): t is CardId => typeof t === "number")),
      seats: new Set(tos.filter((t) => typeof t === "string" && seated(x.f, t)).map((t) => seatId(t as string))),
    },
    acts,
    waiting: false,
  };
}
