// attack: declared on the board (declare.ts): tap a creature, then what it attacks, or drag it there; "All attack" picks
// up every creature for one tap on a target; Clear; Plan looks at the picks in the battle focus; "Attack (n)" or
// "No attack" sends.
import type { AttackDecision } from "../../protocol";
import { playLabel } from "../text";
import { canDeclare, EMPTY_DRAFT } from "../state";
import { declareButtons, declareCombat, declareCues, declareDrag, declareHint, declareMarks, declareTap } from "./declare";
import type { Declare } from "./declare";
import { base, btn } from "./kind";
import type { Ctx, Kind } from "./kind";

const of = (c: Ctx<AttackDecision>): Declare => ({ refs: c.d.refs, f: c.f, draft: c.draft, guarded: c.d.whatIf === true, preview: c.s.preview });

export const attack: Kind<AttackDecision> = {
  ...base<AttackDecision>(),
  start: () => EMPTY_DRAFT,
  // "Auto" hands the whole attack to Forge: offered until I have started on one of my own.
  defers: (c) => !c.draft.sel.length && !c.draft.held.length,
  words(c) {
    const hint = [c.draft.then ? `Then: ${playLabel(c.draft.then.label)}` : null, declareHint(of(c))].filter(Boolean).join(" · ");
    // Picks kept from an attack stated earlier that could not go unasked: say why this is being asked.
    if (c.s.changed) return { headline: "The table changed: check your attack", ...(hint ? { hint } : {}) };
    return { headline: "Declare attackers", ...(hint ? { hint } : {}) };
  },
  buttons(c) {
    const { draft } = c, n = draft.sel.length;
    return [...declareButtons(of(c)), btn("attack", n ? `Attack (${n})` : "No attack", () => ({ answer: { answer: [...draft.sel] } }), { tone: "primary", enabled: !c.d.whatIf || canDeclare(c.s.preview) })];
  },
  marks: (c, m) => declareMarks(of(c), m),
  tap: (c, at) => declareTap(of(c), at),
  drag: (c, from, onto) => declareDrag(of(c), from, onto) ?? {},
  combat: (c) => declareCombat(of(c)),
  declare: (c) => declareCues(of(c)),
};
