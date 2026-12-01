import type { BattleSide, BattleSpell, CombatFighter, CombatFront, CombatPairing, BattleView } from "../chrome/view";
import type { CombatPairs, TablePlan } from "../layout";
import type { SeatId, TableModel } from "../model";
import type { CardId, Decision } from "../protocol";
import { statInk } from "../theme";
import { blockedOf, combatDamage } from "./combat";

type Attack = CombatPairs["attacks"][number];
const keyOf = (t: Attack["defender"]): string => ("seat" in t ? `s${t.seat}` : `c${t.card}`);
/**
 * What the battle focus remembers of one combat, so nothing in it changes place: the attackers in the order they first
 * stood, whom each attacked, who blocked it, and each fighter as last seen. A creature that leaves the battlefield
 * mid-combat (bounced, exiled, a token that died) keeps its place as a ghost. The memory belongs to the current combat.
 */
interface BattleMemory {
  readonly key: string;
  order: CardId[];
  defender: Map<CardId, Attack>;
  blockers: Map<CardId, CardId[]>;
  blocked: Set<CardId>;
  seen: Map<CardId, CombatFighter>;
  /** The order I picked my attackers in: they stand in it once declared. */
  draft: CardId[];
  choices?: { decision: Decision["id"]; order: CardId[] };
}
const fresh = (key: string): BattleMemory => ({
  key,
  order: [],
  defender: new Map(),
  blockers: new Map(),
  blocked: new Set(),
  seen: new Map(),
  draft: [],
});
const histories = new WeakMap<object, BattleMemory>();
const KEYWORDS = ["Trample", "First strike", "Double strike"];

export function battleViewOf(
  model: TableModel,
  plan: TablePlan | null,
  identity: object,
  marks: ReadonlyMap<CardId, string>,
  decision: Decision | null = null,
  seatMarks: ReadonlyMap<SeatId, string> = new Map(),
  busy = false,
): BattleView | null {
  const damage = model.combat?.damage ?? [];
  const battleKey = `${model.gen}|${model.turn}|${model.combat?.ordinal ?? 0}`;
  const drafting = decision?.kind === "attack";
  const kind = busy ? null : decision?.kind === "block" ? "block" : drafting ? "attack" : null;
  const combat = plan?.combat ?? null;
  let memory = histories.get(identity);
  if (!memory) {
    memory = fresh(battleKey);
    histories.set(identity, memory);
  }
  const importance = new Map<CardId, number>();
  for (const leaf of [...(plan?.leaves.values() ?? []), plan?.mine])
    for (const [id, rank] of leaf?.result?.fit.importance ?? []) importance.set(id, rank);
  const me = model.viewer.perspective;
  if (me === null) return null;
  const involved = (a: Attack): boolean =>
    model.active === me ||
    ("seat" in a.defender ? a.defender.seat : (a.defending ?? model.cards.get(a.defender.card)?.controller)) === me;
  let attacks = new Map((combat?.attacks ?? []).filter(involved).map((a) => [a.attacker, a]));
  const live = new Set(attacks.keys());
  if (drafting) memory.draft = [...attacks.keys()];
  else {
    // Declared attackers keep their order for the combat (mine, the order I picked them in); one that has left the
    // battlefield keeps its place.
    const draft = memory.draft;
    const at = (id: CardId): number => (draft.includes(id) ? draft.indexOf(id) : draft.length);
    for (const a of [...attacks.values()].sort((x, y) => at(x.attacker) - at(y.attacker))) {
      if (!memory.defender.has(a.attacker)) memory.order.push(a.attacker);
      memory.defender.set(a.attacker, a);
    }
    attacks = new Map(
      memory.order.flatMap((id) => {
        const now = attacks.get(id),
          was = memory.defender.get(id);
        return now ? [[id, now] as const] : was ? [[id, was] as const] : [];
      }),
    );
  }
  // A fighter can disappear from the live pairings during damage. The source and its original target travel with
  // the damage fact. Use that fact to keep the result visible when the source is in a public graveyard.
  for (const d of damage) {
    if (!d.defender || attacks.has(d.source) || model.cards.get(d.source)?.zone !== "graveyard") continue;
    const attack = { attacker: d.source, defender: d.defender };
    if (involved(attack)) attacks.set(d.source, attack);
  }
  const dealt = combatDamage(model);
  const seenBlocked = new Set(blockedOf(model));
  const fighter = (id: CardId): CombatFighter | null => {
    const c = model.cards.get(id);
    // (a card the model no longer has, a token that left: as it was last seen, gone)
    if (!c) {
      const was = memory.seen.get(id);
      return was ? { ...was, mark: null, fallen: true, gone: was.gone ?? "away" } : null;
    }
    const { power, toughness } = c;
    const { basePower, baseToughness } = c.face;
    const made: CombatFighter = {
      tapped: c.tapped,
      walker: /Planeswalker/.test(c.face.type),
      gone: c.zone === "battlefield" ? null : c.zone,
      id,
      copy: c.token || c.copy,
      creature: /Creature/.test(c.face.type),
      importance: importance.get(id) ?? memory.seen.get(id)?.importance ?? 0,
      name: c.face.name,
      image: c.face.img,
      stats:
        power !== null && toughness !== null
          ? `${power}/${toughness}`
          : c.loyalty !== null
            ? String(c.loyalty)
            : null,
      ...(power !== null && toughness !== null ? { statInk: statInk({ power, toughness, basePower, baseToughness }) } : {}),
      power,
      keywords: KEYWORDS.filter((k) => c.keywords.some((has) => has.toLowerCase() === k.toLowerCase())),
      mark: c.zone === "battlefield" ? (marks.get(id) ?? null) : null,
      fallen: c.zone !== "battlefield",
      damage: damage.reduce((n, hit) => n + ("card" in hit.target && hit.target.card === id ? hit.amount : 0), 0),
    };
    memory.seen.set(id, made);
    return made;
  };

  const fronts = new Map<string, CombatFront & { pairings: CombatPairing[] }>();
  for (const a of attacks.values()) {
    const face = fighter(a.attacker);
    if (!face) continue;
    const attacker = !live.has(a.attacker) && !face.gone ? { ...face, gone: "away", fallen: true, mark: null } : face;
    const key = keyOf(a.defender),
      targetCard = "card" in a.defender ? fighter(a.defender.card) : null;
    const defending =
      "seat" in a.defender ? a.defender.seat : (a.defending ?? model.cards.get(a.defender.card)?.controller);
    const front = fronts.get(key) ?? {
      key,
      targetSeat: defending ?? null,
      name: defending ? (model.seat(defending)?.name ?? String(defending)) : "Defender",
      seatOrder: model.seats.findIndex((s) => s.id === defending),
      targetCard,
      incoming: defending === model.viewer.perspective,
      unblocked: 0,
      dealt: dealt.get(key) ?? 0,
      pairings: [],
    };
    const engineBlocked = model.combat?.attackers.find((x) => x.attacker === a.attacker)?.blocked ?? null;
    const blocking = new Set(combat?.blocks.filter((b) => b.attacker === a.attacker).map((b) => b.blocker));
    const associated = new Set(blocking);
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
    if (kind === null) {
      // Declared blockers stand where they stood, whatever became of them or of their attacker.
      const was = memory.blockers.get(a.attacker) ?? [];
      const elsewhere = new Set((combat?.blocks ?? []).filter((b) => b.attacker !== a.attacker).map((b) => b.blocker));
      for (const b of associated) if (!was.includes(b)) was.push(b);
      for (const b of was) if (engineBlocked !== false && !elsewhere.has(b)) associated.add(b);
      memory.blockers.set(a.attacker, was);
      if (seenBlocked.has(a.attacker) || associated.size > 0) memory.blocked.add(a.attacker);
    }
    const blockers = [
      ...(kind === null ? (memory.blockers.get(a.attacker) ?? []).filter((b) => associated.has(b)) : associated),
    ].flatMap((id) => {
      const face = fighter(id);
      return !face
        ? []
        : blocking.has(id) || face.gone
          ? [face]
          : [{ ...face, gone: "away", fallen: true, mark: null }];
    });
    const blocked =
      seenBlocked.has(a.attacker) || associated.size > 0 || (engineBlocked === null && memory.blocked.has(a.attacker));
    const through = damage.reduce(
      (n, d) =>
        n +
        (d.source === a.attacker && d.defender && keyOf(d.defender) === key && keyOf(d.target) === key ? d.amount : 0),
      0,
    );
    front.pairings.push({ attacker, blockers, blocked, dealt: through });
    fronts.set(key, {
      ...front,
      unblocked: front.unblocked + (blocked || attacker.gone ? 0 : Math.max(0, attacker.power ?? 0)),
    });
  }
  const choiceDecision = kind && (decision?.kind === "attack" || decision?.kind === "block") ? decision : null;
  if (choiceDecision && memory.choices?.decision !== choiceDecision.id) {
    const ids = [...new Set(choiceDecision.refs.map((ref) => ref.card))];
    memory.choices = { decision: choiceDecision.id, order: ids.sort((a, b) => (importance.get(b) ?? 0) - (importance.get(a) ?? 0) || a - b) };
  }
  const choosing = kind;
  const declaring = choosing === "attack";
  if (!fronts.size && !declaring) return null;
  const source = declaring ? me : model.active;
  const fighting = new Set<CardId>(attacks.keys());
  const inFight = new Set<CardId>([
    ...fighting,
    ...[...fronts.values()].flatMap((f) => (f.targetCard ? [f.targetCard.id] : [])),
    ...[...fronts.values()].flatMap((f) => f.pairings.flatMap((p) => p.blockers.map((b) => b.id))),
  ]);
  const aimed = new Set(model.stack.flatMap((item) => item.targets.flatMap((t) => ("card" in t ? [t.card] : []))));
  const sides: BattleSide[] = model.seats
    .filter((p) => !p.out)
    .map((p) => ({
      seat: String(p.id),
      order: model.seats.findIndex((x) => x.id === p.id),
      mine: p.id === me,
      others: [...model.cards.values()]
        .filter(
          (c) =>
            c.zone === "battlefield" &&
            c.controller === p.id &&
            !inFight.has(c.id) &&
            (/Creature|Planeswalker/.test(c.face.type) || marks.has(c.id) || aimed.has(c.id)),
        )
        .flatMap((c) => fighter(c.id) ?? []),
    }));
  const stack: BattleSpell[] = [...model.stack].reverse().map((it) => {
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
  const stackSeats = new Set(
    model.stack
      .flatMap((item) => [
        item.controller,
        ...item.targets.map((t) => ("seat" in t ? t.seat : model.cards.get(t.card)?.controller)),
      ])
      .filter((seat) => seat != null)
      .map(String),
  );
  const attackableSeats = new Set(
    decision?.kind === "attack" ? decision.refs.flatMap((r) => (typeof r.to === "string" ? [r.to] : [])) : [],
  );
  let aimCard: CardId | null = null;
  if (declaring && decision?.kind === "attack")
    for (const r of decision.refs)
      if (typeof r.to === "number" && marks.get(r.to as CardId) === "selected") aimCard = r.to as CardId;
  const dealing = damage.length > 0 || /^COMBAT_(FIRST_STRIKE_DAMAGE|DAMAGE|END)$/.test(model.phase);
  return {
    stage: dealing
      ? "damage"
      : model.phase === "COMBAT_DECLARE_BLOCKERS" && choosing !== "block"
        ? "blockers"
        : "attackers",
    sides,
    stack,
    me: String(me),
    aimCard,
    key: memory.key,
    choosing,
    ...(choiceDecision && memory.choices ? {
      choiceCards: memory.choices.order.flatMap((id) => fighter(id) ?? []),
    } : {}),
    targeting: decision?.kind === "targets",
    attackableSeats,
    stackSeats,
    aim: declaring
      ? String(
          [...seatMarks].find(([, m]) => m === "selected")?.[0] ??
            (aimCard !== null ? (model.cards.get(aimCard)?.controller ?? "") : ""),
        ) || null
      : null,
    sourceSeat: source ?? null,
    outgoing: source === me,
    resolved: dealing,
    fronts: [...fronts.values()],
  };
}
