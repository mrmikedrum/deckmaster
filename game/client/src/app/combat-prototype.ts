// Prototype only. Read Forge's combat/damage facts and the existing play draft for ?combat=ranks|duel|muster.
import type {
  BattleSide,
  BattleSpell,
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

/**
 * What the battle focus remembers of one combat, so nothing in it changes place: the attackers in the order they first
 * stood, whom each attacked, who blocked it, and each fighter as last seen. A creature that leaves the battlefield
 * mid-combat (bounced, exiled, a token that died) keeps its place as a ghost. Module state, like the plates' cache:
 * the projection stays a function of the model for everything but this order.
 */
interface BattleMemory {
  key: string;
  order: CardId[];
  defender: Map<CardId, Attack["defender"]>;
  blockers: Map<CardId, CardId[]>;
  blocked: Set<CardId>;
  seen: Map<CardId, CombatFighter>;
  /** The order I picked my attackers in: they stand in it once declared. */
  draft: CardId[];
}
const fresh = (key: string): BattleMemory => ({ key, order: [], defender: new Map(), blockers: new Map(), blocked: new Set(), seen: new Map(), draft: [] });
let memory: BattleMemory = fresh("");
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
  markLanguage: string | null = null,
): CombatPrototypeView | null {
  const damage = model.combat?.damage ?? [];
  const battleKey = `${model.gen}|${model.turn}|${model.combat?.ordinal ?? 0}`;
  const kind = decision?.kind === "attack" || decision?.kind === "block" ? decision.kind : null;
  const remembering = design === "fable";
  if (remembering && memory.key !== battleKey) memory = fresh(battleKey);
  let attacks = new Map((combat?.attacks ?? []).map((a) => [a.attacker, a]));
  if (remembering && kind === "attack") memory.draft = [...attacks.keys()];
  if (remembering && kind !== "attack") {
    // Declared attackers keep their order for the combat (mine, the order I picked them in); one that has left the
    // battlefield keeps its place.
    const at = (id: CardId): number => (memory.draft.includes(id) ? memory.draft.indexOf(id) : memory.draft.length);
    for (const a of [...attacks.values()].sort((x, y) => at(x.attacker) - at(y.attacker))) {
      if (!memory.defender.has(a.attacker)) memory.order.push(a.attacker);
      memory.defender.set(a.attacker, a.defender);
    }
    attacks = new Map(memory.order.flatMap((id) => {
      const now = attacks.get(id), was = memory.defender.get(id);
      return now ? [[id, now] as const] : was ? [[id, { attacker: id, defender: was }] as const] : [];
    }));
  }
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
    // (a card the model no longer has, a token that left: as it was last seen, gone)
    if (!c) {
      const was = remembering ? memory.seen.get(id) : undefined;
      return was ? { ...was, mark: null, fallen: true, gone: was.gone ?? "away" } : null;
    }
    const made: CombatFighter = {
      tapped: c.tapped,
      walker: /Planeswalker/.test(c.face.type),
      gone: c.zone === "battlefield" ? null : c.zone,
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
      fallen: c.zone !== "battlefield" && (remembering || c.zone === "graveyard"),
      damage: damage.reduce((n, hit) => n + ("card" in hit.target && hit.target.card === id ? hit.amount : 0), 0),
    };
    if (remembering) memory.seen.set(id, made);
    return made;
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
    if (!attacker) continue;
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
    if (remembering && kind === null) {
      // Declared blockers stand where they stood, whatever became of them or of their attacker.
      const was = memory.blockers.get(a.attacker) ?? [];
      const elsewhere = new Set((combat?.blocks ?? []).filter((b) => b.attacker !== a.attacker).map((b) => b.blocker));
      for (const b of associated) if (!was.includes(b)) was.push(b);
      for (const b of was) if (!elsewhere.has(b)) associated.add(b);
      memory.blockers.set(a.attacker, was);
      if (seenBlocked.has(a.attacker) || associated.size > 0) memory.blocked.add(a.attacker);
    }
    const blockers = [...(remembering && kind === null ? (memory.blockers.get(a.attacker) ?? []).filter((b) => associated.has(b)) : associated)].flatMap((id) => fighter(id) ?? []);
    const blocked = seenBlocked.has(a.attacker) || associated.size > 0 || (remembering && memory.blocked.has(a.attacker));
    const through = damage.reduce(
      (n, d) =>
        n +
        (d.source === a.attacker && d.defender && keyOf(d.defender) === key && keyOf(d.target) === key ? d.amount : 0),
      0,
    );
    front.pairings.push({ attacker, blockers, blocked, dealt: through });
    fronts.set(key, { ...front, unblocked: front.unblocked + (blocked || attacker.gone ? 0 : Math.max(0, card?.power ?? 0)) });
  }
  const first = attacks.values().next().value;
  // What the decision still offers of mine: creatures that could attack or block and have not been picked.
  const choosing = kind;
  // The fable focus is where attackers are declared, so it is up before the first is picked.
  const declaring = design === "fable" && choosing === "attack";
  if ((!first || !fronts.size) && !declaring) return null;
  const source = first ? (model.cards.get(first.attacker)?.controller ?? model.active) : model.viewer.perspective;
  const fighting = new Set<CardId>([...attacks.keys(), ...(combat?.blocks ?? []).map((b) => b.blocker)]);
  const offered: CardId[] =
    decision?.kind === "attack" || decision?.kind === "block" ? [...new Set(decision.refs.map((r) => r.card))] : [];
  const bench = offered.filter((id) => !fighting.has(id)).flatMap((id) => fighter(id) ?? []);
  // Everyone's other creatures and planeswalkers: whom an attack may meet, and who stays out of it.
  const inFight = new Set<CardId>([...fighting, ...[...fronts.values()].flatMap((f) => (f.targetCard ? [f.targetCard.id] : [])), ...[...fronts.values()].flatMap((f) => f.pairings.flatMap((p) => p.blockers.map((b) => b.id)))]);
  const me = model.viewer.perspective;
  const sides: BattleSide[] = design !== "fable" ? [] : model.seats.filter((p) => !p.out).map((p) => ({
    seat: String(p.id),
    order: model.seats.findIndex((x) => x.id === p.id),
    mine: p.id === me,
    others: [...model.cards.values()]
      .filter((c) => c.zone === "battlefield" && c.controller === p.id && !inFight.has(c.id) && /Creature|Planeswalker/.test(c.face.type))
      .flatMap((c) => fighter(c.id) ?? []),
  }));
  const stack: BattleSpell[] = design !== "fable" ? [] : [...model.stack].reverse().map((it) => {
    const src = it.source !== null ? model.cards.get(it.source) : undefined;
    return {
      id: String(it.id),
      card: it.source,
      name: src?.face.name ?? it.text,
      image: src?.face.img ?? null,
      mine: it.controller === me,
      spell: it.spell,
      targets: it.targets.map((t) => ("seat" in t ? { seat: String(t.seat) } : { card: t.card })),
    };
  });
  let aimCard: CardId | null = null;
  if (declaring && decision?.kind === "attack")
    for (const r of decision.refs) if (typeof r.to === "number" && marks.get(r.to as CardId) === "selected") aimCard = r.to as CardId;
  const dealing = damage.length > 0 || /^COMBAT_(FIRST_STRIKE_DAMAGE|DAMAGE|END)$/.test(model.phase);
  return {
    stage: dealing ? "damage" : model.phase === "COMBAT_DECLARE_BLOCKERS" && choosing !== "block" ? "blockers" : "attackers",
    sides,
    stack,
    me: me === null ? null : String(me),
    aimCard,
    marks: markLanguage,
    key: battleKey,
    sourceOrder: model.seats.findIndex((p) => p.id === source),
    choosing,
    aim: declaring
      ? String([...seatMarks].find(([, m]) => m === "selected")?.[0] ?? (aimCard !== null ? (model.cards.get(aimCard)?.controller ?? "") : "")) || null
      : null,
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
