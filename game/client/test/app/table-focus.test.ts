// @vitest-environment happy-dom
// The table's own layers opened by a tap play leaves (live.js `H.tap`, h.js's tap): a pile, a well, a summary or a
// graveyard or exile with cards in it opens it on the engine's sheet (setting the stack aside); a seat's plate opens its
// nameplate focus, and a second tap closes it; its "See … board" opens the seat's spread. A sift goes when its group is no
// longer on the table.
import { describe, expect, it } from "vitest";
import type { CardId } from "../../src/protocol";
import { seatId } from "../../src/model";
import { update } from "../../src/app/update";
import { chromeRenderer } from "../../src/chrome";
import type { ChromeIntent } from "../../src/chrome";
import { designUnit, sheetOf } from "../../src/layout";
import { fableStateOf, layoutFable, pileCopies } from "../../src/chrome/battle-layout";
import { bounds } from "../../src/layout/shape";
import { describe as describeTable } from "../../src/scene/stage";
import * as play from "../../src/play";
import { open, seal } from "../../src/play/state";
import { envelope, rig } from "./rig";
import type { Rig } from "./rig";
import { admitsSwap } from "../protocol/copy-swap-oracle";

type Json = Record<string, unknown>;
const island = (id: number): Json => ({ id, name: "Island", owner: "You", controller: "You", type: "Basic Land - Island" });
const BOLT = { id: 90, name: "Lightning Bolt", owner: "You", controller: "You", type: "Instant" };
const SWORDS = { id: 77, name: "Swords to Plowshares", owner: "Atraxa", controller: "Atraxa", type: "Instant", text: "Exile target creature." };
const spell = (id: number): Json => ({ id, source: SWORDS, controller: "Atraxa", spell: true, text: "Swords to Plowshares", targets: [] });

/** Five Islands on my battlefield, Lightning Bolt in my graveyard, a pass-only decision (every tap is the app's). */
function board(o: { v: number; islands?: number; graveyard?: Json[]; stack?: Json[] }): Json {
  const e = envelope({ v: o.v, decision: null }) as { view: Json & { players: Json[] }; decision: Json | null };
  e.view.players[0]!["battlefield"] = Array.from({ length: o.islands ?? 5 }, (_, i) => island(10 + i));
  e.view.players[0]!["graveyard"] = o.graveyard ?? [BOLT];
  e.view["stack"] = o.stack ?? [];
  e.decision = { id: o.v, kind: "play", turn: "T1 main1", prompt: "", repeat: false, options: ["pass"], refs: [{}], min: 1, max: 1 };
  return e;
}

function started(env: Json, previews?: Readonly<Record<string, unknown>>): Rig {
  const r = rig(previews ? { previews } : {});
  r.loop.start();
  r.frame(0);
  r.transport.push(env);
  r.frame(10);
  r.frame(1300);
  expect(r.state.plan).not.toBeNull();
  r.now = 1300;
  return r;
}
const groups = (r: Rig) => r.state.plan!.hits.groups;
const tap = (r: Rig, g: { id: string; members: readonly CardId[] }): void => {
  r.send({ a: "tap", on: { group: g.id, members: g.members } });
  r.frame(r.now + 10);
  r.now += 10;
};
const layers = (r: Rig) => r.state.focus.layers.map((e) => [e.layer, e.group ?? e.seat ?? null]);
function pressPrint(r: Rig, id: number) {
  const root = document.createElement("div");
  document.body.append(root);
  const emitted: ChromeIntent[] = [];
  const chrome = chromeRenderer(root, { emit: (m) => emitted.push(m), wake: () => {}, now: () => r.now, measure: () => 12 });
  const shown = () => r.commits.at(-1)!.view;
  const draw = () => chrome.show(shown(), r.now);
  const button = () => root.querySelector<HTMLButtonElement>(`[data-set-card="${id}"]`);
  const pointer = (on: EventTarget, type: string) => on.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerType: "touch", pointerId: 1, clientX: 320, clientY: 250,
  }));
  draw();
  const pressed = button()!;
  expect(pressed).not.toBeNull();
  pointer(pressed, "pointerdown");
  return {
    release(surviving?: boolean) {
      try {
        draw();
        expect(button() === pressed).toBe(surviving ?? true);
        const at = button() ?? document;
        pointer(at, "pointerup");
        if (at !== document) at.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        expect(emitted).toHaveLength(1);
        return emitted[0]!;
      } finally {
        chrome.dispose();
        root.remove();
      }
    },
  };
}

function deliver(r: Rig, msg: ChromeIntent): void {
  r.inputs.push(msg);
  r.frame((r.now += 10));
}

const tapPrint = (r: Rig, id: number): void => {
  const print = r.commits.at(-1)!.view.sift!.prints!.find((p) => p.members.includes(id as CardId))!;
  deliver(r, pressPrint(r, print.card.id).release());
};

function expectSameTap(r: Rig, msg: ChromeIntent, member: CardId, chooser: number | null, commit: number, stop = r.state.session.stop): void {
  const direct = {
    ...msg, t: "act" as const, stop, stamp: { at: r.now, commit },
    act: { a: "tap" as const, on: chooser === null ? { card: member } : { card: member, chooser } },
  };
  // Replanning allocates fresh geometry closures. Compare all data, including the maps and sets they close over.
  const data = (x: unknown) => JSON.parse(JSON.stringify(x, (_, value: unknown) =>
    value instanceof Map ? [...value] : value instanceof Set ? [...value] : value));
  expect(data(update(r.state, msg))).toEqual(data(update(r.state, direct)));
  expect(msg).toMatchObject(direct);
  deliver(r, msg);
}

/** Compare the pointer's entire app result with a tap of the expected member under the same stop and chooser. */
function expectPrintTap(r: Rig, id: number, member: number): void {
  const view = r.commits.at(-1)!.view;
  const print = view.sift!.prints!.find((p) => p.members.includes(id as CardId))!;
  const msg = pressPrint(r, print.card.id).release();
  expectSameTap(r, msg, member as CardId, view.sift!.chooser, view.commit);
}
/** My graveyard (or exile) opened as the nameplate's focus opens it: it is not on the table. */
const myZone = (r: Rig, zone: "graveyard" | "exile" = "graveyard"): { id: string; members: readonly CardId[] } => {
  r.inputs.push({ t: "zone", stamp: { at: r.now, commit: r.state.commit }, seat: String(seatId("You")), zone });
  r.frame((r.now += 10));
  return { id: `zone:${zone}:${seatId("You")}`, members: [] };
};
const islands = (r: Rig) => groups(r).find((g) => g.members.length > 1 && ["pile", "well", "summary"].includes(g.kind))!;

describe("a tap opens the table's layers", () => {
  it("a pile (a well, a summary) of more than one card opens its sift; a tap away puts it back", () => {
    const r = started(board({ v: 1 }));
    const g = islands(r);
    expect(g).toBeDefined();
    tap(r, g);
    expect(layers(r)).toEqual([["sift", g.id]]);
    expect(r.commits.at(-1)!.frame?.focus.table).toEqual([{ layer: "sift", seat: null, group: g.id }]);
    r.send({ a: "tap", on: { nothing: true } }); // nothing under the tap
    r.frame(r.now + 10);
    expect(layers(r)).toEqual([]);
  });

  it("a graveyard of 100 distinct cards pages at one print size", () => {
    const yard = Array.from({ length: 100 }, (_, i) => ({ id: 200 + i, name: `Card ${i}`, owner: "You", controller: "You", type: "Instant" }));
    const r = started(board({ v: 1, graveyard: yard }));
    const g = myZone(r);
    const f = () => r.commits.at(-1)!.frame!;
    const sifted = () => r.commits.at(-1)!.view.sift!.prints!;
    const first = sheetOf(f().model, f().plan, { kind: "pile", group: g.id }, 0)!;
    const per = first.places.length, pages = first.pages.count;
    expect(pages).toBeGreaterThan(1);
    expect(sifted()).toHaveLength(per);
    for (const pl of first.places) expect(bounds(pl.quad).r - bounds(pl.quad).l).toBeGreaterThanOrEqual(44);
    const caption = () => r.commits.at(-1)!.view.sift!;
    expect(caption()).toMatchObject({ title: "Your graveyard ×100", page: 0, pages, range: `1–${per} of 100` });
    const page = (delta: number) => {
      r.inputs.push({ t: "siftPage", stamp: { at: r.now, commit: r.state.commit }, group: g.id, delta });
      r.frame((r.now += 10));
    };
    page(1);
    expect(caption().range).toBe(`${per + 1}–${2 * per} of 100`);
    expect(sifted().every((p) => Math.abs(p.box.w - sifted()[0]!.box.w) < 0.01)).toBe(true);
    expect(sifted().map((p) => p.card.id)).toEqual(yard.slice(per, 2 * per).map((c) => c.id));
    page(pages + 2);
    expect(caption()).toMatchObject({ page: pages - 1, range: `${per * (pages - 1) + 1}–100 of 100` });
    expect(sifted()).toHaveLength(100 - per * (pages - 1));
    page(-pages - 5);
    expect(caption().page).toBe(0);
    // A small pile has no pager.
    const small = started(board({ v: 1 }));
    tap(small, islands(small));
    expect(small.commits.at(-1)!.view.sift).toMatchObject({ title: "Island ×5", pages: 1, range: null });
  });

  it("puts a playable graveyard card on page one even when it was buried", () => {
    const graveyard = Array.from({ length: 60 }, (_, i) => ({ ...BOLT, id: 200 + i, name: `Card ${i}` }));
    const e = board({ v: 1, graveyard });
    Object.assign(e.decision as Json, { options: ["pass", "Cast Card 59"], refs: [{}, { card: 259, spell: true }] });
    const r = started(e);
    myZone(r);
    const sift = r.commits.at(-1)!.view.sift!;
    expect(sift.pages).toBeGreaterThan(1);
    expect(sift.cards[0]?.id).toBe(259);
    expect(sift.range).not.toContain("choices on");
  });

  it("with a sift on top a tap on another pile does not open a second: it is the tap away", () => {
    const r = started(board({ v: 1 }));
    tap(r, islands(r));
    r.send({ a: "tap", on: { nothing: true } });
    r.frame(r.now + 10);
    expect(layers(r)).toEqual([]);
  });

  it("my graveyard is not on the table: with cards in it, it opens its sift from the nameplate; an empty one does not", () => {
    const r = started(board({ v: 1 }));
    const me = seatId("You");
    expect(groups(r).some((g) => g.id === `zone:graveyard:${me}`)).toBe(false);
    const yard = myZone(r);
    expect(layers(r)).toEqual([["sift", yard.id]]);
    const empty = started(board({ v: 1, graveyard: [] }));
    myZone(empty);
    expect(layers(empty)).toEqual([]);
  });

  it("a sift sets the stack aside first", () => {
    const r = started(board({ v: 1, stack: [spell(1)] }));
    expect(layers(r)).toEqual([["stack", null]]);
    tap(r, islands(r));
    expect(layers(r)).toEqual([["sift", islands(r).id]]);
    expect(r.state.focus.aside.map((e) => e.layer)).toEqual(["stack"]);
  });

  it("a sifted card is the card itself: the inspector opens on it over the sift", () => {
    const r = started(board({ v: 1 }));
    const g = islands(r);
    tap(r, g);
    tapPrint(r, g.members[0]!);
    expect(layers(r)).toEqual([["sift", g.id], ["inspector", null]]);
    expect(r.state.focus.layers[1]?.card).toBe(g.members[0]);
  });

  it("puts the graveyard back when casting from it brings a new target stop", () => {
    const other = { ...BOLT, id: 91, name: "Opt" };
    const e = board({ v: 1, graveyard: [BOLT, other] });
    Object.assign(e.decision as Json, { options: ["Pass", "Cast Lightning Bolt"], refs: [{}, { card: 90, spell: true }] });
    const r = started(e);
    myZone(r);
    expectPrintTap(r, 90, 90);
    r.send({ a: "pick", card: 90 as CardId, option: 2 });
    r.frame((r.now += 10));
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [2] }]);
    r.reply(0, { t: "queued" });
    r.frame((r.now += 10));
    const target = board({ v: 2, graveyard: [other] });
    target.decision = { id: 2, kind: "targets", turn: "T1 main1", prompt: "Choose target player", options: ["Dack"], refs: [{ player: "Dack" }], min: 1, max: 1, repeat: false };
    r.transport.push(target);
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(r.state.session.v).toBe(2);
    expect(r.commits.at(-1)!.view.sift).toBeNull();
    tap(r, groups(r).find((g) => g.id === `plate:${seatId("Dack")}`)!);
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [2] }, { answer: [1] }]);
  });

  it("a seat's plate opens its nameplate focus; a second tap on it closes it; my own plate opens mine", () => {
    const r = started(board({ v: 1 }));
    const atraxa = seatId("Atraxa");
    const plate = groups(r).find((g) => g.id === `plate:${atraxa}`)!;
    tap(r, plate);
    expect(layers(r)).toEqual([["seat", atraxa]]);
    // The table under it is shaded as under a sheet; nothing on the table leans in.
    expect(r.commits.at(-1)!.frame?.focus.table).toEqual([]);
    expect(r.commits.at(-1)!.frame?.focus.layer).toBe("sheet");
    tap(r, plate);
    expect(layers(r)).toEqual([]);
    tap(r, groups(r).find((g) => g.id === `plate:${seatId("You")}`)!);
    expect(layers(r)).toEqual([["seat", seatId("You")]]);
  });

  it("a nameplate's zone opens in full: the nameplate closes, its sift opens, and keyboard focus returns to the plate", () => {
    const r = started(board({ v: 1, graveyard: Array.from({ length: 9 }, (_, i) => ({ id: 300 + i, name: `Card ${i}`, owner: "You", controller: "You", type: "Instant" })) }));
    const me = seatId("You");
    tap(r, groups(r).find((g) => g.id === `plate:${me}`)!);
    expect(layers(r)).toEqual([["seat", me]]);
    expect(r.commits.at(-1)!.view.seatFocus?.graveyard).toHaveLength(9);
    r.inputs.push({ t: "zone", stamp: { at: r.now, commit: r.state.commit }, seat: String(me), zone: "graveyard" });
    r.frame(r.now + 10);
    expect(layers(r)).toEqual([["sift", `zone:graveyard:${me}`]]);
    expect(r.state.focus.layers[0]?.restore).toBe(`plate:${me}`);
    expect(r.commits.at(-1)!.view.sift?.title).toBe("Your graveyard ×9");
    // An empty zone has nothing to open.
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame(r.now + 10);
    r.inputs.push({ t: "zone", stamp: { at: r.now, commit: r.state.commit }, seat: String(me), zone: "exile" });
    r.frame(r.now + 10);
    expect(layers(r)).toEqual([]);
  });

  it("a sift goes when its group leaves the table", () => {
    const r = started(board({ v: 1 }));
    tap(r, islands(r));
    expect(layers(r).map((l) => l[0])).toEqual(["sift"]);
    r.transport.push(board({ v: 2, islands: 0 }));
    r.frame(r.now + 10);
    expect(layers(r)).toEqual([]);
  });

  const yardOf = (n: number, from = 200): Json[] => Array.from({ length: n }, (_, i) => ({ id: from + i, name: `Card ${i}`, owner: "You", controller: "You", type: "Instant" }));
  const yardGroup = (r: Rig) => myZone(r);
  const pageBy = (r: Rig, group: string, delta: number): void => {
    r.inputs.push({ t: "siftPage", stamp: { at: r.now, commit: r.state.commit }, group, delta });
    r.frame((r.now += 10));
  };

  it("a spell that takes the table over a sift takes its caption with it: its pager and Put back are not there to press", () => {
    const r = started(board({ v: 1, graveyard: yardOf(100) }));
    const g = yardGroup(r);
    expect(r.commits.at(-1)!.view.sift).toMatchObject({ title: "Your graveyard ×100", page: 0 });
    const response = board({ v: 2, graveyard: yardOf(100), stack: [spell(1)] });
    (response.decision as Json).id = 1;
    r.transport.push(response);
    r.frame((r.now += 10));
    // The stack is the table's top layer: the scene draws the stack, not the sift, and the chrome shows no caption.
    expect(r.commits.at(-1)!.frame?.focus.table?.at(-1)?.layer).toBe("stack");
    expect(r.commits.at(-1)!.view.sift).toBeNull();
    // A pager pressed for the sift the stack now covers turns nothing.
    pageBy(r, g.id, 1);
    expect(r.state.focus.layers.find((e) => e.layer === "sift")?.page).toBe(0);
    // Set aside, the stack gives the table back to the sift, caption and all.
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(r.commits.at(-1)!.view.sift).toMatchObject({ title: "Your graveyard ×100", page: 0 });
  });

  it("a sift whose pile shrinks between two presses pages back from the page it shows", () => {
    const r = started(board({ v: 1, graveyard: yardOf(100) }));
    const g = yardGroup(r);
    const per = r.commits.at(-1)!.view.sift!.cards.length, pages = r.commits.at(-1)!.view.sift!.pages;
    pageBy(r, g.id, pages - 1);
    expect(r.commits.at(-1)!.view.sift).toMatchObject({ page: pages - 1, range: `${per * (pages - 1) + 1}–100 of 100` });
    // The graveyard shrinks to two pages' worth: the last is shown.
    const n = 2 * per - 3;
    const smaller = board({ v: 2, graveyard: yardOf(n) });
    (smaller.decision as Json).id = 1;
    r.transport.push(smaller);
    r.frame((r.now += 10));
    expect(r.commits.at(-1)!.view.sift).toMatchObject({ page: 1, range: `${per + 1}–${n} of ${n}` });
    pageBy(r, g.id, -1);
    expect(r.commits.at(-1)!.view.sift).toMatchObject({ page: 0, range: `1–${per} of ${n}` });
  });
});

// A sift play opened for a gesture (a tap on a well of Islands, one of them another player's, while paying) lives as long
// as the gesture waits on it: a new decision closes it with the gesture; put away, it lets the gesture go.
describe("a chooser for a gesture", () => {
  /** Five Islands, the last owned by Atraxa (not a twin of the others), and a payment from them. */
  function paying(v: number, decision?: Json): Json {
    const e = board({ v }) as { view: { players: Json[] }; decision: Json };
    const bf = e.view.players[0]!["battlefield"] as Json[];
    bf[4] = { ...bf[4], owner: "Atraxa" };
    e.decision = decision ?? { id: v, kind: "pay", turn: "T1 main1", prompt: "mana to pay {U}", repeat: false, options: bf.map(() => "Island (U)"), refs: bf.map((c) => ({ card: c["id"] })), min: 0, max: 1 };
    return e;
  }
  const choosing = (r: Rig) => play.present(r.state.play).controls.choosing?.group ?? null;
  const opened = (fixture = paying(1)) => {
    const r = started(fixture);
    const g = islands(r);
    tap(r, g);
    expect(layers(r)).toEqual([["sift", g.id]]);
    expect(choosing(r)).toBe(g.id);
    return { r, g };
  };

  it("uses one print for interchangeable payment sources and one tap selects a single copy", () => {
    const { r } = opened();
    const sift = r.commits.at(-1)!.view.sift!;
    expect(sift.cards.map((c) => c.label)).toEqual(["Island ×4", "Island, owned by Atraxa"]);
    const copies = sift.prints![0]!;
    expect(copies.members).toHaveLength(4);
    expectPrintTap(r, copies.card.id, 10);
    expect(choosing(r)).toBeNull();
    r.send({ a: "press", button: "pay" });
    r.frame((r.now += 10));
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [1] }]);
  });

  it("a reopened multi-pick separates chosen copies and lets a tap take one back", () => {
    const { r, g } = opened(paying(1, {
      id: 1, kind: "choose", turn: "T1 main1", prompt: "Choose two lands", repeat: false,
      options: Array.from({ length: 5 }, () => "Island"), refs: Array.from({ length: 5 }, (_, i) => ({ card: 10 + i })), min: 2, max: 2,
    }));
    const prints = () => r.commits.at(-1)!.view.sift!.prints!;
    const pick = (id: number) => tapPrint(r, id);
    const picked = () => [...play.present(r.state.play).board.marks.cards].filter(([, m]) => m === "selected").map(([id]) => id);
    expectPrintTap(r, 10, 10);
    expect(picked()).toEqual([10]);
    tap(r, g);
    expect(prints().find((p) => p.card.mark === "selected")?.members).toEqual([10]);
    expect(prints().find((p) => p.members.includes(11 as CardId))?.members).toEqual([11, 12, 13]);
    pick(11);
    expect(picked()).toEqual([10, 11]);
    tap(r, g);
    expect(layers(r)).toEqual([["sift", g.id]]);
    expect(prints().filter((p) => p.card.mark === "selected").map((p) => p.members)).toEqual([[10], [11]]);
    expectPrintTap(r, 11, 11);
    expect(picked()).toEqual([10]);
    tap(r, g);
    expectPrintTap(r, 10, 10);
    expect(picked()).toEqual([]);
    expect(r.transport.answers).toEqual([]);
  });

  it.each(["targets", "choose"])("a collapsed print replaces an optional %s pick", (kind) => {
    const { r, g } = opened(paying(1, {
      id: 1, kind, turn: "T1 main1", prompt: kind === "targets" ? "Target up to one land" : "Sacrifice up to one land", repeat: false,
      options: Array.from({ length: 5 }, () => "Island"), refs: Array.from({ length: 5 }, (_, i) => ({ card: 10 + i })), min: 0, max: 1,
    }));
    tapPrint(r, 14);
    expect(play.present(r.state.play).board.marks.cards.get(14 as CardId)).toBe("selected");
    tap(r, g);
    expect(r.commits.at(-1)!.view.sift?.prints?.find((p) => p.card.id === 10)?.members).toEqual([10, 11, 12, 13]);
    expectPrintTap(r, 10, 10);
    expect(play.present(r.state.play).board.marks.cards.get(10 as CardId)).toBe("selected");
    expect(r.commits.at(-1)!.view.inspector).toBeNull();
    if (r.commits.at(-1)!.view.sift) {
      r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
      r.frame((r.now += 10));
    }
    r.send({ a: "press", button: "done" });
    r.frame((r.now += 10));
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [1] }]);
  });

  it.each(["targets", "choose"])("%s: a free print at the multi-pick limit behaves like a direct tap", (kind) => {
    const { r, g } = opened(paying(1, {
      id: 1, kind, turn: "main", prompt: "Choose two lands", repeat: false,
      options: Array.from({ length: 5 }, () => "Island"), refs: Array.from({ length: 5 }, (_, i) => ({ card: 10 + i })), min: 2, max: 2,
    }));
    tapPrint(r, 14);
    r.send({ a: "tap", on: { card: 13 as CardId } });
    r.frame((r.now += 10));
    tap(r, g);
    expect(r.commits.at(-1)!.view.sift?.prints?.find((p) => p.card.id === 10)?.members).toEqual([10, 11, 12]);
    expectPrintTap(r, 10, 10);
    expect(r.commits.at(-1)!.view.inspector).toBeNull();
  });

  it.each(["targets", "choose"])("%s: an unselected print sends the same mandatory single pick as a card", (kind) => {
    const { r } = opened(paying(1, {
      id: 1, kind, turn: "main", prompt: "Choose one land", repeat: false,
      options: Array.from({ length: 5 }, () => "Island"), refs: Array.from({ length: 5 }, (_, i) => ({ card: 10 + i })), min: 1, max: 1,
    }));
    expectPrintTap(r, 10, 10);
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [1] }]);
  });

  it("keeps identical-looking sources with different engine options distinct", () => {
    const fixture = paying(1);
    const decision = fixture["decision"] as { options: string[] };
    decision.options[1] = "Island (C)";
    const { r } = opened(fixture);
    expect(r.commits.at(-1)!.view.sift!.prints?.map((p) => p.members)).toEqual([[10, 12, 13], [11], [14]]);
  });

  it("reclassifies copies when option details change on the same board and stop", () => {
    const { r } = opened();
    const { stop } = r.state.session;
    const rev = r.state.model!.rev, plan = r.state.plan;
    const next = paying(2);
    const decision = next.decision as { id: number; details?: string[] };
    decision.id = 1;
    decision.details = ["Blue", "Blue with an extra cost", "Blue", "Blue", "Blue"];
    r.transport.push(next);
    r.frame((r.now += 10));
    expect(r.state.session.stop).toBe(stop);
    expect(r.state.model!.rev).toBe(rev);
    expect(r.state.plan).not.toBe(plan);
    expect(r.commits.at(-1)!.view.sift?.prints?.map((p) => p.members)).toEqual([[10, 12, 13], [11], [14]]);
  });

  it("a threatened Island stays independently selectable in a pile of response targets", () => {
    const e = paying(1, {
      id: 1, kind: "targets", turn: "main", prompt: "Return target land to hand", repeat: false, min: 1, max: 1,
      options: Array.from({ length: 5 }, () => "Island"), refs: [10, 11, 12, 13, 14].map((card) => ({ card })),
    });
    (e.view as Json).stack = [{ ...spell(1), spell: false, text: "Strip Mine", targets: [11] }];
    // Every Island is owned by the same player. Only the stack distinguishes #11.
    ((e.view as { players: Json[] }).players[0]!.battlefield as Json[])[4]!.owner = "You";
    const { r } = opened(e);
    expect(r.transport.answers).toHaveLength(0);
    expect(r.commits.at(-1)!.view.sift?.prints?.map((p) => p.members)).toEqual([[10, 12, 13, 14], [11]]);
    expectPrintTap(r, 11, 11);
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [2] }]);
  });

  it.each([false, true])("mana menus in different order (%s) retain an actionable print", (reversed) => {
    const e = board({ v: 1, islands: 3 }) as { view: { players: Json[] }; decision: Json };
    (e.view.players[0]!.battlefield as Json[])[2]!.owner = "Atraxa";
    e.decision = { id: 1, kind: "pay", turn: "main", prompt: "Pay {U}", repeat: false, min: 0, max: 3,
      options: ["Island (U)", "Island (R)", ...(reversed ? ["Island (R)", "Island (U)"] : ["Island (U)", "Island (R)"]), "Island (C)"],
      refs: [10, 10, 11, 11, 12].map((card) => ({ card })) };
    const { r } = opened(e);
    expect(r.commits.at(-1)!.view.sift!.prints?.map((p) => p.members)).toEqual(reversed ? [[10], [11], [12]] : [[10, 11], [12]]);
    tapPrint(r, 11);
    expect(play.present(r.state.play).controls.sheet?.items.map((i) => [i.option, i.label])).toEqual(
      reversed ? [[3, "R"], [4, "U"]] : [[1, "U"], [2, "R"]],
    );
  });

  it.each([3, 4])("selected sources keep separate prints after drafting mana ability %i", (second) => {
    const e = board({ v: 1, islands: 2 }) as { view: { players: Json[] }; decision: Json };
    // Basic lands form a well in this small viewport. Forge's refs supply the two abilities for each copy.
    e.view.players[0]!.battlefield = [10, 11, 12].map((id) => ({ ...island(id), owner: id === 12 ? "Atraxa" : "You" }));
    e.decision = { id: 1, kind: "pay", turn: "main", prompt: "Pay {U}{R}", repeat: false, min: 0, max: 3,
      options: ["Island (U)", "Island (R)", "Island (U)", "Island (R)", "Island (C)"],
      refs: [10, 10, 11, 11, 12].map((card) => ({ card })) };
    const r = started(e);
    const act = (a: play.Act) => { r.send(a); r.frame((r.now += 10)); };
    act({ a: "tap", on: { card: 10 as CardId } });
    act({ a: "pick", option: 1 });
    expect(play.present(r.state.play).board.marks.cards.get(10 as CardId)).toBe("selected");
    act({ a: "tap", on: { card: 11 as CardId } });
    act({ a: "pick", option: second });
    expect(play.present(r.state.play).board.marks.cards.get(11 as CardId)).toBe("selected");
    const zone = groups(r).find((g) => g.members.includes(10 as CardId) && g.members.includes(11 as CardId))!;
    tap(r, zone);
    const selected = () => r.commits.at(-1)!.view.sift!.prints?.filter((p) => p.card.mark === "selected").map((p) => p.members);
    expect(selected()).toEqual([[10], [11]]);
    expectPrintTap(r, 11, 11);
    expect(play.present(r.state.play).controls.sheet?.items.map((i) => i.option)).toEqual([3, 4]);
    act({ a: "press", button: "takeBack" });
    if (r.commits.at(-1)!.view.sift) {
      r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
      r.frame((r.now += 10));
    }
    act({ a: "press", button: "pay" });
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [1] }]);
  });

  it("a well of two identical Islands lets me take back the red draft and keep blue", () => {
    const e = board({ v: 1, islands: 2 });
    e.decision = {
      id: 1, kind: "pay", turn: "main", prompt: "Pay {U}{R}", repeat: false, min: 0, max: 3,
      options: ["Island (U)", "Island (R)", "Island (U)", "Island (R)"],
      refs: [10, 10, 11, 11].map((card) => ({ card })),
    };
    const r = started(e);
    const act = (a: play.Act) => { r.send(a); r.frame((r.now += 10)); };
    act({ a: "tap", on: { card: 10 as CardId } });
    act({ a: "pick", option: 1 });
    act({ a: "tap", on: { card: 11 as CardId } });
    act({ a: "pick", option: 4 });
    tap(r, islands(r));
    expect(r.commits.at(-1)!.view.sift?.prints?.map((p) => p.members)).toEqual([[10], [11]]);
    expectPrintTap(r, 11, 11);
    act({ a: "press", button: "takeBack" });
    act({ a: "press", button: "pay" });
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [1] }]);
  });

  it("keeps Islands drafted on opposite sides of a Signet separately actionable", () => {
    const e = board({ v: 1, islands: 2 });
    const players = (e.view as { players: Json[] }).players;
    (players[0]!.battlefield as Json[]).push({ ...island(12), name: "Azorius Signet", type: "Artifact" });
    e.decision = {
      id: 1, kind: "pay", turn: "main", prompt: "Pay {3}", repeat: false, min: 0, max: 3,
      options: ["Island (U)", "Island (U)", "Azorius Signet (WU)"],
      refs: [10, 11, 12].map((card) => ({ card })),
    };
    const r = started(e);
    const act = (a: play.Act) => { r.send(a); r.frame((r.now += 10)); };
    for (const card of [11, 12, 10] as CardId[]) act({ a: "tap", on: { card } });

    tap(r, islands(r));
    expect(r.commits.at(-1)!.view.sift?.prints?.map((p) => p.members)).toEqual([[10], [11]]);
    const { view, decision } = r.state.model!;
    expect(admitsSwap(view, decision, [], null, 10 as CardId, 11 as CardId)).toBe(true);
    expect(admitsSwap(view, decision, [2, 3, 1], null, 10 as CardId, 11 as CardId)).toBe(false);
    expectPrintTap(r, 10, 10);
    act({ a: "press", button: "pay" });
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [2, 3] }]);
  });

  it("a new decision closes it, and the gesture goes with it", () => {
    const { r, g } = opened();
    const exile = paying(2, { id: 2, kind: "targets", turn: "T1 main1", prompt: "Exile target land", repeat: false, options: ["Island", "Island"], refs: [{ card: 10 }, { card: 11 }], min: 1, max: 1 });
    r.transport.push(exile);
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(layers(r).filter(([l]) => l === "sift")).toEqual([]);
    expect(choosing(r)).toBeNull();
    expect(groups(r).some((x) => x.id === g.id)).toBe(true);
  });

  /** Two Grizzly Bears of mine, one owned by Atraxa (not twins), in one pile (other creatures fill my row, so
   *  there is a mixed summary); they may attack Atraxa or Dack. */
  function bears(v: number, ids = [20, 21]): Json {
    const e = board({ v, islands: 0 }) as { view: { players: Json[] }; decision: Json };
    const bear = (id: number, owner: string): Json => ({ id, name: "Grizzly Bears", owner, controller: "You", type: "Creature - Bear", power: 2, toughness: 2 });
    const others = Array.from({ length: 24 }, (_, i): Json => ({ id: 40 + i, name: `Wall ${i}`, owner: "You", controller: "You", type: "Creature - Wall", power: 12, toughness: 12 }));
    e.view.players[0]!["battlefield"] = [...ids.map((id) => bear(id, id === 21 ? "Atraxa" : "You")), ...others];
    const refs = ids.flatMap((card) => ["Atraxa", "Dack"].map((to) => ({ card, to })));
    e.decision = { id: 1, kind: "attack", turn: "T1 main1", prompt: "attackers", repeat: false, options: refs.map(() => "attack"), refs, min: 0, max: refs.length };
    return e;
  }

  it("keeps a summoning-sick copy inspectable on its own in a pass-only stop", () => {
    const e = bears(1, [20, 21, 22, 23]);
    e.decision = board({ v: 1 }).decision;
    const field = (e.view as { players: Json[] }).players[0]!.battlefield as Json[];
    Object.assign(field[1]!, { owner: "You", sick: true });
    const r = started(e);
    const g = groups(r).find((g) => [20, 21, 22, 23].every((id) => g.members.includes(id as CardId)))!;
    tap(r, g);
    expect(r.commits.at(-1)!.view.sift?.prints?.filter((p) => p.card.name === "Grizzly Bears").map((p) => p.members)).toEqual([[20, 22, 23], [21]]);
    expectPrintTap(r, 21, 21);
    expect(r.commits.at(-1)!.view.inspector?.card).toBe(21);
  });

  it("a selected print puts down one of several held attackers and counts down", () => {
    const r = started(bears(1, [20, 21, 22, 23]));
    r.send({ a: "press", button: "everyone" });
    r.frame((r.now += 10));
    const held = () => play.present(r.state.play).board.declare?.held;
    expect(held()).toEqual([20, 21, 22, 23]);
    const g = groups(r).find((g) => [20, 21, 22, 23].every((id) => g.members.includes(id as CardId)))!;
    tap(r, g);
    const prints = () => r.commits.at(-1)!.view.sift!.prints!;
    expect(prints().find((p) => p.members.length === 3)?.members).toEqual([20, 22, 23]);
    expectPrintTap(r, 20, 23);
    expect(held()).toEqual([20, 21, 22]);
    if (!r.commits.at(-1)!.view.sift) tap(r, g);
    expect(prints().find((p) => p.members.length === 2 && p.card.mark === "selected")?.members).toEqual([20, 22]);
  });

  it("block: an unselected print handles the same blocker tap as the card", () => {
    const e = bears(1, [20, 21, 22]);
    const players = (e.view as { players: Json[] }).players;
    players[1]!.battlefield = [{ id: 90, name: "Raider", owner: "Atraxa", controller: "Atraxa", type: "Creature - Soldier", power: 2, toughness: 2 }];
    e.decision = { id: 1, kind: "block", turn: "combat", prompt: "Blockers", repeat: false,
      options: Array.from({ length: 3 }, () => "Block Raider"), refs: [20, 21, 22].map((card) => ({ card, blocks: 90 })), min: 0, max: 3 };
    const r = started(e);
    const g = groups(r).find((g) => [20, 21, 22].every((id) => g.members.includes(id as CardId)))!;
    tap(r, g);
    expect(r.commits.at(-1)!.view.sift?.prints?.find((p) => p.card.id === 20)?.members).toEqual([20, 22]);
    expectPrintTap(r, 20, 20);
  });

  it("a print of a picked repeatable mana source activates that source again", () => {
    const e = bears(1, [20, 21, 22]);
    const field = (e.view as { players: Json[] }).players[0]!.battlefield as Json[];
    for (const c of field.slice(0, 3)) c.name = "Workhorse";
    e.decision = { id: 1, kind: "pay", turn: "main", prompt: "Pay {3}", repeat: true, min: 0, max: 3,
      options: ["Workhorse (C)", "Workhorse (C)", "Workhorse (C)"], refs: [20, 22, 21].map((card) => ({ card, repeats: true })) };
    const r = started(e);
    for (const card of [20, 22] as CardId[]) {
      r.send({ a: "tap", on: { card } });
      r.frame((r.now += 10));
    }
    const g = groups(r).find((g) => [20, 21, 22].every((id) => g.members.includes(id as CardId)))!;
    tap(r, g);
    expect(r.commits.at(-1)!.view.sift?.prints?.filter((p) => p.card.mark === "selected").map((p) => p.members)).toEqual([[20], [22]]);
    expectPrintTap(r, 22, 22);
    r.send({ a: "press", button: "pay" });
    r.frame((r.now += 10));
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [1, 2, 2] }]);
  });

  it.each([false, true])("a pressed chooser print still gives stale feedback when the next stop retains its button (%s)", (survives) => {
    const { r } = opened();
    const view = r.commits.at(-1)!.view;
    const pointer = pressPrint(r, 14);
    const next = paying(2);
    if (!survives) {
      const d = next.decision as { options: string[]; refs: Json[] };
      d.options.pop();
      d.refs.pop();
    }
    r.transport.push(next);
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(choosing(r)).toBeNull();
    if (survives) tap(r, islands(r));
    expectSameTap(r, pointer.release(survives), 14 as CardId, view.sift!.chooser, view.commit, view.controls.stop);
    expect(r.commits.at(-1)!.view.toast).toBe("That choice has gone: choose again");
    expect(r.transport.answers).toHaveLength(0);
  });

  it("opening a pile leaves assigned attackers and their beams in place", () => {
    const fixture = bears(1);
    const player = (fixture["view"] as { players: Json[] }).players[0]!;
    player["graveyard"] = [{ id: 900, name: "Opt", owner: "You", controller: "You", type: "Instant" }];
    const r = started(fixture);
    r.send({ a: "tap", on: { card: 20 as CardId } });
    r.frame((r.now += 10));
    r.send({ a: "tap", on: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    r.send({ a: "tap", on: { card: 21 as CardId } });
    r.frame((r.now += 10));
    const view = () => {
      const f = r.commits.at(-1)!.frame!;
      return describeTable({ model: f.model, plan: f.plan, cues: f.cues, focus: f.focus, hover: null });
    };
    const before = view();
    expect(before.aims.some((a) => a.id.startsWith("beam:"))).toBe(true);
    myZone(r);
    const after = view();
    expect(r.commits.at(-1)!.view.sift?.prints?.length).toBeGreaterThan(0);
    expect(after.aims).toEqual(before.aims);
    const attacker = before.home.get(20 as CardId)!;
    expect(after.pieces.get(attacker)?.pose).toEqual(before.pieces.get(attacker)?.pose);
    tap(r, groups(r).find((g) => g.id === `plate:${seatId("Dack")}`)!);
    expect(r.commits.at(-1)!.view.sift).toBeNull();
    expect(play.present(r.state.play).board.declare?.held).toEqual([21]);
    expect(play.present(r.state.play).board.combat?.attacks.map((a) => a.attacker)).toEqual([20]);
  });

  it("put away (Escape), it lets the gesture go: a later tap on one of its cards is that tap alone", () => {
    const r = started(bears(1));
    const g = groups(r).find((x) => x.members.includes(20 as CardId))!;
    expect(g.members).toEqual(expect.arrayContaining([20, 21]));
    r.send({ a: "drag", from: { group: g.id, members: g.members }, onto: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    expect(choosing(r)).toBe(g.id);
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([]);
    expect(choosing(r)).toBeNull();
    // a tap on bear 21 (as from a sift opened again) only picks it up: the drag onto Dack is gone
    r.send({ a: "tap", on: { card: 21 as CardId } });
    r.frame((r.now += 10));
    expect(play.present(r.state.play).board.combat).toBeNull();
    expect(play.present(r.state.play).board.declare?.held).toEqual([21]);
  });
});

describe("the clash, a table layer", () => {
  const creature = (id: number, name: string, who: string, p = 2): Json => ({ id, name, owner: who, controller: who, type: "Creature - Soldier", power: p, toughness: 2 });
  /** Atraxa's two attack `at`; Dack's two stand by; Princess's one; a pass-only decision of mine. */
  /** Atraxa's Raider (40) and Brute (41) attack `at`; `blocks` [blocker, attacker]; Forge's verdict per attacker from
   *  the blocks unless `blocked` says otherwise; `ordinal`, Forge's combat in the turn. */
  function fight(o: { v: number; at: string | null; blocks?: [number, number][]; attackers?: number[]; phase?: string; guard?: boolean; blocked?: number[]; ordinal?: number }): Json {
    const e = board({ v: o.v, islands: 2 }) as { view: Json & { players: Json[] } };
    e.view.players[0]!["battlefield"] = [...(e.view.players[0]!["battlefield"] as Json[]), ...(o.guard === false ? [] : [creature(30, "Guard", "You")])];
    e.view.players[1]!["battlefield"] = [creature(40, "Raider", "Atraxa", 3), creature(41, "Brute", "Atraxa", 4)];
    e.view.players[2]!["battlefield"] = [creature(50, "Watcher", "Dack")];
    e.view["active"] = "Atraxa";
    e.view["phase"] = o.phase ?? "COMBAT_DECLARE_BLOCKERS";
    const blocked = o.blocked ?? (o.blocks ?? []).map(([, a]) => a);
    e.view["combat"] = o.at
      ? { ordinal: o.ordinal ?? 1, blocksDeclared: e.view["phase"] === "COMBAT_DECLARE_BLOCKERS", attackers: (o.attackers ?? [40, 41]).map((id) => ({ id, defender: o.at, blocked: blocked.includes(id) })), blockers: (o.blocks ?? []).map(([id, blocking]) => ({ id, blocking })), damage: [] }
      : null;
    return e;
  }
  const battle = (r: Rig) => r.commits.at(-1)!.view.battle!;
  const layoutOf = (r: Rig) => {
    const view = battle(r);
    const state = fableStateOf(view, view.sides.map((s) => s.seat), null);
    const { w: vw, h: vh } = r.state.viewport;
    return { page: state.page.seat, layout: layoutFable(view, state.page, { vw, vh, u: designUnit(r.state.viewport), plateX: () => null,
      seals: [...state.tabs.values()].some((t) => t.seal !== null) }) };
  };
  const battlePile = (r: Rig, key: string) => layoutOf(r).layout.piles.find((p) => p.key === key);
  const openBattlePile = (r: Rig, key: string) => {
    const { page } = layoutOf(r);
    r.inputs.push({ t: "battlePile", stamp: { at: r.now, commit: r.state.commit }, key, seat: page!, page });
    r.frame((r.now += 10));
  };
  it("keeps the face-down commander that dealt damage independently actionable", () => {
    const e = fight({ v: 1, at: "You", attackers: [40] });
    const players = (e.view as { players: Json[] }).players;
    players[1]!.battlefield = [creature(40, "Raider", "Atraxa"), ...[70, 71].map((id) => ({
      id, name: "", commander: true, faceDown: true, owner: "Atraxa", controller: "Atraxa", type: "Creature", power: 2, toughness: 2,
    }))];
    players[0]!.commanderDamage = { "71": 19 };
    e.decision = {
      id: 1, kind: "targets", turn: "main", prompt: "Exile target card", repeat: false, min: 1, max: 1,
      options: ["Face down", "Face down"], refs: [{ card: 70 }, { card: 71 }],
    };
    const r = started(e);
    openBattlePile(r, "wing");
    expect(r.commits.at(-1)!.view.sift?.prints?.map((p) => p.members)).toEqual([[70], [71]]);
    expectPrintTap(r, 71, 71);
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ answer: [2] }]);
  });

  it("groups ordinary identical attackers in the same battle column", () => {
    const e = fight({ v: 1, at: "You", attackers: [190, 191] });
    ((e.view as Json).players as Json[])[1]!.battlefield = [190, 191].map((id) => creature(id, "Shadowborn Apostle", "Atraxa"));
    const r = started(e);
    const columns = layoutOf(r).layout.cards.filter((c) => c.id === 190 || c.id === 191);
    expect(columns.map((c) => c.copies.map((member) => member.id))).toEqual([[190, 191]]);
  });

  it("shares a battle die and an opened print for symmetric unblocked attackers", () => {
    const extras = Array.from({ length: 10 }, (_, i) => 100 + i);
    const e = fight({ v: 1, at: "You", attackers: [...extras, 190, 191] });
    ((e.view as Json).players as Json[])[1]!.battlefield = [
      ...extras.map((id) => ({ ...creature(id, `Raider ${id}`, "Atraxa", 5), token: true })),
      ...[190, 191].map((id) => ({ ...creature(id, "Soldier", "Atraxa"), token: true })),
    ];
    const r = started(e);
    const pile = battlePile(r, "theirs")!;
    const soldiers = pile.cards.filter((c) => c.name === "Soldier");
    expect(pileCopies(soldiers)).toBe(true);
    openBattlePile(r, "theirs");
    expect(r.commits.at(-1)!.view.sift?.prints?.find((p) => p.card.id === 190)?.members).toEqual([190, 191]);
    const only = fight({ v: 1, at: "You", attackers: [190, 191] });
    ((only.view as Json).players as Json[])[1]!.battlefield = [190, 191].map((id) => ({ ...creature(id, "Soldier", "Atraxa"), token: true }));
    const visible = started(only);
    expect(layoutOf(visible).layout.cards.find((c) => c.id === 190)?.copies.map((c) => c.id)).toEqual([190, 191]);
  });

  it("keeps an open battle wing in step as a creature dies and a new token arrives", () => {
    const withWing = (v: number, ids: number[]) => {
      const e = fight({ v, at: "You", phase: "COMBAT_DAMAGE" });
      (e.decision as Json).id = 1;
      const p = ((e.view as Json).players as Json[])[1]!;
      p.battlefield = [...(p.battlefield as Json[]), ...ids.map((id) => ({ ...creature(id, `Token ${id}`, "Atraxa"), token: true }))];
      if (v === 2) p.graveyard = [creature(60, "Token 60", "Atraxa")];
      return e;
    };
    const r = started(withWing(1, [60, 61]));
    openBattlePile(r, "wing");
    const shown = () => r.commits.at(-1)!.view.sift?.cards.map((c) => c.id);
    expect(shown()).toEqual(expect.arrayContaining([60, 61]));
    r.transport.push(withWing(2, [61, 62]));
    r.frame((r.now += 400));
    expect(shown()).toEqual(expect.arrayContaining([61, 62]));
    expect(shown()).not.toContain(60);
  });

  it.each(["mixed", "all"] as const)("damage overflow counts only cards it can open (%s departed)", (which) => {
    const all = Array.from({ length: 14 }, (_, i) => 100 + i);
    const damage = (v: number, departed: number[]) => {
      const live = all.filter((id) => !departed.includes(id));
      const e = fight({ v, at: "You", phase: "COMBAT_DAMAGE", attackers: live });
      ((e.view as Json).players as Json[])[1]!.battlefield = live.map((id) => ({ ...creature(id, `Token ${id}`, "Atraxa"), token: true }));
      return e;
    };
    const r = started(damage(1, []));
    const hidden = battlePile(r, "theirs")!.cards.map((c) => c.id);
    expect(hidden.length).toBeGreaterThan(1);
    if (which === "all") openBattlePile(r, "theirs");
    const departed = which === "all" ? hidden : hidden.slice(0, 1);
    r.transport.push(damage(2, departed));
    r.frame((r.now += 400));
    const overflow = battlePile(r, "theirs");
    if (which === "all") {
      expect(overflow).toBeUndefined();
      expect(r.commits.at(-1)!.view.sift).toBeNull();
    }
    else {
      expect(overflow?.cards.some((c) => departed.includes(c.id))).toBe(false);
      openBattlePile(r, "theirs");
      expect(r.commits.at(-1)!.view.sift?.prints?.flatMap((p) => p.members)).toEqual(overflow!.cards.map((c) => c.id));
    }
  });
  it("keeps the final attacker as a ghost when Forge drops combat during blockers", () => {
    const r = started(fight({ v: 1, at: "You", attackers: [40], blocks: [[30, 40]] }));
    r.transport.push(fight({ v: 2, at: null }));
    r.frame((r.now += 400));
    expect(battle(r)?.fronts[0]?.pairings[0]?.attacker).toMatchObject({ id: 40, fallen: true });
  });

  /** My Guard (30) may attack Atraxa or Dack: the attack decision, on my turn. */
  function declaring(v: number): Json {
    const e = fight({ v, at: null, phase: "COMBAT_DECLARE_ATTACKERS" });
    (e.view as Json).active = "You";
    e.decision = { id: 10, kind: "attack", turn: "combat", prompt: "Attackers", repeat: false, options: ["Guard at Atraxa", "Guard at Dack"], refs: [{ card: 30, to: "Atraxa" }, { card: 30, to: "Dack" }], min: 0, max: 2 };
    return e;
  }
  const clash = (r: Rig) => r.state.focus.layers.find((e) => e.layer === "clash");

  it("a plate tap outside a read-only Plan set never assigns the held attacker", () => {
    const e = declaring(1);
    const [mine, theirs] = (e.view as { players: Json[] }).players;
    mine!.battlefield = [...mine!.battlefield as Json[], creature(31, "Sentry", "You")];
    theirs!.battlefield = [...theirs!.battlefield as Json[], ...Array.from({ length: 10 }, (_, i) => creature(200 + i, `Guard ${i}`, "Atraxa"))];
    const d = e.decision as { refs: Json[]; options: string[] };
    d.refs.push({ card: 31, to: "Atraxa" });
    d.options.push("Sentry at Atraxa");
    const r = started(e);
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    r.send({ a: "tap", on: { card: 31 as CardId } });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    openBattlePile(r, "theirs");
    expect(r.commits.at(-1)!.view.sift?.readOnly).toBe(true);
    const plate = groups(r).find((g) => g.id === `plate:${seatId("Atraxa")}`)!;
    tap(r, plate);
    expect(play.present(r.state.play).board.combat?.attacks.map((a) => a.attacker)).toEqual([30]);
    expect(r.commits.at(-1)!.view.sift).toBeNull();
  });

  it("a Plan overflow print and a direct Plan face both inspect without drafting", () => {
    const e = declaring(1);
    const theirs = (e.view as { players: Json[] }).players[1]!;
    theirs.battlefield = Array.from({ length: 12 }, (_, i) => creature(200 + i, `Guard ${i}`, "Atraxa"));
    const r = started(e);
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    r.send({ a: "tap", on: { card: 30 as CardId } });
    r.frame((r.now += 10));
    expect(r.commits.at(-1)!.view.inspector?.card).toBe(30);
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    openBattlePile(r, "theirs");
    const card = r.commits.at(-1)!.view.sift!.prints![0]!.member;
    expectPrintTap(r, card, card);
    expect(r.commits.at(-1)!.view.inspector?.card).toBe(card);
    expect(r.transport.answers).toEqual([]);
  });

  function crowdedBlocks(): Rig {
    const attackers = Array.from({ length: 12 }, (_, i) => 200 + i);
    const e = fight({ v: 1, at: "You", attackers });
    const [mine, theirs] = (e.view as { players: Json[] }).players;
    mine!.battlefield = attackers.map((_, i) => creature(300 + i, `Guard ${i}`, "You"));
    theirs!.battlefield = attackers.map((id, i) => creature(id, `Raider ${i}`, "Atraxa"));
    const refs = attackers.map((blocks, i) => ({ card: 300 + i, blocks }));
    // The extra choice lets the player hold Guard 0 before choosing an attacker.
    refs.push({ card: 300, blocks: 211 });
    e.decision = { id: 7, kind: "block", turn: "combat", prompt: "Blockers", repeat: false, options: refs.map(() => "Block"), refs, min: 0, max: refs.length };
    return started(e);
  }

  it("a printed attacker completes a held block just like the direct card tap", () => {
    const r = crowdedBlocks();
    r.send({ a: "tap", on: { card: 300 as CardId } });
    r.frame((r.now += 10));
    openBattlePile(r, "theirs");
    expectPrintTap(r, 211, 211);
    expect(play.present(r.state.play).board.combat?.blocks).toContainEqual({ attacker: 211, blocker: 300 });
  });

  it("a printed assigned blocker handles its direct card tap", () => {
    const r = crowdedBlocks();
    for (let i = 1; i < 12; i++) {
      r.send({ a: "tap", on: { card: (300 + i) as CardId } });
      r.frame((r.now += 10));
    }
    const overflow = battlePile(r, "mine")!;
    const card = overflow.cards[0]!.id;
    expect(play.present(r.state.play).board.combat?.blocks.some((b) => b.blocker === card)).toBe(true);
    const { page } = layoutOf(r);
    r.inputs.push({ t: "battlePile", stamp: { at: r.now, commit: r.state.commit }, key: "mine", seat: "You", page });
    r.frame((r.now += 10));
    expectPrintTap(r, card, card);
    expect(play.present(r.state.play).board.combat?.blocks.some((b) => b.blocker === card)).toBe(false);
  });

  it("declaring attackers stays on the board: no focus, the picks drawn there", () => {
    const r = started(declaring(1));
    expect(layers(r)).toEqual([]);
    expect(r.commits.at(-1)!.view.battle).toBeNull();
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([]);
    expect(play.present(r.state.play).board.combat?.attacks).toEqual([{ attacker: 30, defender: { seat: seatId("Dack") } }]);
  });

  it("Plan opens the focus on my picks to look at, pages every opponent, and goes back to the board with them intact", () => {
    const r = started(declaring(1));
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    expect(clash(r)?.plan).toBe(true);
    const b = battle(r);
    expect([b.plan, b.choosing, b.outgoing, b.stage]).toEqual([true, null, true, "attackers"]);
    expect(b.fronts.map((f) => [f.targetSeat, f.pairings.map((p) => p.attacker.id)])).toEqual([["Dack", [30]]]);
    expect(r.commits.at(-1)!.view.planning).toBe(true);
    // its close is a close, not a setting aside: no chip is left, and the picks are as they were
    r.inputs.push({ t: "aside-battle", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([]);
    expect(r.state.focus.aside).toEqual([]);
    expect(play.present(r.state.play).board.combat?.attacks).toHaveLength(1);
    // and what the plan showed is remembered as nothing: declared otherwise, the fight is the one declared
    r.send({ a: "press", button: "attack" });
    r.frame((r.now += 10));
  });

  it("a plan closes when its picks are cleared", () => {
    const r = started(declaring(1));
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "clear" });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([]);
  });

  it("my attack declared: still the board while they decide; the focus comes up when blocks are in", () => {
    const r = started(declaring(1));
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "attack" });
    r.frame((r.now += 10));
    const mine = (v: number, phase: string, blocks: [number, number][]): Json => {
      const e = fight({ v, at: "Atraxa", attackers: [30], blocks, phase });
      (e.view as Json).active = "You";
      return e;
    };
    r.transport.push(mine(2, "COMBAT_DECLARE_ATTACKERS", []));
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([]);
    r.transport.push(mine(3, "COMBAT_DECLARE_BLOCKERS", [[40, 30]]));
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([["clash", null]]);
    expect(battle(r).plan).toBe(false);
    expect(battle(r).fronts[0]?.pairings[0]?.blockers.map((x) => x.id)).toEqual([40]);
  });

  it.each(([{ blocks: [] }, { blocks: [[40, 30]] }] as { blocks: [number, number][] }[]))("waits for Forge to finish declaring blocks ($blocks)", ({ blocks }) => {
    const pending = fight({ v: 1, at: "Atraxa", attackers: [30] });
    (pending.view as Json).active = "You";
    ((pending.view as Json).combat as Json).blocksDeclared = false;
    const r = started(pending);
    expect(layers(r)).toEqual([]);
    const done = fight({ v: 2, at: "Atraxa", attackers: [30], blocks });
    (done.view as Json).active = "You";
    ((done.view as Json).combat as Json).blocksDeclared = true;
    r.transport.push(done);
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([["clash", null]]);
  });

  it("Plan pages a Siege I control under the player Forge says protects it", () => {
    const e = declaring(1);
    const field = ((e.view as Json).players as Json[])[0]!.battlefield as Json[];
    field.push({ id: 31, name: "Invasion of Zendikar", owner: "You", controller: "You", type: "Battle — Siege" });
    Object.assign(e.decision as Json, { options: ["Guard at Siege"], refs: [{ card: 30, to: 31, defending: "Dack" }], max: 1 });
    const r = started(e);
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { card: 31 as CardId } });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    expect(battle(r).fronts.map((f) => f.targetSeat)).toEqual(["Dack"]);
  });

  it.each(["applied", "refused"] as const)("waits for the stated pass to settle as %s before answering the attack", (settlement) => {
    const pairs = [{ card: 30, to: "Atraxa" }, { card: 30, to: "Dack" }];
    const begin = fight({ v: 1, at: null, phase: "COMBAT_BEGIN" });
    (begin.view as Json).active = "You";
    (begin.view as Json).combat = { ordinal: 1, attackers: [], blockers: [] };
    begin.decision = { id: 9, kind: "play", turn: "combat", prompt: "", repeat: false, options: ["pass"], refs: [{}], min: 1, max: 1, ahead: { kind: "attack", refs: pairs } };
    const r = started(begin);
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    expect(r.commits.at(-1)!.view.controls.prompt?.note).toBe("Opponents may respond before you declare attackers");
    r.send({ a: "press", button: "attack" });
    r.frame((r.now += 10));
    expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ id: 9, answer: [1], stated: true }]);
    // The attack arrives while the bridge is still working on the pass.
    const ask = fight({ v: 2, at: null, phase: "COMBAT_DECLARE_ATTACKERS" });
    (ask.view as Json).active = "You";
    (ask.view as Json).combat = { ordinal: 1, attackers: [], blockers: [] };
    ask.decision = { id: 10, kind: "attack", turn: "attackers", prompt: "Attackers", repeat: false, options: ["a", "b"], refs: pairs, min: 0, max: 2 };
    const status = { id: 9, key: r.transport.answers[0]!.body.key, attempt: 7 };
    r.transport.push({ ...ask, answer: { ...status, state: "working" } });
    r.frame((r.now += 400));
    r.frame((r.now += 2000));
    expect(r.transport.answers.map((a) => a.body.id)).toEqual([9]);
    r.transport.push({ ...ask, v: 3, answer: { ...status, state: settlement } });
    r.frame((r.now += 400));
    if (settlement === "applied") {
      expect(r.transport.answers.map((a) => a.body)).toMatchObject([{ id: 9 }, { id: 10, answer: [2], stated: true }]);
      expect(r.state.narrative.toasts).toEqual([]);
    } else expect(r.transport.answers.map((a) => a.body.id)).toEqual([9]);
  });

  it("attacked: the board until I go to my blocks; Plan looks at the fight first; the block decision brings the focus", () => {
    const attacked = (v: number, decision: Json | null, phase = "COMBAT_DECLARE_ATTACKERS"): Json => {
      const e = fight({ v, at: "You", phase });
      if (decision) e.decision = decision;
      return e;
    };
    const pass = { id: 20, kind: "play", turn: "T1 Atraxa attackers", prompt: "", repeat: false, options: ["pass"], refs: [{}], min: 1, max: 1 };
    const r = started(attacked(1, pass));
    expect(layers(r)).toEqual([]);
    expect(r.commits.at(-1)!.view.controls.prompt?.buttons.map((b) => b.label)).toEqual(["Plan", "Auto", "Declare blockers"]);
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    expect(clash(r)?.plan).toBe(true);
    expect([battle(r).plan, battle(r).outgoing, battle(r).choosing]).toEqual([true, false, null]);
    r.inputs.push({ t: "aside-battle", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([]);
    r.send({ a: "press", button: "pass" });
    r.frame((r.now += 10));
    const block = { id: 21, kind: "block", turn: "T1 Atraxa blockers", prompt: "blockers", repeat: false, options: ["Guard blocks Raider"], refs: [{ card: 30, blocks: 40 }], min: 0, max: 1 };
    r.transport.push(attacked(2, block, "COMBAT_DECLARE_BLOCKERS"));
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([["clash", null]]);
    expect([battle(r).plan, battle(r).choosing]).toEqual([false, "block"]);
  });

  it("keeps an uninvolved defender's blocker available on that seat's target page", () => {
    const e = fight({ v: 1, at: "You", blocks: [[50, 41]] });
    const combat = (e.view as Json).combat as { attackers: Json[] };
    combat.attackers[1]!.defender = "Dack";
    e.decision = { id: 7, kind: "targets", turn: "combat", prompt: "Target", repeat: false, options: ["Watcher"], refs: [{ card: 50 }], min: 1, max: 1 };
    const r = started(e);
    expect(battle(r).sides.find((s) => s.seat === "Dack")?.others).toEqual([
      expect.objectContaining({ id: 50, mark: "option" }),
    ]);
  });

  const raider = (r: Rig) => battle(r).fronts[0]!.pairings.find((p) => p.attacker.id === 40)!;

  it("two identical attackers on Atraxa's spread, a blocker that may block either: each stands alone, and the one tapped is the one blocked", () => {
    const beast = (id: number): Json => ({ id, name: "Beast", owner: "Atraxa", controller: "Atraxa", type: "Token Creature - Beast", power: 3, toughness: 3, token: true, tapped: true });
    const e = fight({ v: 1, at: "You", attackers: [901, 902] }) as { view: { players: Json[] }; decision: Json };
    e.view.players[1]!["battlefield"] = [beast(901), beast(902)];
    // the Guard (30) may block either Beast; nothing else
    e.decision = { id: 7, kind: "block", turn: "T1 combat", prompt: "Declare blockers", repeat: false, options: ["block", "block"], refs: [{ card: 30, blocks: 901 }, { card: 30, blocks: 902 }], min: 0, max: 2 };
    const r = started(e);
    // hold the Guard, then see Atraxa's board and tap the second Beast there
    r.send({ a: "tap", on: { card: 30 as CardId } });
    r.frame((r.now += 10));
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(seatId("Atraxa")) });
    r.frame((r.now += 10));
    const f = r.commits.at(-1)!.frame!;
    const sh = sheetOf(f.model, f.plan, { kind: "spread", seat: seatId("Atraxa") })!;
    // the twins stand apart while the decision offers them (not one stack whose top would be blocked)
    expect(sh.places.filter((p) => p.cards.some((c) => c === 901 || c === 902)).map((p) => p.cards)).toEqual([[901], [902]]);
    r.send({ a: "tap", on: { card: 902 as CardId } });
    r.frame((r.now += 10));
    expect(play.present(r.state.play).board.combat?.blocks).toEqual([{ blocker: 30, attacker: 902 }]);
  });

  it("offers verified pairs only, preserves both assignments, and keeps the draft on refusal", () => {
    const env = fight({ v: 1, at: "You" });
    env.decision = {
      id: 7, kind: "block", turn: "T1 combat", repeat: false, whatIf: true,
      options: ["Guard blocks Raider", "Guard blocks Brute", "Watcher blocks Brute"],
      refs: [{ card: 30, blocks: 40 }, { card: 30, blocks: 41 }, { card: 50, blocks: 41 }],
      min: 0, max: 3,
    };
    const reply = (available: number[], reason?: string) => ({ committable: !reason, available, costs: [], limited: false, reason });
    const r = started(env, {
      "": reply([1]), "1": { ...reply([], "Brute needs another blocker."), unverified: [2], limited: true },
      "1,2": reply([]), "2": reply([1]),
    });
    const view = () => play.present(r.state.play);
    const declaration = () => view().controls.prompt?.buttons.find((b) => b.id === "block");
    const drag = (from: number, onto: number) => {
      r.send({ a: "drag", from: { card: from as CardId }, onto: { card: onto as CardId } });
      r.frame((r.now += 10));
    };
    r.frame((r.now += 10));
    expect(view().board.combatOptions).toEqual(new Set([30]));
    drag(30, 41);
    expect(view().board.combat).toBeNull();
    drag(30, 40);
    expect(declaration()?.enabled).toBe(false);
    expect(play.step(r.state.play, { t: "whatIf", at: r.now, revision: play.previewRevision(r.state.play) - 1, result: null }).state).toBe(r.state.play);
    r.frame((r.now += 10));
    expect(view().controls.prompt?.note).toContain("Brute needs another blocker.");
    expect(view().controls.prompt?.note).toContain("Unverified pairs");
    expect(declaration()?.enabled).toBe(false);
    drag(30, 41);
    r.frame((r.now += 10));
    expect(view().board.combat?.blocks).toEqual([{ blocker: 30, attacker: 40 }, { blocker: 30, attacker: 41 }]);
    expect(declaration()?.enabled).toBe(true);
    r.send({ a: "press", button: "block" });
    r.frame((r.now += 10));
    expect(r.transport.answers.at(-1)?.body).toMatchObject({ answer: [1, 2] });
    r.reply(0, { t: "refused", reason: "Forge refused this declaration." });
    r.frame((r.now += 10));
    expect(view().board.combat?.blocks).toHaveLength(2);
    drag(30, 40);
    expect(view().board.combat?.blocks).toEqual([{ blocker: 30, attacker: 41 }]);
  });

  it("splits a blocker with a pruned pair from the eleven other copies", () => {
    const env = fight({ v: 1, at: "You" });
    const [mine, theirs] = (env.view as { players: Json[] }).players;
    const members = Array.from({ length: 12 }, (_, i) => (406 + i) as CardId);
    mine!.battlefield = members.map((id) => creature(id, "Elite Vanguard", "You"));
    theirs!.battlefield = [creature(40, "Tangle Angler", "Atraxa"), creature(41, "Grizzly Bears", "Atraxa")];
    const refs = members.flatMap((card) => [40, 41].map((blocks) => ({ card, blocks })));
    env.decision = {
      id: 7, kind: "block", turn: "T1 combat", repeat: false, whatIf: true, options: refs.map(({ blocks }) => `Block ${blocks}`),
      refs, min: 0, max: refs.length,
    };
    const preview = { committable: false, available: refs.flatMap((_, i) => i === 1 ? [] : [i + 1]), unverified: [], costs: [], limited: false };
    const r = started(env, { "": preview });
    r.frame((r.now += 10));
    const { view, decision } = r.state.model!;
    expect(admitsSwap(view, decision, [], preview, members[0]!, members[1]!)).toBe(false);
    expect(admitsSwap(view, decision, [], preview, members[1]!, members[2]!)).toBe(true);
    const copies = groups(r).find((g) => g.members.includes(members[1]!))!;
    expect(copies.members).toEqual(members.slice(1));
    expect(groups(r).find((g) => g.members.includes(members[0]!))?.members).toEqual([members[0]]);
    tap(r, copies);
    r.send({ a: "tap", on: { card: 41 as CardId } });
    r.frame((r.now += 10));
    expect(play.present(r.state.play).board.combat?.blocks).toEqual([{ blocker: members[1], attacker: 41 }]);
  });

  function guardedAttack(merged: boolean, refs: { card: number; to: string }[]) {
    const env = declaring(1) as Json & { view: Json & { players: Json[] } };
    const own = env.view.players[0]!;
    own.battlefield = [...(own.battlefield as Json[]), creature(31, "Knight", "You")];
    env.decision = merged
      ? { id: 10, kind: "play", turn: "Combat", whatIf: true, options: ["pass"], refs: [{}], min: 1, max: 1, repeat: false, ahead: { kind: "attack", refs } }
      : { ...env.decision as Json, whatIf: true, options: refs.map(({ to }) => to), max: refs.length, refs };
    return env;
  }

  it.each([false, true].flatMap((merged) => [false, true].map((limited) => ({ merged, limited }))))(
    "drags only the requested pile and takes Forge’s verified subset (merged=$merged, restricted=$limited)", ({ merged, limited }) => {
      const members = Array.from({ length: 12 }, (_, i) => (400 + i) as CardId);
      const refs = [...members, 501].map((card) => ({ card, to: "Atraxa" }));
      const env = guardedAttack(merged, refs);
      env.view.players[0]!.battlefield = [...members.map((id) => creature(id, "Grizzly Bears", "You")), creature(501, "Savannah Lions", "You")];
      const options = members.map((_, i) => i + 1);
      const additions = limited ? options.slice(0, 1) : options;
      const reason = limited ? "Only 1 of 12 could attack together." : undefined;
      const preview = { committable: true, available: [...options, 13], costs: [], limited: false };
      const r = started(env, {
        "": preview,
        [`|${options.join(",")}`]: { ...preview, attackSubset: { additions, reason } },
        [additions.join(",")]: { ...preview, available: limited ? [] : [13] },
      });
      r.frame((r.now += 10));
      const pile = groups(r).find((g) => g.members.length === members.length && g.members.every((id) => members.includes(id)))!;
      expect(pile).toBeDefined();
      r.send({ a: "drag", from: { group: pile.id, members: pile.members }, onto: { seat: seatId("Atraxa") } });
      r.frame((r.now += 10));
      expect(play.present(r.state.play).controls.prompt?.note).toContain("Checking the pile with Forge");
      expect(play.present(r.state.play).board.combat).toBeNull();
      r.frame((r.now += 10));
      r.frame((r.now += 10));
      expect(play.present(r.state.play).board.combat?.attacks.map((a) => a.attacker)).toEqual(additions.map((n) => members[n - 1]));
      expect(r.state.narrative.toasts.map((toast) => toast.text)).toEqual(reason ? [reason] : []);
    },
  );

  it.each([false, true])("uses Forge additions and the maximum bulk attack (merged=%s)", (merged) => {
    const env = guardedAttack(merged, [{ card: 30, to: "Atraxa" }, { card: 31, to: "Atraxa" }]);
    const preview = { committable: true, available: [1, 2], costs: [], limited: false, allAttack: { 1: [1], 2: [1] } };
    const r = started(env, { "": preview, "1": { ...preview, available: [], allAttack: {} } });
    r.frame((r.now += 10));
    const act = (action: play.Act) => {
      r.send(action);
      r.frame((r.now += 10));
    };
    const view = () => play.present(r.state.play);
    act({ a: "press", button: "everyone" });
    act({ a: "tap", on: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    expect(view().board.combat?.attacks.map((a) => a.attacker)).toEqual([30]);
    expect(view().board.declare?.free.size).toBe(0);
    expect(view().controls.prompt?.buttons.some((b) => b.id === "everyone")).toBe(false);
    act({ a: "drag", from: { card: 31 as CardId }, onto: { seat: seatId("Atraxa") } });
    act({ a: "tap", on: { card: 31 as CardId } });
    act({ a: "tap", on: { seat: seatId("Atraxa") } });
    expect(view().board.combat?.attacks.map((a) => a.attacker)).toEqual([30]);
  });

  it.each([false, true])("All attack retains original option numbers for sparse additions (merged=%s)", (merged) => {
    const env = guardedAttack(merged, [{ card: 30, to: "Atraxa" }, { card: 30, to: "Dack" }, { card: 31, to: "Atraxa" }]);
    const preview = { committable: true, available: [1], costs: [], limited: false };
    const r = started(env, { "": preview, "1": { ...preview, available: [3] }, "1,3": { ...preview, available: [] } });
    r.frame((r.now += 10));
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    r.frame((r.now += 10));
    expect(play.present(r.state.play).controls.prompt?.buttons.find((b) => b.id === "everyone")?.enabled).toBe(true);
    r.send({ a: "press", button: "everyone" });
    r.frame((r.now += 10));
    r.send({ a: "tap", on: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    expect(play.present(r.state.play).board.combat?.attacks.map((a) => a.attacker)).toEqual([30, 31]);
  });

  it.each([false, true])("dragging an assigned attacker rechecks the replacement draft (merged=%s)", (merged) => {
    const env = guardedAttack(merged, [{ card: 30, to: "Atraxa" }, { card: 30, to: "Dack" }]);
    const preview = { committable: true, available: [1], costs: [], limited: false };
    const r = started(env, {
      "": preview, "1": { ...preview, available: [2] },
      "2": { ...preview, available: [], committable: false, reason: "Dack cannot be attacked by this declaration." },
    });
    const view = () => play.present(r.state.play);
    const attack = () => view().controls.prompt?.buttons.find((b) => b.id === "attack");
    const drag = (to: string) => {
      r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId(to) } });
      r.frame((r.now += 10));
    };
    r.frame((r.now += 10));
    drag("Atraxa");
    r.frame((r.now += 10));
    expect(attack()?.enabled).toBe(true);
    drag("Dack");
    expect(view().board.combat?.attacks).toEqual([{ attacker: 30, defender: { seat: seatId("Dack") } }]);
    expect(attack()?.enabled).toBe(false);
    r.frame((r.now += 10));
    expect(view().controls.prompt?.note).toContain("Dack cannot be attacked by this declaration.");
    expect(attack()?.enabled).toBe(false);
  });

  it("a payment timeout still allows an exact check when the player declares", () => {
    const env = guardedAttack(false, [{ card: 30, to: "Atraxa" }]);
    const r = started(env, {
      "": { committable: true, available: [1], costs: [], limited: false },
      "1": { committable: false, paymentUnverified: true, available: [], limited: true, costs: ["2 mana"],
        reason: "Payment is unverified. Forge will check it when you declare." },
    });
    r.frame((r.now += 10));
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    r.frame((r.now += 10));
    expect(play.present(r.state.play).controls.prompt?.note).toContain("Payment is unverified");
    r.send({ a: "press", button: "attack" });
    r.frame((r.now += 10));
    expect(r.transport.answers.at(-1)?.body).toMatchObject({ answer: [1] });
  });

  it.each([false, true])("moves a pile of assigned attackers as one draft (merged=%s)", (merged) => {
    const env = guardedAttack(merged, [
      { card: 30, to: "Atraxa" }, { card: 31, to: "Atraxa" },
      { card: 30, to: "Dack" }, { card: 31, to: "Dack" },
    ]);
    const own = env.view.players[0]!;
    own.battlefield = [creature(30, "Knight", "You"), creature(31, "Knight", "You")];
    const preview = { committable: true, available: [1, 2], costs: [], limited: false, allAttack: { 1: [1, 2], 2: [1, 2] } };
    const r = started(env, {
      "": preview,
      "1,2": { ...preview, available: [3, 4], allAttack: {} },
    });
    r.frame((r.now += 10));
    r.send({ a: "press", button: "everyone" });
    r.frame((r.now += 10));
    r.send({ a: "tap", on: { seat: seatId("Atraxa") } });
    r.frame((r.now += 10));
    r.frame((r.now += 10));
    const members = [30, 31] as CardId[];
    const state = open(r.state.play);
    const pile = { id: "pile:knights", kind: "pile", seat: seatId("You"), members };
    const moved = play.step(seal({ ...state, groups: [...state.groups, pile] }), {
      t: "act", stamp: { at: r.now, commit: r.state.commit }, stop: state.stop,
      act: { a: "drag", from: { group: pile.id, members }, onto: { seat: seatId("Dack") } },
    });
    expect(play.present(moved.state).board.combat?.attacks).toEqual(
      members.map((attacker) => ({ attacker, defender: { seat: seatId("Dack") } })),
    );
    expect(moved.effects.filter((effect) => effect.kind === "whatIf")).toEqual([
      expect.objectContaining({ body: expect.objectContaining({ answer: [3, 4] }) }),
    ]);
    expect(play.present(moved.state).controls.prompt?.buttons.find((b) => b.id === "attack")?.enabled).toBe(false);
  });

  it("uses Forge’s unblocked combat power on the nameplate and in battle focus", () => {
    const env = declaring(1);
    const you = (env.view as { players: { battlefield: Json[] }[] }).players[0]!;
    const guard = you.battlefield.find((c) => c.id === 30)!;
    guard.power = 2;
    guard.combatPower = 4;
    const r = started(env);
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    const defender = r.commits.at(-1)!.view.plates.find((p) => p.seat === "Dack");
    expect(defender?.tally).toMatchObject({ figure: "4", label: "power unblocked" });
    expect(defender?.life).toBe(40);
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    const b = battle(r);
    expect(b.tallyBySeat.get("Dack")).toBe(4);
    expect(b.tallyLabel).toBe("power unblocked");
    expect(b.fronts[0]!.pairings[0]!.predicted).toBeNull();
  });

  it("shows the same forecast on a table nameplate and in battle focus", () => {
    const env = declaring(1);
    (env.decision as Json).whatIf = true;
    const pending = { committable: true, available: [1, 2], costs: [], limited: false };
    const r = started(env, { "": pending, "2": {
      ...pending, available: [],
      outcome: {
        ifUnblocked: true, players: [{ player: "Dack", damage: 5, life: -4, poison: 1 }],
        damage: [{ source: 30, target: "Dack", amount: 5 }],
        creatures: [{ card: 30, died: false, zone: "Battlefield" }], assumptions: [],
      },
    } });
    r.frame((r.now += 10));
    r.send({ a: "drag", from: { card: 30 as CardId }, onto: { seat: seatId("Dack") } });
    r.frame((r.now += 10));
    expect(r.commits.at(-1)!.view.plates.find((p) => p.seat === "Dack")?.tally).toBeFalsy();
    r.frame((r.now += 10));
    expect(r.commits.at(-1)!.view.plates.find((p) => p.seat === "Dack")?.tally).toMatchObject({ figure: "5", label: "damage if unblocked" });
    r.send({ a: "press", button: "plan" });
    r.frame((r.now += 10));
    expect(battle(r).tallyBySeat.get("Dack")).toBe(5);
    expect(battle(r).fronts[0]!.pairings[0]!.predicted).toBe(5);
  });

  it("comes up when I am attacked; a tap on the shade sets it aside behind a Combat chip; the chip raises it; it goes with the combat", () => {
    const r = started(fight({ v: 1, at: "You" }));
    expect(layers(r)).toEqual([["clash", null]]);
    expect(battle(r).tallyBySeat.size).toBe(0);
    // a tap on a fighter reads it (the inspector over the clash)
    r.send({ a: "tap", on: { card: 40 as CardId } });
    r.frame((r.now += 10));
    expect(layers(r).at(-1)).toEqual(["inspector", null]);
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    // a tap off the fighters (my Islands, under the shade) sets it aside: the table form, the chip
    tap(r, islands(r));
    expect(layers(r)).toEqual([]);
    expect(r.state.focus.aside.map((e) => e.layer)).toEqual(["clash"]);
    expect(r.commits.at(-1)!.view.chips).toEqual([{ layer: "clash", label: "Combat" }]);
    // blocks declared in the same combat keep it aside
    r.transport.push(fight({ v: 2, at: "You", blocks: [[30, 40]] }));
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([]);
    // the chip raises it again
    r.inputs.push({ t: "restore", layer: "clash", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["clash", null]]);
    expect(battle(r)).not.toBeNull();
    // the combat ends: it goes, chip and all
    r.transport.push(fight({ v: 3, at: null, phase: "MAIN2" }));
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([]);
    expect(r.state.focus.aside).toEqual([]);
  });

  it("an attacker whose blocker left stays blocked by Forge's verdict: no brand, and its column keeps its place", () => {
    const r = started(fight({ v: 1, at: "You", blocks: [[30, 40]] }));
    const order = battle(r).fronts[0]!.pairings.map((p) => p.attacker.id);
    expect(raider(r).blocked).toBe(true);
    // the Guard dies: the engine's combat no longer lists it, and Forge still says the Raider is blocked
    const gone = fight({ v: 2, at: "You", blocked: [40] }) as { view: Json & { players: Json[] } };
    gone.view.players[0]!["battlefield"] = (gone.view.players[0]!["battlefield"] as Json[]).filter((c) => c["id"] !== 30);
    r.transport.push(gone);
    r.frame((r.now += 400));
    expect(raider(r).blocked).toBe(true);
    expect(raider(r).blockers[0]).toMatchObject({ id: 30, fallen: true });
    expect(battle(r).fronts[0]!.pairings.map((p) => p.attacker.id)).toEqual(order);
    expect(raider(r).predicted).toBeNull();
  });

  it("one combat, one memory: an attacker leaving combat as another loses its blocker leaves a clash set aside, aside", () => {
    const r = started(fight({ v: 1, at: "You", blocks: [[30, 40]] }));
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(r.state.focus.aside.map((e) => e.layer)).toEqual(["clash"]);
    // the Brute leaves combat and the Guard dies: the Raider attacks alone, Forge still calls it blocked
    r.transport.push(fight({ v: 2, at: "You", attackers: [40], guard: false, blocked: [40] }));
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([]);
    expect(r.state.focus.aside.map((e) => e.layer)).toEqual(["clash"]);
    // set aside: the table form, and the Raider, still blocked, draws no lane at me
    expect(r.state.plan!.gathering!.wings[0]!.columns[0]!.blocked).toBe(true);
    const d = describeTable({ model: r.state.model!, plan: r.state.plan!, cues: play.present(r.state.play).board, focus: { layer: null, seat: null, group: null, card: null, table: [] }, hover: null });
    expect(d.lanes).toEqual([]);
    // raised again: no brand for it
    r.inputs.push({ t: "restore", layer: "clash", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(raider(r).blocked).toBe(true);
  });

  it("the combat's identity carries Forge's ordinal: a second combat in the turn starts afresh, its clash up again", () => {
    const r = started(fight({ v: 1, at: "You", ordinal: 1 }));
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(r.state.focus.aside.map((e) => e.layer)).toEqual(["clash"]);
    r.transport.push(fight({ v: 2, at: "You", ordinal: 2 }));
    r.frame((r.now += 400));
    expect(r.state.focus.combat?.key).toMatch(/\|2$/);
    expect(layers(r)).toEqual([["clash", null]]);
    expect(r.state.focus.aside).toEqual([]);
  });

  it("Forge's unblock: an attacker it makes unblocked after blocks takes its brand", () => {
    const r = started(fight({ v: 1, at: "You", blocks: [[30, 40]] }));
    expect(raider(r).blocked).toBe(true);
    r.transport.push(fight({ v: 2, at: "You", blocked: [] }));
    r.frame((r.now += 400));
    expect(raider(r).blocked).toBe(false);
    expect(raider(r).predicted).toBeNull();
  });

  it("a reconnect after a blocker died: Forge's verdict alone keeps the attacker blocked, no brand, the clash up", () => {
    const e = fight({ v: 1, at: "You", guard: false, blocked: [40] });
    const r = started(e);
    expect(layers(r)).toEqual([["clash", null]]);
    expect(raider(r).blocked).toBe(true);
    expect(raider(r).blockers).toEqual([]);
    expect(raider(r).predicted).toBeNull();
  });

  it("a jump straight to the main phase ends the combat: its memory, the clash and its chip go", () => {
    const r = started(fight({ v: 1, at: "You", blocks: [[30, 40]] }));
    expect(r.state.focus.combat).toBeDefined();
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    r.transport.push(fight({ v: 2, at: "You", phase: "MAIN2" }));
    r.frame((r.now += 400));
    expect(r.state.focus.combat).toBeUndefined();
    expect(r.state.focus.aside).toEqual([]);
    expect(r.commits.at(-1)!.view.chips).toEqual([]);
  });

  it("between opponents: the table form before blocks; once one is blocked, a duel in the parted middle, no layer", () => {
    const r = started(fight({ v: 1, at: "Dack" }));
    expect(layers(r)).toEqual([]);
    r.transport.push(fight({ v: 2, at: "Dack", blocks: [[50, 41]] }));
    r.frame((r.now += 400));
    expect(layers(r)).toEqual([]);
    expect(r.state.plan!.gathering!.duels).not.toBeNull();
    expect(r.state.plan!.part).toBeGreaterThanOrEqual(0);
    expect(battle(r)).toBeNull();
  });

  it("the wire is untouched: the same answer in either form", () => {
    const answerIn = (aside: boolean) => {
      const r = started(fight({ v: 1, at: "You" }));
      if (aside) {
        r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
        r.frame((r.now += 10));
      }
      r.act();
      r.frame((r.now += 10));
      return r.transport.answers.map((a) => a.body);
    };
    expect(answerIn(true)).toEqual(answerIn(false));
  });
});

describe("an opponent's graveyard and exile: in the nameplate's focus, not on the table", () => {
  const atraxa = seatId("Atraxa");
  const cardsOf = (n: number, from: number): Json[] => Array.from({ length: n }, (_, i) => ({ id: from + i, name: `Card ${i}`, owner: "Atraxa", controller: "Atraxa", type: "Instant" }));
  function yard(v: number, decision: Json | null = null, n = 30): Json {
    const e = board({ v }) as { view: { players: Json[] }; decision: Json | null };
    const them = e.view.players.find((p) => p["name"] === "Atraxa")!;
    them["graveyard"] = cardsOf(n, 400);
    them["exile"] = cardsOf(2, 500);
    if (decision) e.decision = decision;
    return e;
  }
  const zone = (r: Rig, z: "graveyard" | "exile") => {
    r.inputs.push({ t: "zone", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa), zone: z });
    r.frame((r.now += 10));
  };

  it("lie on no leaf, and open in full from the nameplate: every card, page by page; the sift stays while it has cards", () => {
    const r = started(yard(1, null, 90));
    expect(groups(r).some((g) => g.id === `zone:graveyard:${atraxa}`)).toBe(false);
    zone(r, "graveyard");
    expect(layers(r)).toEqual([["sift", `zone:graveyard:${atraxa}`]]);
    expect(r.state.focus.layers[0]?.restore).toBe(`plate:${atraxa}`);
    const sift = r.commits.at(-1)!.view.sift!;
    expect(sift.title).toBe("Atraxa's graveyard ×90");
    expect(sift.pages).toBeGreaterThan(1);
    const per = sift.cards.length;
    // the sixth card (past the nameplate's five) is there to read and choose
    expect(sift.cards.some((c) => c.id === 405)).toBe(true);
    r.inputs.push({ t: "siftPage", stamp: { at: r.now, commit: r.state.commit }, group: `zone:graveyard:${atraxa}`, delta: 1 });
    r.frame((r.now += 10));
    expect(r.state.focus.layers[0]?.page).toBe(1);
    expect(r.commits.at(-1)!.view.sift!.cards[0]!.id).toBe(400 + per);
    // a later snapshot of the same zone keeps it open
    const sameStop = yard(2, null, 90);
    (sameStop.decision as Json).id = 1;
    r.transport.push(sameStop);
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(layers(r)).toEqual([["sift", `zone:graveyard:${atraxa}`]]);
    zone(r, "exile");
    expect(layers(r)).toEqual([["sift", `zone:exile:${atraxa}`]]);
  });

  it("a seat out of the game: no table group for its plate; its chip opens its nameplate focus (and closes it)", () => {
    const r = started(yard(1));
    const e = yard(2) as { view: { players: Json[] } };
    e.view.players = e.view.players.filter((p) => p["name"] !== "Atraxa");
    r.transport.push(e);
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(groups(r).some((g) => g.id === `plate:${atraxa}`)).toBe(false);
    expect(r.commits.at(-1)!.view.plates.find((p) => p.seat === String(atraxa))).toMatchObject({ out: true, icons: [] });
    r.inputs.push({ t: "seat", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["seat", atraxa]]);
    expect(r.commits.at(-1)!.view.seatFocus?.also).toMatch(/Out of the game/);
    // no board to see: the nameplate offers none, and the order is refused
    expect(r.commits.at(-1)!.view.seatFocus?.board).toBe(false);
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(layers(r).some(([l]) => l === "lean")).toBe(false);
    r.inputs.push({ t: "seat", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([]);
  });

  it("\"See Atraxa's board\": her spread over the shaded table, the hand away; a card read through the card path; the way back restores", () => {
    const e = yard(1) as { view: { players: Json[] } };
    const them = e.view.players.find((p) => p["name"] === "Atraxa")!;
    them["battlefield"] = [
      ...Array.from({ length: 4 }, (_, i): Json => ({ id: 700 + i, name: "Thopter", owner: "Atraxa", controller: "Atraxa", type: "Token Artifact Creature - Thopter", power: 1, toughness: 1, token: true })),
      { id: 710, name: "Steel Overseer", owner: "Atraxa", controller: "Atraxa", type: "Artifact Creature - Construct", power: 1, toughness: 1, tapped: true },
      { id: 711, name: "Forest", owner: "Atraxa", controller: "Atraxa", type: "Basic Land - Forest" },
    ];
    const r = started(e);
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["lean", atraxa]]);
    const view = r.commits.at(-1)!.view;
    expect(view.sift).toMatchObject({ title: "Atraxa's board", close: "Back to the table", group: `spread:${atraxa}`, pages: 1 });
    expect(view.sift!.captions.map((c) => c.text)).toEqual(["Ready", "Tapped", "Lands"]);
    expect(view.sift!.counts.map((c) => c.text)).toEqual(["×4"]);
    expect(view.hand.away).toBe(true);
    // the table under it holds still: the sheet is a focus, not a plan
    const f = r.commits.at(-1)!.frame!;
    const d = describeTable({ model: f.model, plan: f.plan, cues: f.cues, focus: f.focus, hover: null });
    const faces = [...d.pieces.values()].filter((p) => p.draw.t === "sift" && p.face !== null).map((p) => p.face!);
    expect(faces).toHaveLength(3);
    expect(faces).toEqual(expect.arrayContaining([710, 711]));
    // the stack of four Thopters is a group of them for play (its twins rule), and a tap on it reads the one it shows
    const stack = sheetOf(f.model, f.plan, { kind: "spread", seat: atraxa })!.places.find((p) => p.cards.length === 4)!;
    r.send({ a: "tap", on: { group: `sheet:${stack.top}`, members: stack.cards } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["lean", atraxa], ["inspector", null]]);
    expect(r.state.focus.layers[1]?.card).toBe(stack.top);
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    // a card on it is the card itself: the inspector over the spread
    r.send({ a: "tap", on: { card: 710 as CardId } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["lean", atraxa], ["inspector", null]]);
    // the way back: the inspector, then the spread, keyboard focus back where it came from
    r.inputs.push({ t: "dismiss", stamp: { at: r.now, commit: r.state.commit } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["lean", atraxa]]);
    expect(r.state.focus.layers[0]?.restore).toBe(`plate:${atraxa}`);
    r.send({ a: "tap", on: { nothing: true } });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([]);
    expect(r.commits.at(-1)!.view.hand.away).toBe(false);
  });

  it("a target on Atraxa's board chosen from her spread: offered first, the answer sent through the gesture path", () => {
    const army = Array.from({ length: 60 }, (_, i): Json => ({ id: 800 + i, name: `Soldier ${i}`, owner: "Atraxa", controller: "Atraxa", type: "Creature - Soldier", power: 1 + (i % 5), toughness: 1 }));
    const target = { id: 9, kind: "targets", turn: "T1 main1", prompt: "Exile target creature", repeat: false, options: ["Soldier 59"], refs: [{ card: 859 }], min: 1, max: 1 };
    const e = yard(1, target) as { view: { players: Json[] } };
    e.view.players.find((p) => p["name"] === "Atraxa")!["battlefield"] = army;
    const r = started(e);
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    const view = r.commits.at(-1)!.view.sift!;
    // the offered Soldier stands first (page 1 holds it), whatever its place on the leaf
    expect(view.cards[0]!.id).toBe(859);
    expect(view.pages).toBeGreaterThan(1);
    r.inputs.push({ t: "siftPage", stamp: { at: r.now, commit: r.state.commit }, group: `spread:${atraxa}`, delta: 1 });
    r.frame((r.now += 10));
    expect(r.state.focus.layers.find((x) => x.layer === "lean")?.page).toBe(1);
    expect(r.commits.at(-1)!.view.sift!.cards.some((c) => c.id === 859)).toBe(false);
    r.inputs.push({ t: "siftPage", stamp: { at: r.now, commit: r.state.commit }, group: `spread:${atraxa}`, delta: -1 });
    r.frame((r.now += 10));
    r.send({ a: "tap", on: { card: 859 as CardId } });
    r.frame((r.now += 10));
    expect(r.transport.answers.map((a) => a.body)).toEqual([expect.objectContaining({ id: 9, answer: [1] })]);
  });

  /** `yard` with a creature of Atraxa's on her board (a spread has something to show). */
  const yardWithBoard = (v: number): Json => {
    const e = yard(v) as { view: { players: Json[] } };
    e.view.players.find((p) => p["name"] === "Atraxa")!["battlefield"] = [{ id: 720, name: "Steel Overseer", owner: "Atraxa", controller: "Atraxa", type: "Artifact Creature - Construct", power: 1, toughness: 1 }];
    return e;
  };

  it("a spread whose board shrinks between two presses pages back from the page it shows (as a pile does)", () => {
    const army = (n: number): Json[] => Array.from({ length: n }, (_, i) => ({ id: 800 + i, name: `Soldier ${i}`, owner: "Atraxa", controller: "Atraxa", type: "Creature - Soldier", power: 1 + (i % 5), toughness: 1 }));
    const withArmy = (v: number, n: number): Json => {
      const e = yard(v) as { view: { players: Json[] } };
      e.view.players.find((p) => p["name"] === "Atraxa")!["battlefield"] = army(n);
      return e;
    };
    const r = started(withArmy(1, 120));
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    const view = () => r.commits.at(-1)!.view.sift!;
    const pages = view().pages, per = view().cards.length;
    expect(pages).toBeGreaterThan(2);
    const pageBy = (delta: number) => {
      r.inputs.push({ t: "siftPage", stamp: { at: r.now, commit: r.state.commit }, group: `spread:${atraxa}`, delta });
      r.frame((r.now += 10));
    };
    pageBy(pages);
    expect(view().page).toBe(pages - 1);
    // the board shrinks to two pages' worth: the last is shown, and the stored page follows
    r.transport.push(withArmy(2, 2 * per - 3));
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(view()).toMatchObject({ page: 1, pages: 2 });
    expect(r.state.focus.layers.find((x) => x.layer === "lean")?.page).toBe(1);
    pageBy(-1);
    expect(view().page).toBe(0);
  });

  it("the lands' tier says Mana on every page when a rock lies anywhere in it, Lands when it holds lands alone", () => {
    const land = (id: number, n: number): Json => ({ id, name: `Land ${n}`, owner: "Atraxa", controller: "Atraxa", type: "Land" });
    const ring = { id: 999, name: "Sol Ring", owner: "Atraxa", controller: "Atraxa", type: "Artifact" };
    const captionsOn = (bf: Json[]) => {
      const e = yard(1) as { view: { players: Json[] } };
      e.view.players.find((p) => p["name"] === "Atraxa")!["battlefield"] = bf;
      const r = started(e);
      r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
      r.frame((r.now += 10));
      const out: string[] = [];
      for (let k = 0; k < r.commits.at(-1)!.view.sift!.pages; k++) {
        out.push(...r.commits.at(-1)!.view.sift!.captions.map((c) => c.text));
        r.inputs.push({ t: "siftPage", stamp: { at: r.now, commit: r.state.commit }, group: `spread:${atraxa}`, delta: 1 });
        r.frame((r.now += 10));
      }
      return { out, pages: r.commits.at(-1)!.view.sift!.pages };
    };
    const lands = Array.from({ length: 140 }, (_, i) => land(600 + i, i));
    const withRing = captionsOn([...lands, ring]);
    expect(withRing.pages).toBeGreaterThan(1);
    expect(withRing.out.length).toBeGreaterThan(1);
    expect(new Set(withRing.out)).toEqual(new Set(["Mana"]));
    expect(new Set(captionsOn(lands).out)).toEqual(new Set(["Lands"]));
  });

  it("a seat's spread goes when its board empties (never an empty sheet with the hand away); an empty board offers none", () => {
    const r = started(yardWithBoard(1));
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["lean", atraxa]]);
    expect(r.commits.at(-1)!.view.hand.away).toBe(true);
    r.transport.push(yard(2));
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(layers(r)).toEqual([]);
    expect(r.commits.at(-1)!.view.hand.away).toBe(false);
    // with nothing on her board the nameplate offers no spread, and the order is refused
    r.inputs.push({ t: "seat", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(r.commits.at(-1)!.view.seatFocus?.board).toBe(false);
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(layers(r).some(([l]) => l === "lean")).toBe(false);
  });

  it("a seat's spread goes when that seat leaves the game", () => {
    const r = started(yardWithBoard(1));
    r.inputs.push({ t: "board", stamp: { at: r.now, commit: r.state.commit }, seat: String(atraxa) });
    r.frame((r.now += 10));
    expect(layers(r)).toEqual([["lean", atraxa]]);
    const e = yard(2) as { view: { players: Json[] } };
    e.view.players = e.view.players.filter((p) => p["name"] !== "Atraxa");
    r.transport.push(e);
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    expect(layers(r).some(([l]) => l === "lean")).toBe(false);
  });

  it("the nameplate's focus shows a seat's command zone", () => {
    const r = started(yard(1));
    const e = yard(2) as { view: { players: Json[] } };
    e.view.players.find((p) => p["name"] === "Atraxa")!["command"] = [{ id: 600, name: "Atraxa, Praetors' Voice", owner: "Atraxa", controller: "Atraxa", type: "Legendary Creature - Phyrexian Angel Horror" }];
    r.transport.push(e);
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    tap(r, groups(r).find((g) => g.id === `plate:${atraxa}`)!);
    expect(r.commits.at(-1)!.view.seatFocus?.command.map((c) => c.id)).toEqual([600]);
  });

  it("a choice among an opponent's graveyard is still offered (in the chooser); a spell in an opponent's exile is still castable", () => {
    const pick = { id: 9, kind: "targets", turn: "T1 main1", prompt: "Exile target card from a graveyard", repeat: false, options: ["Card 5", "Card 6"], refs: [{ card: 405 }, { card: 406 }], min: 1, max: 1 };
    const r = started(yard(1, pick, 8));
    const c = play.present(r.state.play).controls;
    expect(c.sheet?.kind).toBe("chooser");
    // and the graveyard opens in full from the nameplate, the targets among its cards
    zone(r, "graveyard");
    expect(r.commits.at(-1)!.view.sift!.cards.map((x) => x.id)).toEqual(expect.arrayContaining([405, 406]));
    // casting a card exiled from an opponent (an adventure, a foretold card, a theft) is offered as it was
    const cast = { id: 10, kind: "play", turn: "T1 main1", prompt: "", repeat: false, options: ["pass", "Card 1 (from exile)"], refs: [{}, { card: 501, spell: true }], min: 1, max: 1 };
    r.transport.push(yard(2, cast, 8));
    r.frame((r.now += 10));
    r.frame((r.now += 1300));
    const shown = play.present(r.state.play).controls;
    const labels = [...(shown.prompt?.buttons ?? []), ...(shown.sheet && "options" in shown.sheet ? (shown.sheet.options as readonly { label: string }[]) : [])].map((b) => b.label).join(" | ");
    expect(labels).toMatch(/All plays \(1\)/); // its one play: the card cast from exile
  });
});

describe("an attachment the decision offers, on its host on an opponent's leaf", () => {
  it("is selected through its host: the host's place opens a chooser holding it, and the answer is sent", () => {
    const e = board({ v: 1 }) as { view: { players: Json[] }; decision: Json };
    const them = e.view.players.find((p) => p["name"] === "Atraxa")!;
    them["battlefield"] = [
      { id: 1011, name: "Forest", owner: "Atraxa", controller: "Atraxa", type: "Basic Land - Forest" },
      { id: 1012, name: "Forest", owner: "Atraxa", controller: "Atraxa", type: "Basic Land - Forest" },
      { id: 9900, name: "Utopia Sprawl", owner: "Atraxa", controller: "Atraxa", type: "Enchantment - Aura", attachedTo: 1011 },
      { id: 1020, name: "Grizzly Bears", owner: "Atraxa", controller: "Atraxa", type: "Creature - Bear", power: 2, toughness: 2 },
    ];
    e.decision = { id: 1, kind: "targets", turn: "T1 main1", prompt: "Destroy target enchantment", repeat: false, options: ["Utopia Sprawl"], refs: [{ card: 9900 }], min: 1, max: 1 };
    const r = started(e);
    // its host's group reaches it (the engine's `open` target), and the choice is on the table
    const host = groups(r).find((g) => g.members.includes(9900 as CardId))!;
    expect(host).toBeDefined();
    expect(host.members).toContain(1011);
    tap(r, host);
    // the only card the tap could mean is the Aura: chosen at once, or from the chooser the host opens
    const sifted = layers(r).find(([l]) => l === "sift");
    if (sifted) {
      expect(r.commits.at(-1)!.view.sift!.cards.map((c) => c.id)).toContain(9900);
      tapPrint(r, 9900);
    }
    r.frame((r.now += 1300));
    expect(r.transport.answers.map((a) => (a.body as { answer: unknown }).answer)).toEqual([[1]]);
  });
});
