// describe: the plan, the cues and the focus in, every piece's target out: its pose and look, a structural `form` key
// (rebuild when it changes) and a cheap `mods` key (patched in place). Every card in the model is drawn or counted by
// exactly one piece. Pure. The looks are old h.js `targets` (dims for the stack and the turn; a chosen card
// lifted) and `pieceSig`/`plateSig` (what rebuilds and what is patched). The table's focus layers move pieces from where
// the plan put them (keeping that pose as `base`, which taps are measured from): the stack as the focus stands large in
// the middle (the plan's `stackUp`), and a pile opened or a seat's spread lays its cards on a sheet brought nearer, over a
// shade (layout `sheetOf`, the arrangement engine's focus containers).
import { abilityText, entryText, isLand, isTreasure, sweepHarms, sweeps } from "../../model";
import type { Card, SeatId, TableModel } from "../../model";
import type { CardId } from "../../protocol";
import { combatLanes, designUnit, engineCombat, mergeCombat, sheetOf } from "../../layout";
import type { SheetFocus, TablePlan, Unit } from "../../layout";
import { arrCardOf } from "../../layout/arrange";
import type { BoardCues, Mark } from "../../play";
import { canonical, faceKey, materials, shortName } from "../../theme";
import type { FaceSpec } from "../../theme";
import { DIM } from "./motion";
import { LabelLayout } from "./labels";
import type { LabelAsk, Measure } from "./labels";
import { chipsOf, colourOf, faceOfCard, inkOf, placeOf, plateOf, strongest } from "./faces";
import { pagePose, platePose, poseQuad, screenPose, square, stackPose, unitPose } from "./poses";
import { LOOK, tableFocus } from "./types";
import type { Aim, Description, Draw, FocusTop, HighlightLook, HighlightRequest, HighlightTone, Lane, Look, Piece, Pose, WellLook } from "./types";

const HIGHLIGHT = materials.highlight;
const SHADE = materials.shade;

export interface DescribeInput {
  readonly model: TableModel;
  readonly plan: TablePlan;
  readonly cues: BoardCues;
  readonly focus: FocusTop;
  /** The hit group under a mouse pointer. */
  readonly hover: string | null;
  /** The labels' text widths (the sign's font measured); an estimate without one. */
  readonly measure?: Measure;
  /** Cards the app steps out of the light (choosing targets). */
  readonly highlight?: HighlightRequest | null;
  /** What another player has just put onto the battlefield. */
  readonly news?: readonly CardId[];
}

/** The hover lift: a card under the pointer comes up off its page (a guess; the old client peeked in HTML instead). */
const HOVER_LIFT = 0.06;
/** How high over the table a sheet's shade stands: over everything else on the table, under the sheet's cards. */
const SCRIM_HEIGHT = 8;
/** The shade a sheet lays over the table (live.js `laySift`, which the old client ran: 0.32 of near-black). */
export const SIFT_SHADE = 0.32;

export function describe(input: DescribeInput, labels = new LabelLayout(input.plan, input.measure)): Description {
  const { model, plan, cues, focus } = input;
  const me = model.viewer.perspective;
  const pieces = new Map<string, Piece>();
  const home = new Map<CardId, string>();
  // What a pending sweep would harm is in danger as plainly as a target is (h.js `swept`): the blood band and the sigil.
  const sweepers = model.stack.filter((it) => sweepHarms(entryText(it, model), it.controller) !== null);
  const ownTarget = (id: CardId): boolean => !!input.highlight?.cards.has(id) && model.cards.get(id)?.controller === me;
  const markOf = (id: CardId): Mark | undefined => {
    if (battle) return cues.combatOptions?.has(id) ? "option" : ownTarget(id) ? cues.marks.cards.get(id) : undefined;
    const m = cues.marks.cards.get(id);
    if (m || !sweepers.length) return m;
    const c = model.cards.get(id);
    return c && c.zone === "battlefield" && sweepers.some((it) => sweeps(it, model, c)) ? "danger" : undefined;
  };
  const put = (p: Piece): void => {
    pieces.set(p.id, p);
    for (const id of p.members) if (!home.has(id)) home.set(id, p.id);
  };

  // The table follows its topmost open layer, even under a chrome layer (a sheet over the stack keeps it dimmed).
  const table = tableFocus(focus);
  const battle = table?.layer === "clash" || (table?.layer === "stack" && (focus.table ?? []).some((layer) => layer.layer === "clash"));
  const committed = new Set([
    ...(plan.combat?.attacks.map((a) => a.attacker) ?? []),
    ...(plan.combat?.blocks.map((b) => b.blocker) ?? []),
  ]);
  const stackUp = table?.layer === "stack" && model.stack.length > 0 && !battle;
  const softSeat = model.active !== null && model.active !== me ? model.active : null;
  // A sheet up: a pile opened, or a seat's spread ("See X's board").
  const sheet: SheetFocus | null =
    table?.layer === "sift" && table.group !== null ? { kind: "pile", group: table.group } : table?.layer === "lean" && table.seat !== null ? { kind: "spread", seat: table.seat } : null;
  /** How far a seat's things dim (h.js `dimTo`), or 0. Under the stack's scrim nothing dims again. */
  const dimOf = (seat: SeatId): number => {
    if (stackUp) return 0;
    if (softSeat && seat !== softSeat && seat !== me) return DIM.soft;
    return 0;
  };
  // `tapped`: turned for tapped (a quarter), or by how much (an arranged unit's turn: a quarter, a notch).
  const lookOf = (fade: number, mark: Mark | null, hovered: boolean, tapped: boolean | number): Look => ({
    ...LOOK,
    fade,
    lift: (mark === "selected" ? DIM.selectedLift : 0) + (hovered ? HOVER_LIFT : 0),
    tap: typeof tapped === "number" ? tapped : tapped ? 1 : 0,
    glow: mark ? 1 : 0,
  });

  for (const [seat, sp] of plan.seats) {
    const mine = seat === me;
    const place = placeOf(model, seat);
    // The page (h.js floors): lit on its turn or focus, in shadow out of it, dimmer under the stack.
    const page = sp.fixtures.page;
    const lit = softSeat ? softSeat === seat : mine && model.active === me;
    const tone = lit ? 1.1 : 1;
    const pageDraw: Draw = { t: "page", place, mine, seed: 7 + seat.length * 131 + seat.charCodeAt(0), turn: model.active === seat };
    put({
      id: `page:${seat}`,
      kind: "page",
      seat,
      members: [],
      face: null,
      pose: pagePose(page),
      look: { ...LOOK, fade: 1 - tone / 1.1, w: page.w, d: page.d },
      form: `page|${seat}|${place}|${mine}`,
      mods: `${pageDraw.turn}`,
      mark: null,
      draw: pageDraw,
      needsMembers: false,
    });

    const rows = mine ? wellRows(sp.units) : new Map<string, { alt: boolean; small: boolean }>();
    for (const u of sp.units) {
      const spent = battle && mine && u.members.every((id) => committed.has(id) && !ownTarget(id));
      const piece = unitPiece(input, labels, seat, u, mine, spent ? SHADE.committed : dimOf(seat), lookOf, markOf, rows.get(u.id));
      put({ ...piece, ...(u.fighting ? { fight: true } : {}) });
    }

    const plateMark = cues.marks.seats.get(seat) ?? null;
    const spec = plateOf(model, seat, plateMark);
    // The command zone (a waiting commander, a partner) is shown by its nameplate (its portrait); it is counted there.
    const command = model.zone(seat, "command");
    put({
      id: `plate:${seat}`,
      kind: "plate",
      seat,
      members: command,
      face: null,
      pose: platePose(sp.fixtures.plate),
      // The nameplate is the chrome's now (chrome/plates.tsx): this piece is not drawn, but stays as the place a player's
      // arcs and lanes land on.
      look: { ...LOOK, glow: plateMark ? 1 : 0, alpha: 0 },
      form: `plate|${seat}`,
      mods: canonical(spec) + (plateMark ?? ""),
      mark: plateMark,
      draw: { t: "plate", spec },
      needsMembers: false,
    });

    // A hand is the chrome's (mine) or a count on the plate (theirs, never visible): counted, never drawn here.
    const hand = model.zone(seat, "hand");
    if (hand.length)
      put({
        id: `hand:${seat}`,
        kind: "hidden",
        seat,
        members: hand,
        face: null,
        pose: platePose(sp.fixtures.plate),
        look: LOOK,
        form: "hidden",
        mods: "",
        mark: null,
        draw: { t: "hidden" },
        needsMembers: false,
      });
  }

  // The stack, top first: as layout set it aside, or large in the middle while it is the table's focus.
  (battle ? [] : plan.stack).forEach((entry, i) => {
    const item = model.stack.find((s) => String(s.id) === entry.key);
    if (!item) return;
    const src = item.source === null ? undefined : model.cards.get(item.source);
    const members = src && src.zone === "stack" ? [src.id] : [];
    const mark = src ? (markOf(src.id) ?? null) : null;
    const face = src ? faceOfCard(model, src, mark) : null;
    const seat = item.controller;
    const rest: Pose = stackPose(plan.projector, entry.quad, i);
    const upQuad = stackUp ? plan.stackUp[i]?.quad : undefined;
    const up = !!upQuad;
    const colours = src ? (src.face.colors.length ? src.face.colors : src.face.produces) : [];
    put({
      id: `stack:${entry.key}`,
      kind: "stack",
      seat,
      members,
      face: src?.id ?? null,
      pose: upQuad ? stackPose(plan.projector, upQuad, i, true) : rest,
      ...(upQuad ? { base: rest } : {}),
      look: { ...LOOK, glow: mark ? 1 : 0 },
      form: `stack|${entry.key}|${src?.id ?? ""}`,
      mods: (face ? faceKey(face) : "") + (mark ?? "") + (up ? "|up" : ""),
      mark,
      draw: {
        t: "stack",
        tag: item.spell ? String(seat ?? "") : "Ability",
        colour: colourOf(model, seat),
        ability: !item.spell,
        colours,
        up,
        // (Set aside a card stands 0.75 of the middle's size: as the focus its tag stays the middle's.)
        tagScale: upQuad ? Math.min(1, quadHeight(entry.quad) / 0.75 / quadHeight(upQuad)) : 1,
        img: src && !src.faceDown ? src.face.img : null,
        slip: !item.spell && src ? abilityText(item.text, src.face.name) || null : null,
      },
      needsMembers: members.length > 0,
    });
  });

  // A sheet: the pile's or the seat's cards laid out nearer over a shade, each flying out of where it rests (the view
  // draws them over the table, whatever their depth: three/cards.ts).
  if (sheet) for (const p of sheetPieces(model, plan, sheet, table?.page ?? 0, markOf)) pieces.set(p.id, p);

  // Attackers declared on the board (play's `declare` cues): a partial focus of the table itself, while nothing else has it.
  const declare = !sheet && !battle && !stackUp ? (cues.declare ?? null) : null;
  // While a sheet is up the stack is set aside, and its arcs with it.
  const aims = sheet ? [] : [...aimsOf(model, pieces, home, stackUp), ...(declare ? beamsOf(input, pieces, home) : [])];
  // Every pile's title, sized on screen and placed so none meets another label or another card's name or stats; a title
  // with no room gives way to the count chip (labels.ts).
  const asks: LabelAsk[] = [];
  for (const p of pieces.values()) {
    if (p.draw.t !== "unit" || !p.draw.title || p.draw.well) continue;
    const m = /^(.*?)\s*(\d+)$/.exec(p.draw.title);
    if (m) {
      const name = m[1] || (new Set(p.members.map((id) => model.cards.get(id)?.face.name)).size > 1 ? "Mixed" : "");
      asks.push({ id: p.id, seat: p.seat, mine: p.seat === me, name, count: +m[2]!, tap: p.draw.tapNote });
    }
  }
  const labelled = labels.place(asks);
  for (const a of asks) {
    const p = pieces.get(a.id)!, d = p.draw as Extract<Draw, { t: "unit" }>, l = labelled.get(a.id) ?? null;
    pieces.set(a.id, { ...p, draw: { ...d, label: l }, mods: `${p.mods}#${l ? `${l.name}|${l.px}|${l.slide}` : "chip"}` });
  }

  // A highlight lays one scrim over the table and steps what it holds out of the light, each in its own place (one dim,
  // never a second one per piece): the stack as the focus, its cards and what they aim at; else what the app asked for.
  const lit = highlightOf(input, pieces, home, aims, stackUp, me);
  const highlight = lit.highlight;
  let look = lit.look;
  const above = new Set(highlight.keys());
  if (battle) {
    for (const [card, id] of home) if (cues.combatOptions?.has(card) || ownTarget(card)) above.add(id);
  }
  if (declare) {
    // What may attack, is picked up or is assigned keeps its colour where it stands (its rim says which); what may be
    // attacked is ringed in gilt, and what else has a play here in the pale light, so the two never read as one.
    const stand = (id: CardId): string | undefined => {
      const at = home.get(id);
      return at && pieces.get(at)?.kind === "unit" ? at : undefined;
    };
    for (const id of [...declare.free, ...declare.held, ...(cues.combat?.attacks.map((a) => a.attacker) ?? [])]) {
      const at = stand(id);
      if (at) above.add(at);
    }
    for (const [ids, tone] of [[declare.acts, "act"], [declare.targets.cards, "spell"]] as const)
      for (const id of ids) {
        const at = stand(id);
        if (at && !highlight.has(at)) highlight.set(at, tone);
      }
    for (const a of cues.combat?.attacks ?? []) {
      const at = "card" in a.defender ? stand(a.defender.card) : undefined;
      if (at && !highlight.has(at)) highlight.set(at, "spell");
    }
    for (const at of highlight.keys()) above.add(at);
    look ??= { ...HIGHLIGHT.declare };
  }
  return {
    pieces,
    home,
    // (my own picks are arcs, as a spell's aim is, until they are declared; the engine's combat keeps its lanes)
    lanes: sheet || battle ? [] : lanesOf(model, plan, declare ? { ...cues, combat: null } : cues, pieces),
    aims,
    tableTone: sheet ? DIM.table : 1,
    scrim: Math.max(look ? look.dim : 0, battle ? SHADE.battle : 0),
    above,
    highlight,
    highlightLook: look,
    perspective: me,
  };
}

/**
 * What steps out of the light, and how. The stack as the focus: its spells in gold, and what they aim at in its
 * meaning (blood where another's spell aims at what is mine, ember where mine aims, gold between others). Otherwise the
 * cards the app asked for, at the piece that draws each; nothing while a sheet has the table.
 */
function highlightOf(
  input: DescribeInput,
  pieces: ReadonlyMap<string, Piece>,
  home: ReadonlyMap<CardId, string>,
  aims: readonly Aim[],
  stackUp: boolean,
  me: SeatId,
): { highlight: Map<string, HighlightTone>; look: HighlightLook | null } {
  const highlight = new Map<string, HighlightTone>();
  if (stackUp) {
    for (const id of pieces.keys()) if (id.startsWith("stack:")) highlight.set(id, "spell");
    for (const a of aims) {
      const by = pieces.get(a.from)?.seat ?? null,
        at = pieces.get(a.to)?.seat ?? null;
      highlight.set(a.to, a.onto === "spell" ? "spell" : by !== me && at === me ? "threat" : by === me ? "mine" : "spell");
    }
    return { highlight, look: { ...HIGHLIGHT.stack } };
  }
  const ask = input.highlight;
  if (!ask || !ask.cards.size || tableFocus(input.focus)) return { highlight, look: null };
  for (const [card, tone] of ask.cards) {
    const id = home.get(card);
    if (id && pieces.get(id)?.kind !== "hidden") highlight.set(id, tone);
  }
  return highlight.size ? { highlight, look: { ...HIGHLIGHT.target, ...ask.look } } : { highlight, look: null };
}

const quadHeight = (q: readonly { readonly y: number }[]): number => Math.max(...q.map((p) => p.y)) - Math.min(...q.map((p) => p.y));

/** A sheet's pieces: the shade, and one page of its cards (layout `sheetOf`), each flying out of where it rests. */
function sheetPieces(model: TableModel, plan: TablePlan, focus: SheetFocus, page: number, markOf: (id: CardId) => Mark | undefined = () => undefined): Piece[] {
  const sh = sheetOf(model, plan, focus, page);
  if (!sh || !sh.places.length) return [];
  const proj = plan.projector, gap = 12 * designUnit(plan.viewport);
  const back = { left: sh.box.left - gap, top: sh.box.top - gap, right: sh.box.right + gap, bottom: sh.box.bottom + gap };
  const screen = { rect: { left: 0, top: 0, right: plan.viewport.w, bottom: plan.viewport.h }, rotation: 0, scale: 1 };
  const out: Piece[] = [
    {
      id: "sift:scrim",
      kind: "sift",
      seat: null,
      members: [],
      face: null,
      pose: screenPose(proj, screen, SCRIM_HEIGHT),
      look: { ...LOOK, alpha: SIFT_SHADE },
      form: "sift|scrim",
      mods: `${back.left.toFixed(1)},${back.top.toFixed(1)},${back.right.toFixed(1)},${back.bottom.toFixed(1)}`,
      mark: null,
      draw: { t: "scrim", back, screen: { w: plan.viewport.w, h: plan.viewport.h } },
      needsMembers: false,
    },
  ];
  const targets = new Map(sh.targets.map((t) => [t.piece, t]));
  for (const pl of sh.places) {
    // (a tap reaches the engine's target for the place: its region and the cards it stands for)
    const target = targets.get(pl.key)!;
    // (each card keeps what the decision says of it: an option, chosen, in danger, or nothing; a stack, its strongest)
    const mark = strongest(pl.cards.map(markOf));
    const tapped = pl.turn === "notch";
    out.push({
      id: `sift:${pl.top}`,
      kind: "sift",
      seat: sh.seat,
      members: [],
      face: pl.top,
      // Square to the camera at the table's one mesh size, carried nearer: its size on screen is its distance's.
      pose: { pos: pl.mid, ...square(proj), s: sh.scale },
      look: { ...LOOK, tap: tapped ? 1 : 0, glow: mark ? 1 : 0 },
      form: `sift|${pl.top}`,
      mods: `${pl.turn}#${mark ?? ""}`,
      mark,
      draw: { t: "sift", card: pl.top, tapped, from: focus.kind === "pile" ? focus.group : (sh.from.get(pl.top) ?? `plate:${sh.seat}`), members: target.members, region: target.region },
      needsMembers: false,
    });
  }
  return out;
}

/**
 * My attack as it is declared on the board, in the arc a spell aims with: one from each attacker's piece to what it
 * attacks (a pile sending several at one target shows one arc), and a short raised arc over each creature picked up and
 * not yet aimed. (The arc of a creature being dragged is the stage's: it follows the finger between descriptions.)
 */
function beamsOf(input: DescribeInput, pieces: ReadonlyMap<string, Piece>, home: ReadonlyMap<CardId, string>): Aim[] {
  const { model, cues } = input;
  const out = new Map<string, Aim>();
  const colours = (id: CardId): readonly string[] => {
    const c = model.cards.get(id);
    return c ? (c.face.colors.length ? c.face.colors : c.face.produces) : [];
  };
  const from = (id: CardId): string | undefined => {
    const at = home.get(id);
    return at && pieces.get(at)?.kind === "unit" ? at : undefined;
  };
  const landing = (to: { readonly seat: SeatId } | { readonly card: CardId }): { to: string; onto: Aim["onto"] } | null => {
    const at = "seat" in to ? `plate:${to.seat}` : home.get(to.card);
    return at && pieces.has(at) && pieces.get(at)!.kind !== "hidden" ? { to: at, onto: "seat" in to ? "plate" : "card" } : null;
  };
  for (const a of cues.combat?.attacks ?? []) {
    const f = from(a.attacker), l = landing(a.defender);
    if (!f || !l) continue;
    const id = `beam:${f}>${l.to}`;
    if (!out.has(id)) out.set(id, { id, from: f, ...l, colours: colours(a.attacker), faint: false, live: true });
  }
  for (const card of cues.declare?.held ?? []) {
    const f = from(card);
    if (!f) continue;
    // Under a mouse the arc leans to the target it hovers; a finger has no hover, so it stands raised over its creature.
    const over = input.hover ? targetUnder(input, pieces, input.hover) : null;
    const l = over ? landing(over) : null;
    const id = `beam:${f}>${l ? l.to : "up"}`;
    if (!out.has(id)) out.set(id, { id, from: f, to: l?.to ?? f, onto: l?.onto ?? "card", colours: colours(card), faint: true, live: true, ...(l ? {} : { raised: true }) });
  }
  return [...out.values()];
}

/** What the hovered hit group is that the creatures picked up can attack: a seat's plate, or a target's piece. */
function targetUnder(input: DescribeInput, pieces: ReadonlyMap<string, Piece>, group: string): { readonly seat: SeatId } | { readonly card: CardId } | null {
  const d = input.cues.declare;
  const p = pieces.get(group);
  if (!d || !p) return null;
  if (p.kind === "plate") return p.seat !== null && d.targets.seats.has(p.seat) ? { seat: p.seat } : null;
  const card = p.members.find((id) => d.targets.cards.has(id));
  return card === undefined ? null : { card };
}

/** Each stack item's aim at each thing it targets that is drawn: a card's piece, a seat's plaque, a spell on the stack.
 * Faint under the top, and every one while the stack is set aside. */
function aimsOf(model: TableModel, pieces: ReadonlyMap<string, Piece>, home: ReadonlyMap<CardId, string>, up: boolean): Aim[] {
  const out: Aim[] = [];
  const top = model.stack[model.stack.length - 1];
  for (const it of model.stack) {
    const from = `stack:${it.id}`;
    if (!pieces.has(from)) continue;
    const src = it.source === null ? undefined : model.cards.get(it.source);
    const colours = src ? (src.face.colors.length ? src.face.colors : src.face.produces) : [];
    for (const [j, target] of it.abilityTargets.entries()) {
      const to = `stack:${target}`;
      if (pieces.has(to)) out.push({ id: `aim:${it.id}:ability:${j}`, from, to, onto: "spell", colours, faint: it !== top || !up });
    }
    it.targets.forEach((t, j) => {
      let to: string | undefined, onto: Aim["onto"] = "card";
      if ("seat" in t) {
        to = `plate:${t.seat}`;
        onto = "plate";
      } else {
        // (A card is the spell only while that card is on the stack; an ability's card is its source, on the table.)
        const spell = model.stack.find((x) => x !== it && x.spell && x.source === t.card);
        if (spell && model.cards.get(t.card)?.zone === "stack") {
          to = `stack:${spell.id}`;
          onto = "spell";
        } else to = home.get(t.card);
      }
      if (!to || !pieces.has(to) || pieces.get(to)!.kind === "hidden") return;
      out.push({ id: `aim:${it.id}:${j}`, from, to, onto, colours, faint: it !== top || !up });
    });
  }
  return out;
}

function unitPiece(
  input: DescribeInput,
  labels: LabelLayout,
  seat: SeatId,
  u: Unit,
  mine: boolean,
  fade: number,
  lookOf: (fade: number, mark: Mark | null, hovered: boolean, tapped: boolean | number) => Look,
  markOf: (id: CardId) => Mark | undefined,
  row: { alt: boolean; small: boolean } = { alt: false, small: false },
): Piece {
  const { model, plan } = input;
  const members = [...u.members, ...u.dressing];
  // The moment's light: what it leaves out goes a little darker (never darker than a dim already is).
  const declare = input.cues.declare;
  const decisionLight = u.members.some((id) => (input.cues.combatOptions?.has(id) || declare?.free.has(id)) && markOf(id) === "option");
  const picked = declare ? u.members.filter((id) => declare.held.includes(id)).length : 0;
  const dim = decisionLight ? 0 : u.light === "down" && !u.fighting ? Math.max(fade, DIM.down) : fade;
  const news = !!input.news?.some((id) => u.members.includes(id) || u.dressing.includes(id));
  const top = model.cards.get(u.top);
  const mark = strongest(u.members.map(markOf));
  const pose = unitPose(plan.projector, u.placement, u.tapped);
  const small = isSmall(plan, pose);
  const face = top ? faceOfCard(model, top, mark, small) : null;
  const chips = top ? chipsOf(top) : [];
  const looked = u.kind === "well" ? wellLook(model, u, mine) : null;
  const well = looked ? { ...looked, sign: looked.theirs ? looked.sign : labels.well(u.id, looked.sign), ...row } : null;
  const dressed = u.dressing
    .map((id) => model.cards.get(id))
    .filter((c): c is Card => !!c)
    .map((c) => ({ card: c.id, face: faceOfCard(model, c) }));
  const { copies, tapNote, tapped, mixed } = copiesOf(model, u, small);
  // A pile of a creature's copies is titled by its name and count, so a count of bodies never reads as a counter's chip.
  const title = u.title ?? (u.role === "creature" && u.members.length > 1 && top ? `${shortName(top.face.name)} ${u.members.length}` : null);
  const draw: Draw = {
    t: "unit",
    unit: u.kind,
    posture: u.placement.posture,
    token: top?.token ?? false,
    title,
    sub: title && u.kind !== "well" ? pileSub(model, u, title) : null,
    mixed,
    mine,
    chips,
    dressed,
    colours: well ? well.colours : top ? top.face.colors : [],
    well,
    copies,
    tapNote,
    tapped,
    label: null,
    seatColour: colourOf(model, seat),
    picked,
    seed: u.members[0] ?? 0,
    sick: !!top && top.sick && model.active === seat,
    // A pile with an option or a danger inside it signals it, or what the engine finds hidden there that answers the
    // moment; a card another player has just put down is news, alone or in a pile, and the lamp is on it.
    // (a lone card's own mark is on its face; what it carries, an offered or aimed attachment, is the engine's cue)
    cue: (u.members.length > 1 && mark === "option" ? "act" : u.members.length > 1 && mark === "danger" ? "threat" : (u.cue ?? null)) ?? (news ? "news" : null),
    light: u.fighting ? null : (u.light ?? (news ? "forward" : null)),
  };
  return {
    id: u.id,
    kind: "unit",
    seat,
    members,
    face: u.top,
    pose,
    look: { ...lookOf(dim, mark, input.hover === u.id, u.turn !== undefined && !u.fighting ? u.turn : u.tapped), glow: mark || draw.light === "forward" ? 1 : 0 },
    form: `unit|${u.kind}|${u.placement.posture}|${u.top}|${draw.token}|${u.title !== null}`,
    // Everything its tab says is here (the title shown, its second line, whether it is mixed): the view repaints on this.
    mods: [face ? faceKey(face) : "", draw.title ?? "", tapNote ?? "", tapped, copies.map((c) => (c.face ? faceKey(c.face) : "") + c.tapped).join(","), draw.sub ?? "", draw.mixed, chips.map((c) => canonical(c)).join(","), mark ?? "", well ? canonical(well) : "", dressed.map((d) => faceKey(d.face)).join(","), draw.sick, draw.cue ?? "", draw.light ?? "", picked].join("#"),
    mark,
    small,
    draw,
    needsMembers: true,
  };
}

/**
 * A card narrower than this on screen (CSS px) wears its small face: one word, one figure or one glyph. It is the 44 px
 * floor itself (a little over, for rounding): anything drawn larger keeps its name and art.
 */
export const SMALL_FACE_PX = 46;
function isSmall(plan: DescribeInput["plan"], pose: Pose): boolean {
  const q = poseQuad(plan.projector, pose);
  return Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y) < SMALL_FACE_PX;
}

/** How many copies a pile draws (a well's short stack: four). */
export const PILE_COPIES = { pile: 3, well: 4 } as const;

/**
 * Of `k` copies drawn for `n` members with `t` tapped, how many are drawn tapped: none for none, every one for all, else
 * the share, at least one and leaving one ready. Up to three members this is exact.
 */
export function tappedCopies(k: number, n: number, t: number): number {
  if (t === 0 || n === 0) return 0;
  return Math.max(1, Math.min(t === n ? k : k - 1, Math.round((k * t) / n)));
}

/** The copies a unit draws, ready first, each tapped one a tapped member's face; and its tapped count where inexact. */
function copiesOf(model: TableModel, u: Unit, small = false): { copies: { face: FaceSpec | null; tapped: boolean }[]; tapNote: string | null; tapped: number; mixed: boolean } {
  const cs = u.members.map((id) => model.cards.get(id)).filter((c): c is Card => !!c);
  const n = cs.length, k = Math.max(1, Math.min(n, u.kind === "well" ? PILE_COPIES.well : PILE_COPIES.pile));
  const tapped = cs.filter((c) => c.tapped), t = tapped.length, kt = tappedCopies(k, n, t);
  const keys = new Map(u.mixed ? cs.map((c) => [c.id, arrCardOf(c).lookKey]) : []);
  const mixed = u.kind === "summary" || new Set(keys.values()).size > 1;
  // Put distinct faces first so the exposed edges belong to the cards the pile actually holds.
  const distinct = (cards: Card[]): Card[] => {
    if (!mixed) return cards;
    const seen = new Set<string>();
    const first: Card[] = [], rest: Card[] = [];
    for (const c of cards) {
      const key = keys.get(c.id)!;
      (seen.has(key) ? rest : first).push(c);
      seen.add(key);
    }
    return [...first, ...rest];
  };
  const ready = distinct(cs.filter((c) => !c.tapped));
  const copies = [
    ...ready.slice(0, k - kt).map((c, i) => ({ face: mixed && i > 0 ? faceOfCard(model, c, null, small) : null, tapped: false })),
    ...distinct(tapped).slice(0, kt).map((c) => ({ face: faceOfCard(model, c, null, small), tapped: true })),
  ];
  return { copies, tapNote: t > 0 && n > k && u.kind !== "well" ? `↷${t}` : null, tapped: t, mixed };
}

/**
 * A pile's second line. A mixed pile of noncreatures: what it holds by kind, most first ("Artifact 4 · Equipment 2",
 * h.js `kindLine`). Creatures (h.js `tabSub`): where it holds unlike cards, its largest groups by name ("Elemental 8 · Cat
 * Beast 6", or "5 kinds" where nothing repeats); and where some are tapped and some not, how many are tapped.
 */
function pileSub(model: TableModel, u: Unit, title: string): string | null {
  const cs = u.members.map((id) => model.cards.get(id)).filter((c): c is Card => !!c);
  if (u.role !== "creature") {
    if (!u.mixed) return null;
    const kind = (c: Card): string => {
      const t = c.face.type;
      if (/Equipment/.test(t)) return "Equipment";
      if (/\bAura\b/.test(t)) return "Aura";
      return t.split(/\s[—-]\s/)[0]!.replace(/Legendary|Snow|Basic|Token|Kindred|Tribal/g, "").trim().split(" ").pop() ?? "";
    };
    const by = new Map<string, number>();
    for (const c of cs) by.set(kind(c), (by.get(kind(c)) ?? 0) + 1);
    return by.size > 1 ? [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${n}`).join(" · ") : null;
  }
  const tapped = cs.filter((c) => c.tapped).length, by = new Map<string, Card[]>();
  if (title) for (const c of cs) by.set(c.face.name, [...(by.get(c.face.name) ?? []), c]);
  const groups = [...by.values()].filter((g) => g.length > 1).sort((a, b) => b.length - a.length).slice(0, 2).map((g) => `${shortName(g[0]!.face.name)} ${g.length}`);
  const kinds = by.size > 1 ? (groups.length ? groups.join(" · ") : `${by.size} kinds`) : null;
  // (How many are tapped the copies show, and the title's ↷ where they cannot.)
  void tapped;
  return kinds;
}

/** The mana a source makes (h.js `manaOf`): the catalog's `produces`, else its own colours. */
const manaOf = (c: Card): readonly string[] => (c.face.produces.length ? c.face.produces : c.face.colors);

/**
 * A well's colours (h.js `wellColors`): what its sources make, weighted, so a basin of Plains is white even beside a
 * Treasure that could be anything. A source of any colour shows its own colour, never a spray of all five; the one or
 * two strongest win.
 */
function wellColours(cards: readonly Card[]): string[] {
  const w = new Map<string, number>();
  for (const c of cards) {
    let ms = manaOf(c);
    if (ms.length >= 5) ms = c.face.colors.length && c.face.colors.length < 5 ? c.face.colors : ["C"];
    for (const k of ms) w.set(k, (w.get(k) ?? 0) + 1 / ms.length);
  }
  const ks = [...w.keys()].sort((a, b) => w.get(b)! - w.get(a)! || (a < b ? -1 : 1));
  return ks.length ? ks.filter((k) => w.get(k)! >= w.get(ks[0]!)! * 0.5).slice(0, 2) : ["C"];
}

/**
 * A well's sign (h.js `buildBoard`): mine say what they hold and how many are tapped ("Mountain ×4" over "1 tapped");
 * theirs is one well signed with its count of lands, and what else makes their mana under it ("+ 1 mana rock").
 */
function wellLook(model: TableModel, u: Unit, mine: boolean): Omit<WellLook, "alt" | "small"> {
  const cards = u.members.map((id) => model.cards.get(id)).filter((c): c is Card => !!c);
  const n = cards.length,
    tapped = cards.filter((c) => c.tapped).length;
  const colours = wellColours(cards),
    spent = n > 0 && tapped === n,
    shown = Math.min(n, 4);
  // Theirs, and the one well of all my mana (my row still full): its lands, what else it holds, and (mine) how many are
  // tapped.
  if (!u.title && (!mine || u.mixed)) {
    const lands = cards.filter(isLand).length,
      tr = cards.filter(isTreasure).length,
      rocks = n - lands - tr;
    const more = [rocks ? `${rocks}${tr ? "" : " mana"} rock${rocks > 1 ? "s" : ""}` : "", tr ? `${tr} Treasure${tr > 1 ? "s" : ""}` : ""].filter(Boolean);
    const sub = [more.length ? `+ ${more.join(" · ")}` : "", mine && tapped ? `${tapped} tapped` : ""].filter(Boolean).join(" · ");
    return { sign: `Lands ${lands}`, sub: sub || null, colours, spent, shown, theirs: !mine };
  }
  const rep = model.cards.get(u.top);
  const sign = u.title ?? `${shortName(rep?.face.name ?? "")}${n > 1 ? ` ×${n}` : ""}`;
  return { sign, sub: tapped ? (n > 1 ? `${tapped} tapped` : "tapped") : null, colours, spent, shown, theirs: false };
}

/** My wells by row (h.js `rowsOf(plan.L)`): neighbours' signs alternate near and far; a row of more than 5, smaller. */
function wellRows(units: readonly Unit[]): Map<string, { alt: boolean; small: boolean }> {
  const out = new Map<string, { alt: boolean; small: boolean }>();
  const byRow = new Map<string, Unit[]>();
  for (const u of units) if (u.kind === "well") {
    const k = u.placement.pos.z.toFixed(2);
    byRow.set(k, [...(byRow.get(k) ?? []), u]);
  }
  for (const row of byRow.values()) {
    row.sort((a, b) => a.placement.pos.x - b.placement.pos.x);
    row.forEach((u, i) => out.set(u.id, { alt: i % 2 === 1, small: row.length > 5 }));
  }
  return out;
}

/**
 * Each attack as a lane (layout `combatLanes`, the old `drawLanes`): the draft while one is being picked, over the
 * engine's combat (a block draft keeps the engine's attackers). Its ends are pieces drawn now, or a point on a page.
 */
function lanesOf(model: TableModel, plan: TablePlan, cues: BoardCues, pieces: ReadonlyMap<string, Piece>): Lane[] {
  const combat = mergeCombat(engineCombat(model), cues.combat);
  const out: Lane[] = [];
  const me = model.viewer.perspective;
  for (const l of combatLanes(plan.seats, me, combat, plan.blocked)) {
    if (!pieces.has(l.from.unit)) continue;
    if ("unit" in l.to && !pieces.has(l.to.unit)) continue;
    out.push({
      id: l.id,
      attacker: l.attacker,
      from: l.from.unit,
      fromOffset: l.from.offset,
      to: "unit" in l.to ? { piece: l.to.unit, offset: l.to.offset } : { at: l.to.at },
      apex: l.apex,
      colour: inkOf(model, l.seat),
      blocked: l.blocked,
    });
  }
  return out;
}
