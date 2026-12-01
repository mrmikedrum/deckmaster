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
// and `STEPS`, and let the kind parked at the earlier stop state it (a Reaction's `intent`). step.ts does the rest.
import type { AttackRef, CardId } from "../protocol";
import type { Facts } from "./facts";

/** A play to make once the stated decision is answered ("after attackers are declared"), named as its option was. */
export interface Then {
  readonly card: CardId | null;
  readonly label: string;
}

export interface Stated {
  /** The kind of decision it answers. */
  readonly for: "attack";
  /** The picks, as the refs they named: option numbers are the decision's own, and shift from one to the next. */
  readonly pairs: readonly AttackRef[];
  /** What it was stated against (`basisOf`). */
  readonly basis: string;
  readonly gen: number;
  readonly turn: number;
  /** The stop was passed for it: the decision is answered from it if nothing changed. Otherwise it only keeps the picks
   *  across a stop (an activation made first), and the player still says when. */
  readonly passed: boolean;
  /** Another decision came between: shown to confirm, never sent unasked. */
  readonly disturbed: boolean;
  readonly then: Then | null;
}

/** What each merged step is called: "Opponents may respond before you <step>". */
export const STEPS: Readonly<Record<Stated["for"], string>> = { attack: "declare attackers" };
export const respondNote = (kind: Stated["for"]): string => `Opponents may respond before you ${STEPS[kind]}`;

/** Phases in which an attack stated ahead still waits for its decision. */
const WAITS: ReadonlySet<string> = new Set(["COMBAT_BEGIN", "COMBAT_DECLARE_ATTACKERS"]);

/**
 * What a stated attack hangs on: the legal pairings, every permanent on the battlefield (a new blocker changes the
 * plan as much as a lost attacker does), all the client knows of each creature and target it names, and the stack.
 */
export function basisOf(refs: readonly AttackRef[], f: Facts): string {
  const named = new Set<number>(refs.flatMap((r) => (typeof r.to === "number" ? [r.card, r.to] : [r.card])));
  const field = Object.entries(f.cards).filter(([, c]) => c.zone === "battlefield").map(([id]) => +id).sort((a, b) => a - b);
  return JSON.stringify([
    refs.map((r) => `${r.card}>${r.to}`).sort(),
    field,
    [...named].sort((a, b) => a - b).map((id) => f.cards[id]?.state ?? ""),
    f.stack.map((s) => s.id),
    f.seats.filter((s) => !s.out).map((s) => s.id),
  ]);
}

/** The stated pairs as this decision's options; a pair it no longer offers is left out. */
export function restate(pairs: readonly AttackRef[], refs: readonly AttackRef[]): number[] {
  return pairs.flatMap((p) => {
    const j = refs.findIndex((r) => r.card === p.card && r.to === p.to);
    return j < 0 ? [] : [j + 1];
  });
}

export function stated(refs: readonly AttackRef[], sel: readonly number[], f: Facts, passed: boolean, then: Then | null): Stated {
  return {
    for: "attack",
    pairs: sel.flatMap((o) => (refs[o - 1] ? [{ ...refs[o - 1]! }] : [])),
    basis: basisOf(refs, f),
    gen: f.gen,
    turn: f.turn,
    passed,
    disturbed: false,
    then,
  };
}

/** Still this game, this turn of mine, and not past its step. */
export const waits = (it: { readonly gen: number; readonly turn: number }, f: Facts): boolean =>
  it.gen === f.gen && it.turn === f.turn && f.active === f.me && !f.over && WAITS.has(f.phase);

/** The decision it was stated for has come: its picks there, and whether they go without asking. */
export function arrived(it: Stated, refs: readonly AttackRef[], f: Facts): { readonly sel: number[]; readonly send: boolean } {
  const sel = restate(it.pairs, refs);
  const same = !it.disturbed && sel.length === it.pairs.length && basisOf(refs, f) === it.basis;
  return { sel, send: it.passed && same };
}
