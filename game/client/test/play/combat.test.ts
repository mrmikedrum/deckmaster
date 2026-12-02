// Behaviour to pin, items 4 and 5: `attack` (declared on the board: tap a creature then what it attacks, or drag it
// there; piles count up; "All attack") and `block` (one legal pairing picks itself, otherwise hold the blocker and tap the attacker, illegal pairs
// toast). Corpus 037 (one attacker, six defenders) and 033 (blockers that can each block only Gideon); the multi-creature
// attack and the blockers with choices are those envelopes with their decisions extended (said per test).
import { describe, expect, it } from "vitest";
import type { CardId } from "../../src/protocol";
import { Table, edited, ofKind, withDecision } from "./rig";

/** The drawn group holding this card, as a drag's target (the rig's piles). */
const groupOf = (t: Table, id: number) => t.groupTarget(id);

const ATTACK = "037-attack-poison.json";
const DEFENDERS = ["Atraxa", 872, "Dack", 873, "Princess", 874] as const; // Gideon, Chandra, Ajani are planeswalkers
/** 037 with my face-down creature (829) attacking too: options creature-major, 871 is 1-6, 829 is 7-12. */
const twoAttackers = (view?: (v: Record<string, unknown>) => void) =>
  withDecision(
    ATTACK,
    {
      kind: "attack",
      prompt: "attackers, at most one defender each",
      options: [871, 829].flatMap((c) => DEFENDERS.map((d) => `${c} -> ${d}`)),
      refs: [871, 829].flatMap((card) => DEFENDERS.map((to) => ({ card, to }))),
      min: 0,
      max: 12,
    },
    view,
  );

describe("attack", () => {
  it("tap a creature to pick it up, then what it attacks; Attack (n) sends; the picks are the draft (corpus 037)", () => {
    const t = new Table();
    t.open(ATTACK);
    expect(t.buttons()).toEqual(["All attack", "No attack", "Auto"]);
    expect([t.p.controls.prompt?.headline, t.p.controls.prompt?.hint]).toEqual(["Declare attackers", "Tap a creature, then what it attacks · or drag it there"]);
    // what may attack is an option; every player a ref names is a target, and so is every permanent one names
    expect(t.p.board.marks.cards.get(871 as CardId)).toBe("option");
    expect([...t.p.board.declare!.targets.seats].sort()).toEqual(["Atraxa", "Dack", "Princess"]);
    expect([...t.p.board.declare!.targets.cards].sort()).toEqual([872, 873, 874]);
    t.tapCard(871);
    expect(t.p.board.marks.cards.get(871 as CardId)).toBe("selected");
    expect(t.p.board.declare!.held).toEqual([871]);
    expect(t.p.controls.prompt?.hint).toBe("Soldier Token: tap what it attacks");
    expect(t.p.board.combat).toBeNull();
    t.tapSeat("Atraxa");
    expect(t.buttons()).toEqual(["Clear", "Plan", "Attack (1)"]);
    expect(t.p.controls.prompt?.hint).toBeNull();
    expect(t.p.board.combat).toEqual({ attacks: [{ attacker: 871, defender: { seat: "Atraxa" } }], blocks: [] });
    expect(t.p.board.declare!.held).toEqual([]);
    expect(t.answers()).toEqual([]);
    t.press("Attack (1)");
    expect(t.answers()).toEqual([[1]]);
  });

  it("a target is whatever a ref names: a permanent's id attacks that permanent (corpus 037: Chandra)", () => {
    const t = new Table();
    t.open(ATTACK);
    t.tapCard(871);
    t.tapCard(873);
    expect(t.p.board.combat?.attacks).toEqual([{ attacker: 871, defender: { card: 873 } }]);
    t.press("Attack (1)");
    expect(t.answers()).toEqual([[4]]);
  });

  it("several creatures picked up go at the one target tapped; Clear empties; \"No attack\" sends []", () => {
    const t = new Table();
    t.open(twoAttackers());
    t.tapCard(871);
    t.tapCard(829);
    expect(t.p.controls.prompt?.hint).toBe("2 creatures: tap what they attack");
    t.tapSeat("Dack");
    expect(t.buttons()).toEqual(["Clear", "Plan", "Attack (2)"]);
    t.press("Clear");
    expect(t.buttons()).toEqual(["All attack", "No attack", "Auto"]);
    expect(t.p.board.combat).toBeNull();
    t.press("No attack");
    expect(t.answers()).toEqual([[]]);
  });

  it("a creature picked up and tapped again is put down", () => {
    const t = new Table();
    t.open(ATTACK);
    t.tapCard(871);
    t.tapCard(871);
    expect(t.p.board.declare!.held).toEqual([]);
    expect(t.buttons()).toEqual(["All attack", "No attack", "Auto"]);
  });

  it("tapping an assigned creature takes it back and picks it up afresh; the next target is where it goes", () => {
    const t = new Table();
    t.open(twoAttackers());
    t.tapCard(871);
    t.tapSeat("Atraxa");
    t.tapCard(871);
    expect(t.p.board.combat).toBeNull();
    expect(t.p.board.declare!.held).toEqual([871]);
    t.tapSeat("Dack");
    t.press("Attack (1)");
    expect(t.answers()).toEqual([[3]]);
  });

  it("picked up, a tap on anything that cannot be attacked puts it down: it stays unassigned", () => {
    for (const elsewhere of [(t: Table) => t.tapSeat("You"), (t: Table) => t.tapCard(855), (t: Table) => t.tap({ nothing: true })]) {
      const t = new Table();
      t.open(twoAttackers());
      t.tapCard(871);
      t.tapSeat("Atraxa");
      t.tapCard(871); // taken back, picked up
      expect(ofKind(elsewhere(t), "unclaimed")).toEqual([]);
      expect(t.p.board.declare!.held).toEqual([]);
      expect(t.p.board.combat).toBeNull();
      expect(t.buttons()).toContain("No attack");
    }
  });

  it("with nothing picked up, a tap on a target or on my own plate is the app's", () => {
    const t = new Table();
    t.open(ATTACK);
    expect(t.tapSeat("You")).toEqual([{ kind: "unclaimed" }]);
    expect(t.tapSeat("Atraxa")).toEqual([{ kind: "unclaimed" }]);
    expect(t.tapCard(873)).toEqual([{ kind: "unclaimed" }]);
    expect(t.p.board.combat).toBeNull();
  });

  it("a creature that may not attack the target tapped stays picked up, with a word; those that may are assigned", () => {
    const t = new Table();
    const refs = [{ card: 871, to: "Princess" }, { card: 871, to: "Dack" }, { card: 829, to: "Atraxa" }, { card: 829, to: "Dack" }];
    t.open(withDecision(ATTACK, { kind: "attack", prompt: "attackers", options: ["a", "b", "c", "d"], refs, min: 0, max: 4 }));
    t.tapCard(871);
    expect(ofKind(t.tapSeat("Atraxa"), "toast")).toEqual([{ kind: "toast", text: "It can't attack there" }]);
    expect(t.p.board.declare!.held).toEqual([871]);
    t.tapCard(829);
    expect(ofKind(t.tapSeat("Atraxa"), "toast")).toEqual([{ kind: "toast", text: "One of them can't attack there" }]);
    expect(t.p.board.combat?.attacks).toEqual([{ attacker: 829, defender: { seat: "Atraxa" } }]);
    expect(t.p.board.declare!.held).toEqual([871]);
    t.tapSeat("Dack");
    t.press("Attack (2)");
    expect(t.answers()).toEqual([[3, 2]]);
  });

  it("\"All attack\" picks up every creature not yet assigned, for one tap on a target (037 extended)", () => {
    const t = new Table();
    t.open(twoAttackers());
    t.press("All attack");
    expect(t.p.board.declare!.held).toEqual([871, 829]);
    expect(t.buttons()).toEqual(["Clear", "No attack"]);
    t.tapSeat("Princess");
    expect(t.buttons()).toEqual(["Clear", "Plan", "Attack (2)"]);
    t.press("Attack (2)");
    expect(t.answers()).toEqual([[5, 11]]);
  });

  it("dragging a creature onto a plate or a permanent a ref names attacks there; a drag moves it from another target", () => {
    const t = new Table();
    t.open(twoAttackers());
    t.drag({ card: 829 as CardId }, { seat: "Princess" as never });
    expect(t.p.board.combat?.attacks).toEqual([{ attacker: 829, defender: { seat: "Princess" } }]);
    t.drag({ card: 829 as CardId }, { card: 874 as CardId }); // Ajani, by its ref
    expect(t.p.board.combat?.attacks).toEqual([{ attacker: 829, defender: { card: 874 } }]);
    t.press("Attack (1)");
    expect(t.answers()).toEqual([[12]]);
  });

  it("a drag onto something that cannot be attacked assigns nothing (a creature of theirs is not its player)", () => {
    const t = new Table();
    t.open(ATTACK);
    t.drag({ card: 871 as CardId }, { seat: "You" as never });
    t.drag({ card: 871 as CardId }, { card: 855 as CardId }); // Glistener Elf: no ref names it
    expect(t.p.board.combat).toBeNull();
    expect(t.toasts()).toEqual([]);
  });

  it("a player out of the game is no target, whatever the refs say (037 extended, Atraxa eliminated)", () => {
    const t = new Table();
    t.open(twoAttackers((v) => void (v["players"] = (v["players"] as { name: string }[]).filter((p) => p.name !== "Atraxa"))));
    expect([...t.p.board.declare!.targets.seats].sort()).toEqual(["Dack", "Princess"]);
  });

  it("a pile of distinct attackers or targets is a choice first; the gesture completes with the card chosen (037 extended)", () => {
    const t = new Table();
    t.open(twoAttackers());
    t.pile([[871, 829], [872, 873]]);
    // a tap: the attackers open, and the one chosen is picked up
    expect(ofKind(t.tapGroupOf(829), "choose")).toEqual([{ kind: "choose", group: expect.any(String), rev: expect.any(Number) }]);
    expect(t.p.board.declare!.held).toEqual([]);
    t.tapCard(829);
    expect(t.p.board.declare!.held).toEqual([829]);
    t.press("Clear");
    // a drag onto the targets: they open, and the attacker goes at the one chosen
    expect(ofKind(t.drag({ card: 829 as CardId }, groupOf(t, 873)), "choose")).toHaveLength(1);
    expect(t.p.board.combat).toBeNull();
    t.tapCard(873);
    t.press("Attack (1)");
    expect(t.answers()).toEqual([[10]]);
  });

  it("a drag from a pile of distinct attackers onto a player: the attackers open, and the one chosen attacks that player", () => {
    const t = new Table();
    t.open(twoAttackers());
    t.pile([[871, 829]]);
    expect(ofKind(t.drag(groupOf(t, 871), { seat: "Princess" as never }), "choose")).toHaveLength(1);
    t.tapCard(829);
    t.press("Attack (1)");
    expect(t.answers()).toEqual([[11]]); // 829 at Princess
  });

  it("a tap on a group whose members changed since it was drawn is dropped", () => {
    const t = new Table();
    t.open(ATTACK);
    expect(t.tap({ group: "c871", members: [871 as CardId, 999 as CardId] })).toEqual([]);
    expect(t.tap({ group: "gone", members: [] })).toEqual([]);
    t.tap({ group: "c871", members: [871 as CardId] });
    expect(t.p.board.declare!.held).toEqual([871]);
  });

  it("Plan asks the app for the battle focus on the picks, and keeps them", () => {
    const t = new Table();
    t.open(ATTACK);
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    expect(ofKind(t.press("Plan"), "plan")).toEqual([{ kind: "plan" }]);
    expect(t.p.board.combat?.attacks).toHaveLength(1);
  });
});

// A pile of twins: 011's Grizzly Bears (817, and 818 made its twin), with five more of them.
const BEARS = [817, 818, 901, 902, 903, 904, 905];
function sevenBears(): Record<string, unknown> {
  const refs = BEARS.flatMap((card) => ["Atraxa", "Dack"].map((to) => ({ card, to })));
  return withDecision("011-pay-my-planeswalker.json", { kind: "attack", prompt: "attackers", options: refs.map((r) => `Grizzly Bears -> ${r.to}`), refs, min: 0, max: refs.length }, (v) => {
    const mine = (v["players"] as { name: string; battlefield: { id: number }[] }[]).find((p) => p.name === "You")!.battlefield;
    const bear = mine.find((c) => c.id === 817)!;
    Object.assign(mine.find((c) => c.id === 818)!, { ...structuredClone(bear), id: 818 });
    for (const id of BEARS.slice(2)) mine.push({ ...structuredClone(bear), id });
  });
}

describe("attack with a pile of twins", () => {
  const open = (): Table => {
    const t = new Table();
    t.open(sevenBears(), { piles: [BEARS] });
    t.pile([BEARS]);
    return t;
  };

  it("each tap on the pile picks up one more; a tap on a target sends that many", () => {
    const t = open();
    for (const n of [1, 2, 3]) {
      t.tapGroupOf(817);
      expect(t.p.board.declare!.held).toHaveLength(n);
    }
    expect(t.p.controls.prompt?.hint).toBe("3 creatures: tap what they attack");
    t.tapSeat("Dack");
    expect(t.buttons()).toContain("Attack (3)");
    expect(t.p.board.combat?.attacks.every((a) => "seat" in a.defender && a.defender.seat === "Dack")).toBe(true);
    // the rest of the pile is still free: the next tap picks up a fourth, not one already sent
    t.tapGroupOf(817);
    expect(t.p.board.declare!.held).toHaveLength(1);
    expect(t.p.board.combat?.attacks).toHaveLength(3);
  });

  it("dragging the pile sends all of it", () => {
    const t = open();
    t.drag(t.groupTarget(817), { seat: "Atraxa" as never });
    expect(t.buttons()).toContain("Attack (7)");
  });

  it("assigned copies can be taken back by choosing which one; past all seven the pile is put down", () => {
    const t = open();
    t.drag(t.groupTarget(817), { seat: "Atraxa" as never });
    for (const id of BEARS.slice(0, -1)) {
      t.tapGroupOf(817);
      expect(t.p.controls.choosing).not.toBeNull();
      t.tapCard(id);
    }
    expect([t.p.board.declare!.held.length, t.p.board.combat?.attacks.length]).toEqual([6, 1]);
    t.tapGroupOf(817);
    expect([t.p.board.declare!.held.length, t.p.board.combat]).toEqual([7, null]);
    t.tapGroupOf(817);
    expect(t.p.board.declare!.held).toEqual([]);
  });
});

const BLOCK = "033-block-attack-on-planeswalker-they-attack.json";
/** 033 with Atraxa's Sandstorm Salvager (237) attacking too, and blockers with choices: Grizzly Bears 818 can block
 * Gideon (872) or Blighted Agent (834); Soul's Attendant 821 the Agent or the Salvager; Soul Warden 820 only Gideon. */
const choices = () =>
  withDecision(
    BLOCK,
    {
      kind: "block",
      prompt: "blockers, each blocking one attacker",
      options: ["818>872", "818>834", "821>834", "821>237", "820>872"],
      refs: [
        { card: 818, blocks: 872 },
        { card: 818, blocks: 834 },
        { card: 821, blocks: 834 },
        { card: 821, blocks: 237 },
        { card: 820, blocks: 872 },
      ],
      min: 0,
      max: 5,
    },
    (v) => void (v["combat"] as { attackers: unknown[] }).attackers.push({ id: 237, defender: "You" }),
  );

describe("block", () => {
  it("a blocker with a single legal pairing picks it with one tap (corpus 033)", () => {
    const t = new Table();
    t.open(BLOCK);
    expect(t.buttons()).toEqual(["No blocks", "Auto"]);
    expect([t.p.controls.prompt?.headline, t.p.controls.prompt?.hint]).toEqual(["Declare blockers", "Tap a creature, then its attacker"]);
    t.tapCard(818);
    expect(t.buttons()).toEqual(["Clear", "Block (1)", "Auto"]);
    expect(t.p.board.combat).toEqual({ attacks: [], blocks: [{ blocker: 818, attacker: 872 }] });
    t.press("Block (1)");
    expect(t.answers()).toEqual([[1]]);
  });

  it("tapping a picked blocker takes it back; Clear and \"No blocks\" (corpus 033)", () => {
    const t = new Table();
    t.open(BLOCK);
    t.tapCard(818);
    t.tapCard(818);
    expect(t.buttons()).toEqual(["No blocks", "Auto"]);
    t.tapCard(820);
    t.press("Clear");
    t.press("No blocks");
    expect(t.answers()).toEqual([[]]);
  });

  it("otherwise hold the blocker and tap the attacker it blocks (033 extended)", () => {
    const t = new Table();
    t.open(choices());
    t.tapCard(818);
    expect(t.buttons()).toEqual(["Clear", "No blocks", "Auto"]);
    expect(t.p.controls.prompt?.hint).toBe("Grizzly Bears: tap an attacker");
    // holding: only the attackers it can block stay lit, in ember (my choices, never red)
    const m = t.p.board.marks.cards;
    expect([m.get(872 as CardId), m.get(834 as CardId), m.get(237 as CardId)]).toEqual(["option", "option", undefined]);
    expect(m.get(818 as CardId)).toBe("selected");
    t.tapCard(834);
    t.tapCard(820); // a single pairing: picked at once
    expect(t.p.board.combat?.blocks).toEqual([
      { blocker: 818, attacker: 834 },
      { blocker: 820, attacker: 872 },
    ]);
    t.press("Block (2)");
    expect(t.answers()).toEqual([[2, 5]]);
  });

  it("an illegal pair toasts and picks nothing; the blocker stays held (033 extended)", () => {
    const t = new Table();
    t.open(choices());
    t.tapCard(821);
    const fx = t.tapCard(872);
    expect(ofKind(fx, "toast")).toEqual([{ kind: "toast", text: "That creature can't block that attacker" }]);
    expect(t.buttons()).toEqual(["Clear", "No blocks", "Auto"]);
    t.tapCard(237);
    t.press("Block (1)");
    expect(t.answers()).toEqual([[4]]);
  });

  it("dragging a blocker onto an attacker it can block picks the pair; onto another toasts (033 extended)", () => {
    const t = new Table();
    t.open(choices());
    expect(ofKind(t.drag({ card: 818 as CardId }, { card: 237 as CardId }), "toast")).toEqual([{ kind: "toast", text: "It can't block that" }]);
    t.drag({ card: 818 as CardId }, { card: 834 as CardId });
    t.press("Block (1)");
    expect(t.answers()).toEqual([[2]]);
  });

  it("a pile of distinct attackers is a choice first: the held blocker blocks the one tapped next (033 extended)", () => {
    const t = new Table();
    t.open(choices());
    t.pile([[834, 237]]);
    t.tapCard(821);
    expect(ofKind(t.tapGroupOf(834), "choose")).toHaveLength(1);
    expect(t.p.board.combat?.blocks ?? []).toEqual([]);
    t.tapCard(237);
    t.press("Block (1)");
    expect(t.answers()).toEqual([[4]]);
  });

  it("a blocker dropped on a pile of distinct attackers is held and the pile opens; nothing is blocked yet (033 extended)", () => {
    const t = new Table();
    t.open(choices());
    t.pile([[834, 237]]);
    expect(ofKind(t.drag({ card: 821 as CardId }, groupOf(t, 237)), "choose")).toHaveLength(1);
    expect(t.p.board.combat?.blocks ?? []).toEqual([]);
    t.tapCard(237);
    t.press("Block (1)");
    expect(t.answers()).toEqual([[4]]);
  });

  it("an attacker tapped with no blocker held is the app's (it inspects)", () => {
    const t = new Table();
    t.open(choices());
    expect(t.tapCard(834)).toEqual([{ kind: "unclaimed" }]);
  });

  it("the attack it shows is the engine's when nothing is drafted (corpus 033 combat not overwritten)", () => {
    const t = new Table();
    t.open(edited(BLOCK, () => {}));
    expect(t.p.board.combat).toBeNull();
  });
});
