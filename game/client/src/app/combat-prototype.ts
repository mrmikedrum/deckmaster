// Prototype only. Read Forge's combat/damage facts and the existing play draft for ?combat=ranks|duel|muster.
import type {
  CombatArrows,
  CombatCrest,
  CombatDesign,
  CombatFighter,
  CombatFront,
  CombatPairing,
  CombatPrototypeView,
} from "../chrome/view";
import type { CombatPairs } from "../layout";
import type { SeatId, TableModel } from "../model";
import { seatId } from "../model";
import type { AttackDecision, BlockDecision, CardId } from "../protocol";
import { shortName } from "../theme";
import { combatDamage } from "./clash";

export function combatDesignOf(key: string | null): CombatDesign | null {
  return key === "ranks" || key === "duel" || key === "muster" ? key : null;
}

type Attack = CombatPairs["attacks"][number];
const keyOf = (t: Attack["defender"]): string => ("seat" in t ? `s${t.seat}` : `c${t.card}`);
export function combatArrowsOf(value: string | null): CombatArrows {
  switch (value) {
    case "today":
    case "flow":
    case "standards":
    case "crests":
    case "facing":
    case "banners":
      return value;
    default:
      return "red";
  }
}

const PLACES = ["near", "left", "across", "right"] as const;
const KEYWORDS = ["Trample", "First strike", "Double strike"];

export function combatPrototypeOf(
  model: TableModel,
  combat: CombatPairs | null,
  marks: ReadonlyMap<CardId, string>,
  design: CombatDesign,
  choosingBlocks: boolean,
  arrows: CombatArrows,
  decision?: AttackDecision | BlockDecision,
  attackTo: string | number | null = null,
): CombatPrototypeView | null {
  const damage = model.combat?.damage ?? [];
  const attacks = new Map((combat?.attacks ?? []).map((a) => [a.attacker, a]));
  // A fighter can disappear from the live pairings during damage. The source and its original target travel with
  // the damage fact. Use that fact to keep the result visible when the source is in a public graveyard.
  for (const d of damage) {
    if (d.defender && !attacks.has(d.source) && model.cards.get(d.source)?.zone === "graveyard")
      attacks.set(d.source, { attacker: d.source, defender: d.defender });
  }
  const dealt = combatDamage(model);
  const seenBlocked = new Set(model.combat?.attackers.filter((a) => a.blocked).map((a) => a.attacker));
  const fighter = (id: CardId): CombatFighter | null => {
    const c = model.cards.get(id);
    if (!c) return null;
    return {
      id,
      token: c.token,
      name: c.face.name,
      image: c.face.img,
      stats:
        c.power !== null && c.toughness !== null
          ? `${c.power}/${c.toughness}`
          : c.loyalty !== null
            ? String(c.loyalty)
            : null,
      keywords: KEYWORDS.filter((k) => c.keywords.some((has) => has.toLowerCase() === k.toLowerCase())),
      mark: marks.get(id) ?? null,
      fallen: c.zone === "graveyard",
      damage: damage.reduce((n, hit) => n + ("card" in hit.target && hit.target.card === id ? hit.amount : 0), 0),
    };
  };

  const crestOf = (seat?: SeatId | null): CombatCrest => {
    const player = seat ? model.seat(seat) : null;
    const face = seat ? model.commanders.get(seat)?.[0]?.face : null;
    return {
      place: PLACES[model.seats.findIndex((p) => p.id === seat)] ?? "near",
      name: player?.name ?? "Defender",
      portrait: face?.art ?? face?.img ?? null,
      life: player?.life ?? null,
    };
  };

  const fronts = new Map<string, CombatFront & { pairings: CombatPairing[] }>();
  const frontOf = (defender: Attack["defender"], defendingHint?: SeatId) => {
    const key = keyOf(defender);
    const targetCard = "card" in defender ? fighter(defender.card) : null;
    const defending =
      "seat" in defender ? defender.seat : (defendingHint ?? model.cards.get(defender.card)?.controller);
    const found = fronts.get(key);
    if (found) return found;
    const front = {
      key,
      targetSeat: defending ?? null,
      crest: crestOf(defending),
      seatOrder: model.seats.findIndex((s) => s.id === defending),
      target: targetCard
        ? shortName(targetCard.name)
        : defending
          ? (model.seat(defending)?.name ?? String(defending))
          : "Defender",
      targetCard,
      incoming: defending === model.viewer.perspective,
      unblocked: 0,
      dealt: dealt.get(key) ?? 0,
      pairings: [] as CombatPairing[],
    };
    fronts.set(key, front);
    return front;
  };
  if (decision?.kind === "attack") {
    for (const to of new Set(decision.refs.map((ref) => ref.to))) {
      frontOf(typeof to === "number" ? { card: to } : { seat: seatId(to) });
    }
  }

  for (const a of attacks.values()) {
    const card = model.cards.get(a.attacker),
      attacker = fighter(a.attacker);
    if (!card || !attacker) continue;
    const front = frontOf(a.defender, a.defending);
    const key = front.key;
    const associated = new Set(combat?.blocks.filter((b) => b.attacker === a.attacker).map((b) => b.blocker));
    for (const d of damage) {
      let other: CardId | null = null;
      if (
        d.source === a.attacker &&
        d.defender &&
        keyOf(d.defender) === key &&
        "card" in d.target &&
        keyOf(d.target) !== key
      )
        other = d.target.card;
      else if ("card" in d.target && d.target.card === a.attacker && !d.defender) other = d.source;
      if (other !== null && (associated.has(other) || model.cards.get(other)?.zone === "graveyard"))
        associated.add(other);
    }
    const blockers = [...associated].flatMap((id) => fighter(id) ?? []);
    const blocked = seenBlocked.has(a.attacker) || associated.size > 0;
    const through = damage.reduce(
      (n, d) =>
        n +
        (d.source === a.attacker && d.defender && keyOf(d.defender) === key && keyOf(d.target) === key ? d.amount : 0),
      0,
    );
    front.pairings.push({ attacker, blockers, blocked, dealt: through });
    fronts.set(key, { ...front, unblocked: front.unblocked + (blocked ? 0 : Math.max(0, card.power ?? 0)) });
  }
  const first = attacks.values().next().value;
  if (!fronts.size) return null;
  const source =
    decision?.kind === "attack"
      ? model.viewer.perspective
      : ((first && model.cards.get(first.attacker)?.controller) ?? model.active);
  const picked = new Set(decision?.kind === "block" ? combat?.blocks.map((b) => b.blocker) : attacks.keys());
  const offered = [
    ...new Set(decision?.refs.filter((ref) => !("to" in ref) || ref.to === attackTo).map((ref) => ref.card)),
  ];
  const declaration = decision
    ? {
        kind: decision.kind,
        target: attackTo,
        available: offered.flatMap((id) => (picked.has(id) ? [] : (fighter(id) ?? []))),
      }
    : undefined;
  return {
    design,
    arrows,
    sourceSeat: source ?? null,
    identity: `${model.gen}:${model.turn}:${model.combat?.ordinal ?? ""}`,
    crest: crestOf(source),
    outgoing: source === model.viewer.perspective,
    choosingBlocks,
    ...(declaration ? { declaration } : {}),
    source: source ? (model.seat(source)?.name ?? String(source)) : "Combat",
    step:
      model.phase === "COMBAT_FIRST_STRIKE_DAMAGE"
        ? "First-strike damage"
        : model.phase === "COMBAT_DAMAGE" || model.phase === "COMBAT_END"
          ? "Combat damage"
          : null,
    resolved: damage.length > 0 || model.phase === "COMBAT_END",
    fronts: [...fronts.values()],
  };
}
