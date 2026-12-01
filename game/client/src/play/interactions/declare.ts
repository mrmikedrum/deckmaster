// Declaring attackers on the board: creatures are picked up (a tap) and aimed at a target (a tap on it), or dragged
// there. Options are 1-based positions in the decision's refs, one per legal pair; a target is whatever a ref names
// (`to`: a player, or the id of a permanent that can be attacked), never a card type the client knows of.
import type { AttackRef, CardId } from "../../protocol";

export type To = AttackRef["to"];

/** The picks so far: the pairs assigned, and the creatures picked up and waiting for their target. */
export interface Declaring {
  readonly sel: readonly number[];
  readonly held: readonly CardId[];
}

export const attackersOf = (refs: readonly AttackRef[]): CardId[] => [...new Set(refs.map((r) => r.card))];
export const targetsOf = (refs: readonly AttackRef[]): To[] => [...new Set(refs.map((r) => r.to))];
export const isTarget = (refs: readonly AttackRef[], to: string | number): boolean => refs.some((r) => r.to === to);
export const assignedOf = (sel: readonly number[], refs: readonly AttackRef[]): Set<CardId> =>
  new Set(sel.flatMap((o) => (refs[o - 1] ? [refs[o - 1]!.card] : [])));

const without = (sel: readonly number[], refs: readonly AttackRef[], cards: readonly CardId[]): number[] =>
  sel.filter((o) => !cards.includes(refs[o - 1]?.card as CardId));

/**
 * A tap on my creatures, one card or a pile of twins (`ids`: those that may attack). One card: picked up; picked up
 * already, put down; assigned, taken back from its target and picked up afresh. A pile counts up: each tap picks up one
 * more that is free, then takes one more back from its target, and once every one is picked up the pile is put down.
 */
export function pickUp(d: Declaring, refs: readonly AttackRef[], ids: readonly CardId[]): Declaring {
  const on = assignedOf(d.sel, refs);
  const take = (id: CardId): Declaring => ({ sel: on.has(id) ? without(d.sel, refs, [id]) : d.sel, held: [...d.held, id] });
  if (ids.length === 1) {
    const id = ids[0]!;
    return d.held.includes(id) ? { sel: d.sel, held: d.held.filter((x) => x !== id) } : take(id);
  }
  const free = ids.find((id) => !d.held.includes(id) && !on.has(id));
  if (free !== undefined) return take(free);
  const assigned = ids.find((id) => on.has(id));
  if (assigned !== undefined) return take(assigned);
  return { sel: d.sel, held: d.held.filter((id) => !ids.includes(id)) };
}

/** Aims creatures at a target: each that may attack it is assigned there (leaving any other target); `missed` may not. */
export function aimAt(d: Declaring, refs: readonly AttackRef[], cards: readonly CardId[], to: string | number): { readonly sel: number[]; readonly missed: CardId[] } {
  let sel = [...d.sel];
  const missed: CardId[] = [];
  for (const card of cards) {
    const j = refs.findIndex((r) => r.card === card && r.to === to);
    if (j < 0) missed.push(card);
    else sel = [...without(sel, refs, [card]), j + 1];
  }
  return { sel, missed };
}

/** "All attack": every creature not yet assigned is picked up, as if each had been tapped. */
export const everyone = (d: Declaring, refs: readonly AttackRef[]): CardId[] => {
  const on = assignedOf(d.sel, refs);
  return attackersOf(refs).filter((id) => !on.has(id));
};
