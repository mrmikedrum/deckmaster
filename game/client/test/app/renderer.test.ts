// @vitest-environment happy-dom
// The page renderer's canvas gestures: a tap or a drag is aimed at what was on screen when the pointer went down (its
// commit, its stop, the hit group under it as drawn then), never at what a later commit shows when it is let go. The
// scene and the chrome are stand-ins: what is under the pointer is set by the test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HitGroup } from "../../src/layout";
import { NO_INSETS, now } from "../../src/platform";
import { decodeSnapshot } from "../../src/protocol";
import type { ScreenPose } from "../../src/play";
import type { SceneFrame } from "../../src/scene/stage/types";
import type { CardId } from "../../src/protocol";
import type { InputMsg } from "../../src/app/msg";
import { withHandOrigins } from "../../src/app/moments";
import { diff } from "../../src/model";
import { pageRenderer } from "../../src/app/renderer";
import type { PageRenderer } from "../../src/app/renderer";
import { initialState } from "../../src/app/state";
import type { AppState } from "../../src/app/state";
import { update } from "../../src/app/update";
import { sceneFrame } from "../../src/app/views";
import { envelope } from "./rig";
import { catalog } from "../model/fixtures";

/** What the stand-in scene's pick finds under the pointer. */
const under: { group: HitGroup | null; ambient: boolean; handPose?: ScreenPose | undefined; frame?: SceneFrame | undefined } = { group: null, ambient: false };
const handPose = vi.fn(() => under.handPose);

vi.mock("../../src/scene/three/scene", () => ({
  createScene: () => ({
    host: null,
    renderer: null,
    out: { size: 0, drain: () => [], listen: () => undefined },
    ready: () => Promise.resolve(),
    show: (frame: SceneFrame) => {
      under.frame = frame;
      return { active: false, consumed: null, consumedSeq: null, landed: [], stackLanding: null, fault: null, recaps: [], flying: false, ...(under.ambient ? { ambient: true } : {}) };
    },
    inspect: () => null,
    pick: () => under.group,
    dispose: () => undefined,
  }),
}));

vi.mock("../../src/chrome", async (original) => ({
  ...(await original<typeof import("../../src/chrome")>()),
  chromeRenderer: () => ({ handPose, show: () => ({ active: false, fault: null }), dispose: () => undefined }),
}));

const group = (members: number[]): HitGroup => ({ id: "unit:x", kind: "unit", seat: null, members: members as CardId[] }) as unknown as HitGroup;

/** A page that has the card data its decisions are about (so each is offered as it arrives). */
const warm = (): AppState => ({ ...initialState({ clientBuild: "b", viewport: { w: 1180, h: 820, safe: NO_INSETS } }), catalog });

function stateAt(decision: number, v: number, s: AppState = warm()): AppState {
  const r = decodeSnapshot(envelope({ v, decision }));
  if (!r.ok) throw new Error(r.error.summary);
  const next = update(s, { t: "snapshot", at: v * 100, epoch: 0, snap: r.value, continuity: v === 1 ? "first" : "advance", asked: v * 100 }).state;
  return { ...next, commit: next.commit + 1 };
}

function pointer(target: EventTarget, type: string, x: number, y: number): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "touch", clientX: x, clientY: y, buttons: 1 }));
}

let canvas: HTMLCanvasElement, page: PageRenderer, emitted: InputMsg[];

beforeEach(async () => {
  document.body.innerHTML = `<canvas id="stage"></canvas><div id="ui"></div>`;
  canvas = document.getElementById("stage") as HTMLCanvasElement;
  emitted = [];
  handPose.mockClear();
  under.handPose = undefined;
  under.frame = undefined;
  page = pageRenderer({ canvas, ui: document.getElementById("ui")!, emit: (m) => emitted.push(m), wake: () => undefined, dpr: () => 1 });
  page.show(stateAt(1, 1), now());
  await page.ready;
});
afterEach(() => page.dispose());

describe("the cast's hand origin", () => {
  it("uses a recorded pose for a direct hand cast and ignores it for a cast from out of sight", () => {
    const frame = sceneFrame(stateAt(1, 1))!;
    const card = frame.model.cards.get(frame.model.zone(frame.model.viewer.perspective, "hand")[0]!)!;
    const after = { ...card, zone: "stack" as const };
    const pose = { rect: { left: 70, right: 170, top: 690, bottom: 830 }, rotation: 5, scale: 1 };
    const poseOf = () => pose;
    const cast = (from: "hand" | null) => ({
      ...frame, mode: "animate" as const, changes: [{
        ...diff(null, frame.model, 2),
        changes: [{ t: "moved" as const, kind: "cast" as const, card: card.id, from, to: "stack" as const, before: from ? card : null, after }],
      }],
    });
    expect(withHandOrigins(cast("hand"), poseOf).moments[0]?.pose).toEqual(pose);
    // A card put back on top of the library later arrives on the stack with no visible source zone.
    expect(withHandOrigins(cast(null), poseOf).moments).toEqual([]);
  });
  it("measures only at the cast, retains a queued origin, and evicts it when the card becomes absent", () => {
    const previous = stateAt(1, 1);
    const frame = sceneFrame(previous)!;
    const id = frame.model.zone(frame.model.viewer.perspective, "hand")[0]!;
    const card = frame.model.cards.get(id)!;
    const after = { ...card, zone: "stack" as const };
    const pose = { rect: { left: 70, right: 170, top: 683, bottom: 823 }, rotation: 5, scale: 1 };
    const cast = { ...diff(null, frame.model, 2), changes: [
      { t: "moved" as const, kind: "cast" as const, card: id, from: "hand" as const, to: "stack" as const, before: card, after },
    ] };
    const cards = new Map(frame.model.cards).set(id, after);
    const stacked = {
      ...previous, model: { ...frame.model, cards },
      changes: { ...previous.changes, cut: false, sets: [cast] },
    };
    page.show(previous, 100);
    expect(handPose).not.toHaveBeenCalled();
    under.handPose = pose; // The DOM can move between the last chrome render and the cast.
    page.show(stacked, 180);
    expect(handPose).toHaveBeenCalledExactlyOnceWith(id);
    expect(under.frame?.moments[0]?.pose).toEqual(pose);
    under.handPose = undefined;
    page.show(stacked, 196);
    expect(under.frame?.moments[0]?.pose).toEqual(pose);
    expect(handPose).toHaveBeenCalledTimes(1);

    const absent = new Map(cards);
    absent.delete(id);
    page.show({ ...stacked, model: { ...stacked.model, cards: absent } }, 212);
    page.show(stacked, 228);
    expect(under.frame?.moments).toEqual([]);
  });
});

describe("a canvas gesture is aimed at what was on screen at pointer-down", () => {
  it("a tap pressed under decision 1 and released after decision 2 is shown carries decision 1's stop and commit", () => {
    const s1 = stateAt(1, 1);
    page.show(s1, now());
    under.group = group([5]);
    pointer(canvas, "pointerdown", 300, 300);
    const s2 = stateAt(2, 2, s1);
    expect(s2.session.stop).not.toBe(s1.session.stop);
    page.show(s2, now());
    under.group = group([5, 6]); // what the later commit shows there
    pointer(canvas, "pointerup", 300, 300);
    expect(emitted).toEqual([
      { t: "act", stamp: { at: expect.any(Number), commit: s1.commit }, stop: s1.session.stop, act: { a: "tap", on: { group: "unit:x", members: [5] } } },
    ]);
    // Play drops it: its stop has expired.
    const out = update(s2, emitted[0]!);
    expect(out.effects.filter((e) => e.kind === "answer")).toEqual([]);
  });

  it("a drag keeps its source as drawn at pointer-down, with that stop and commit", () => {
    const s1 = stateAt(1, 1);
    page.show(s1, now());
    under.group = group([5]);
    pointer(canvas, "pointerdown", 300, 300);
    const s2 = stateAt(2, 2, s1);
    page.show(s2, now());
    pointer(canvas, "pointermove", 360, 300);
    under.group = { ...group([9]), id: "plate:x" } as HitGroup;
    pointer(canvas, "pointerup", 400, 300);
    expect(emitted).toEqual([
      {
        t: "act",
        stamp: { at: expect.any(Number), commit: s1.commit },
        stop: s1.session.stop,
        act: { a: "drag", from: { group: "unit:x", members: [5] }, onto: { group: "plate:x", members: [9] } },
      },
    ]);
  });
});

describe("the scene's ambient flag", () => {
  it("passes to the loop in the commit's report", () => {
    under.ambient = true;
    expect(page.show(stateAt(1, 1), now()).ambient).toBe(true);
    under.ambient = false;
    expect(page.show(stateAt(1, 1), now()).ambient).toBeUndefined();
  });
});

describe("a sifted card's group is the card itself", () => {
  it("a tap on a `sift:` group is a tap on its card", () => {
    page.show(stateAt(1, 1), now());
    under.group = { id: "sift:5", kind: "card", seat: null, members: [5] } as unknown as HitGroup;
    pointer(canvas, "pointerdown", 300, 300);
    pointer(canvas, "pointerup", 300, 300);
    expect(emitted.filter((m) => m.t === "act").map((m) => m.t === "act" && m.act)).toEqual([{ a: "tap", on: { card: 5 } }]);
  });
});

function mouse(target: EventTarget, type: string, x: number, y: number, buttons = 0): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 2, pointerType: "mouse", clientX: x, clientY: y, buttons }));
}

describe("hover: the group under a mouse pointer", () => {
  const hovers = () => emitted.filter((m) => m.t === "hover").map((m) => (m.t === "hover" ? m.group : undefined));

  it("is emitted when it changes, and null when the pointer leaves or presses", () => {
    page.show(stateAt(1, 1), now());
    under.group = group([5]);
    mouse(canvas, "pointermove", 300, 300);
    mouse(canvas, "pointermove", 305, 300); // the same group: nothing new
    under.group = { ...group([9]), id: "plate:x" } as HitGroup;
    mouse(canvas, "pointermove", 400, 300);
    mouse(canvas, "pointerleave", 900, 300);
    mouse(canvas, "pointerleave", 900, 300); // already none
    under.group = group([5]);
    mouse(canvas, "pointermove", 300, 300);
    mouse(canvas, "pointerdown", 300, 300, 1);
    expect(hovers()).toEqual(["unit:x", "plate:x", null, "unit:x", null]);
    const first = emitted.find((m) => m.t === "hover")!;
    expect(first.stamp.commit).toBe(stateAt(1, 1).commit);
  });

  it("is a mouse's only: a touch, or a mouse with a button down, hovers nothing", () => {
    page.show(stateAt(1, 1), now());
    under.group = group([5]);
    pointer(canvas, "pointermove", 300, 300);
    mouse(canvas, "pointermove", 300, 300, 1);
    expect(hovers()).toEqual([]);
  });

  it("is paint-only: the app keeps it and hands it to the scene, and the plan stays as it was", () => {
    const s1 = stateAt(1, 1);
    const s2 = update(s1, { t: "hover", stamp: { at: 500, commit: s1.commit }, group: "unit:x" }).state;
    expect(s2.hover).toBe("unit:x");
    expect(s2.plan).toBe(s1.plan);
    expect(s2.planKey).toBe(s1.planKey);
    expect(s2.play).toBe(s1.play);
    expect(sceneFrame(s2)?.hover).toBe("unit:x");
    expect(sceneFrame(update(s2, { t: "hover", stamp: { at: 600, commit: s1.commit }, group: null }).state)?.hover).toBeNull();
    expect(initialState({ clientBuild: "b" }).hover).toBeNull();
  });
});
