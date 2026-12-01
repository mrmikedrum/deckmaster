import type { BlockRef, CardId } from "../../protocol";

type Sel = readonly number[];

export interface BlockDraft {
  readonly sel: number[];
  readonly holding: CardId | null;
}

const toggle = (sel: Sel, pick: number): number[] =>
  sel.includes(pick) ? sel.filter((o) => o !== pick) : [...sel, pick];

/** With one editable pair, toggle it. With several, choose the attacker to add or remove. */
export function tapBlocker(sel: Sel, refs: readonly BlockRef[], editable: ReadonlySet<number>, card: CardId): BlockDraft {
  const pairs = refs.flatMap((r, i) => (r.card === card && editable.has(i + 1) ? [i + 1] : []));
  return pairs.length === 1 ? { sel: toggle(sel, pairs[0]!), holding: null } : { sel: [...sel], holding: card };
}

export function block(sel: Sel, refs: readonly BlockRef[], editable: ReadonlySet<number>, blocker: CardId, attacker: CardId): number[] | null {
  const j = refs.findIndex((r, i) => r.card === blocker && r.blocks === attacker && editable.has(i + 1));
  return j < 0 ? null : toggle(sel, j + 1);
}
