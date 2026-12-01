/// <reference types="node" />
// The lamp's shadow map is fitted to the table (scene/three/world.ts `createLamp`). Everything the table can show must
// be inside it: a caster outside throws no shadow, and a receiver outside takes none. Held on the design pass's
// four-player tables, a token-heavy one, and cards flying from the hand, across viewports.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Matrix4, Vector3 } from "three";
import { describe as group, expect, it } from "vitest";
import { planTable, tableInputOf, tableTemplate } from "../../src/layout";
import { CH } from "../../src/layout/geometry";
import { pinhole } from "../../src/layout/projector";
import type { V3 } from "../../src/layout/types";
import { NO_FOCUS, describe } from "../../src/scene/stage";
import { PATH } from "../../src/scene/stage/motion";
import { handPose, screenPose } from "../../src/scene/stage/poses";
import { createLamp } from "../../src/scene/three/world";
import { designModels } from "../../src/scene/workbench/bench-inputs";
import { materials } from "../../src/theme";
import { NO_CUES } from "./corpus";

interface Card { id: number; name: string; token?: boolean }
interface Stage { turn: number; envelope: { view: { players: { name: string; battlefield: Card[] }[] } } }
const raw = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../../tests/fixtures/boards/design-pass.json"), "utf8")) as { stages: Stage[]; catalog: unknown };

/** Turn 15 with every token four times over: each seat's piles at their widest. */
function tokenHeavy(): Stage {
  const st = structuredClone(raw.stages.find((x) => x.turn === 15)!);
  let id = 50_000;
  for (const p of st.envelope.view.players) p.battlefield.push(...p.battlefield.filter((c) => c.token).flatMap((c) => [1, 2, 3].map(() => ({ ...c, id: id++ }))));
  return { ...st, turn: 99 };
}
const models = designModels({ stages: [...raw.stages, tokenHeavy()], catalog: raw.catalog });

const VIEWPORTS = [[1024, 768], [1180, 820], [1210, 834], [1920, 1080]] as const;
const L = materials.lights.lamp;
/** The least the fit must buy over the whole cone, across and along the table (it buys about 1.3 and 1.4). */
const GAIN = { x: 1.25, y: 1.3 } as const;

/** Where the lamp's map puts a point (-1..1 inside it, depth included), and across its cone (1 at the cone's edge). */
function lampViews(): { map: (p: V3) => Vector3; cone: (p: V3) => number } {
  const lamp = createLamp();
  lamp.updateMatrixWorld();
  lamp.target.updateMatrixWorld();
  lamp.shadow.updateMatrices(lamp);
  const cam = lamp.shadow.camera, m = new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), t = Math.tan(L.angle);
  return {
    map: (p) => new Vector3(p.x, p.y, p.z).applyMatrix4(m),
    cone: (p) => {
      const v = new Vector3(p.x, p.y, p.z).applyMatrix4(cam.matrixWorldInverse);
      return Math.hypot(v.x, v.y) / (-v.z * t);
    },
  };
}

/** A card's reach about its middle (any turn, lying or leaned), and where the lamp throws its highest point's shadow. */
function reach(pos: V3, s: number): V3[] {
  const r = (CH / 2) * s, top = pos.y + r, out: V3[] = [];
  for (const dx of [-r, r]) for (const dz of [-r, r]) out.push({ x: pos.x + dx, y: Math.max(0, pos.y - r), z: pos.z + dz }, { x: pos.x + dx, y: top, z: pos.z + dz });
  const k = top / (L.at.y - top);
  for (const q of [...out]) if (q.y === top) out.push({ x: q.x + (q.x - L.at.x) * k, y: 0, z: q.z + (q.z - L.at.z) * k });
  return out;
}

function outside(points: readonly V3[], view: ReturnType<typeof lampViews>): V3[] {
  return points.filter((p) => {
    // (Past the cone's edge the lamp gives no light: nothing there needs the map.)
    if (view.cone(p) > 1) return false;
    const n = view.map(p);
    return Math.abs(n.x) > 1 || Math.abs(n.y) > 1 || Math.abs(n.z) > 1;
  });
}

group("the lamp's shadow map covers the table", () => {
  const view = lampViews();

  for (const [w, h] of VIEWPORTS) {
    it(`every piece and its shadow at ${w} x ${h}`, () => {
      for (const [turn, model] of models) {
        const plan = planTable(tableInputOf(model, { viewport: { w, h }, engine: {} }));
        const desc = describe({ model, plan, cues: NO_CUES, focus: NO_FOCUS, hover: null });
        const pieces = [...desc.pieces.values()].filter((p) => p.kind !== "page" && p.kind !== "plate" && p.kind !== "hidden");
        expect(pieces.length, `turn ${turn}`).toBeGreaterThan(10);
        for (const p of pieces) expect(outside(reach(p.pose.pos, p.pose.s), view), `turn ${turn}: ${p.id}`).toEqual([]);
      }
    });

    it(`a card flying from the hand at ${w} x ${h}`, () => {
      const proj = pinhole(tableTemplate(4).camera, { w, h });
      // The hand's fan lies along the screen's foot: a card let go anywhere along it, and the hand's own place.
      const cardH = h * 0.3, cardW = cardH * 0.716;
      for (let x = 0; x + cardW <= w; x += cardW / 2) {
        const rect = { left: x, right: x + cardW, top: h - cardH, bottom: h };
        const from = screenPose(proj, { rect, rotation: 0, scale: 1 }, PATH.castHeight);
        expect(outside(reach(from.pos, from.s), view), `let go at ${x}`).toEqual([]);
      }
      const hand = handPose(proj, { left: 0, right: w * 0.4, top: h - cardH, bottom: h });
      expect(outside(reach(hand.pos, hand.s), view), "the hand").toEqual([]);
    });
  }

  it("keeps the map finer than the lamp's whole cone would", () => {
    // A step on the table under the lamp's aim, in the map, against the same step with the whole cone in the map.
    const whole = createLamp();
    whole.shadow.camera.clearViewOffset();
    whole.updateMatrixWorld();
    whole.target.updateMatrixWorld();
    whole.shadow.updateMatrices(whole);
    const cam = whole.shadow.camera, m = new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const wide = (p: V3): Vector3 => new Vector3(p.x, p.y, p.z).applyMatrix4(m);
    const gain = (axis: "x" | "y"): number => {
      const at = L.aim, to = { x: at.x + 1, y: at.y, z: at.z - 1 };
      return Math.abs(view.map(to)[axis] - view.map(at)[axis]) / Math.abs(wide(to)[axis] - wide(at)[axis]);
    };
    expect(gain("x")).toBeGreaterThan(GAIN.x);
    expect(gain("y")).toBeGreaterThan(GAIN.y);
  });
});
