// Declaring attackers on the board, for the two decisions that do it: `attack` itself, and a `play` stop the engine
// merged with it (its `ahead`). Tap a creature to pick it up, then tap what it attacks; or drag it there. A pile of
// twins counts up a tap at a time, and a drag sends all of it. Tapping an assigned creature takes it back and picks it up
// afresh; a tap on anything that cannot be attacked then puts everything down. What may attack and what may be attacked
// are the refs' and nothing else's.
import type { AttackRef, CardId, WhatIf } from "../../protocol";
import { seatId } from "../../model";
import type { Facts } from "../facts";
import { cardOf, inPlay } from "../facts";
import { attackOf } from "../intent";
import { aimAt, assignedOf, attackersOf, isTarget, pickUp, targetsOf } from "../interactions/declare";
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
  readonly guarded: boolean;
  readonly preview: WhatIf | null;
}

const optionsOf = (x: Declare): readonly number[] => x.guarded
  ? x.preview ? [...x.preview.available, ...x.preview.unverified] : []
  : x.refs.map((_, i) => i + 1);
const refOptions = (x: Declare): AttackRef[] => optionsOf(x).flatMap((n) => x.refs[n - 1] ?? []);
const offeredRefs = (x: Declare): AttackRef[] => {
  const assigned = assignedOf(x.draft.sel, x.refs);
  return refOptions(x).filter((r) => !assigned.has(r.card));
};
const targetRefs = (x: Declare): AttackRef[] => offeredRefs(x).filter((r) => !x.guarded || !x.draft.held.length || x.draft.held.includes(r.card));

/** A player a ref names who is still in the game: one who has left is no target. */
const seated = (f: Facts, name: string): boolean => f.seats.some((s) => s.id === name && !s.out);
const mineIn = (x: Declare, ids: readonly CardId[]): CardId[] => {
  const offered = attackersOf(offeredRefs(x));
  const assigned = assignedOf(x.draft.sel, x.refs);
  return ids.filter((id) => inPlay(x.f, id) && (offered.includes(id) || assigned.has(id) || x.draft.held.includes(id)));
};
const CANT = (n: number, all: boolean): string => (n === 1 ? (all ? "It can't attack there" : "One of them can't attack there") : all ? "They can't attack there" : `${n} of them can't attack there`);

/** Aim `cards` at `to`: those that may attack it are assigned; the rest stay picked up, with a word. */
function aim(x: Declare, cards: readonly CardId[], to: string | number, keep: readonly CardId[], drag = false): Reaction {
  if (x.guarded) {
    const assigned = assignedOf(x.draft.sel, x.refs);
    const atTarget = optionsOf(x).filter((n) => x.refs[n - 1]?.to === to);
    const moving = drag ? cards.filter((card) => assigned.has(card)) : [];
    if (moving.length) {
      const moves = atTarget.filter((n) => moving.includes(x.refs[n - 1]!.card));
      const alreadyThere = x.draft.sel.filter((n) => {
        const ref = x.refs[n - 1]!;
        return moving.includes(ref.card) && ref.to === to;
      });
      if (moves.length + alreadyThere.length !== moving.length) {
        return { toast: "Forge hasn't offered that attack for every assigned creature." };
      }
      const moved = moves.map((n) => x.refs[n - 1]!.card);
      const sel = [...x.draft.sel.filter((n) => !moved.includes(x.refs[n - 1]!.card)), ...moves];
      return { draft: { ...x.draft, sel } };
    }
    const options = atTarget.filter((n) => !assigned.has(x.refs[n - 1]!.card));
    const matches = options.filter((n) => cards.includes(x.refs[n - 1]!.card));
    if (!matches.length) return { toast: "Forge hasn't offered that attack" };
    if (drag && matches.length > 1) return { attackCandidates: matches };
    if (matches.length > 1 && matches.length === options.length) {
      const largest = x.preview?.allAttack[String(matches[0])];
      if (!largest) return { toast: "Forge couldn't verify a bulk attack. Choose attackers individually." };
      return {
        draft: { ...x.draft, sel: largest, held: [] },
        ...(largest.length - x.draft.sel.length < matches.length ? { toast: "Forge limited how many creatures can attack there." } : {}),
      };
    }
    // A set of individually verified additions does not prove that they can all be added together.
    const pick = matches[0]!;
    return {
      draft: { ...x.draft, sel: [...x.draft.sel, pick], held: keep.filter((id) => id !== x.refs[pick - 1]!.card) },
      ...(matches.length > 1 ? { toast: "Forge will check the remaining attackers after this pick." } : {}),
    };
  }
  const { sel, missed } = aimAt(x.draft, x.refs, cards, to);
  return {
    draft: { ...x.draft, sel, held: [...keep.filter((id) => !cards.includes(id)), ...missed.filter((id) => keep.includes(id))] },
    ...(missed.length ? { toast: CANT(missed.length, missed.length === cards.length) } : {}),
  };
}

/** What a tap or a drop landed on that can be attacked: a seat, or a permanent a ref names. */
function targetAt(x: Declare, at: Reached, refs: readonly AttackRef[] = targetRefs(x)): string | number | null {
  if (at.seat !== null) return isTarget(refs, at.seat) && seated(x.f, at.seat) ? at.seat : null;
  return at.ids.find((id) => inPlay(x.f, id) && isTarget(refs, id)) ?? null;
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
  const to = targetAt(x, onto, x.guarded ? refOptions(x).filter((r) => mine.includes(r.card)) : x.refs);
  return to === null ? {} : aim(x, mine, to, x.draft.held, true);
}

export function declareMarks(x: Declare, m: MarkSink): void {
  const on = assignedOf(x.draft.sel, x.refs);
  for (const id of attackersOf(offeredRefs(x))) if (!on.has(id)) m.card(id, x.draft.held.includes(id) ? "selected" : "option");
  for (const to of targetsOf(targetRefs(x))) {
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
  const { draft } = x, out: Btn[] = [];
  const all = attackersOf(offeredRefs(x));
  if (all.some((id) => !draft.held.includes(id))) out.push(btn("everyone", "All attack", () => ({ draft: { ...draft, held: all } })));
  if (draft.sel.length || draft.held.length) out.push(btn("clear", "Clear", () => ({ draft: { ...draft, sel: [], held: [], then: null } }), { role: "clear" }));
  if (draft.sel.length) out.push(btn("plan", "Plan", () => ({ plan: true }), { role: "plan" }));
  return out;
}

export function declareCombat(x: Declare): CombatDraft | null {
  if (!x.draft.sel.length) return null;
  return {
    attacks: x.draft.sel.flatMap((o) => {
      const r = x.refs[o - 1];
      return r ? [attackOf(r)] : [];
    }),
    blocks: [],
  };
}

export function declareCues(x: Declare, acts: ReadonlySet<CardId> = new Set()): DeclareCues {
  const on = assignedOf(x.draft.sel, x.refs);
  const tos = targetsOf(targetRefs(x));
  return {
    free: new Set(attackersOf(offeredRefs(x)).filter((id) => !on.has(id))),
    held: x.draft.held,
    targets: {
      cards: new Set(tos.filter((t): t is CardId => typeof t === "number")),
      seats: new Set(tos.filter((t) => typeof t === "string" && seated(x.f, t)).map((t) => seatId(t as string))),
    },
    acts,
    waiting: false,
  };
}
