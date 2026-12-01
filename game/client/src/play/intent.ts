// Intent stated ahead of its decision: fewer priority stops without taking away a window to act.
//
// Some stops only stand between the player and a decision whose answer they already know: beginning of combat before
// declaring attackers is the first. When the engine previews the decision that follows a stop (`ahead` on the decision
// parked there), the player may answer it at once. The answer is kept as a `Stated` intent, the stop is passed for them,
// and when the engine asks the previewed decision the intent is restated against it:
//   - nothing it hangs on changed (`basisOf`): it is sent, marked `stated` so the record says where the answer came from;
//   - something changed (another decision came between, the legal pairings differ, the board or the stack moved): it is
//     never sent unasked. The picks that are still legal are shown for the player to confirm or adjust.
// Forge still asks every decision and checks every answer; the client only answers what it is asked. Wherever stops are
// merged this way the prompt says so (`respondNote`), since passing a stop lets the others act first.
//
// To merge another pair of stops: have the engine preview the later decision (`ahead`), add its kind to `Stated["for"]`
// and `STEPS`, and mark which answer passes the originating stop. step.ts does the rest.
import { seatId } from "../model";
import type { AttackRef, CardId, Decision } from "../protocol";
import type { Facts } from "./facts";
import type { Draft } from "./state";
import type { CombatDraft } from "./types";

/** A play to make after declaring attackers, named as its option was. */
export interface Then {
  readonly card: CardId | null;
  readonly label: string;
}

export interface CombatWindow {
  readonly gen: number;
  readonly turn: number;
  readonly combat: number | null;
}

export interface Stated extends CombatWindow {
  readonly for: "attack";
  readonly pairs: readonly AttackRef[];
  readonly held: readonly CardId[];
  readonly basis: string;
  readonly field: string;
  /** The stop was passed for this attack. Otherwise these are only editable picks. */
  readonly passed: boolean;
  /** A change was observed on the way to the decision, even if it later reverted. */
  readonly disturbed: boolean;
  readonly then: Then | null;
}

/** What each merged step is called: "Opponents may respond before you <step>". */
export const STEPS: Readonly<Record<Stated["for"], string>> = { attack: "declare attackers" };
export const respondNote = (kind: Stated["for"]): string => `Opponents may respond before you ${STEPS[kind]}`;

export const attackRefs = (d: Decision | null): readonly AttackRef[] | undefined =>
  d?.kind === "attack" ? d.refs : d?.kind === "play" ? d.ahead?.refs : undefined;

/** Every permanent's state matters, including potential blockers that do not appear in the attack options. */
export function fieldOf(f: Facts): string {
  return JSON.stringify([
    Object.entries(f.cards).flatMap(([id, c]) => c.zone === "battlefield" ? [[id, c.state, c.attachedTo]] : []),
    f.stack.map(({ id, targets, abilityTargets }) => [id, targets, abilityTargets]),
    f.seats.filter((s) => !s.out).map((s) => s.id),
  ]);
}

const basisOf = (refs: readonly AttackRef[]): string =>
  JSON.stringify(refs.map(({ card, to, defending }) => JSON.stringify([card, to, defending])).sort());

/** The stated pairs as this decision's options; a pair it no longer offers is left out. */
export function restate(pairs: readonly AttackRef[], refs: readonly AttackRef[]): number[] {
  return pairs.flatMap((p) => {
    const j = refs.findIndex((r) => r.card === p.card && r.to === p.to && r.defending === p.defending);
    return j < 0 ? [] : [j + 1];
  });
}

export function stated(refs: readonly AttackRef[], draft: Draft, f: Facts, passed: boolean): Stated {
  return {
    for: "attack",
    pairs: draft.sel.flatMap((o) => (refs[o - 1] ? [refs[o - 1]!] : [])),
    held: draft.held,
    basis: basisOf(refs),
    field: fieldOf(f),
    gen: f.gen,
    turn: f.turn,
    combat: f.combat,
    passed,
    disturbed: false,
    then: draft.then,
  };
}

export const sameCombat = (it: CombatWindow, f: Facts): boolean =>
  it.gen === f.gen && it.turn === f.turn && it.combat === f.combat && f.active === f.me && !f.over;

export const waits = (it: CombatWindow, f: Facts): boolean =>
  sameCombat(it, f) && (f.phase === "COMBAT_BEGIN" || f.phase === "COMBAT_DECLARE_ATTACKERS");

/** The decision it was stated for has come: its picks there, and whether they go without asking. */
export function arrived(it: Stated, refs: readonly AttackRef[]): { readonly sel: number[]; readonly send: boolean } {
  const sel = restate(it.pairs, refs);
  const same = !it.disturbed && sel.length === it.pairs.length && basisOf(refs) === it.basis;
  return { sel, send: it.passed && it.combat !== null && same };
}

export function attackOf(p: AttackRef): CombatDraft["attacks"][number] {
  const defender = typeof p.to === "number" ? { card: p.to as CardId } : { seat: seatId(p.to) };
  return p.defending == null ? { attacker: p.card, defender } : { attacker: p.card, defender, defending: seatId(p.defending) };
}
