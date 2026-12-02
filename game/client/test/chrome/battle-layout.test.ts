// @vitest-environment happy-dom
// The battle focus's layout (chrome/battle-layout.ts): position says who is doing what, marks keep off the
// printed cards, nothing of mine moves between a combat's states, and a combat pages by opponent.
import { describe, expect, it } from "vitest";
import { h, render } from "preact";
import { CombatFable } from "../../src/chrome/battle";
import { fableFights, fablePages, fableStateOf, layoutFable } from "../../src/chrome/battle-layout";
import type { Box, FableLayout, FablePage, Pt } from "../../src/chrome/battle-layout";
import type { BattleSide, CombatFighter, CombatFront, CombatPairing, BattleView } from "../../src/chrome/view";
import type { CardId } from "../../src/protocol";

const ROOM = {
  vw: 1210,
  vh: 834,
  u: 1,
  plateX: (seat: string | null) => ({ Marath: 290, Atraxa: 605, Dack: 918, You: 605 })[seat ?? ""] ?? null,
};
const ORDER = ["You", "Marath", "Atraxa", "Dack"];

let next = 1;
const fighter = (o: Partial<CombatFighter> = {}): CombatFighter => ({
  id: next++ as CardId,
  creature: true,
  importance: 0,
  name: `c${next}`,
  image: null,
  stats: "2/2",
  power: 2,
  keywords: [],
  mark: null,
  fallen: false,
  damage: 0,
  tapped: false,
  target: false,
  gone: null,
  ...o,
});
const pairOf = (attacker: CombatFighter, blockers: CombatFighter[] = [], dealt = 0): CombatPairing => ({
  attacker,
  blockers,
  blocked: blockers.length > 0,
  predicted: null,
  dealt,
});
const pair = (blockers = 0, o: Partial<CombatFighter> = {}, dealt = 0): CombatPairing =>
  pairOf(
    fighter(o),
    Array.from({ length: blockers }, () => fighter()),
    dealt,
  );
function front(seat: string, pairings: CombatPairing[], walker: CombatFighter | null = null): CombatFront {
  return {
    key: walker ? `c${walker.id}` : `s${seat}`,
    targetSeat: seat,
    seatOrder: ORDER.indexOf(seat),
    name: seat,
    targetCard: walker,
    incoming: seat === "You",
    pairings,
  };
}
const side = (seat: string, others: CombatFighter[] = []): BattleSide => ({
  seat,
  order: ORDER.indexOf(seat),
  mine: seat === "You",
  others,
});
const view = (source: string, fronts: CombatFront[], o: Partial<BattleView> = {}): BattleView => ({
  key: "1|1|1",
  sourceSeat: source,
  outgoing: source === "You",
  choosing: null,
  plan: false,
  targeting: false,
  stackSeats: new Set(),
  resolved: false,
  tallyBySeat: new Map(),
  tallyLabel: "power unblocked",
  fronts,
  stage: "blockers",
  sides: ORDER.map((s) => side(s)),
  stack: [],
  me: "You",
  ...o,
});
const pageOf = (v: BattleView, seat?: string): FablePage => {
  const pages = fablePages(v, fableFights(v), ORDER);
  return pages.find((p) => seat === undefined || p.seat === seat || p.fights.some((f) => f.seat === seat)) ?? pages[0]!;
};
const lay = (v: BattleView, seat?: string): FableLayout => layoutFable(v, pageOf(v, seat), ROOM);
const middle = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const boxOf = (l: FableLayout, f: CombatFighter): Box => l.cards.find((c) => c.id === f.id)!.box;

/** A leg of a mark's centre line runs through a card in the lines (a hair inside its edge). */
function crosses(l: FableLayout): boolean {
  const faces = l.cards;
  return l.strikes.some((a) =>
    a.pts.slice(1).some((q, i) => {
      const p = a.pts[i]!;
      return faces.some((c) => {
        const b = c.box,
          x0 = b.x + 2,
          x1 = b.x + b.w - 2,
          y0 = b.y + 2,
          y1 = b.y + b.h - 2;
        for (let t = 0; t <= 1; t += 0.02) {
          const x = p.x + (q.x - p.x) * t,
            y = p.y + (q.y - p.y) * t;
          if (x > x0 && x < x1 && y > y0 && y < y1) return true;
        }
        return false;
      });
    }),
  );
}

describe("the battle focus's layout", () => {
  it("keeps a walker clear of a blocker between two unblocked attackers", () => {
    const walker = fighter({ target: true }),
      blocker = fighter();
    const l = lay(view("You", [front("Marath", [pair(), pairOf(fighter(), [blocker]), pair()], walker)]));
    const a = boxOf(l, walker),
      b = boxOf(l, blocker);
    expect(a.x + a.w <= b.x || b.x + b.w <= a.x).toBe(true);
    expect(crosses(l)).toBe(false);
  });

  it("shows zero damage dealt instead of expected power", () => {
    const v = view("Atraxa", [front("You", [pair()])], { resolved: true, stage: "damage", tallyLabel: "damage dealt", tallyBySeat: new Map([["You", 0]]) });
    expect(lay(v).strikes[0]?.figure).toMatchObject({ dealt: true, n: 0 });
    expect(fableStateOf(v, ORDER, null).tabs.get("You")?.seal).toEqual({ label: "damage dealt", n: 0 });
  });

  it("ends incoming unblocked and possible trample marks before the lower card row", () => {
    const p = pair(1, { keywords: ["Trample"] });
    const l = lay(view("Atraxa", [front("You", [p, pair()])]));
    const edge = boxOf(l, p.blockers[0]!).y;
    for (const s of l.strikes) expect(s.pts.at(-1)!.y).toBeLessThan(edge - 4);
  });

  it("a plan of my attack: my attackers stand in it, and their overflow is anchored inside the focus", () => {
    const mine = Array.from({ length: 3 }, () => fighter());
    const theirs = Array.from({ length: 18 }, () => fighter());
    const l = lay(
      view("You", [front("Marath", mine.map((a) => pairOf(a)))], { stage: "attackers", plan: true, sides: [side("You"), side("Marath", theirs)] }),
      "Marath",
    );
    const stand = l.cards.find((c) => c.role === "stand")!.box;
    expect(mine.every((f) => l.cards.some((c) => c.id === f.id && c.role === "attacker"))).toBe(true);
    expect(l.piles.find((p) => p.key === "theirs")?.box.y).toBeGreaterThanOrEqual(stand.y);
  });

  it("an attack on me: their attackers above, my blockers below, every mark running down", () => {
    const v = view("Atraxa", [front("You", [pair(2), pair(1, { keywords: ["Trample"] }), pair(0), pair(0)])]);
    const l = lay(v);
    expect(l.flow).toBe("down");
    const attackers = l.cards.filter((c) => c.role === "attacker"),
      blockers = l.cards.filter((c) => c.role === "blocker");
    expect(Math.max(...attackers.map((c) => c.box.y + c.box.h))).toBeLessThan(
      Math.min(...blockers.map((c) => c.box.y)),
    );
    for (const a of l.strikes) expect(a.pts[a.pts.length - 1]!.y).toBeGreaterThan(a.pts[0]!.y);
    expect(crosses(l)).toBe(false);
    // trample that may yet go through is its own mark, down a lane beside the blocker
    expect(l.strikes.filter((a) => a.state === "possible").map((a) => a.label?.text)).toEqual(["Trample"]);
    expect(l.cardW).toBeGreaterThan(120);
  });

  it("my attack: my attackers below, their blockers above, every mark running up", () => {
    const v = view("You", [front("Marath", [pair(1), pair(0), pair(2)])]);
    const l = lay(v);
    expect(l.flow).toBe("up");
    const attackers = l.cards.filter((c) => c.role === "attacker"),
      blockers = l.cards.filter((c) => c.role === "blocker");
    expect(Math.min(...attackers.map((c) => c.box.y))).toBeGreaterThan(
      Math.max(...blockers.map((c) => c.box.y + c.box.h)),
    );
    for (const a of l.strikes) expect(a.pts[a.pts.length - 1]!.y).toBeLessThan(a.pts[0]!.y);
    expect(crosses(l)).toBe(false);
  });

  it("a plan of my attack: on any opponent's page their creatures that may block stand above, tapped ones apart, what can be attacked in the line", () => {
    const ready = [fighter(), fighter(), fighter()],
      spent = [fighter({ tapped: true })],
      walker = fighter({ target: true, stats: "4", power: null });
    const mine = [fighter(), fighter()];
    // (my picks are at Marath; Atraxa's page is hers alone, to weigh)
    const v = view("You", [front("Marath", mine.map((a) => pairOf(a)))], {
      plan: true,
      stage: "attackers",
      sides: [side("You"), side("Marath"), side("Atraxa", [...ready, ...spent, walker]), side("Dack")],
    });
    const l = lay(v, "Atraxa");
    expect(
      l.cards
        .filter((c) => c.role === "stand")
        .map((c) => c.id)
        .sort(),
    ).toEqual(ready.map((f) => f.id).sort());
    expect(l.cards.find((c) => c.id === walker.id)?.role).toBe("walker");
    expect(l.piles.find((p) => p.key === "wing")).toMatchObject({ label: "Out of position", cards: spent });
    expect(l.cards.some((c) => mine.some((f) => f.id === c.id))).toBe(false);
    // every opponent has a page while I plan
    expect(fablePages(v, fableFights(v), ORDER).map((p) => p.seat)).toEqual(["Marath", "Atraxa", "Dack"]);
  });

  it("my attackers keep their slots from the plan through declaration; their blockers walk out once", () => {
    const mine = [fighter(), fighter(), fighter()],
      theirs = [fighter(), fighter(), fighter()];
    const sides = (others: CombatFighter[]): BattleSide[] => [
      side("You"),
      side("Marath", others),
      side("Atraxa"),
      side("Dack"),
    ];
    const open = (o: Partial<BattleView>): BattleView =>
      view(
        "You",
        [
          front(
            "Marath",
            mine.map((a) => pairOf(a)),
          ),
        ],
        { stage: "attackers", sides: sides(theirs), ...o },
      );
    const declaring = lay(open({ plan: true }), "Marath");
    const waiting = lay(open({}));
    const blocked = lay(
      view("You", [front("Marath", [pairOf(mine[0]!, [theirs[1]!]), pairOf(mine[1]!), pairOf(mine[2]!)])], {
        sides: sides([theirs[0]!, theirs[2]!]),
      }),
    );
    const dealt = lay(
      view(
        "You",
        [front("Marath", [pairOf(mine[0]!, [theirs[1]!]), pairOf(mine[1]!, [], 2), pairOf(mine[2]!, [], 2)])],
        { stage: "damage", resolved: true, sides: sides([theirs[0]!, theirs[2]!]) },
      ),
    );
    for (const a of mine) {
      // (a plan shows my picks where they will stand once declared)
      expect(boxOf(declaring, a)).toEqual(boxOf(waiting, a));
      expect(boxOf(blocked, a)).toEqual(boxOf(waiting, a));
      expect(boxOf(dealt, a)).toEqual(boxOf(waiting, a));
    }
    // before blocks the marks are raised over my attackers, short of their line
    expect(waiting.strikes.every((s) => s.state === "raised")).toBe(true);
    expect(crosses(waiting)).toBe(false);
    // the blocker stands opposite the attacker it blocks, in the line it stood in, and stays there through damage
    expect(Math.abs(middle(boxOf(blocked, theirs[1]!)).x - middle(boxOf(blocked, mine[0]!)).x)).toBeLessThan(1);
    expect(boxOf(blocked, theirs[1]!).y).toBeCloseTo(boxOf(waiting, theirs[1]!).y);
    expect(boxOf(dealt, theirs[1]!)).toEqual(boxOf(blocked, theirs[1]!));
    expect(blocked.piles.find((p) => p.key === "wing")?.cards).toContain(theirs[0]);
  });

  it("an attacker that left the fight keeps its place and strikes nothing", () => {
    const stays = fighter(),
      gone = fighter({ fallen: true, gone: "hand" });
    const v = view("Atraxa", [front("You", [pairOf(gone), pairOf(stays)])]);
    const l = lay(v);
    expect(l.cards.some((c) => c.id === gone.id && c.role === "attacker")).toBe(true);
    expect(l.strikes.map((s) => s.group)).toEqual([`a${stays.id}`]);
  });

  it("a planeswalker attacked: aimed at while it stands in their line, opposite its unblocked attackers once blocks are in", () => {
    const walker = fighter({ target: true, stats: "4", power: null }),
      a = fighter(),
      b = fighter(),
      blocker = fighter();
    const raised = lay(
      view("You", [front("Atraxa", [pairOf(a), pairOf(b)], walker)], {
        stage: "attackers",
        sides: [side("You"), side("Marath"), side("Atraxa", [blocker]), side("Dack")],
      }),
    );
    expect(raised.strikes.every((s) => s.aimed?.id === walker.id)).toBe(true);
    expect(raised.cards.find((c) => c.id === walker.id)?.role).toBe("walker");
    const set = lay(view("You", [front("Atraxa", [pairOf(a, [blocker]), pairOf(b)], walker)]));
    const open = set.strikes.find((s) => !s.shield)!,
      tip = open.pts[open.pts.length - 1]!,
      at = boxOf(set, walker);
    expect(Math.abs(tip.x - middle(at).x)).toBeLessThan(1);
    expect(Math.abs(tip.y - (at.y + at.h))).toBeLessThan(8);
    expect(crosses(set)).toBe(false);
  });

  it("damage Forge reported is a different mark from what was only possible", () => {
    const v = view("Atraxa", [front("You", [pair(1, { keywords: ["Trample"] }, 7), pair(0, {}, 3)])], {
      resolved: true,
      stage: "damage",
    });
    const l = lay(v);
    expect(l.strikes.some((a) => a.state === "possible")).toBe(false);
    expect(
      l.strikes
        .filter((a) => a.state === "dealt")
        .map((a) => a.figure?.n)
        .sort(),
    ).toEqual([3, 7]);
  });

  it("the stack stands in the wing, clear of the lines", () => {
    const v = view("Atraxa", [front("You", [pair(1), pair(0), pair(1), pair(0), pair(0), pair(0)])], {
      stack: [{ id: "1", card: 900 as CardId, name: "Snap", image: null, mine: true, spell: true, targets: [] }],
    });
    const l = lay(v);
    const spell = l.stack[0]!.box;
    for (const c of l.cards.filter((x) => x.role === "attacker" || x.role === "blocker"))
      expect(c.box.x + c.box.w).toBeLessThanOrEqual(spell.x);
    expect(spell.x + spell.w).toBeLessThanOrEqual(ROOM.vw);
  });

  it("a spell aimed at a fighter in the wing draws a thread to its pile", () => {
    const bear = fighter({ name: "Grizzly Bears" });
    const v = view("Atraxa", [front("You", [pair()])], {
      sides: [side("Atraxa", [bear]), side("You")],
      stack: [{ id: "1", card: 900 as CardId, name: "Giant Growth", image: null, mine: false, spell: true, targets: [{ card: bear.id }] }],
    });
    const page = pageOf(v), layout = lay(v);
    const pile = layout.piles.find((p) => p.key === "wing")!;
    expect(pile.cards.map((c) => c.id)).toContain(bear.id);
    const root = document.createElement("div");
    render(h(CombatFable, { view: v, page, layout, room: ROOM, plates: {}, copyDice: new Map(), boardCard: undefined, send: () => {} }), root);
    const knot = root.querySelector(".fable-thread .knot");
    expect(knot?.getAttribute("cx")).toBe(String(pile.box.x + pile.box.w / 2));
    expect(knot?.getAttribute("cy")).toBe(String(pile.box.y + pile.box.h * 0.42));
    render(null, root);
  });

  it("folds a deep stack beside a wing pile while keeping the top item on screen", () => {
    const v = view("Atraxa", [front("You", [pair()])], {
      sides: [side("Atraxa", [fighter()]), side("You")],
      stack: Array.from({ length: 52 }, (_, i) => ({ id: String(i), card: null, name: "Trigger", image: null, mine: false, spell: false, targets: [] })),
    });
    const l = lay(v);
    expect(l.piles.some((p) => p.key === "wing")).toBe(true);
    expect(l.stack).toHaveLength(52);
    expect(l.stack[0]!.spell.id).toBe("0");
    const boxes = l.stack.map(({ box }) => box);
    expect(boxes[0]!.y + boxes[0]!.h).toBeLessThanOrEqual(ROOM.vh);
    expect(boxes[0]!.y - boxes[1]!.y).toBeLessThan(12);
    expect(boxes[0]!.y).toBeGreaterThan(boxes.at(-1)!.y);
  });

  it("identical unblocked tokens share a face and a count once the fight is crowded, and all of it fits one screen", () => {
    const token = { copyKey: "beasts", name: "Beast", stats: "4/4", power: 4 };
    const v = view("Marath", [
      front("You", [
        ...Array.from({ length: 4 }, () => pair(1, token)),
        ...Array.from({ length: 12 }, () => ({ ...pair(0, token), predicted: 5 })),
      ]),
    ]);
    const l = lay(v);
    const attackers = l.cards.filter((c) => c.role === "attacker");
    expect(attackers.map((c) => c.copies.length)).toEqual([1, 1, 1, 1, 12]);
    expect(l.strikes.find((a) => a.figure)?.figure?.n).toBe(60);
    for (const c of l.cards)
      expect(c.box.x >= 0 && c.box.x + c.box.w <= ROOM.vw && c.box.y + c.box.h <= ROOM.vh - 228).toBe(true);
  });

  it("each defender gets a page and a target decision makes a third opponent reachable", () => {
    const two = view("You", [front("Marath", [pair(1), pair(0)]), front("Dack", [pair(1), pair(0)])]);
    const pages = (v: BattleView) => fablePages(v, fableFights(v), ORDER).map((p) => p.seat);
    expect(pages(two)).toEqual(["Marath", "Dack"]);
    expect(pages({ ...two, targeting: true })).toEqual(["Marath", "Atraxa", "Dack"]);
  });

  it("twelve distinct attackers keep the seven highest-ranked visible in their original order", () => {
    const attackers = Array.from({ length: 12 }, (_, importance) => fighter({ importance }));
    const l = lay(
      view("You", [
        front(
          "Marath",
          attackers.map((a) => pairOf(a)),
        ),
      ]),
    );
    expect(l.cards.filter((c) => c.role === "attacker").map((c) => c.id)).toEqual(attackers.slice(5).map((a) => a.id));
    expect(l.piles.find((p) => p.key === "mine")?.cards.map((c) => c.id)).toEqual(
      attackers
        .slice(0, 5)
        .reverse()
        .map((a) => a.id),
    );
    expect(l.cardW).toBeGreaterThan(110);
  });
});
