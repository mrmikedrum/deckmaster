// Combat facts from Forge and the tallies worn by nameplates when combat is on the table.
import type { ClashWing, CombatPairs, Defender, TablePlan } from "../layout";
import { engineCombat } from "../layout";
import type { CardId, CombatOutcome } from "../protocol";
import type { SeatId, TableModel } from "../model";
import type { SeatPlace } from "../theme";
import type { CombatTallyLabel, PlateTally, PlateView } from "../chrome/view";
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

/** Damage dealt by Forge to actual targets, including a player hit through a permanent defender. */
function combatDamage(model: TableModel): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of model.combat?.damage ?? []) {
    if (d.amount <= 0) continue;
    const k = defenderKey(d.target);
    out.set(k, (out.get(k) ?? 0) + d.amount);
  }
  return out;
}

/** Both tallies use the same live facts, or the same experimental outcome when supplied. */
export function combatProjection(
  model: TableModel | null,
  combat: CombatPairs | null,
  outcome: CombatOutcome | null = null,
) {
  const players = new Map<string, number>();
  const hits = new Map<string, number>();
  let label: CombatTallyLabel = "power unblocked";
  const dealing = model && ((model.combat?.damage.length ?? 0) > 0 || /^COMBAT_(FIRST_STRIKE_DAMAGE|DAMAGE|END)$/.test(model.phase));
  if (dealing) {
    label = "damage dealt";
    const dealt = combatDamage(model);
    for (const p of model.seats) players.set(String(p.id), dealt.get(`s${p.id}`) ?? 0);
  } else if (outcome) {
    label = outcome.ifUnblocked ? "damage if unblocked" : "projected damage";
    for (const p of outcome.players) players.set(p.player, p.damage);
    for (const hit of outcome.damage) {
      const k = `${hit.source}|${hit.target}`;
      hits.set(k, (hits.get(k) ?? 0) + hit.amount);
    }
  } else if (model && combat) {
    const blocked = new Set([...blockedOf(model), ...combat.blocks.map((b) => b.attacker)]);
    const missing = new Set<SeatId>();
    for (const a of combat.attacks) {
      if (!("seat" in a.defender)) continue;
      const seat = a.defender.seat;
      const power = blocked.has(a.attacker) ? 0 : model.cards.get(a.attacker)?.combatPower;
      if (power == null) missing.add(seat);
      else players.set(seat, (players.get(seat) ?? 0) + Math.max(0, power));
    }
    for (const seat of missing) players.delete(seat);
  }
  return {
    players,
    label,
    hit: (source: CardId, defender: Defender): number | null =>
      outcome && !dealing ? hits.get(`${source}|${"seat" in defender ? defender.seat : defender.card}`) ?? 0 : null,
  };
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

/** Each defending plate carries the current figure, coloured by the front. */
export function withTallies(
  plates: readonly PlateView[],
  model: TableModel,
  plan: TablePlan | null,
  projection: ReturnType<typeof combatProjection>,
): readonly PlateView[] {
  const wings = plan?.gathering?.wings ?? [];
  if (!wings.length) return plates;
  const me = model.viewer.perspective;
  const attacking = new Set(wings.map((w) => String(w.attacker)));
  return plates.map((p) => {
    const wing = wings.find((w) => w.defenderSeat === p.seat);
    const figure = projection.players.get(p.seat);
    const tally: PlateTally | null = wing && figure !== undefined ? {
      figure: String(figure),
      label: projection.label,
      tone: toneOf(wing, me),
      place: placeOf(model, wing.attacker),
    } : null;
    return tally || attacking.has(p.seat) ? { ...p, tally, attacking: attacking.has(p.seat) } : p;
  });
}
