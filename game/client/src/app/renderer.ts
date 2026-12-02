// The page's renderer: the scene on the canvas and the chrome over it, both shown once per commit from app state, with
// one report back to the loop. The scene is built on the first commit that has a viewport and drawn once it is ready
// (three loaded, fonts in); until then the chrome's waiting state stands alone. A scene that cannot start (no WebGL, a
// failed load) is terminal: its resources are freed, it is not built again, the next commit reports one terminal fault
// (the app shows its notice with Reload) and `ready` rejects with the cause. Gestures over the canvas run through
// input's recognizer and become `act` messages aimed at what was on screen when the pointer went down: that commit, its
// stop and the hit group under the press as drawn then (layout's hit testing on the committed plan), so play drops a
// gesture whose stop has expired or whose group's members changed by the time it is let go; taps and drags so far. A
// mouse with no button down reports the group under it as `hover` when that changes (null when it leaves the canvas or
// presses); a touch never hovers.
// Teardown disposes everything; a later commit builds it again.
import { canvasMeasure, chromeRenderer, prefetchPrints, preloadHandImage } from "../chrome";
import type { ChromeRenderer } from "../chrome";
import { bindPointer } from "../input";
import type { Gesture, PointerBinding } from "../input";
import type { HitGroup, Point, SeatId } from "../layout";
import type { Act, ScreenPose, Target } from "../play";
import type { Ms } from "../platform";
import { after, frame as nextFrame, now } from "../platform";
import type { Cancel } from "../platform";
import type { CardId, StopId } from "../protocol";
import { createScene } from "../scene/three/scene";
import type { SceneHandle } from "../scene/three/scene";
import type { Guide } from "../scene/stage/types";
import type { DeclareCues } from "../play";
import type { Renderer } from "./loop";
import type { InputMsg } from "./msg";
import type { RenderReport } from "./slots";
import type { AppState } from "./state";
import { chromeView, sceneFrame } from "./views";
import { withHandOrigins } from "./moments";

export interface PagePorts {
  readonly canvas: HTMLCanvasElement;
  readonly ui: HTMLElement;
  /** Queues the player's input for the next frame. */
  readonly emit: (m: InputMsg) => void;
  /** Asks the loop for a frame. */
  readonly wake: () => void;
  readonly dpr: () => number;
}

export interface PageRenderer extends Renderer {
  /** The scene, once built (the debug surface's `inspect`). */
  readonly scene: SceneHandle | null;
  /** Resolves when the scene is first ready to draw; rejects, with the cause, when it cannot start. */
  readonly ready: Promise<void>;
}

/** What a gesture is aimed at: the group under it, or nothing; a sifted card's group (`sift:<card>`, the scene's
 * `siftGroupId`) is the card itself, as a tap on it on the table would be. */
const targetOf = (g: HitGroup | null, chooser: number | null = null): Target => {
  if (!g) return { nothing: true };
  if (g.id.startsWith("combat:") && g.members[0] !== undefined) return { card: g.members[0] };
  const card = g.id.startsWith("sift:") ? g.members[0] : undefined;
  if (card === undefined) return { group: g.id, members: g.members };
  // a card in a sift play opened to choose from says which chooser (refused once that one is gone)
  return chooser === null ? { card } : { card, chooser };
};

/** A press on the canvas, captured at pointer-down: the commit and stop on screen then, and the hit group under it. */
interface Press {
  readonly commit: number;
  readonly stop: StopId | null;
  readonly group: HitGroup | null;
  readonly face?: HTMLElement;
  readonly cardSet?: string;
  /** The chooser the sift on screen was opened for (its revision), or null. */
  readonly chooser: number | null;
}

// The first WebGL render can block the page while the browser initializes the table's GPU resources.
const OPENING_PRINT_WAIT_MS = 1500;

export function pageRenderer(ports: PagePorts): PageRenderer {
  const measure = canvasMeasure(ports.ui.ownerDocument, ports.wake);
  let chrome: ChromeRenderer | null = null;
  let scene: SceneHandle | null = null;
  let sceneReady = false;
  /** The scene could not start: reported once (`failure` until then), and not built again until teardown. */
  let failed = false;
  let failure: string | null = null;
  let binding: PointerBinding | null = null;
  const handPoses = new Map<CardId, { seq: number; pose: ScreenPose }>();
  let handGen: number | undefined;
  let drewScene = false;
  let opening: { gen: number; cancel: Cancel; released: boolean; requested: boolean } | null = null;
  /** What the last commit showed: canvas gestures are stamped with it and aimed at its stop. */
  let drawn: { commit: number; declare: DeclareCues | null; attackers: ReadonlySet<CardId>; combatChoice: boolean; stop: StopId | null; chooser: number | null } = { commit: 0, declare: null, attackers: new Set(), combatChoice: false, stop: null, chooser: null };
  /** A creature being dragged to what it attacks: the scene draws its arc to the finger (its own motion, like a drag). */
  let guide: Guide | null = null;
  /** The last press, read by the recognizer's `pick` as the pointer goes down (each gesture keeps its own). */
  let press: Press | null = { commit: 0, stop: null, group: null, chooser: null };
  let boardHits: readonly HitGroup[] = [];
  let boardCombatOptions: ReadonlySet<CardId> | undefined;
  const boardCard = (id: CardId, groups = boardHits) => {
    const q = groups.find((g) => g.members.includes(id))?.quad;
    if (!q) return;
    const x = q.map((p) => p.x), y = q.map((p) => p.y);
    return { x: (Math.min(...x) + Math.max(...x)) / 2, y: (Math.min(...y) + Math.max(...y)) / 2,
      w: Math.max(...x) - Math.min(...x) };
  };
  /** The group a mouse hovers, as last emitted. */
  let hovered: string | null = null;
  /** The plates' hit groups as last committed: a drag let go over a nameplate (chrome) drops on that seat's plate. */
  let plates: readonly HitGroup[] = [];
  let markReady: () => void = () => {};
  let markFailed: (e: unknown) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    markReady = resolve;
    markFailed = reject;
  });
  ready.catch(() => undefined); // the cause is reported as a fault; a page with no one waiting on `ready` is no error

  const battleAt = (): Element | null => ports.ui.querySelector(".battle-focus:not([inert] *)");
  // A plan is read-only. A tap outside an opened card set puts it back.
  const planAt = (): boolean => battleAt()?.hasAttribute("data-battle-plan") ?? false;
  const cardSetAt = (): string | null => ports.ui.querySelector("[data-card-set]:not([inert] *)")?.getAttribute("data-card-set") ?? null;
  const faceAt = (x: number, y: number): HTMLElement | undefined => {
    const scope = battleAt();
    // The later face is painted over the earlier face, including while they move.
    return Array.from(scope?.querySelectorAll<HTMLElement>("[data-combat-card]:not(.fable-drag)") ?? [])
      .reverse().find((el) => {
        const r = el.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      });
  };
  const pick = (x: number, y: number): HitGroup | null => {
    const face = faceAt(x, y);
    if (face) {
      const { left, top, right, bottom } = face.getBoundingClientRect();
      const card = Number(face.dataset["combatCard"]) as CardId;
      return { id: `combat:${card}`, members: [card], kind: "card", seat: null, order: 1e6,
        quad: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }] };
    }
    if (!scene || planAt() || cardSetAt()) return null;
    const r = ports.canvas.getBoundingClientRect();
    const p: Point = { x: x - r.left, y: y - r.top };
    return scene.pick(p);
  };
  /** The seat whose page is under (x, y), CSS px in the page. */
  const seatAt = (x: number, y: number): SeatId | null => {
    if (!scene) return null;
    const r = ports.canvas.getBoundingClientRect();
    return scene.seatAt({ x: x - r.left, y: y - r.top });
  };
  /** The plate whose nameplate is on top at (x, y), CSS px in the page. */
  const plateAt = (x: number, y: number): SeatId | null => {
    const el = ports.canvas.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>("[data-plate]");
    const seat = el?.dataset["plate"];
    return plates.find((g) => g.seat !== null && String(g.seat) === seat)?.seat ?? null;
  };
  const act = (act: Act, at: Ms, p: Press): void => ports.emit({ t: "act", stamp: { at, commit: p.commit }, stop: p.stop, act });
  const capture = (e: PointerEvent): void => {
    const face = faceAt(e.clientX, e.clientY);
    if (!face && planAt()) {
      press = null;
      return;
    }
    const cardSet = cardSetAt();
    press = { commit: drawn.commit, stop: drawn.stop, group: pick(e.clientX, e.clientY), chooser: drawn.chooser,
      ...(face ? { face } : {}), ...(cardSet ? { cardSet } : {}) };
  };
  const hover = (group: string | null): void => {
    if (group === hovered) return;
    hovered = group;
    ports.emit({ t: "hover", stamp: { at: now(), commit: drawn.commit }, group });
  };
  const onMove = (e: PointerEvent): void => {
    if (e.pointerType === "mouse" && e.buttons === 0) hover(pick(e.clientX, e.clientY)?.id ?? null);
  };
  const onOff = (): void => hover(null);
  let dragged: HTMLElement | null = null;
  let dragFace: HTMLElement | null = null;
  const endDrag = (): void => {
    dragged?.remove();
    dragFace?.classList.remove("fable-drag-origin");
    dragged = dragFace = null;
    if (guide) ports.wake();
    guide = null;
  };
  /** What a tap or a drop at (x, y) would attack: a plate, what is under it on the table, or the seat whose page it is
   *  on (declaring attackers, an opponent's page is as good as their plate). */
  const landing = (x: number, y: number): { hit: HitGroup | null; seat: SeatId | null } => {
    const plate = plateAt(x, y);
    const hit = plate === null ? pick(x, y) : null;
    const board = drawn.declare && !hit?.members.length && ports.canvas.ownerDocument.elementFromPoint(x, y) === ports.canvas;
    return { hit, seat: plate ?? (hit?.kind === "plate" ? hit.seat : null) ?? (board ? seatAt(x, y) : null) };
  };
  const guideTo = (x: number, y: number): void => {
    if (!guide) return;
    const { hit, seat } = landing(x, y), d = drawn.declare;
    const card = hit?.members.find((id) => d?.targets.cards.has(id));
    const r = ports.canvas.getBoundingClientRect();
    guide = { ...guide, at: { x: x - r.left, y: y - r.top }, over: card !== undefined ? { card } : seat !== null && d?.targets.seats.has(seat) ? { seat } : null };
    ports.wake();
  };
  const gesture = (g: Gesture<Press>): void => {
    switch (g.g) {
      case "tap": {
        if (!g.on) return;
        if (g.on.cardSet) {
          if (cardSetAt() === g.on.cardSet) ports.emit({ t: "dismiss", stamp: { at: g.at, commit: g.on.commit } });
          return;
        }
        // Declaring attackers, a tap on an opponent's bare page is a tap on that player.
        const seat = drawn.declare && !g.on.group ? landing(g.x, g.y).seat : null;
        act({ a: "tap", on: seat !== null ? { seat } : targetOf(g.on.group, g.on.chooser) }, g.at, g.on);
        return;
      }
      case "dragStart": {
        if (!g.on || planAt() || g.on.stop === null || !drawn.combatChoice) return;
        if (!g.on.face) {
          // A creature of mine dragged while I declare attackers: no card is carried, its arc is guided to the target.
          const cards = g.on.group?.members.filter((card) => drawn.attackers.has(card)) ?? [];
          if (cards.length) {
            guide = { cards, at: { x: 0, y: 0 }, over: null };
            guideTo(g.x, g.y);
            return;
          }
          const id = g.on.group?.members.find((card) => boardCombatOptions?.has(card));
          if (id !== undefined) {
            const xs = g.on.group!.quad.map((p) => p.x);
            const w = Math.max(...xs) - Math.min(...xs);
            dragged = chrome?.dragCombatCard(id, g.x0, g.y0, Math.max(55, Math.min(w, 115))) ?? null;
          }
          return;
        }
        dragFace = g.on.face;
        const box = dragFace.getBoundingClientRect();
        const copy = dragFace.cloneNode(true) as HTMLElement;
        copy.removeAttribute("data-combat-card");
        copy.setAttribute("aria-hidden", "true");
        copy.inert = true;
        copy.classList.add("fable-drag");
        copy.style.left = `${box.left}px`;
        copy.style.top = `${box.top}px`;
        dragFace.classList.add("fable-drag-origin");
        dragFace.closest(".battle-focus")?.append(copy);
        dragged = copy;
        return;
      }
      case "drag":
        if (dragged) dragged.style.translate = `${g.dx}px ${g.dy}px`;
        guideTo(g.x, g.y);
        return;
      case "cancel":
        endDrag();
        return;
      case "drop":
        endDrag();
        // The drop's target is what is under it now (a seat's nameplate, which is chrome, or the table); its source,
        // stop and commit are the press's.
        if (g.on?.group && !planAt()) {
          const { hit, seat } = landing(g.x, g.y);
          if (seat === null && !hit && (planAt() || cardSetAt())) return;
          act({ a: "drag", from: targetOf(g.on.group), onto: seat === null ? targetOf(hit) : { seat } }, g.at, g.on);
        }
        return;
      case "hold": {
        // A long press on a card or pile, or on a seat's page: the zoom's trial composes the camera on it (the app
        // ignores it otherwise).
        if (!g.on || g.on.cardSet || planAt()) return;
        const seat = g.on.group ? null : seatAt(g.x, g.y);
        const to = g.on.group ? { group: g.on.group.id } : seat !== null ? { seat } : null;
        if (to) ports.emit({ t: "zoom", stamp: { at: g.at, commit: g.on.commit }, to });
        return;
      }
      default:
        return; // the wheel: not in the slice; hover is read off the canvas's own moves (onMove)
    }
  };

  function build(s: AppState): void {
    chrome ??= chromeRenderer(ports.ui, {
      emit: (i) => ports.emit(i), wake: ports.wake, measure,
      diceImage: (count) => scene?.host?.diceImage(count),
      boardCard,
    });
    if (scene || failed || s.viewport.w <= 0 || s.viewport.h <= 0) return;
    const sc = createScene({ canvas: ports.canvas, viewport: { w: s.viewport.w, h: s.viewport.h }, dpr: ports.dpr(), wake: ports.wake });
    scene = sc;
    sceneReady = false;
    sc.ready().then(
      () => {
        if (scene !== sc) return;
        sceneReady = true;
        markReady();
        ports.wake();
      },
      (e: unknown) => {
        if (scene !== sc) return;
        failed = true;
        failure = `scene: ${e instanceof Error ? e.message : String(e)}`;
        scene = null;
        sc.dispose();
        markFailed(e);
        ports.wake();
      },
    );
    // Before the recognizer's own listener, so its `pick` reads this press.
    ports.canvas.addEventListener("pointerdown", capture);
    binding = bindPointer<Press>(ports.canvas, { pick: () => press, on: (gs) => gs.forEach(gesture) });
    ports.canvas.addEventListener("pointerdown", ports.wake);
    ports.canvas.addEventListener("pointermove", onMove);
    ports.canvas.addEventListener("pointerleave", onOff);
    ports.canvas.addEventListener("pointerdown", onOff);
  }

  function waitForOpeningPrint(state: AppState): boolean {
    const model = state.model;
    if (drewScene || !model) return false;
    const mulligan = state.session.decision?.kind === "mulligan";
    if (mulligan ? !state.focus.layers.some((layer) => layer.layer === "mulligan") : model.phase !== "setup") return false;
    const hand = model.zone(model.viewer.perspective, "hand").map((id) => model.cards.get(id)?.face);
    const print = hand.find((face) => face?.img?.startsWith("cache/card-large/"))?.img;
    if (!print && hand.length && !hand.some((face) => face && !face.catalogued)) return false;

    if (opening?.gen !== model.gen) {
      opening?.cancel();
      const wait = { gen: model.gen, released: false, requested: false, cancel: () => {} };
      wait.cancel = after(OPENING_PRINT_WAIT_MS, () => {
        if (opening !== wait) return;
        wait.released = true;
        ports.wake();
      });
      opening = wait;
    }
    const wait = opening;
    if (mulligan && print && !wait.requested && !wait.released) {
      wait.requested = true;
      void preloadHandImage(print).then(() => {
        nextFrame(() => nextFrame(() => {
          if (opening !== wait || wait.released) return;
          wait.cancel();
          wait.released = true;
          ports.wake();
        }));
      });
    }
    return !wait.released;
  }

  return {
    get scene() {
      return scene;
    },
    ready,
    show(state, now): RenderReport {
      plates = state.plan ? state.plan.hits.groups.filter((g) => g.kind === "plate") : [];
      build(state);
      binding?.tick(now);
      const frame = sceneFrame(state);
      if (frame?.model.gen !== handGen || frame?.mode === "cut") handPoses.clear();
      handGen = frame?.model.gen;
      // Measure before chrome replaces the old hand. Queued casts keep that one measurement until taken.
      const waitingForPrint = waitForOpeningPrint(state);
      if (guide && (press?.stop !== frame?.cues.stop || !frame?.cues.declare)) guide = null;
      const sceneReport = scene && sceneReady && frame && !waitingForPrint ? scene.show(withHandOrigins(guide ? { ...frame, guide } : frame, (card, seq) => {
        const cached = handPoses.get(card);
        if (cached?.seq === seq) return cached.pose;
        const pose = chrome!.handPose(card);
        if (pose) handPoses.set(card, { seq, pose });
        return pose;
      }), now) : null;
      if (sceneReport) {
        drewScene = true;
        opening?.cancel();
        opening = null;
      }
      const view = chromeView(state, sceneReport, measure);
      // The next board offers a previously committed creature again: send its departing print back to that piece.
      const returning = frame?.cues.combatOptions && !frame.reducedMotion
        ? [...(battleAt()?.querySelectorAll<HTMLElement>(".fable-card[data-combat-card]") ?? [])].flatMap((face) => {
            const id = Number(face.dataset["combatCard"]) as CardId;
            if (!frame.cues.combatOptions?.has(id)) return [];
            const to = boardCard(id, frame.plan.hits.groups);
            return to ? [{ face, from: face.getBoundingClientRect(), to }] : [];
          })
        : [];
      const c = chrome!.show(view, now);
      for (const { face, from, to } of returning) {
        const battle = battleAt();
        if (face.isConnected || !battle || from.width === 0) continue;
        const copy = face.cloneNode(true) as HTMLElement;
        copy.removeAttribute("data-combat-card");
        copy.classList.add("fable-drag");
        copy.inert = true;
        Object.assign(copy.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
        battle.append(copy);
        const x = to.x - from.left - from.width / 2, y = to.y - from.top - from.height / 2;
        copy.animate([
          { transform: "none", opacity: 1 },
          { transform: `translate(${x}px, ${y}px) scale(${to.w / from.width})`, opacity: 0 },
        ], { duration: 260, easing: "ease-out", fill: "forwards" }).finished.then(() => copy.remove(), () => copy.remove());
      }
      boardHits = frame?.plan.hits.groups ?? [];
      boardCombatOptions = frame?.cues.combatOptions;
      const hand = view.hand.away ? [] : view.hand.cards.map((card) => card.image);
      const commanders = view.plates.flatMap((plate) => plate.commanders?.map((card) =>
        card.id === null ? null : state.model?.cards.get(card.id)?.face.img) ?? []);
      // Use the panel's rendered page, including choices whose cards aren't in the table model.
      const panel = view.layers.length ? Array.from(ports.ui.querySelectorAll<HTMLElement>(".l-layer-slot:not([inert]) [style*='cache/card-large/']"),
        (element) => element.style.backgroundImage.match(/^url\(["']?(cache\/card-large\/[^"'()]+)["']?\)$/)?.[1]) : [];
      prefetchPrints(new Set([...hand, ...commanders, ...(sceneReport ? scene?.prints ?? [] : []), ...panel]
        .filter((url): url is string => !!url?.startsWith("cache/card-large/"))));
      const consumed = sceneReport?.consumedSeq ?? -Infinity;
      for (const [id, { seq }] of handPoses) {
        const zone = frame?.model.cards.get(id)?.zone;
        if (seq <= consumed || (zone !== "hand" && zone !== "stack")) handPoses.delete(id);
      }
      if (dragged && (press?.stop !== frame?.cues.stop || (dragFace && !dragFace.isConnected))) endDrag();
      // Attackers are declared on the board while play says so (its `declare` cues) and I may still change them.
      const declare = frame?.cues.declare && !frame.cues.declare.waiting && !state.focus.layers.some((e) => e.layer === "clash") ? frame.cues.declare : null;
      drawn = { commit: state.commit, declare,
        attackers: new Set(declare ? [...declare.free, ...(frame?.cues.combat?.attacks.map((a) => a.attacker) ?? [])] : []),
        combatChoice: !!declare || state.session.decision?.kind === "block", stop: frame?.cues.stop ?? null, chooser: state.focus.layers.find((e) => e.layer === "sift")?.choosing ?? null };
      const terminal = failure;
      failure = null;
      const active = (sceneReport?.active ?? false) || c.active || (binding?.active ?? false);
      // `ambient`: the scene's report says its idle table still moves on its own (read structurally: the scene's report
      // type may not name it yet).
      const ambient = (sceneReport as { readonly ambient?: boolean } | null)?.ambient === true;
      const more = { ...(c.carried?.length ? { carried: c.carried } : {}), ...(ambient ? { ambient } : {}) };
      if (terminal !== null) return { active, fault: terminal, terminal: true, scene: sceneReport, ...more };
      return { active, fault: sceneReport?.fault ?? c.fault, scene: sceneReport, scenePending: !!(frame && scene && !sceneReport), ...more };
    },
    dispose() {
      handPoses.clear();
      drewScene = false;
      opening?.cancel();
      opening = null;
      prefetchPrints(new Set());
      endDrag();
      binding?.dispose();
      ports.canvas.removeEventListener("pointerdown", ports.wake);
      ports.canvas.removeEventListener("pointerdown", capture);
      ports.canvas.removeEventListener("pointermove", onMove);
      ports.canvas.removeEventListener("pointerleave", onOff);
      ports.canvas.removeEventListener("pointerdown", onOff);
      hovered = null;
      scene?.dispose();
      chrome?.dispose();
      binding = null;
      scene = null;
      chrome = null;
      sceneReady = false;
      failed = false; // a later commit may try again
      failure = null;
    },
  };
}
