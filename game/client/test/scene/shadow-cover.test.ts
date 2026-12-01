/// <reference types="node" />
// The lamp's shadow map is fitted to the table and to what the screen shows (scene/three/world.ts `fitLampShadow`).
// Everything a screen can show must be inside it: a caster outside throws no shadow, and a receiver outside takes none.
// Held on the design pass's four-player tables, a token-heavy one, and cards let go anywhere on screen, across viewports.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Matrix4, Vector3 } from "three";
import { describe as group, expect, it } from "vitest";
import { planTable, tableInputOf, tableTemplate } from "../../src/layout";
import { CH, CW } from "../../src/layout/geometry";
import { pinhole } from "../../src/layout/projector";
import type { Projector } from "../../src/layout/projector";
import type { V3, Viewport } from "../../src/layout/types";
import { NO_FOCUS, describe } from "../../src/scene/stage";
import { PATH } from "../../src/scene/stage/motion";
import { handPose, screenPose } from "../../src/scene/stage/poses";
import type { Pose } from "../../src/scene/stage/types";
import { createLamp, fitLampShadow, screenReach } from "../../src/scene/three/world";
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

const VIEWPORTS = [[1024, 768], [1180, 820], [1210, 834], [1920, 1080], [2560, 1080]] as const;
const CAMERA = tableTemplate(4).camera;
const L = materials.lights.lamp;
/** The least the fit must buy over the whole cone at the iPad's size, across and along the table (it buys about 1.3 and 1.2). */
const GAIN = { x: 1.25, y: 1.15 } as const;

/** Where the lamp's map, fitted to a screen, puts a point (-1..1 inside it, depth included), and across its cone (1 at the cone's edge). */
function lampViews(viewport: Viewport | null, fit = true, screen?: readonly V3[]): { map: (p: V3) => Vector3; cone: (p: V3) => number } {
  const lamp = createLamp();
  if (viewport) fitLampShadow(lamp, screen ?? screenReach(CAMERA, viewport));
  if (!fit) lamp.shadow.camera.clearViewOffset();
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

/** Where the lamp throws a point's shadow on the page. */
const shadowOf = (q: V3): V3 => {
  const k = q.y / (L.at.y - q.y);
  return { x: q.x + (q.x - L.at.x) * k, y: 0, z: q.z + (q.z - L.at.z) * k };
};

/** A card's reach about its middle (any turn, lying or leaned), and where the lamp throws its highest point's shadow. */
function reach(pos: V3, s: number): V3[] {
  const r = (CH / 2) * s, top = pos.y + r, out: V3[] = [];
  for (const dx of [-r, r]) for (const dz of [-r, r]) out.push({ x: pos.x + dx, y: Math.max(0, pos.y - r), z: pos.z + dz }, { x: pos.x + dx, y: top, z: pos.z + dz });
  for (const q of [...out]) if (q.y === top) out.push(shadowOf(q));
  return out;
}

/** A card held up square to the camera (let go from the hand or a drag): its middle and corners, and their shadows that fall on screen. */
function held(pose: Pose, proj: Projector): V3[] {
  const { w, h } = proj.viewport, th = -pose.rx, out: V3[] = [pose.pos];
  for (const a of [-1, 1]) for (const b of [-1, 1]) {
    const r = (b * CH * pose.s) / 2;
    out.push({ x: pose.pos.x + (a * CW * pose.s) / 2, y: pose.pos.y + r * Math.cos(th), z: pose.pos.z - r * Math.sin(th) });
  }
  for (const q of [...out]) {
    const on = proj.project(shadowOf(q));
    if (on.x >= 0 && on.x <= w && on.y >= 0 && on.y <= h) out.push(shadowOf(q));
  }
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
  for (const [w, h] of VIEWPORTS) {
    const view = lampViews({ w, h });

    it(`every piece and its shadow at ${w} x ${h}`, () => {
      for (const [turn, model] of models) {
        const plan = planTable(tableInputOf(model, { viewport: { w, h }, engine: {} }));
        const desc = describe({ model, plan, cues: NO_CUES, focus: NO_FOCUS, hover: null });
        const pieces = [...desc.pieces.values()].filter((p) => p.kind !== "page" && p.kind !== "plate" && p.kind !== "hidden");
        expect(pieces.length, `turn ${turn}`).toBeGreaterThan(10);
        for (const p of pieces) expect(outside(reach(p.pose.pos, p.pose.s), view), `turn ${turn}: ${p.id}`).toEqual([]);
      }
    });

    it(`a card let go anywhere on screen at ${w} x ${h}`, () => {
      const proj = pinhole(CAMERA, { w, h });
      // A hand card's size on screen, let go with its foot anywhere from the screen's top to its foot, side to side.
      const cardH = h * 0.3, cardW = cardH * 0.716;
      let n = 0;
      for (let x = 0; x + cardW <= w; x += cardW / 2) for (let bottom = cardH; bottom <= h; bottom += cardH / 4) {
        const from = screenPose(proj, { rect: { left: x, right: x + cardW, top: bottom - cardH, bottom }, rotation: 0, scale: 1 }, PATH.castHeight);
        expect(outside(held(from, proj), view), `let go at ${x}, ${bottom}`).toEqual([]);
        n++;
      }
      expect(n).toBeGreaterThan(50);
      const hand = handPose(proj, { left: 0, right: w * 0.4, top: h - cardH, bottom: h });
      expect(outside(reach(hand.pos, hand.s), view), "the hand").toEqual([]);
    });
  }

  it("a card let go high on the far side of a 2560 x 1080 screen keeps its whole shadow", () => {
    const vp = { w: 2560, h: 1080 }, proj = pinhole(CAMERA, vp), view = lampViews(vp);
    const cardH = 324, cardW = cardH * 0.716;
    const from = screenPose(proj, { rect: { left: 2230 - cardW / 2, right: 2230 + cardW / 2, top: 230 - cardH / 2, bottom: 230 + cardH / 2 }, rotation: 0, scale: 1 }, PATH.castHeight);
    const points = held(from, proj);
    expect(points.length, "its shadow is on screen").toBeGreaterThan(5);
    expect(outside(points, view)).toEqual([]);
    // (The table's box alone, with no screen fitted, cuts that shadow off.)
    expect(outside(points, lampViews(null)).length).toBeGreaterThan(0);
  });

  it("a tall, narrow screen that looks over the horizon takes the whole cone: a card let go there keeps its shadow", () => {
    const vp = { w: 320, h: 1024 }, proj = pinhole(CAMERA, vp);
    expect(screenReach(CAMERA, vp), "its top corners miss the page").toBeNull();
    const cardH = 307, cardW = cardH * 0.716;
    const from = screenPose(proj, { rect: { left: 150 - cardW / 2, right: 150 + cardW / 2, top: 369 - cardH / 2, bottom: 369 + cardH / 2 }, rotation: 0, scale: 1 }, PATH.castHeight);
    const points = held(from, proj);
    expect(points.length, "its shadow is on screen").toBeGreaterThan(5);
    expect(outside(points, lampViews(vp))).toEqual([]);
    // (Fitted to the corner rays' fallback points, the map lost the table's far edge and cut that shadow off.)
    const lost = [0, L.shadow.covers.screen].flatMap((y) => [proj.onTable(0, 0, y), proj.onTable(vp.w, 0, y), proj.onTable(0, vp.h, y), proj.onTable(vp.w, vp.h, y)]);
    expect(outside(points, lampViews(vp, true, lost)).length).toBeGreaterThan(0);
  });

  it("keeps the map finer than the lamp's whole cone would, at the iPad's size", () => {
    // A step on the table under the lamp's aim, in the map, against the same step with the whole cone in the map.
    const vp = { w: 1210, h: 834 }, view = lampViews(vp), whole = lampViews(vp, false);
    const gain = (axis: "x" | "y"): number => {
      const at = L.aim, to = { x: at.x + 1, y: at.y, z: at.z - 1 };
      return Math.abs(view.map(to)[axis] - view.map(at)[axis]) / Math.abs(whole.map(to)[axis] - whole.map(at)[axis]);
    };
    expect(gain("x")).toBeGreaterThan(GAIN.x);
    expect(gain("y")).toBeGreaterThan(GAIN.y);
  });
});
