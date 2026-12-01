// Combat facts from Forge and the tallies worn by nameplates when combat is on the table.
import type { ClashWing, CombatPairs, Defender, TablePlan } from "../layout";
import { engineCombat } from "../layout";
import type { CardId } from "../protocol";
import type { SeatId, TableModel } from "../model";
import type { SeatPlace } from "../theme";
import type { PlateTally, PlateView } from "../chrome/view";
import type { CombatSight } from "./focus";

const PLACES: readonly SeatPlace[] = ["near", "left", "across", "right"];
const placeOf = (model: TableModel, seat: SeatId): SeatPlace =>
  PLACES[
    Math.max(
      0,
      model.seats.findIndex((s) => s.id === seat),
    ) % PLACES.length
  ] ?? "near";

/** A wing's tone: red at me, gold when the attackers are mine, the attacker's ink between opponents. */
export function toneOf(w: ClashWing, me: SeatId): PlateTally["tone"] {
  return w.defenderSeat === me ? "danger" : w.attacker === me ? "gold" : "ink";
}

/** A defender as a key: "s<seat>" or "c<card>". */
const defenderKey = (d: Defender): string => ("seat" in d ? `s${d.seat}` : `c${d.card}`);

/** Forge's damage steps and end of combat no longer need a prediction from the attackers' power. */
const powerPending = (model: TableModel): boolean =>
  !/^COMBAT_(?:(?:FIRST_STRIKE_)?DAMAGE|END)$/.test(model.phase) && !model.combat?.damage.length;

/**
 * The combat damage dealt in this combat to each defender, by defender key: Forge's facts (the engine's
 * `combat.damage`, after prevention, summed over the damage steps), each hit counted for the defender its source was
 * attacking when it landed, to that defender itself (not to a blocker), whatever the attacks are now.
 */
export function combatDamage(model: TableModel): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of model.combat?.damage ?? []) {
    if (d.defender === null || d.amount <= 0 || defenderKey(d.defender) !== defenderKey(d.target)) continue;
    const k = defenderKey(d.defender);
    out.set(k, (out.get(k) ?? 0) + d.amount);
  }
  return out;
}

/** The attackers Forge says are blocked (its verdict holds when the blockers leave, and drops when an effect unblocks);
 *  from an engine that does not say, those with a blocker now. */
export function blockedOf(model: TableModel | null): CardId[] {
  const c = model?.combat;
  if (!c) return [];
  return c.attackers
    .filter((a) => (a.blocked === null ? c.blockers.some((b) => b.attacker === a.attacker) : a.blocked))
    .map((a) => a.attacker);
}

/**
 * The combat as the focus hears of it (focus.ts `CombatSight`): its identity, a game's turn and Forge's combat ordinal
 * while the engine shows a combat in a combat step (so it ends with the combat, a jump to the main phase included),
 * and whether it raises the focus. The focus shows a battle's outcome, so it comes up for a fight of mine once blocks
 * are in (or I am asked for mine: `blocking`) and stays through tricks and damage. Attackers are declared on the board,
 * and an attack coming at me leaves me there too, where I act, until I go to my blocks.
 */
export function combatSightOf(
  model: TableModel | null,
  draft: CombatPairs | null,
  blocking: boolean,
  previous: CombatSight | undefined,
): CombatSight {
  if (!model || model.over || !/^COMBAT_/.test(model.phase)) return { key: "", wanted: false, fighting: false };
  const engine = engineCombat(model);
  void draft;
  const turn = `${model.gen}|${model.turn}|`;
  const sameCombat =
    previous?.key.startsWith(turn) &&
    model.phase !== "COMBAT_BEGIN" &&
    (model.phase !== "COMBAT_DECLARE_ATTACKERS" || !previous.fighting);
  const key =
    model.combat?.ordinal == null && sameCombat && previous ? previous.key : `${turn}${model.combat?.ordinal ?? 0}`;
  const me = model.viewer.perspective;
  const involved = (defender: Defender, protecting?: SeatId): boolean =>
    model.active === me ||
    ("seat" in defender ? defender.seat : (protecting ?? model.cards.get(defender.card)?.controller)) === me;
  const fighting =
    engine?.attacks.some((a) => involved(a.defender, a.defending)) ||
    model.combat?.damage.some((d) => d.defender && involved(d.defender));
  const continuing = previous?.key === key && previous.fighting && model.phase !== "COMBAT_DECLARE_ATTACKERS";
  const remembered = !!fighting || continuing;
  const blocksIn = model.phase === "COMBAT_DECLARE_BLOCKERS"
    ? model.combat?.blocksDeclared === true || (!engine && previous?.key === key && previous.wanted)
    : model.phase !== "COMBAT_BEGIN" && model.phase !== "COMBAT_DECLARE_ATTACKERS";
  return { key, wanted: me !== null && remembered && (blocksIn || blocking), fighting: remembered };
}

/**
 * The tallies the plates wear: each defending player's summed unblocked power ("−3"), in the wing's tone, while a
 * combat is shown (the clash or the table form); and the attacking player's mark.
 */
export function withTallies(
  plates: readonly PlateView[],
  model: TableModel,
  plan: TablePlan | null,
): readonly PlateView[] {
  const g = plan?.gathering;
  // (Once damage is dealt the plaque says what was; the tally, which counts what is coming, gives way.)
  if (!g || !g.wings.length || !powerPending(model)) return plates;
  const me = model.viewer.perspective;
  const by = new Map<string, { sum: number; tone: PlateTally["tone"]; place: SeatPlace }>();
  const attacking = new Set(g.wings.map((w) => String(w.attacker)));
  for (const w of g.wings) {
    if (!("seat" in w.defender)) continue;
    const k = String(w.defender.seat),
      was = by.get(k);
    by.set(k, { sum: (was?.sum ?? 0) + w.unblocked, tone: toneOf(w, me), place: placeOf(model, w.attacker) });
  }
  return plates.map((p) => {
    const t = by.get(p.seat);
    const tally: PlateTally | null = t && t.sum > 0 ? { figure: `−${t.sum}`, tone: t.tone, place: t.place } : null;
    return tally || attacking.has(p.seat) ? { ...p, tally, attacking: attacking.has(p.seat) } : p;
  });
}
