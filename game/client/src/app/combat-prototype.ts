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
import type { CardId, Decision } from "../protocol";
import { shortName } from "../theme";
import { combatDamage } from "./clash";

export function combatDesignOf(key: string | null): CombatDesign | null {
  return key === "ranks" || key === "duel" || key === "muster" || key === "fable" ? key : null;
}

type Attack = CombatPairs["attacks"][number];
const keyOf = (t: Attack["defender"]): string => ("seat" in t ? `s${t.seat}` : `c${t.card}`);
export function combatArrowsOf(value: string | null): CombatArrows {
  switch (value) {
    case "today":
    case "flow":
    case "standards":
    case "facing":
    case "banners":
      return value;
    default:
      return "crests";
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
  decision: Decision | null = null,
  seatMarks: ReadonlyMap<SeatId, string> = new Map(),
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
      power: c.power,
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
  for (const a of attacks.values()) {
    const card = model.cards.get(a.attacker),
      attacker = fighter(a.attacker);
    if (!card || !attacker) continue;
    const key = keyOf(a.defender),
      targetCard = "card" in a.defender ? fighter(a.defender.card) : null;
    const defending =
      "seat" in a.defender ? a.defender.seat : (a.defending ?? model.cards.get(a.defender.card)?.controller);
    const front = fronts.get(key) ?? {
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
      pairings: [],
    };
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
  // What the decision still offers of mine: creatures that could attack or block and have not been picked.
  const choosing = decision?.kind === "attack" || decision?.kind === "block" ? decision.kind : null;
  // The fable focus is where attackers are declared, so it is up before the first is picked.
  const declaring = design === "fable" && choosing === "attack";
  if ((!first || !fronts.size) && !declaring) return null;
  const source = first ? (model.cards.get(first.attacker)?.controller ?? model.active) : model.viewer.perspective;
  const fighting = new Set<CardId>([...attacks.keys(), ...(combat?.blocks ?? []).map((b) => b.blocker)]);
  const offered: CardId[] =
    decision?.kind === "attack" || decision?.kind === "block" ? [...new Set(decision.refs.map((r) => r.card))] : [];
  const bench = offered.filter((id) => !fighting.has(id)).flatMap((id) => fighter(id) ?? []);
  return {
    key: `${model.gen}|${model.turn}|${model.combat?.ordinal ?? 0}`,
    sourceOrder: model.seats.findIndex((p) => p.id === source),
    choosing,
    aim: declaring ? String([...seatMarks].find(([, m]) => m === "selected")?.[0] ?? "") || null : null,
    bench,
    design,
    arrows,
    sourceSeat: source ?? null,
    crest: crestOf(source),
    outgoing: source === model.viewer.perspective,
    choosingBlocks,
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
