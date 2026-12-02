// Focus: one ordered stack of typed layers, top last (docs/game-client-architecture.md, "input, focus and access").
// Each entry is a layer with its subject (the inspector's card, a spread's seat, a sift's group), whether the player
// may dismiss it, and where keyboard focus returns when it goes. Play keeps owning its choice draft and whether its
// sheet may close: the stack holds a `sheet` entry while play presents a sheet, and dismissing it asks play. Pure.
//
// One rule for every way out, Escape, a tap outside (a sheet's scrim, an unclaimed tap on the table) and the ✕: the top
// layer goes. The stack layer and the mulligan are set aside rather than closed (they stand for something still true
// on the table); a set-aside layer shows a chip that restores it. The table's layers (the stack, the clash, a seat's spread, a sift)
// always sit under the chrome's (a sheet, the inspector, the mulligan, the menu, the hand's list, the log, the loss
// report): a new layer goes on top of its own tier.
import type { SeatId, TableModel } from "../model";
import type { CardId } from "../protocol";
import type { SheetFocus } from "../layout";
import type { BattleSet } from "../layout/focus";
import type { FocusLayer, FocusTop, TableLayer, TableLayerId } from "../scene/stage/types";

/** The scene's focus layers, and three of the chrome's own the scene sees as a sheet: the log ("What happened"), the
 * loss report ("What you lost") and a nameplate opened (`seat`, its subject the seat). */
export type LayerId = FocusLayer | "log" | "losses" | "seat";

export interface FocusEntry {
  readonly layer: LayerId;
  /** The inspector's card. */
  readonly card: CardId | null;
  /** A seat's spread ("lean": "See X's board"). */
  readonly seat: SeatId | null;
  /** A sift's hit group: the pile opened. */
  readonly group: string | null;
  /** A sheet's page (a pile's or a spread's, as the engine pages it), from 0. */
  readonly page: number;
  /** Escape, a tap outside or ✕ may take it down (a sheet: play says, when asked). */
  readonly dismissible: boolean;
  /** The control keyboard focus returns to when it goes (the chrome's `data-fk`), or null. */
  readonly restore: string | null;
  /** A sift play opened to choose one of its cards (a gesture that meant one of several), by that chooser's revision
   *  (play's `Controls.choosing.rev`): it goes with the gesture. */
  readonly choosing?: number;
  readonly battleSet?: BattleSet;
  /** The battle focus opened to look at a plan (my picks against each defender, an attack coming at me): nothing in it
   *  is acted on, it closes rather than being set aside, and the combat neither raises nor lowers it. */
  readonly plan?: boolean;
}

/** A Plan and a set opened from it allow inspection only. */
export const readOnlyPlan = (entry: FocusEntry | null): boolean =>
  entry?.battleSet?.readOnly === true || (entry?.layer === "clash" && entry.plan === true);

export interface FocusState {
  /** Open layers, bottom first: the last is the top. */
  readonly layers: readonly FocusEntry[];
  /** Layers set aside, each shown as a chip that restores it. */
  readonly aside: readonly FocusEntry[];
  /** The stack (its items) the stack layer last came up for: a new item brings it up again, even set aside. */
  readonly stackKey: string;
  /** The combat on the table, kept for its lifetime (`CombatMemory`); absent outside combat. */
  readonly combat?: CombatMemory;
}

/**
 * What the app keeps for one combat, from its first sight to its end (whatever its fighters or its form do meanwhile):
 * whether the battle focus is wanted, and the identity used to keep the battle's card positions.
 */
export interface CombatMemory {
  /** The combat's identity: its game, turn and Forge's combat ordinal. */
  readonly key: string;
  readonly identity: object;
  readonly wanted: boolean;
  /** Forge has shown a fight involving me in this combat. */
  readonly fighting: boolean;
}

/** The combat as `sync` hears of it each time: its identity ("" outside combat), and whether it raises the clash. */
export interface CombatSight {
  readonly key: string;
  readonly wanted: boolean;
  readonly fighting: boolean;
}

export const NO_FOCUS_STATE: FocusState = { layers: [], aside: [], stackKey: "" };

/** The table's own layers: under every chrome layer. */
const TABLE: ReadonlySet<LayerId> = new Set<LayerId>(["stack", "clash", "lean", "sift"]);
/** Dismissed, these are set aside (a chip restores them) rather than closed. */
const SET_ASIDE: ReadonlySet<LayerId> = new Set<LayerId>(["stack", "clash", "mulligan"]);

const tier = (l: LayerId): number => (TABLE.has(l) ? 0 : 1);

export function entry(layer: LayerId, more: Partial<Omit<FocusEntry, "layer">> = {}): FocusEntry {
  return { layer, card: null, seat: null, group: null, page: 0, dismissible: true, restore: null, ...more };
}

export const top = (f: FocusState): FocusEntry | null => f.layers[f.layers.length - 1] ?? null;
/** The top layer with its subject, as a key: what a dismissal would take down. The stack layer's subject is the stack
 * it came up for (a new spell replaces the open layer with one for another stack). */
export const topKey = (f: FocusState): string | null => {
  const t = top(f);
  return t ? `${t.layer}|${t.card}|${t.seat}|${t.group}${t.layer === "stack" ? `|${f.stackKey}` : ""}` : null;
};
/** The topmost table layer open (the stack, the clash, a spread, a sift): the one the scene draws the table from, whatever chrome
 * layer is over it (scene `tableFocus` of `focusTopOf`). */
export const tableTop = (f: FocusState): FocusEntry | null => f.layers.filter((e) => TABLE.has(e.layer)).at(-1) ?? null;
export const isOpen = (f: FocusState, layer: LayerId): boolean => f.layers.some((e) => e.layer === layer);
export const isAside = (f: FocusState, layer: LayerId): boolean => f.aside.some((e) => e.layer === layer);

/** Opens a layer on top of its tier (one of each layer: an open or set-aside one of the same layer is replaced). */
export function open(f: FocusState, e: FocusEntry): FocusState {
  const rest = f.layers.filter((x) => x.layer !== e.layer);
  const at = rest.findIndex((x) => tier(x.layer) > tier(e.layer));
  const layers = at < 0 ? [...rest, e] : [...rest.slice(0, at), e, ...rest.slice(at)];
  return { ...f, layers, aside: f.aside.filter((x) => x.layer !== e.layer) };
}

/** Closes a layer, open or set aside. */
export function close(f: FocusState, layer: LayerId): FocusState {
  if (!isOpen(f, layer) && !isAside(f, layer)) return f;
  return { ...f, layers: f.layers.filter((x) => x.layer !== layer), aside: f.aside.filter((x) => x.layer !== layer) };
}

/** Sets an open layer aside: it leaves the stack and its chip shows. */
export function setAside(f: FocusState, layer: LayerId): FocusState {
  const e = f.layers.find((x) => x.layer === layer);
  if (!e) return f;
  return { ...f, layers: f.layers.filter((x) => x !== e), aside: [...f.aside.filter((x) => x.layer !== layer), e] };
}

/** A chip was tapped: the layer set aside comes back on top of its tier. */
export function restore(f: FocusState, layer: LayerId): FocusState {
  const e = f.aside.find((x) => x.layer === layer);
  return e ? open(f, e) : f;
}

/** What dismissing does: the focus after it, and whether play is to be asked (the top is play's sheet). */
export interface Dismissal {
  readonly focus: FocusState;
  readonly play: boolean;
}

/** The top-layer rule: the top layer goes (set aside, for the stack and the mulligan); play's sheet asks play. With
 * nothing open, play hears it (it may have something of its own to close). A layer that may not be dismissed stays. */
export function dismiss(f: FocusState): Dismissal {
  const t = top(f);
  if (!t) return { focus: f, play: true };
  if (!t.dismissible) return { focus: f, play: false };
  if (t.layer === "sheet") return { focus: f, play: true };
  return { focus: SET_ASIDE.has(t.layer) && !t.plan ? setAside(f, t.layer) : close(f, t.layer), play: false };
}

/** The stack's identity: its items, in order. Empty when there is no stack. */
export const stackKeyOf = (model: TableModel | null): string => (model ? model.stack.map((i) => `${i.id}:${i.source ?? ""}`).join(",") : "");

/**
 * Keeps the focus in step with what it stands for. Play's sheet: an entry while play presents one, none when it does
 * not. The mulligan: while one is asked (and not answered). The stack layer comes up for every new stack (live.js
 * `stackOpen`: a new item, even set aside), and goes when the stack empties. A sift goes when its group is no longer on
 * the table (`groups`: whether the plan has a hit group of that id; absent, sifts are left alone), and its page is kept
 * to the pages its pile has (`pages`). `restore` is the control that led here.
 */
export function sync(
  f: FocusState,
  o: { sheet: boolean; mulligan: boolean; stack: string; combat?: CombatSight; groups?: (id: string) => boolean; pages?: (id: string) => number },
  restore: string | null,
): FocusState {
  let next = f;
  const sift = next.layers.find((e) => e.layer === "sift");
  if (sift && o.groups && !(sift.group !== null && o.groups(sift.group))) next = close(next, "sift");
  else if (sift && o.pages && sift.group !== null) {
    // Its pile shrank under it: the page shown is the last there is, and paging goes on from there.
    const page = Math.max(0, Math.min(o.pages(sift.group) - 1, sift.page));
    if (page !== sift.page) next = { ...next, layers: next.layers.map((e) => (e === sift ? { ...e, page } : e)) };
  }
  if (o.sheet && !isOpen(next, "sheet")) next = open(next, entry("sheet", { restore }));
  else if (!o.sheet && isOpen(next, "sheet")) next = close(next, "sheet");
  if (o.mulligan && !isOpen(next, "mulligan") && !isAside(next, "mulligan")) next = open(next, entry("mulligan"));
  else if (!o.mulligan) next = close(next, "mulligan");
  if (o.stack !== next.stackKey) {
    next = o.stack ? open({ ...next, stackKey: o.stack }, entry("stack")) : { ...close(next, "stack"), stackKey: "" };
  }
  return combatSync(next, o.combat);
}

/**
 * The combat's memory and the clash kept in step with it. A new combat (or none) starts the memory afresh and takes
 * the clash and its chip down. Within one combat the clash comes up while the
 * combat raises it and goes (not aside) while it does not; set aside, it stays aside for the rest of that combat. Under
 * the stack, since a spell cast in combat is the focus above it. A plan the player opened is theirs: it stays until they
 * close it, or until the combat raises the focus for real, which takes its place.
 */
function combatSync(f: FocusState, c: CombatSight | undefined): FocusState {
  const sight = c && c.key ? c : null;
  let next = f;
  const prior = next.combat;
  const learningOrdinal = sight?.fighting && prior?.wanted && !prior.fighting &&
    prior.key.endsWith("|0") && sight.key.startsWith(prior.key.slice(0, -1));
  if (learningOrdinal) next = { ...next, combat: { ...sight, identity: prior.identity } };
  else if ((sight?.key ?? "") !== (prior?.key ?? "")) {
    const { combat: _, ...rest } = close(next, "clash");
    void _;
    next = sight ? { ...rest, combat: { ...sight, identity: {} } } : rest;
  }
  const mem = next.combat;
  if (!sight || !mem) return next;
  if (sight.wanted !== mem.wanted || sight.fighting !== mem.fighting) next = { ...next, combat: { ...mem, ...sight } };
  const plan = next.layers.some((e) => e.layer === "clash" && e.plan);
  const up = isOpen(next, "clash") && !plan, aside = isAside(next, "clash");
  if (sight.wanted && !up && !aside) {
    next = open(next, entry("clash"));
    if (isOpen(next, "stack")) next = open(next, next.layers.find((e) => e.layer === "stack")!);
  } else if (!sight.wanted && up) next = close(next, "clash");
  return next;
}

/** A sheet past its first page says which; every other layer has none. */
const siftPage = (e: FocusEntry): { page?: number } => ((e.layer === "sift" || e.layer === "lean") && e.page > 0 ? { page: e.page } : {});

/** The sheet a table layer shows (a pile opened, a seat's spread), its page and the chooser it serves; null for others. */
export function sheetFocusOf(e: FocusEntry | null): { focus: SheetFocus; page: number; choosing: number | null } | null {
  if (e?.layer === "sift" && e.group !== null) return { focus: { kind: "pile", group: e.group, ...(e.battleSet ? { battle: e.battleSet } : {}) }, page: e.page, choosing: e.choosing ?? null };
  if (e?.layer === "lean" && e.seat !== null) return { focus: { kind: "spread", seat: e.seat }, page: e.page, choosing: null };
  return null;
}

/** What the scene is handed: the top entry and its subject (the log and the loss report are sheets to it), and every
 * table layer open, bottom first, whatever chrome layer is over them (the topmost decides how the table looks). */
export function focusTopOf(f: FocusState): FocusTop {
  const table: TableLayer[] = f.layers
    .filter((e) => TABLE.has(e.layer))
    .map((e) => ({ layer: e.layer as TableLayerId, seat: e.seat, group: e.group, ...siftPage(e) }));
  const t = top(f);
  if (!t) return { layer: null, seat: null, group: null, card: null, table };
  const layer = t.layer === "log" || t.layer === "losses" || t.layer === "seat" ? "sheet" : t.layer;
  return { layer, seat: t.seat, group: t.group, card: t.card, ...siftPage(t), table };
}
