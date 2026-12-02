// The chrome's renderer: the app calls `show(view, now)` once per commit; it renders every component synchronously
// from the view, steps the hand's motion to `now`, and reports whether anything is still moving. It owns two stable
// hosts under `root`: the hand's (where the gesture classifier is bound) and the layer's (prompt, sheet, toast).
//
// Acts are stamped here, with what the player saw as they acted. A control pressed with a pointer answers the control,
// option and stop it was pressed on: its act carries the stop and commit drawn at pointer-down, and if by the release
// the control under the pointer is another one (its button or option changed, or Preact reused the element for a new
// stop) most controls send nothing. Set prints dispatch the original member for play to validate. A control activated from the keyboard (Enter or Space: a click with no pointer) acts on
// the stop drawn now. A hand gesture's act carries the stop and commit drawn when it was pressed, so a card held through
// a new decision is let go under the old one and play drops it. A release says whether it was let go over the table:
// on screen and outside the hand's and the prompt's reserves. They leave through `ports.emit`; the chrome never calls play or the
// transport. A throw while drawing is a fault (reported, not thrown); the next commit is a cut (the motion forgotten).
//
// The focus stack's layers are drawn in its order, each over the one below; everything under the top modal layer is
// inert (no taps, no keyboard), except the fan under play's sheet, which stays in full over it as it always did. A
// layer that comes up on top takes keyboard focus; one that goes returns it to the control that opened it.
import { render } from "preact";
import { designUnit, reserved } from "../layout";
import { now as clockNow } from "../platform";
import type { Act, Carried, Ms, ScreenPose } from "../play";
import type { CardId } from "../protocol";
import { installCss } from "../theme";
import { bindPointer } from "../input";
import { HAND_INSET, cardSize, fanLeft, labelFont } from "./fan";
import { HandMotion, progress, running, sameScreen } from "./frame";
import { Hand } from "./hand";
import { HandPrints } from "./frame/prints";
import { Inspector } from "./inspector";
import { LogSheet, LogStrip, LossSheet } from "./log";
import { CardSet, Chips, GameButton, HandList, Menu, Mulligan, SheetMarks, SiftBar, setPrintTap } from "./layers";
import { Plates, SeatFocus } from "./plates";
import { CombatFable, dragCombatPrint, plateSpots } from "./battle";
import type { PlateSpots } from "./battle";
import { fableStateOf, layoutFable } from "./battle-layout";
import { Prompt, WaitingPrompt } from "./prompt";
import { isOrder } from "./send";
import type { Send } from "./send";
import { Sheet } from "./sheet";
import { installSurfaces } from "./style/surfaces";
import type { ChromeIntent, ChromeLayer, ChromePorts, ChromeReport, ChromeView, LayerView, Order } from "./view";
import "./chrome.css";

export interface ChromeRenderer {
  dragCombatCard(id: CardId, x: number, y: number, w: number): HTMLElement | null;
  /** Measures a card in the current fan, including any in-progress CSS movement. */
  handPose(card: CardId): ScreenPose | undefined;
  show(view: ChromeView, now: Ms): ChromeReport;
  dispose(): void;
}

/** Measured words are kept up to this many (the hand's names; a long game sees a few hundred). */
const MEASURE_CACHE = 2000;

/**
 * Text widths from a canvas, cached; a rough estimate where no canvas is available (a test DOM). The fonts gate loads
 * every face the client uses before the first draw; should one still be missing (a page that skipped the gate), it is
 * loaded here: until it lands its widths are the fallback font's and are not kept, and `loaded` is called when it does,
 * so the next commit measures again.
 */
export function canvasMeasure(doc: Document, loaded: () => void = () => {}): (text: string, font: string) => number {
  const ctx = doc.createElement("canvas").getContext?.("2d") ?? null;
  const fonts = doc.fonts as FontFaceSet | undefined;
  const cache = new Map<string, number>();
  const loading = new Set<string>();
  const ready = (font: string): boolean => {
    if (!fonts?.check || fonts.check(font)) return true;
    if (!loading.has(font)) {
      loading.add(font);
      void fonts.load(font).then(loaded, loaded);
    }
    return false;
  };
  return (text, font) => {
    const key = `${font}\u0000${text}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let w: number;
    if (ctx) {
      ctx.font = font;
      w = ctx.measureText(text).width;
    } else w = text.length * (Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? "14") * 0.5);
    if (!ready(font)) return w;
    if (cache.size >= MEASURE_CACHE) cache.clear();
    cache.set(key, w);
    return w;
  };
}

const errorText = (e: unknown): string => (e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e));

/** The control an event reached in the layer: a button, or a layer's scrim itself (not the box laid on it). */
function controlOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>("button, [data-scrim]");
  return el && el.hasAttribute("data-scrim") && el !== target ? null : el;
}

/** The control a layer's focus returns to: its `data-fk`. */
const originOf = (el: Element | null): string | null => el?.closest<HTMLElement>("[data-fk]")?.dataset["fk"] ?? null;

/** The chrome's own layers: modal, drawn over the table. */
const MODAL: ReadonlySet<ChromeLayer> = new Set<ChromeLayer>(["sheet", "inspector", "mulligan", "menu", "hand", "log", "losses", "seat"]);
/** A sheet of the chrome's own on top: the prompt steps back. */
const SHEETS: ReadonlySet<ChromeLayer> = new Set<ChromeLayer>(["sheet", "menu", "hand", "log", "losses"]);

/** Each modal layer's stacking: in the focus stack's order, over the fan (41) and every fixture, under the toast; play's
 * sheet, when it is the lowest, stays under the fan as it always did (a released card's offer keeps the hand in full). */
function zOf(modals: readonly ChromeLayer[], layer: ChromeLayer, held = false): number {
  const i = modals.indexOf(layer);
  // The hand's focus (a card of mine held up) lies under the fan, as play's sheet does: the fan stays live over it.
  return (i === 0 && layer === "sheet") || (layer === "inspector" && held) ? 40 : 42 + 2 * i;
}

/** What a control answers as drawn now: its button or option (or its name, for the stepper and the stud). */
const controlKey = (el: HTMLElement): string =>
  [el.tagName, el.dataset["button"] ?? "", el.dataset["option"] ?? "", el.dataset["setMember"] ?? "", el.dataset["setChooser"] ?? "", el.getAttribute("aria-label") ?? ""].join("|");

/** A pointer press on a control, as drawn when it went down. */
interface ControlPress {
  readonly el: HTMLElement;
  readonly key: string;
  readonly commit: number;
  readonly stop: ChromeView["controls"]["stop"];
  readonly print?: { readonly act: Act; readonly x: number; readonly y: number };
}

function pickCard(host: HTMLElement): (target: EventTarget | null) => CardId | null {
  return (target) => {
    if (!(target instanceof Element)) return null;
    const card = target.closest<HTMLElement>(".held [data-id]");
    if (!card || !host.contains(card)) return null;
    const id = Number(card.dataset["id"]);
    return Number.isFinite(id) ? (id as CardId) : null;
  };
}

/** The carried cards the hand drew away from the pose the view gave them (re-anchored by a layout change). */
function reanchored(given: readonly Carried[], drawn: readonly { readonly id: Carried["card"]; readonly pose: ScreenPose }[]): Carried[] {
  const out: Carried[] = [];
  for (const c of given) {
    const d = drawn.find((l) => l.id === c.card);
    if (d && !sameScreen(d.pose, c.pose)) out.push({ card: c.card, pose: d.pose });
  }
  return out;
}

export function chromeRenderer(root: HTMLElement, ports: ChromePorts): ChromeRenderer {
  const doc = root.ownerDocument;
  installCss(doc);
  installSurfaces(doc);
  const el = doc.createElement("div");
  el.className = "dm-chrome";
  const handHost = doc.createElement("div");
  handHost.className = "l-hand-host";
  const layer = doc.createElement("div");
  layer.className = "l-layer";
  el.append(handHost, layer);
  root.append(el);

  const now = ports.now ?? clockNow;
  const measure = ports.measure ?? canvasMeasure(doc, () => ports.wake());
  /** The stop and commit the hand was last drawn for: its gestures' acts carry them. */
  let drawn: Pick<ChromeView, "commit"> & { stop: ChromeView["controls"]["stop"] } = { commit: -1, stop: null };
  const stamped =
    (commit: number, stop: ChromeView["controls"]["stop"], origin: string | null = null) =>
    (what: Act | Order, at: Ms): void => {
      const stamp = { at, commit };
      const from = origin === null ? {} : { origin };
      const intent: ChromeIntent = isOrder(what) ? { ...what, stamp, ...from } : { t: "act", stamp, stop, act: what, ...from };
      ports.emit(intent);
    };
  /** What was drawn when the pointer was pressed: the gesture's acts carry it. Null outside a gesture's dispatch. */
  let pressed: typeof drawn = drawn;
  let inGesture = false;
  const handAct = (act: Act, at: Ms): void => {
    const by = inGesture ? pressed : drawn; // a key on a focused card acts on what is drawn now
    stamped(by.commit, by.stop, act.a === "tap" && "card" in act.on ? `h:${act.on.card}` : null)(act, at);
  };
  /** The viewport and reserves last drawn: where the table is. */
  let area: Pick<ChromeView, "viewport" | "reserve"> | null = null;
  const overTable = (x: number, y: number): boolean => {
    if (!area) return false;
    const { w, h } = area.viewport;
    if (!(x >= 0 && y >= 0 && x < w && y < h)) return false;
    const inside = (r: { left: number; top: number; right: number; bottom: number } | null) => !!r && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    return !inside(reserved(area.reserve, "hand")) && !inside(reserved(area.reserve, "prompt"));
  };
  const prints = new HandPrints(() => ports.wake());
  let handPose: ChromeRenderer["handPose"] = () => undefined;
  const motion = new HandMotion(
    {
      tap: (card, at) => handAct({ a: "tap", on: { card } }, at),
      release: (card, dy, pose, at, x, y) => handAct({ a: "release", card, dy, pose, overTable: overTable(x, y) }, at),
    },
    ports.wake,
    overTable,
  );
  const binding = bindPointer<CardId>(handHost, {
    pick: pickCard(handHost),
    now,
    on: (gestures) => {
      inGesture = true;
      try {
        for (const g of gestures) motion.gesture(g);
      } finally {
        inGesture = false;
      }
    },
  });
  // A press starts a hold that only the frames can fire: ask for them. It also fixes what the gesture acts under; a
  // second finger only cancels the gesture, so it changes nothing.
  const wakeOnPress = (): void => {
    if (!binding.active) pressed = drawn;
    ports.wake();
  };
  handHost.addEventListener("pointerdown", wakeOnPress, true); // capture: before the classifier hears the press

  // The layer's controls: a pointer press is noted as it goes down, and each click is classed as it starts (capture,
  // before the control's own handler sends) and forgotten once it is done (bubbling back up to the layer).
  let control: ControlPress | null = null;
  let clicking: { readonly pointer: boolean; readonly el: HTMLElement | null } | null = null;
  /** Each pointer's press on a control, by pointer id: a gesture's end acts under its own press, whatever another finger
   *  pressed since. */
  const presses = new Map<number, ControlPress>();
  const onControlDown = (e: PointerEvent): void => {
    const el = controlOf(e.target);
    const member = el?.dataset["setMember"];
    const chooser = el?.dataset["setChooser"];
    const print = member === undefined || e.button !== 0 ? undefined : {
      act: setPrintTap(chooser === undefined ? null : Number(chooser), Number(member) as CardId),
      x: e.clientX,
      y: e.clientY,
    };
    control = el ? { el, key: controlKey(el), commit: drawn.commit, stop: drawn.stop, ...(print && { print }) } : null;
    if (control) presses.set(e.pointerId, control);
    else presses.delete(e.pointerId);
  };
  const onControlCancel = (e: PointerEvent): void => {
    control = null;
    presses.delete(e.pointerId);
  };
  const onPrintUp = (e: PointerEvent): void => {
    const p = presses.get(e.pointerId);
    if (!p?.print) return;
    presses.delete(e.pointerId);
    // A stationary release can belong to a print the next commit removed or redrew.
    // The app owns stale-choice feedback, so send the card and chooser seen at press.
    if (controlOf(e.target) !== p.el) {
      if (p.el.isConnected && p.stop === drawn.stop && p.key === controlKey(p.el)) return;
      if (Math.hypot(e.clientX - p.print.x, e.clientY - p.print.y) > 10) return;
    }
    stamped(p.commit, p.stop, originOf(p.el))(p.print.act, now());
  };
  const onClickStart = (e: MouseEvent): void => {
    clicking = { pointer: e.detail > 0, el: controlOf(e.target) };
  };
  const onClickEnd = (): void => {
    if (clicking?.pointer) control = null; // one press, one click
    clicking = null;
  };
  layer.addEventListener("pointerdown", onControlDown, true);
  doc.addEventListener("pointercancel", onControlCancel, true);
  doc.addEventListener("pointerup", onPrintUp, true);
  layer.addEventListener("click", onClickStart, true);
  layer.addEventListener("click", onClickEnd);
  /** A control's act or order: under what was pressed, for a pointer; under what is drawn now, for the keyboard. */
  const send: Send = (what, how) => {
    // A gesture's end (a drag let go): under what was drawn when its control was pressed, or nothing if the stop moved on.
    if (how?.pressed !== undefined) {
      const p = presses.get(how.pressed);
      presses.delete(how.pressed);
      if (!p || p.stop !== drawn.stop) return;
      return stamped(p.commit, p.stop, originOf(p.el))(what, now());
    }
    const c = clicking;
    if (!c?.pointer) return stamped(drawn.commit, drawn.stop, originOf(doc.activeElement))(what, now());
    if (c.el?.dataset["setMember"] !== undefined) return; // the pointer release already dispatched it
    const p = control;
    if (!p || !c.el || p.el !== c.el || p.key !== controlKey(c.el) || p.stop !== drawn.stop) return; // changed since pointer-down
    stamped(p.commit, p.stop, originOf(p.el))(what, now());
  };
  let toast = "";
  let battleTab: string | null = null;
  let battleKey: string | null = null;
  let battlePlates: PlateSpots = {};
  let cut = false;
  /** The layers last drawn: one coming up takes focus, one going gives it back. */
  let shown: readonly LayerView[] = [];
  let shownTop: ChromeLayer | null = null;
  const settleFocus = (layers: readonly LayerView[], top: ChromeLayer | null): void => {
    const before = shown, beforeTop = shownTop;
    shown = layers;
    shownTop = top;
    const active = doc.activeElement;
    const lost = !active || active === doc.body || !doc.contains(active);
    const intoTop = (): void => {
      const box = layer.querySelector<HTMLElement>(`[data-layer="${top}"][tabindex="-1"], [data-layer="${top}"] [tabindex="-1"]`);
      if (box && !box.contains(active)) box.focus({ preventScroll: true });
    };
    // A layer that comes up takes focus.
    if (top && !before.some((l) => l.layer === top)) return intoTop();
    // One that goes gives it back to the control that opened it, even inside the layer under it (a card opened from the
    // hand's list goes back to its row); failing that, the new top takes it.
    const gone = before.filter((g) => !layers.some((l) => l.layer === g.layer));
    if (gone.length && (lost || top !== beforeTop)) {
      for (const g of [...gone].reverse()) {
        const back = g.restore ? el.querySelector<HTMLElement>(`[data-fk="${CSS.escape(g.restore)}"]`) : null;
        if (back && !back.closest("[inert]")) {
          back.focus({ preventScroll: true });
          return;
        }
      }
    }
    if (top && top !== beforeTop) intoTop();
  };

  let drawnBattle: ChromeView["battle"] = null;
  return {
    handPose: (card) => handPose(card),
    dragCombatCard(id, x, y, w) {
      const fighter = drawnBattle?.sides.find((s) => s.mine)?.others.find((c) => c.id === id);
      const focus = layer.querySelector(".battle-focus:not([inert] *)");
      return fighter && focus ? dragCombatPrint(focus, fighter, x, y, w) : null;
    },
    show(view, t) {
      drawnBattle = view.battle;
      handPose = () => undefined;
      try {
        if (cut) {
          motion.cut();
          prints.clear();
          binding.reset();
          cut = false;
        }
        const { w, h, safe } = view.viewport;
        const u = designUnit(view.viewport);
        el.style.setProperty("--u", `${u}px`);
        el.style.setProperty("--safe-top", `${safe.top}px`);
        el.style.setProperty("--safe-right", `${safe.right}px`);
        el.style.setProperty("--safe-bottom", `${safe.bottom}px`);
        el.style.setProperty("--safe-left", `${safe.left}px`);
        const c = view.controls;
        drawn = { commit: view.commit, stop: c.stop };
        area = { viewport: view.viewport, reserve: view.reserve };
        const promptRect = reserved(view.reserve, "prompt") ?? { left: w, top: h, right: w, bottom: h };
        const inset = { right: w - promptRect.right, bottom: h - promptRect.bottom };
        if (view.toast !== null) toast = view.toast;
        const sheet = c.mayAnswer && view.waiting === null ? c.sheet : null;
        // The modal layers with something to show, in the focus stack's order (one the stack does not list yet goes on
        // top); what is under the top one is inert.
        const prompt0 = view.waiting === null ? c.prompt : null;
        const shows: Readonly<Record<ChromeLayer, boolean>> = {
          sheet: sheet !== null,
          inspector: view.inspector !== null,
          mulligan: view.mulligan !== null && prompt0 !== null,
          menu: view.menu !== null,
          hand: view.handSheet !== null,
          log: view.logSheet !== null,
          losses: view.losses !== null,
          seat: view.seatFocus !== null,
          stack: false,
          clash: false,
          lean: false,
          sift: false,
        };
        const modals = [...new Set([...view.layers.map((l) => l.layer), ...MODAL])].filter((l) => MODAL.has(l) && shows[l]);
        const topModal = modals[modals.length - 1] ?? null;
        const under = (l: ChromeLayer): boolean => modals.indexOf(l) < modals.length - 1;
        const held = view.inspector?.held === true;
        const layerStyle = (l: ChromeLayer): string => `z-index:${zOf(modals, l, held)}`;
        el.classList.toggle("sheet-open", topModal !== null && SHEETS.has(topModal));
        el.classList.toggle("watching", view.watch !== null); // the hand's plays are not lit while the table moves
        const setOpen = view.sift?.prints !== undefined;
        handHost.inert = setOpen || (topModal !== null && topModal !== "sheet" && !(topModal === "inspector" && held));

        binding.tick(t);
        let handActive = false;
        let carried: Carried[] = [];
        if (view.waiting === null) {
          const handRect = reserved(view.reserve, "hand") ?? { left: 0, top: h, right: 0, bottom: h };
          const size = cardSize(u);
          const ox = handRect.left + fanLeft(u), oy = handRect.bottom - HAND_INSET.bottom * u;
          const font = labelFont(u);
          const layout = { u, ox, oy, vw: w, vh: h, measure: (word: string) => measure(word, font) };
          const frame = motion.step(view.hand, layout, view.commit, t);
          const reveal = prints.step(view.hand, t, frame.loose);
          handActive = frame.active || reveal.pending;
          carried = reanchored(view.hand.carried, frame.loose);
          render(
            <Hand
              hand={view.hand}
              frame={frame}
              looks={view.looks}
              prints={reveal.faces}
              ox={ox}
              oy={oy}
              vh={h}
              cardW={size.w}
              cardH={size.h}
              onKey={(card, key) => motion.key(card, key, now())}
            />,
            handHost,
          );
          if (!view.hand.away) {
            const draws = new Map(frame.cards.map((d) => [d.id, d]));
            handPose = (id) => {
              const draw = draws.get(id);
              if (!draw || (reveal.faces.has(id) && reveal.faces.get(id) === undefined)) return;
              const box = handHost.querySelector<HTMLElement>(`.held .hcard[data-id="${id}"]`)?.getBoundingClientRect();
              if (!box?.width || !box.height) return;
              // The box includes the current CSS translate. Undo rotation about the bottom centre to recover the pivot.
              const angle = draw.rot * Math.PI / 180;
              const halfW = size.w * draw.scale / 2, halfH = size.h * draw.scale / 2;
              const x = (box.left + box.right) / 2 - Math.sin(angle) * halfH;
              const bottom = (box.top + box.bottom) / 2 + Math.cos(angle) * halfH;
              return { rect: { left: x - halfW, top: bottom - 2 * halfH, right: x + halfW, bottom }, rotation: draw.rot, scale: draw.scale };
            };
          }
        } else {
          prints.clear();
          render(null, handHost);
        }

        const prompt = prompt0;
        // The mulligan's question is its overlay's, not the prompt's (set aside, its chip brings it back); with neither
        // (a spectator), the prompt asks it in the middle on its own.
        const overlaid = shows.mulligan || view.chips.some((x) => x.layer === "mulligan");
        const bar = prompt && !(prompt.style === "overlay" && overlaid) ? prompt : null;
        const base = topModal !== null; // the fixtures and the prompt sit under any modal layer
        const hold = c.mayAnswer ? (c.prompt?.buttons.find((b) => b.role === "hold") ?? null) : null;
        // Auto-pass's countdown, for the layers that cover the prompt (the hand's list, the inspector).
        const fill = hold && c.prompt?.countdown ? progress(c.prompt.countdown, t) : null;
        const battle = view.battle;
        if (battle && battle.key !== battleKey) {
          battleKey = battle.key;
          battleTab = null;
        }
        const room = { vw: w, vh: h, u };
        if (battle) battlePlates = plateSpots(layer);
        const battleState = battle
          ? fableStateOf(battle, view.plates.filter((p) => !p.out).map((p) => p.seat), battleTab)
          : null;
        const battleLayout = battle && battleState ? layoutFable(battle, battleState.page, {
          ...room,
          seals: [...battleState.tabs.values()].some((t) => t.seal !== null),
          plateX: (seat) => (seat === null ? null : (battlePlates[seat]?.x ?? null)),
        }) : null;
        const copyDice = new Map<number, string>();
        for (const card of [...(battleLayout?.cards ?? []), ...(battleLayout?.piles.map((p) => ({ copies: p.cards })) ?? [])]) {
          const count = card.copies.length;
          if (count < 2 || copyDice.has(count)) continue;
          const image = ports.diceImage?.(count);
          if (image) copyDice.set(count, image);
        }
        const drawLayer = (l: ChromeLayer) => {
          const style = layerStyle(l);
          switch (l) {
            case "sheet":
              return sheet ? <Sheet key="sheet" sheet={sheet} looks={view.looks} named={view.named} stack={view.stack} send={send} style={style} area={{ w, h, safe, u }} stop={c.stop} /> : null;
            case "inspector":
              return view.inspector ? (
                <Inspector key="inspector" view={view.inspector} send={send} style={style} hold={hold} fill={fill} />
              ) : null;
            case "mulligan":
              return view.mulligan && prompt ? <Mulligan key="mulligan" view={view.mulligan} prompt={prompt} now={t} send={send} style={style} /> : null;
            case "menu":
              return view.menu ? <Menu key="menu" view={view.menu} send={send} style={style} /> : null;
            case "hand":
              return view.handSheet ? (
                <HandList key="hand" view={view.handSheet} hold={hold} fill={fill} send={send} style={style} />
              ) : null;
            case "log":
              return view.logSheet ? (
                <LogSheet
                  key="log"
                  view={view.logSheet}
                  style={style}
                  onClose={() => send({ t: "dismiss" })}
                  onLosses={() => send({ t: "open", layer: "losses", card: null })}
                />
              ) : null;
            case "losses":
              return view.losses ? <LossSheet key="losses" rows={view.losses} style={style} onClose={() => send({ t: "dismiss" })} /> : null;
            case "seat":
              return view.seatFocus ? <SeatFocus key="seat" view={view.seatFocus} send={send} style={style} diceImage={ports.diceImage} /> : null;
            default:
              return null;
          }
        };
        render(
          <>
            <div class="l-base" inert={base}>
              <div inert={setOpen} style={{ display: "contents" }}>
                {view.waiting !== null ? <WaitingPrompt text={view.waiting} inset={inset} newGame={view.newGame} send={send} /> : null}
                {bar ? (
                  <Prompt
                    prompt={bar}
                    mayAnswer={c.mayAnswer}
                    now={t}
                    send={send}
                    inset={inset}
                    newGame={view.newGame}
                    stackOpen={view.stackOpen}
                    watch={view.watch}
                    recap={view.recap}
                    restore={view.restore}
                    planning={view.planning}
                  />
                ) : null}
                <GameButton send={send} />
                {view.waiting === null ? <LogStrip view={view.log} width={view.logWidth} onOpen={() => send({ t: "open", layer: "log", card: null })} /> : null}
                {view.chips.length ? (
                  <div class="l-corner">
                    <Chips chips={view.chips} send={send} />
                  </div>
                ) : null}
              </div>
              {view.sift?.prints ? <CardSet key={view.sift.group} view={view.sift} send={send} diceImage={ports.diceImage} boardCard={ports.boardCard} />
                : view.sift ? <SheetMarks view={view.sift} /> : null}
              {view.sift !== null ? <SiftBar view={view.sift} send={send} /> : null}
            </div>
            {modals.map((l) => (
              <div key={l} class="l-layer-slot" inert={under(l)}>
                {drawLayer(l)}
              </div>
            ))}
            {battle && battleState && battleLayout ? (
              <div inert={base}>
                <CombatFable key={battle.key} view={battle} page={battleState.page} layout={battleLayout} copyDice={copyDice}
                  room={room} plates={battlePlates} boardCard={ports.boardCard} send={send} />
              </div>
            ) : null}
            {view.waiting === null ? (
              <Plates plates={view.plates} open={view.seatFocus?.seat ?? null} inert={setOpen || (topModal !== null && topModal !== "seat")} send={send}
                fight={battleState?.tabs ?? null}
                onTab={(seat) => {
                  battleTab = seat;
                  ports.wake();
                }} />
            ) : null}
            <div class={view.toast !== null ? "l-toast on" : "l-toast"} role="status" aria-live="polite">
              {toast}
            </div>
          </>,
          layer,
        );
        if (battle && JSON.stringify(plateSpots(layer)) !== JSON.stringify(battlePlates)) ports.wake();
        settleFocus(view.layers, topModal ?? (view.sift?.prints ? "sift" : null));
        const counting = bar !== null && c.mayAnswer && running(bar.countdown, t);
        return { active: handActive || binding.active || counting, fault: null, ...(carried.length ? { carried } : {}) };
      } catch (e) {
        cut = true;
        handPose = () => undefined;
        return { active: false, fault: errorText(e) };
      }
    },
    dispose() {
      binding.dispose();
      handHost.removeEventListener("pointerdown", wakeOnPress, true);
      layer.removeEventListener("pointerdown", onControlDown, true);
      doc.removeEventListener("pointercancel", onControlCancel, true);
      doc.removeEventListener("pointerup", onPrintUp, true);
      layer.removeEventListener("click", onClickStart, true);
      layer.removeEventListener("click", onClickEnd);
      render(null, handHost);
      render(null, layer);
      el.remove();
    },
  };
}
