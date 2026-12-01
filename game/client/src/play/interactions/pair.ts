// Pairing a blocker with the attacker it meets (live.js `tapDecision` and `H.drag`). Options are 1-based positions in
// the decision's refs, one per legal pair. (Attackers and their targets: declare.ts.)
import type { BlockRef, CardId } from "../../protocol";

type Sel = readonly number[];
const without = (sel: Sel, refs: readonly { readonly card: CardId }[], card: CardId): number[] =>
  sel.filter((o) => refs[o - 1]?.card !== card);

// ---- block --------------------------------------------------------------------------------------------------------

export interface BlockDraft {
  readonly sel: number[];
  readonly holding: CardId | null;
}

/** Tap my blocker: take it back; a single legal pairing picks itself; otherwise hold it for its attacker. */
export function tapBlocker(sel: Sel, refs: readonly BlockRef[], card: CardId): BlockDraft {
  if (sel.some((o) => refs[o - 1]?.card === card)) return { sel: without(sel, refs, card), holding: null };
  const can = refs.flatMap((r, i) => (r.card === card ? [i + 1] : []));
  return can.length === 1 ? { sel: [...sel, can[0]!], holding: null } : { sel: [...sel], holding: card };
}

/** The pair (blocker, attacker), or null when it is not legal. */
export function block(sel: Sel, refs: readonly BlockRef[], blocker: CardId, attacker: CardId): number[] | null {
  const j = refs.findIndex((r) => r.card === blocker && r.blocks === attacker);
  return j < 0 ? null : [...without(sel, refs, blocker), j + 1];
}
