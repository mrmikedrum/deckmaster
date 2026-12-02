import { describe, expect, it } from "vitest";
import { cardIdentity, decodeSnapshot } from "../../src/protocol";

import type { CardId } from "../../src/protocol";
import { admitsSwap } from "./copy-swap-oracle";

const card = (id: number) => ({ id, name: "Soldier", owner: "You", controller: "You", type: "Creature — Soldier", power: 2, toughness: 2 });
const player = (name: string) => ({ name, life: 40, library: 90, battlefield: [card(10), card(11), { ...card(12), name: "Another permanent" }] });
const attacker = (id: number) => ({ id, defender: "Them", blocked: false });
const spell = (targets: number[]) => ({ id: 10, source: null, controller: "Them", spell: true, text: "Agony Warp", targets });
const choice = (cards: number[]) => ({
  id: 1, kind: "targets", turn: "T1 main1", options: cards.map(() => "Soldier"),
  min: 1, max: 1, repeat: false, refs: cards.map((card) => ({ card })),
});
const snapshot = (o: {
  battlefield?: readonly object[];
  graveyard?: readonly object[];
  damage?: Record<string, number>;
  attackers?: ReturnType<typeof attacker>[];
  blockers?: { id: number; blocking: number }[];
  stack?: ReturnType<typeof spell>[];
  targets?: number[];
  log?: { i: number; type: string; text: string; card: number }[];
} = {}) => {
  const r = decodeSnapshot({
    v: 1, state: "playing", gen: 1, decision: choice(o.targets ?? [10, 11]),
    view: {
      me: "You", turn: 1, label: "T1 main1", phase: "MAIN1", stack: o.stack ?? [], log: o.log ?? [],
      players: [
        { ...player("You"), battlefield: o.battlefield ?? player("You").battlefield, command: [], graveyard: o.graveyard ?? [], exile: [] },
        { ...player("Them"), battlefield: [], command: [], graveyard: [], exile: [], commanderDamage: o.damage },
      ],
      combat: { attackers: o.attackers ?? [], blockers: o.blockers ?? [] },
    },
  });
  if (!r.ok) throw new Error(r.error.summary);
  return { view: r.value.view!, decision: r.value.decision };
};
const copies = ({ view, decision }: ReturnType<typeof snapshot>) => {
  const keys = cardIdentity(view, decision, [], null).keys;
  const same = keys[10] === keys[11];
  expect(same).toBe(admitsSwap(view, decision, [], null, 10 as CardId, 11 as CardId));
  return same;
};

describe("copy identity under a swap of cards 10 and 11", () => {
  it("includes new fields of a decoded card without a new identity rule", () => {
    const base = snapshot();
    expect(copies(base)).toBe(true);
    const [you, them] = base.view.players;
    const extra = { ...you!.battlefield[1]!, newPublicField: { marker: true } };
    expect(copies({ ...base, view: { ...base.view, players: [{ ...you!, battlefield: [you!.battlefield[0]!, extra] }, them!] } })).toBe(false);
  });

  it.each([
    ["a card's state", { battlefield: [card(10), { ...card(11), sick: true }] }],
    ["a player's commander damage", { damage: { "11": 19 } }],
    ["a stack target", { stack: [spell([11])] }],
    ["an attacker", { attackers: [attacker(11)] }],
    ["a combat pairing", { attackers: [attacker(10), attacker(11)], blockers: [{ id: 12, blocking: 11 }] }],
    ["an attachment pointing out", { battlefield: [card(10), { ...card(11), attachedTo: 12 }, card(12)] }],
    ["an attachment pointing in", { battlefield: [card(10), card(11), { ...card(12), attachedTo: 11 }] }],
    ["a decision option", { targets: [11] }],
    ["a log card", { log: [{ i: 1, type: "entered", text: "A Soldier entered", card: 11 }] }],
  ] as const)("%s distinguishes the cards", (_, change) => {
    expect(copies(snapshot())).toBe(true);
    expect(copies(snapshot(structuredClone(change) as Parameters<typeof snapshot>[0]))).toBe(false);
  });

  it("keeps equal unblocked attackers and equal damage records interchangeable", () => {
    expect(copies(snapshot({
      attackers: [attacker(11), attacker(10)],
      damage: { "10": 19, "11": 19 },
      targets: [11, 10],
    }))).toBe(true);
  });

  it("preserves the order of sub-ability targets", () => {
    expect(copies(snapshot({ stack: [spell([10, 11])] }))).toBe(false);
    expect(copies(snapshot({ stack: [spell([11, 10])] }))).toBe(false);
  });

  it("keeps identical graveyard cards at distinct public positions", () => {
    expect(copies(snapshot({ battlefield: [], graveyard: [card(10), card(11)] }))).toBe(false);
  });

  it("reuses copy keys on a life-only revision, including the option draft", () => {
    const { view, decision } = snapshot();
    const keys = cardIdentity(view, decision, [1], null).keys;
    expect(keys[10]).not.toBe(keys[11]);
    expect(admitsSwap(view, decision, [1], null, 10 as CardId, 11 as CardId)).toBe(false);
    const next = structuredClone(view);
    const [you, ...others] = next.players;
    expect(cardIdentity({ ...next, players: [{ ...you!, life: 19 }, ...others] }, decision, [1], null).keys).toBe(keys);
  });

  it.each([
    { available: [1, 2], unverified: [], equivalent: true },
    { available: [], unverified: [2, 1], equivalent: true },
    { available: [1], unverified: [2], equivalent: false },
    { available: [1], unverified: [], equivalent: false },
  ])("uses current option status in the swap oracle ($available, $unverified)", ({ equivalent, ...preview }) => {
    const { view, decision } = snapshot();
    const keys = cardIdentity(view, decision, [], preview).keys;
    expect(keys[10] === keys[11]).toBe(equivalent);
    expect(admitsSwap(view, decision, [], preview, 10 as CardId, 11 as CardId)).toBe(equivalent);
  });

  it("does not rename a stack instance id or an unbranded count", () => {
    expect(copies(snapshot({ stack: [spell([])], damage: { "12": 10 } }))).toBe(true);
  });
});
