import type { BlockDecision } from "../../protocol";
import { cardOf, inPlay } from "../facts";
import { canDeclare } from "../state";
import { shortCard } from "../text";
import { block as pairBlock, tapBlocker } from "../interactions/pair";
import { base, btn } from "./kind";
import type { Btn, Ctx, Kind } from "./kind";

export function blockOptions(c: Ctx<BlockDecision>): readonly number[] {
  return c.d.whatIf ? c.s.preview ? [...c.s.preview.available, ...c.s.preview.unverified] : [] : c.d.refs.map((_, i) => i + 1);
}

const editableOf = (c: Ctx<BlockDecision>): ReadonlySet<number> => new Set([...blockOptions(c), ...c.draft.sel]);

export const block: Kind<BlockDecision> = {
  ...base<BlockDecision>(),
  // One hint before the first pick; holding a blocker, which one.
  words(c) {
    const { draft } = c;
    if (draft.holding !== null) return { headline: "Declare blockers", hint: `${shortCard(cardOf(c.f, draft.holding)?.display ?? "")}: tap an attacker` };
    return { headline: "Declare blockers", ...(draft.sel.length ? {} : { hint: "Tap a creature, then its attacker" }) };
  },
  buttons(c) {
    const { draft } = c, n = draft.sel.length;
    const out: Btn[] = [btn("block", n ? `Block (${n})` : "No blocks", () => ({ answer: { answer: [...draft.sel] } }), { tone: "primary", enabled: !c.d.whatIf || canDeclare(c.s.preview) })];
    if (n || draft.holding !== null) out.unshift(btn("clear", "Clear", () => ({ draft: { ...draft, sel: [], holding: null } })));
    return out;
  },
  // The attackers are choices here, not dangers: ember (what I may choose); holding a blocker, only the attackers it can
  // block keep it. Red is for what hurts me, and these are my choices.
  marks(c, m) {
    const { d, draft } = c;
    for (const o of editableOf(c)) {
      const r = d.refs[o - 1];
      if (!r) continue;
      m.card(r.card, "option");
      if (draft.holding === null) m.card(r.blocks, "option");
      else if (r.card === draft.holding) m.card(r.blocks, "option");
    }
    for (const o of draft.sel) {
      const r = d.refs[o - 1];
      if (r) m.card(r.card, "selected");
    }
    if (draft.holding !== null) m.card(draft.holding, "selected");
  },
  tap(c, at) {
    const { d, f, draft } = c;
    const editable = editableOf(c);
    const mine = at.ids.find((x) => inPlay(f, x) && d.refs.some((r, i) => r.card === x && editable.has(i + 1)));
    const theirs = at.ids.find((x) => inPlay(f, x) && d.refs.some((r, i) => r.blocks === x && editable.has(i + 1)));
    if (mine !== undefined) {
      const next = tapBlocker(draft.sel, d.refs, editable, mine);
      return { draft: { ...draft, sel: next.sel, holding: next.holding } };
    }
    if (theirs !== undefined && draft.holding !== null) {
      const sel = pairBlock(draft.sel, d.refs, editable, draft.holding, theirs);
      return sel === null ? { toast: "That creature can't block that attacker" } : { draft: { ...draft, sel, holding: null } };
    }
    return null;
  },
  drag(c, from, onto) {
    const { d, f, draft } = c;
    const editable = editableOf(c);
    const mine = from.ids.find((x) => inPlay(f, x) && d.refs.some((r, i) => r.card === x && editable.has(i + 1)));
    const theirs = onto.ids.find((x) => inPlay(f, x) && d.refs.some((r, i) => r.blocks === x && editable.has(i + 1)));
    const sel = mine === undefined || theirs === undefined ? null : pairBlock(draft.sel, d.refs, editable, mine, theirs);
    if (sel === null) return mine !== undefined ? { toast: "It can't block that" } : {};
    return { draft: { ...draft, sel, holding: null } };
  },
  combat(c) {
    const { d, draft } = c;
    if (!draft.sel.length) return null;
    return {
      attacks: [],
      blocks: draft.sel.flatMap((o) => {
        const r = d.refs[o - 1];
        return r ? [{ blocker: r.card, attacker: r.blocks }] : [];
      }),
    };
  },
};
