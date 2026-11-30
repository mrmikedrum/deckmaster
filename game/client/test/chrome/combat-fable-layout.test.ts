// The fable combat focus's layout (chrome/combat-fable-layout.ts): position says who is doing what, arrows keep off
// the printed cards, and a combat pages by defender unless my attack fits side by side.
import { describe, expect, it } from "vitest";
import { fableFights, fablePages, flowOf, layoutFable } from "../../src/chrome/combat-fable-layout";
import type { Box, FableLayout, Pt } from "../../src/chrome/combat-fable-layout";
import type { CombatFighter, CombatFront, CombatPairing, CombatPrototypeView } from "../../src/chrome/view";
import type { CardId } from "../../src/protocol";

const ROOM = { vw: 1210, vh: 834, u: 1, plateX: (seat: string | null) => ({ Marath: 290, Atraxa: 605, Dack: 918, You: 605 })[seat ?? ""] ?? null };
const ORDER = ["You", "Marath", "Atraxa", "Dack"];

let next = 1;
const fighter = (o: Partial<CombatFighter> = {}): CombatFighter => ({ id: next++ as CardId, token: false, name: `c${next}`, image: null, stats: "2/2", power: 2, keywords: [], mark: null, fallen: false, damage: 0, ...o });
const pair = (blockers = 0, o: Partial<CombatFighter> = {}, dealt = 0): CombatPairing => ({ attacker: fighter(o), blockers: Array.from({ length: blockers }, () => fighter()), blocked: blockers > 0, dealt });
function front(seat: string, pairings: CombatPairing[], walker = false): CombatFront {
  const targetCard = walker ? fighter({ stats: "4", power: null }) : null;
  return {
    key: targetCard ? `c${targetCard.id}` : `s${seat}`, targetSeat: seat, seatOrder: ORDER.indexOf(seat), target: seat, targetCard, incoming: seat === "You",
    crest: { place: "near", name: seat, portrait: null, life: 40 }, unblocked: pairings.reduce((n, p) => n + (p.blocked ? 0 : (p.attacker.power ?? 0)), 0), dealt: 0, pairings,
  };
}
const view = (source: string, fronts: CombatFront[], o: Partial<CombatPrototypeView> = {}): CombatPrototypeView => ({
  design: "fable", arrows: "today", key: "1|1|1", sourceSeat: source, sourceOrder: ORDER.indexOf(source), outgoing: source === "You", crest: { place: "near", name: source, portrait: null, life: 40 },
  choosingBlocks: false, choosing: null, aim: null, bench: [], source, step: null, resolved: false, fronts, ...o,
});
const shown = (v: CombatPrototypeView, seats?: string[]) => fableFights(v).filter((f) => !seats || seats.includes(f.seat));
const middle = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** A leg of an arrow's centre line runs through a card's face (a hair inside its edge). */
function crosses(l: FableLayout): boolean {
  return l.arrows.some((a) =>
    a.pts.slice(1).some((q, i) => {
      const p = a.pts[i]!;
      return l.cards.some((c) => {
        const b = c.box, x0 = b.x + 2, x1 = b.x + b.w - 2, y0 = b.y + 2, y1 = b.y + b.h - 2;
        for (let t = 0; t <= 1; t += 0.02) {
          const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t;
          if (x > x0 && x < x1 && y > y0 && y < y1) return true;
        }
        return false;
      });
    }),
  );
}

describe("the fable combat layout", () => {
  it("an attack on me: their attackers above, my blockers below, every arrow pointing down", () => {
    const v = view("Atraxa", [front("You", [pair(2), pair(1, { keywords: ["Trample"] }), pair(0), pair(0)])]);
    const l = layoutFable(v, shown(v), ROOM);
    expect(l.flow).toBe("down");
    const attackers = l.cards.filter((c) => c.role === "attacker"), blockers = l.cards.filter((c) => c.role === "blocker");
    expect(Math.max(...attackers.map((c) => c.box.y + c.box.h))).toBeLessThan(Math.min(...blockers.map((c) => c.box.y)));
    for (const a of l.arrows) expect(a.pts[a.pts.length - 1]!.y).toBeGreaterThan(a.pts[0]!.y);
    expect(crosses(l)).toBe(false);
    // possible trample is its own, empty arrow down a lane beside the blocker
    expect(l.arrows.filter((a) => a.tone === "ghost").map((a) => a.label?.text)).toEqual(["Trample"]);
    expect(l.cardW).toBeGreaterThan(120);
  });

  it("my attack: my attackers below, their blockers above, every arrow pointing up", () => {
    const v = view("You", [front("Marath", [pair(1), pair(0), pair(2)])]);
    const l = layoutFable(v, shown(v), ROOM);
    expect(l.flow).toBe("up");
    const attackers = l.cards.filter((c) => c.role === "attacker"), blockers = l.cards.filter((c) => c.role === "blocker");
    expect(Math.min(...attackers.map((c) => c.box.y))).toBeGreaterThan(Math.max(...blockers.map((c) => c.box.y + c.box.h)));
    for (const a of l.arrows) expect(a.pts[a.pts.length - 1]!.y).toBeLessThan(a.pts[0]!.y);
    expect(crosses(l)).toBe(false);
  });

  it("opponents fighting each other read sideways, toward the defender's side of the top row", () => {
    const right = view("Marath", [front("Dack", [pair(1), pair(0), pair(1), pair(0)])]);
    const l = layoutFable(right, shown(right), ROOM);
    expect(flowOf(right, shown(right)[0]!)).toBe("right");
    for (const a of l.arrows) expect(a.pts[a.pts.length - 1]!.x).toBeGreaterThan(a.pts[0]!.x);
    expect(crosses(l)).toBe(false);
    const left = view("Dack", [front("Marath", [pair(1), pair(0)])]);
    expect(layoutFable(left, shown(left), ROOM).flow).toBe("left");
  });

  it("an unblocked attacker lands on the planeswalker it attacks", () => {
    const v = view("You", [front("Atraxa", [pair(1), pair(0)], true)]);
    const l = layoutFable(v, shown(v), ROOM);
    const walker = l.cards.find((c) => c.role === "walker")!, open = l.arrows.find((a) => a.medal)!;
    const tip = open.pts[open.pts.length - 1]!;
    expect(Math.abs(tip.x - middle(walker.box).x)).toBeLessThan(1);
    expect(Math.abs(tip.y - (walker.box.y + walker.box.h))).toBeLessThan(8);
    expect(crosses(l)).toBe(false);
  });

  it("damage Forge reported is a different arrow from what was only possible", () => {
    const v = view("Atraxa", [front("You", [pair(1, { keywords: ["Trample"] }, 7), pair(0, {}, 3)])], { resolved: true });
    const l = layoutFable(v, shown(v), ROOM);
    expect(l.arrows.some((a) => a.tone === "ghost")).toBe(false);
    expect(l.arrows.filter((a) => a.tone === "dealt").map((a) => a.medal?.n).sort()).toEqual([3, 7]);
  });

  it("identical unblocked tokens share a face and a count once the fight is crowded, and all of it fits one screen", () => {
    const token = { token: true, name: "Beast", stats: "4/4", power: 4 };
    const v = view("Marath", [front("You", [...Array.from({ length: 4 }, () => pair(1, token)), ...Array.from({ length: 12 }, () => pair(0, token))])]);
    const l = layoutFable(v, shown(v), ROOM);
    const attackers = l.cards.filter((c) => c.role === "attacker");
    expect(attackers.map((c) => c.count)).toEqual([1, 1, 1, 1, 12]);
    expect(l.arrows.find((a) => a.medal)?.medal?.n).toBe(48);
    for (const c of l.cards) expect(c.box.x >= 0 && c.box.x + c.box.w <= ROOM.vw && c.box.y + c.box.h <= ROOM.vh - 228).toBe(true);
  });

  it("my attack on several players shows side by side under their plates while it is legible, else a page per player", () => {
    const small = view("You", [front("Marath", [pair(1), pair(0), pair(0)]), front("Dack", [pair(1), pair(0)])]);
    expect(fablePages(small, fableFights(small), ROOM)).toEqual([["Marath", "Dack"]]);
    const l = layoutFable(small, shown(small), ROOM);
    expect(l.ends.map((e) => e.seat)).toEqual(["Marath", "Dack"]);
    expect(l.ends[0]!.at.x).toBeLessThan(l.ends[1]!.at.x);
    const big = view("You", ["Marath", "Atraxa", "Dack"].map((s) => front(s, [pair(1), pair(0), pair(0), pair(0)])));
    expect(fablePages(big, fableFights(big), ROOM)).toEqual([["Marath"], ["Atraxa"], ["Dack"]]);
  });

  it("an attack on me and on another player: mine is the first page", () => {
    const v = view("Dack", [front("Atraxa", [pair(0), pair(1)]), front("You", [pair(0)])]);
    expect(fablePages(v, fableFights(v), ROOM)).toEqual([["You"], ["Atraxa"]]);
  });

  it("declaring: my creatures still on offer wait in a back row under my rank", () => {
    const bench = [fighter(), fighter(), fighter()];
    const v = view("Atraxa", [front("You", [pair(1), pair(0)])], { choosing: "block", bench });
    const l = layoutFable(v, shown(v), ROOM);
    const row = l.cards.filter((c) => c.role === "bench"), blockers = l.cards.filter((c) => c.role === "blocker");
    expect(row.map((c) => c.id)).toEqual(bench.map((b) => b.id));
    expect(Math.min(...row.map((c) => c.box.y))).toBeGreaterThan(Math.max(...blockers.map((c) => c.box.y + c.box.h)));
    const none = view("You", [], { choosing: "attack", aim: "Marath", bench });
    expect(layoutFable(none, [], ROOM).cards.map((c) => c.role)).toEqual(["bench", "bench", "bench"]);
  });
});
