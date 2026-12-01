// Stops merged by stating an answer ahead (play/intent.ts), first for beginning of combat and declaring attackers. The
// table is corpus 037 (my Soldier Token 871 and a face-down creature 829 may attack three players and their three
// planeswalkers); its decision is replaced by the stop the engine merges: a play decision at beginning of combat that
// previews the attack (`ahead`), with Jace Beleren (819) to activate and Karn's Bastion (30) to tap for mana.
import { describe, expect, it } from "vitest";
import { decodeCatalog } from "../../src/model";
import { catalog } from "../model/fixtures";
import type { CardId } from "../../src/protocol";
import { Table, ofKind, withDecision } from "./rig";

type Raw = Record<string, unknown>;
const TOS = ["Atraxa", 872, "Dack", 873, "Princess", 874] as const;
const PAIRS = [871, 829].flatMap((card) => TOS.map((to) => ({ card, to })));
const begin = (view?: (v: Raw) => void, refs: readonly { card: number; to: string | number }[] = PAIRS): Raw =>
  withDecision(
    "037-attack-poison.json",
    {
      kind: "play",
      turn: "T2 combat",
      options: ["pass", "Jace Beleren: +2: each player draws a card", "Karn's Bastion: add {C}"],
      refs: [{}, { card: 819, spell: false }, { card: 30, spell: false, mana: true }],
      ahead: { kind: "attack", refs },
    },
    (v) => {
      v["phase"] = "COMBAT_BEGIN";
      v["combat"] = { ordinal: 1, attackers: [], blockers: [] };
      view?.(v);
    },
  );
/** The attack decision that follows, as the engine asks it: the same pairs unless said otherwise. */
const attack = (refs: readonly { card: number; to: string | number }[] = PAIRS, view?: (v: Raw) => void): Raw =>
  withDecision("037-attack-poison.json", { kind: "attack", turn: "T2 attackers", prompt: "attackers", options: refs.map((r) => `${r.card} -> ${r.to}`), refs, min: 0, max: refs.length }, (v) => {
    v["combat"] = { ordinal: 1, attackers: [], blockers: [] };
    view?.(v);
  });
const body = (t: Table) => t.sends().map((s) => ({ ...("answer" in s.body ? { answer: s.body.answer } : {}), stated: s.body.stated === true }));

describe("beginning of combat merged with declaring attackers", () => {
  it("the stop takes the attack on the board, lights what else has a play apart, and says nothing of merging until I pick", () => {
    const t = new Table();
    t.open(begin());
    const p = t.p.controls.prompt!;
    expect([p.headline, p.note]).toEqual(["Declare attackers", null]);
    expect(t.buttons()).toEqual(["All attack", "All plays (1)", "No attack", "Auto"]);
    expect(t.p.board.marks.cards.get(871 as CardId)).toBe("option");
    // Jace has a play here and is no attacker: no ember, lit apart; a mana source is neither
    expect(t.p.board.marks.cards.has(819 as CardId)).toBe(false);
    expect([...t.p.board.declare!.acts]).toEqual([819]);
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    expect(t.p.controls.prompt?.note).toBe("Opponents may respond before you declare attackers");
    expect(t.buttons()).toEqual(["All attack", "Clear", "Plan", "Attack (1)"]);
  });

  it("only assigning: the stop is passed for me, and the attack decision is answered from what I stated, on the record", () => {
    const t = new Table();
    t.open(begin());
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    t.tapCard(829);
    t.tapCard(874);
    t.press("Attack (2)");
    expect(body(t)).toEqual([{ answer: [1], stated: true }]);
    // waiting for the decision: the picks stay on the board, and the prompt says what is stated
    t.settled("applied");
    const none = begin();
    none["decision"] = null;
    t.open(none);
    expect(t.p.board.combat?.attacks).toHaveLength(2);
    expect(t.p.board.declare?.waiting).toBe(true);
    expect(t.p.controls.prompt?.note).toBe("Attack (2) stated · opponents may respond before you declare attackers");
    t.open(attack());
    expect(body(t).at(-1)).toEqual({ answer: [3, 12], stated: true });
    expect(t.toasts()).toEqual([]);
  });

  it("\"No attack\" is stated the same way: the attack decision is answered with none", () => {
    const t = new Table();
    t.open(begin());
    t.press("No attack");
    t.settled("applied");
    t.open(attack());
    expect(body(t)).toEqual([{ answer: [1], stated: true }, { answer: [], stated: true }]);
  });

  it("something changed before the decision came: nothing is sent; the picks still legal are shown to confirm", () => {
    const cases: [string, () => Raw][] = [
      // an opponent flashed in a blocker
      ["a new permanent", () => attack(PAIRS, (v) => void (v["players"] as { name: string; battlefield: Raw[] }[]).find((p) => p.name === "Dack")!.battlefield.push({ id: 990, name: "Hill Giant", owner: "Dack", controller: "Dack", type: "Creature - Giant", power: 3, toughness: 3 }))],
      // my token may no longer attack Dack
      ["a pairing gone", () => attack(PAIRS.filter((r) => !(r.card === 871 && r.to === "Dack")))],
      // an attacker was tapped
      ["an attacker changed", () => attack(PAIRS, (v) => void ((v["players"] as { name: string; battlefield: { id: number; tapped?: boolean }[] }[]).find((p) => p.name === "You")!.battlefield.find((c) => c.id === 829)!.tapped = true))],
    ];
    for (const [, next] of cases) {
      const t = new Table();
      t.open(begin());
      t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
      t.drag({ card: 829 as CardId }, { card: 874 as CardId });
      t.press("Attack (2)");
      t.settled("applied");
      t.forget();
      const fx = t.open(next());
      expect(ofKind(fx, "send")).toEqual([]);
      expect(ofKind(fx, "toast")).toEqual([{ kind: "toast", text: "The table changed: check your attack" }]);
      expect(t.p.controls.prompt?.headline).toBe("The table changed: check your attack");
      expect(t.p.board.combat?.attacks.map((a) => a.attacker)).toContain(829);
      const n = t.p.board.combat!.attacks.length;
      t.press(`Attack (${n})`);
      expect(body(t).at(-1)?.stated).toBe(false);
    }
  });

  it("an opponent's response between disturbs it: asked again at the stop, the picks kept, nothing sent unasked", () => {
    const t = new Table();
    t.open(begin());
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    t.press("Attack (1)");
    t.settled("applied");
    // Dack answers with a spell: I get priority on it, with my attack still shown
    const spell = withDecision("037-attack-poison.json", { kind: "play", turn: "T2 Dack combat", options: ["pass"], refs: [{}] }, (v) => {
      v["phase"] = "COMBAT_BEGIN";
      v["combat"] = { ordinal: 1, attackers: [], blockers: [] };
      v["stack"] = [{ id: 7001, source: { id: 7001, name: "Shock", owner: "Dack", controller: "Dack", type: "Instant", zone: "stack" }, controller: "Dack", spell: true, text: "Shock", targets: [829] }];
    });
    t.open(spell);
    expect(t.p.board.combat?.attacks).toHaveLength(1);
    t.press("OK");
    t.settled("applied");
    t.forget();
    // the stop comes round again
    t.open(begin());
    expect(t.sends()).toEqual([]);
    expect(t.p.controls.prompt?.headline).toBe("The table changed: check your attack");
    expect(t.buttons()).toContain("Attack (1)");
  });

  it("a play asked for with attackers assigned asks before or after; mana and an empty board do not", () => {
    const t = new Table();
    t.open(begin());
    // nothing assigned: Jace's play goes at once
    const u = t.fork();
    u.pick(2, 819);
    expect(u.answers()).toEqual([[2]]);
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    // a mana ability is not a play
    const m = t.fork();
    m.pick(3, 30);
    expect(m.answers()).toEqual([[3]]);
    t.pick(2, 819);
    expect(t.answers()).toEqual([]);
    expect(t.p.controls.asking).toBe(true);
    expect(t.p.controls.prompt?.headline).toBe("Jace Beleren: +2: each player draws a card: before or after attackers are declared?");
    expect(t.buttons()).toEqual(["Before", "After", "Cancel"]);
    t.press("Cancel");
    expect(t.buttons()).toContain("Attack (1)");
  });

  it("Before: it is played now, and the picks are back when the stop comes round; I say when to attack", () => {
    const t = new Table();
    t.open(begin());
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    t.pick(2, 819);
    t.press("Before");
    expect(body(t)).toEqual([{ answer: [2], stated: false }]);
    t.settled("applied");
    t.forget();
    t.open(begin()); // Jace's ability has resolved: beginning of combat again
    expect(t.sends()).toEqual([]);
    expect(t.buttons()).toContain("Attack (1)");
    expect(t.p.controls.prompt?.headline).toBe("Declare attackers");
    // and if the engine goes straight to the attack instead, the picks are there and nothing is sent for me
    const v = new Table();
    v.open(begin());
    v.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    v.pick(2, 819);
    v.press("Before");
    v.settled("applied");
    v.forget();
    v.open(attack());
    expect(v.sends()).toEqual([]);
    expect(v.buttons()).toContain("Attack (1)");
  });

  it("After: I go on assigning; the attack is stated, declared, and then the play is made at my next priority", () => {
    const t = new Table();
    t.open(begin());
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    t.pick(2, 819);
    t.press("After");
    expect(t.answers()).toEqual([]);
    expect(t.p.controls.prompt?.hint).toBe("Then: Jace Beleren: +2: each player draws a card");
    t.drag({ card: 829 as CardId }, { seat: "Atraxa" as never });
    t.press("Attack (2)");
    t.settled("applied");
    t.open(attack());
    t.settled("applied");
    // priority in my declare-attackers step, Jace still on offer
    t.open(withDecision("037-attack-poison.json", { kind: "play", turn: "T2 attackers", options: ["pass", "Jace Beleren: +2: each player draws a card"], refs: [{}, { card: 819, spell: false }] }, (v) => {
      v["combat"] = { ordinal: 1, attackers: [{ id: 871, defender: "Dack" }, { id: 829, defender: "Atraxa" }], blockers: [] };
    }));
    expect(body(t)).toEqual([{ answer: [1], stated: true }, { answer: [3, 7], stated: true }, { answer: [2], stated: true }]);
  });

  it("After, but the play is gone when its turn comes: nothing is sent, and I am told", () => {
    const t = new Table();
    t.open(begin());
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    t.pick(2, 819);
    t.press("After");
    t.press("Attack (1)");
    t.settled("applied");
    t.open(attack());
    t.settled("applied");
    t.forget();
    const fx = t.open(withDecision("037-attack-poison.json", { kind: "play", turn: "T2 attackers", options: ["pass", "Karn's Bastion: add {C}"], refs: [{}, { card: 30, spell: false, mana: true }] }, (v) => {
      v["combat"] = { ordinal: 1, attackers: [{ id: 871, defender: "Dack" }], blockers: [] };
    }));
    expect(ofKind(fx, "send")).toEqual([]);
    expect(ofKind(fx, "toast")).toEqual([{ kind: "toast", text: "Jace Beleren: +2: each player draws a card can't be played now" }]);
  });

  it("a stated attack is forgotten with its turn", () => {
    const t = new Table();
    t.open(begin());
    t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
    t.press("Attack (1)");
    t.settled("applied");
    const later = attack(PAIRS, (v) => void (v["turn"] = 9));
    t.forget();
    t.open(later);
    expect(t.sends()).toEqual([]);
    expect(t.p.board.combat).toBeNull();
    expect(t.p.controls.prompt?.headline).toBe("Declare attackers");
  });
});

describe("combat intent regressions", () => {
  const assign = (t: Table) => t.drag({ card: 871 as CardId }, { seat: "Dack" as never });
  const stateAttack = (t: Table) => {
    t.open(begin());
    assign(t);
    t.press("Attack (1)");
  };
  const queueAfter = (t: Table) => {
    t.open(begin());
    assign(t);
    t.pick(2, 819);
    t.press("After");
    t.press("Attack (1)");
    t.settled("applied");
  };
  const priority = (phase = "COMBAT_DECLARE_ATTACKERS") =>
    withDecision("037-attack-poison.json", { kind: "play", options: ["pass", "Jace Beleren: +2: each player draws a card"], refs: [{}, { card: 819, spell: false }] }, (v) => {
      v["phase"] = phase;
      v["combat"] = { ordinal: 1, attackers: [{ id: 871, defender: "Dack" }], blockers: [] };
    });

  it.each([
    ["life", 9],
    ["poison", 8],
    ["commanderDamage", { 871: 20 }],
    ["monarch", true],
    ["manaPool", { R: 1 }],
    ["handCount", 0],
    ["library", 1],
  ])("requires confirmation after a defender's %s changes", (key, value) => {
    const t = new Table();
    stateAttack(t);
    t.settled("applied");
    t.forget();
    t.open(attack(PAIRS, (v) => {
      const defender = (v["players"] as Raw[]).find((p) => p["name"] === "Dack")!;
      defender[key] = value;
    }));
    expect(t.sends()).toEqual([]);
    expect(t.buttons()).toContain("Attack (1)");
  });

  it("still sends the stated attack when only a Forest's catalog art and print change", () => {
    const forest = catalog.get("Forest")!;
    const revised = decodeCatalog({ Forest: { ...forest, faces: [{ ...forest.faces[0], art: "cache/art/another-forest.jpg", img: "cache/card/another-forest.jpg" }] } }, catalog);
    const t = new Table();
    stateAttack(t);
    t.settled("applied");
    t.forget();
    const waiting = begin();
    waiting["decision"] = null;
    t.open(waiting, { catalog: revised });
    t.open(attack(), { catalog: revised });
    expect(body(t)).toEqual([{ answer: [3], stated: true }]);
  });

  it("checks opposing blockers even when they are not attack targets", () => {
    const t = new Table();
    const blocker = (v: Raw, tapped: boolean) => {
      (v["players"] as { name: string; battlefield: Raw[] }[]).find((p) => p.name === "Dack")!.battlefield.push({ id: 991, name: "Hill Giant", owner: "Dack", controller: "Dack", type: "Creature - Giant", power: 3, toughness: 3, tapped });
    };
    t.open(begin((v) => blocker(v, true)));
    assign(t);
    t.press("Attack (1)");
    t.settled("applied");
    t.forget();
    t.open(attack(PAIRS, (v) => blocker(v, false)));
    expect(t.sends()).toEqual([]);
    expect(t.buttons()).toContain("Attack (1)");
  });

  it("remembers a board change seen only between the stop and the attack", () => {
    const t = new Table();
    stateAttack(t);
    t.settled("applied");
    t.forget();
    const changed = begin((v) => {
      const you = (v["players"] as { name: string; battlefield: Raw[] }[]).find((p) => p.name === "You")!;
      you.battlefield.find((c) => c["id"] === 829)!["tapped"] = true;
    });
    changed["decision"] = null;
    t.open(changed);
    t.open(attack());
    expect(t.sends()).toEqual([]);
    expect(t.buttons()).toContain("Attack (1)");
  });

  it.each(["refused", "lost", "unseen", "superseded"] as const)("clears an intent when its pass is %s", (how) => {
    const t = new Table();
    stateAttack(t);
    t.settled(how);
    t.press("Clear");
    t.pick(3, 30);
    t.settled("applied");
    t.forget();
    t.open(attack());
    expect(t.sends()).toEqual([]);
    expect(t.buttons()).toContain("No attack");
  });

  it("forgets the queued play when the player clears and declares no attackers", () => {
    const t = new Table();
    queueAfter(t);
    t.open(attack(PAIRS, (v) => { v["stack"] = [{ id: 765, controller: "Dack", spell: true, text: "Response" }]; }));
    t.press("Clear");
    t.press("No attack");
    t.settled("applied");
    t.forget();
    t.open(priority("MAIN2"));
    expect(t.sends()).toEqual([]);
  });

  it("holds the queued play through an attack trigger's target decision", () => {
    const t = new Table();
    queueAfter(t);
    t.open(attack());
    t.settled("applied");
    t.forget();
    const target = priority();
    target["decision"] = { ...(target["decision"] as Raw), kind: "targets", options: ["You"], refs: [{ player: "You" }] };
    expect(ofKind(t.open(target), "toast")).toEqual([]);
    expect(t.sends()).toEqual([]);
    t.open(priority());
    expect(body(t)).toEqual([{ answer: [2], stated: true }]);
  });

  it.each(["rewind", "advance"] as const)("forgets a stated attack across a %s into another combat", (continuity) => {
    const t = new Table();
    stateAttack(t);
    t.settled("applied");
    t.forget();
    t.open(attack(PAIRS, (v) => { v["combat"] = { ordinal: continuity === "rewind" ? 1 : 2, attackers: [], blockers: [] }; }), { continuity });
    expect(t.sends()).toEqual([]);
    expect(t.buttons()).toContain("No attack");
  });

  it("assigns an equivalent pile using the preview's options", () => {
    const t = new Table();
    const refs = [871, 991].flatMap((card) => TOS.map((to) => ({ card, to })));
    t.open(begin((v) => {
      const you = (v["players"] as { name: string; battlefield: Raw[] }[]).find((p) => p.name === "You")!;
      you.battlefield.push({ ...you.battlefield.find((c) => c["id"] === 871), id: 991 });
    }, refs));
    t.pile([[871, 991]]);
    expect(ofKind(t.drag(t.groupTarget(871), { seat: "Dack" as never }), "choose")).toEqual([]);
    expect(t.buttons()).toContain("Attack (2)");
  });

  it("drops picks when the returning combat stop no longer offers an attack preview", () => {
    const t = new Table();
    t.open(begin());
    assign(t);
    t.pick(3, 30);
    t.settled("applied");
    const withoutPreview = begin();
    delete (withoutPreview["decision"] as Raw)["ahead"];
    t.open(withoutPreview);
    expect(t.p.board.combat).toBeNull();
  });

  it("keeps held and assigned creatures when Plan opens", () => {
    const t = new Table();
    t.open(begin());
    assign(t);
    t.tapCard(829);
    t.press("Plan");
    expect(t.p.board.declare?.held).toEqual([829]);
    expect(t.p.board.combat?.attacks).toHaveLength(1);
  });

  it("keeps editable picks through a mana ability and revalidates after a viewless reconnect", () => {
    const t = new Table();
    t.open(begin());
    assign(t);
    t.tapCard(829);
    t.pick(3, 30);
    t.settled("applied");
    t.forget();
    t.open(begin(undefined, [...PAIRS].reverse()));
    expect(t.p.board.declare?.held).toEqual([829]);
    expect(t.p.board.combat?.attacks).toHaveLength(1);
    t.open({ ...begin(), state: "reconnecting", view: null, decision: null });
    t.open(begin(undefined, PAIRS.filter((ref) => ref.card !== 829)));
    expect(t.p.board.declare?.held).toEqual([]);
    expect(t.p.board.combat?.attacks).toHaveLength(1);
    expect(t.sends()).toEqual([]);
  });
});

describe("attacked: I stay on the board", () => {
  it("offers Plan when only my planeswalker is attacked", () => {
    const t = new Table();
    t.open(withDecision("026-play-monarch.json", { kind: "play", options: ["pass"], refs: [{}] }, (v) => {
      v["active"] = "Atraxa";
      v["phase"] = "COMBAT_DECLARE_ATTACKERS";
      v["combat"] = { attackers: [{ id: 834, defender: 819, defending: "You" }], blockers: [] };
    }));
    expect(t.buttons()).toContain("Plan");
    expect(t.buttons()).toContain("Declare blockers");
  });

  it("the pass is \"Declare blockers\", and Plan opens the fight to look at without passing", () => {
    const t = new Table();
    t.open(
      withDecision("026-play-monarch.json", { kind: "play", options: ["pass"], refs: [{}] }, (v) => {
        v["active"] = "Atraxa";
        v["phase"] = "COMBAT_DECLARE_ATTACKERS";
        v["combat"] = { attackers: [{ id: 834, defender: "You" }], blockers: [] };
      }),
    );
    expect(t.buttons()).toEqual(["Plan", "Auto", "Declare blockers"]);
    expect(ofKind(t.press("Plan"), "plan")).toHaveLength(1);
    expect(t.answers()).toEqual([]);
    t.press("Declare blockers");
    expect(t.answers()).toEqual([[1]]);
  });
});
