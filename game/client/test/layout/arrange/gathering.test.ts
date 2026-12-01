/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hitTest, planTable, tableInputOf } from "../../../src/layout";
import type { CombatPairs, TablePlan, Unit } from "../../../src/layout";
import { bounds } from "../../../src/layout/shape";
import type { TableModel } from "../../../src/model";
import type { CardId } from "../../../src/protocol";
import { designModels } from "../../../src/scene/workbench/bench-inputs";

const VP = { w: 1180, h: 820 };
const id = (n: number) => n as CardId;
const unitOf = (plan: TablePlan, card: number): Unit => {
  for (const sp of plan.seats.values()) for (const u of sp.units) if (u.members.includes(id(card))) return u;
  throw new Error(`no unit for ${card}`);
};
const drawn = (m: TableModel, o: { combat?: CombatPairs | null; viewport?: { w: number; h: number } } = {}) =>
  planTable(tableInputOf(m, { viewport: o.viewport ?? VP, ...(o.combat ? { combat: o.combat } : {}), engine: {} }));
const box = (plan: TablePlan, card: number) => bounds(plan.hits.groups.find((g) => g.id === unitOf(plan, card).id)!.quad);
const centre = (q: readonly { readonly x: number; readonly y: number }[]) => ({ x: q.reduce((t, p) => t + p.x, 0) / q.length, y: q.reduce((t, p) => t + p.y, 0) / q.length });

const design = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../../tests/fixtures/boards/design-pass.json"), "utf8")) as { stages: { turn: number; envelope: { view: Record<string, unknown> } }[]; catalog: unknown };
/** The design pass's turn 15 in a fight: `attackers` [id, defender], `blockers` [blocker, attacker]. */
function turn15(attackers: readonly (readonly [number, string | number])[], blockers: readonly (readonly [number, number])[] = [], active = "Atraxa"): TableModel {
  const e = structuredClone(design.stages.find((s) => s.turn === 15)!.envelope);
  e.view = { ...e.view, active, priority: active, phase: "COMBAT_DECLARE_BLOCKERS", combat: { attackers: attackers.map(([i, defender]) => ({ id: i, defender })), blockers: blockers.map(([i, blocking]) => ({ id: i, blocking })) } };
  return designModels({ stages: [{ turn: 15, envelope: e }], catalog: design.catalog }).get(15)!;
}
const ATRAXA6 = [1019, 1041, 1117, 1169, 1221, 1072] as const;
const BLOCKS4 = [[1057, 1041], [1141, 1117], [1089, 1019], [1027, 1221]] as const;

describe("the table form", () => {
  it("my attack before blocks: nothing moves; the wing counts what is coming at its defender", () => {
    const m = turn15([]);
    const rest = drawn(m);
    const draft: CombatPairs = { attacks: [1089, 1057].map((a) => ({ attacker: id(a), defender: { seat: m.seats[1]!.id } })), blocks: [] };
    const plan = planTable(tableInputOf(m, { viewport: VP, combat: draft, memory: rest.memory, engine: {} }));
    expect(unitOf(plan, 1089).fighting).toBeFalsy();
    expect(unitOf(plan, 1089).placement).toEqual(unitOf(rest, 1089).placement);
    expect(plan.gathering!.wings[0]!.unblocked).toBe(4);
  });

  it("between opponents before blocks: the table form, nothing moves, the mats stay", () => {
    const plan = drawn(turn15([[1015, "Dack"], [1064, "Dack"]], [], "Marath"));
    expect(plan.part).toBe(0);
    expect(unitOf(plan, 1015).fighting).toBeFalsy();
  });
});

describe("the plan's rev and combat's figures", () => {
  it("raising an unblocked attacker's power changes the rev (review: turn 15, 1015 from 3 to 8)", () => {
    const at = (power: number): TableModel => {
      const e = structuredClone(design.stages.find((s) => s.turn === 15)!.envelope) as { view: { players: { battlefield: { id: number; power?: number }[] }[] } & Record<string, unknown> };
      for (const p of e.view.players) for (const c of p.battlefield) if (c.id === 1015) c.power = power;
      e.view = { ...e.view, active: "Marath", priority: "Marath", phase: "COMBAT_DECLARE_BLOCKERS", combat: { attackers: [{ id: 1015, defender: "Dack" }, { id: 1064, defender: "Dack" }], blockers: [] } };
      return designModels({ stages: [{ turn: 15, envelope: e }], catalog: design.catalog }).get(15)!;
    };
    const a = drawn(at(3)), b = drawn(at(8)), again = drawn(at(3));
    expect(b.gathering!.wings[0]!.unblocked).not.toBe(a.gathering!.wings[0]!.unblocked);
    expect(b.rev).not.toBe(a.rev);
    expect(again.rev).toBe(a.rev);
  });
});

describe("duels in the parted middle (a fight between opponents)", () => {
  const MARATH = [[1015, "Dack"], [1064, "Dack"], [1153, "Dack"], [1204, "Dack"]] as const;
  /** Everything on an opponent's leaf (fighters gone to the duels aside) within x l..r: its lowest point on screen. */
  const lowest = (plan: TablePlan, l: number, r: number): number => {
    let low = -Infinity;
    for (const g of plan.hits.groups) {
      if (g.seat === null || g.seat === "You" || g.kind === "plate" || unitFighting(plan, g.id)) continue;
      const b = bounds(g.quad);
      if (b.r > l && b.l < r) low = Math.max(low, b.b);
    }
    return low;
  };
  const unitFighting = (plan: TablePlan, gid: string) => [...plan.seats.values()].some((sp) => sp.units.some((u) => u.id === gid && u.fighting));

  it("one block: the table form, a duel standing in the middle at table size, the attacker on the left", () => {
    const plan = drawn(turn15(MARATH, [[1024, 1015]], "Marath"));
    const g = plan.gathering!;
    expect(plan.crowded).toBe(false);
    for (const c of [1015, 1024]) expect(unitOf(plan, c).fighting, String(c)).toBe(true);
    for (const c of [1064, 1153, 1204]) expect(unitOf(plan, c).fighting, String(c)).toBeFalsy();
    expect(box(plan, 1015).r).toBeLessThan(box(plan, 1024).l);
    // its feet just over my field row's tops, its top clear under every opponent's feet: the mats parted for it
    expect(g.duels!.b).toBeLessThanOrEqual(plan.fieldTop);
    expect(lowest(plan, g.duels!.l, g.duels!.r)).toBeLessThanOrEqual(g.duels!.t);
    expect(plan.part).toBeGreaterThan(0);
    expect(plan.part).toBeLessThanOrEqual(0.35);
    // the clasp between them
    const col = g.wings[0]!.columns.find((c) => c.attackers.includes(id(1015)))!;
    expect(col.clasp!.x).toBeGreaterThan(box(plan, 1015).r - 1);
    expect(col.clasp!.x).toBeLessThan(box(plan, 1024).l + 1);
    // every leaf holds its floors and patches parted; no fighter is covered
    expect(plan.violations).toEqual([]);
  });

  it("the stack set aside rests beside the duels, never over them: fighters and the stack stay reachable (review)", () => {
    const m = (() => {
      const e = structuredClone(design.stages.find((st) => st.turn === 15)!.envelope);
      const spell = (sid: number, name: string, who: string, type: string) => ({ id: sid, source: { id: sid, name, owner: who, controller: who, type, zone: "stack" }, controller: who, spell: true, text: name, targets: [] });
      e.view = {
        ...e.view,
        active: "Marath",
        priority: "Marath",
        phase: "COMBAT_DECLARE_BLOCKERS",
        combat: { attackers: MARATH.map(([i, defender]) => ({ id: i, defender })), blockers: [{ id: 1024, blocking: 1015 }] },
        stack: [spell(9003, "Arcane Denial", "You", "Instant"), spell(9002, "Chaos Warp", "Marath", "Instant"), spell(9001, "Swords to Plowshares", "Dack", "Instant")],
      };
      return designModels({ stages: [{ turn: 15, envelope: e }], catalog: design.catalog }).get(15)!;
    })();
    for (const viewport of [VP, { w: 1210, h: 834 }, { w: 1024, h: 768 }]) {
      const plan = drawn(m, { viewport }), duels = plan.gathering!.duels!, label = `${viewport.w}`;
      expect(duels, label).not.toBeNull();
      const meet = (a: ReturnType<typeof bounds>, b: typeof duels) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
      // no stack card at rest over the duels; one that cannot fit beside them is not reachable there (a sheet offers it)
      for (const st of plan.stack) if (st.reachable) expect(meet(bounds(st.quad), duels), `${label} stack ${st.key}`).toBe(false);
      expect(plan.stack.some((st) => st.reachable), label).toBe(true);
      for (const st of plan.stack) if (st.reachable) expect(hitTest(plan, centre(st.quad))?.id, `${label} stack ${st.key}`).toBe(`stack:${st.key}`);
      // both fighters reached where they stand
      for (const c of [1015, 1024]) {
        const g = plan.hits.groups.find((x) => x.id === unitOf(plan, c).id)!;
        expect(plan.violations.filter((v) => v.group === g.id), `${label} ${c}`).toEqual([]);
        expect(hitTest(plan, centre(g.face ?? g.quad))?.id, `${label} ${c}`).toBe(g.id);
      }
    }
  });

  it("a parting moves no unit: every leaf keeps its units, members and places", () => {
    const rest = drawn(turn15(MARATH, [], "Marath")), parted = drawn(turn15(MARATH, [[1024, 1015]], "Marath"));
    for (const seat of ["Atraxa"]) {
      const a = rest.seats.get(seat as never)!.units, b = parted.seats.get(seat as never)!.units;
      expect(b.map((u) => [u.id, u.members])).toEqual(a.map((u) => [u.id, u.members]));
      // slid along its away: the same shift for every unit
      const d = b.map((u, i) => u.placement.pos.z - a[i]!.placement.pos.z);
      for (const x of d) expect(x).toBeCloseTo(d[0]!, 6);
      expect(d[0]!).toBeLessThan(0);
    }
  });

  it("after the fight the rest plan comes back, equal by rev", () => {
    const rest = drawn(turn15(MARATH, [], "Marath"));
    drawn(turn15(MARATH, [[1024, 1015]], "Marath"));
    const m = turn15([], [], "Marath");
    const before = planTable(tableInputOf(m, { viewport: VP, engine: {} }));
    const after = planTable(tableInputOf(m, { viewport: VP, engine: {} }));
    expect(after.rev).toBe(before.rev);
    expect(after.part).toBe(0);
    expect(rest.part).toBe(0);
  });

  it("duels that do not fit the middle stay on their leaves", () => {
    const many = turn15(MARATH, [[1024, 1015], [1129, 1064], [1048, 1153], [1080, 1204]], "Marath");
    const plan = drawn(many);
    expect(plan.crowded).toBe(true);
    expect(plan.gathering!.duels).toBeNull();
    for (const c of [1015, 1024]) expect(unitOf(plan, c).fighting, String(c)).toBeFalsy();
  });

  it("the table keeps a fight involving me on its leaves", () => {
    const m = turn15(ATRAXA6.map((a) => [a, "You"] as const), BLOCKS4);
    const plan = planTable(tableInputOf(m, { viewport: VP, engine: {} }));
    for (const a of ATRAXA6) expect(unitOf(plan, a).fighting).toBeFalsy();
  });
});
