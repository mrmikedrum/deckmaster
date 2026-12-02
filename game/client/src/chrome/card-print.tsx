// Printed cards in the battle line and in an opened set share the same face, figures and marks.
import type { ComponentChildren, JSX } from "preact";
import type { Box } from "./battle-layout";
import type { CardPrintView, ChromePorts } from "./view";

export function CardPrint({ card, box, role, origin, combat = false, tapped = false, children }: {
  card: CardPrintView;
  box: Box;
  role: string;
  origin?: ReturnType<NonNullable<ChromePorts["boardCard"]>>;
  combat?: boolean;
  tapped?: boolean;
  children?: ComponentChildren;
}): JSX.Element {
  const { x, y, w, h } = box;
  return (
    <div
      class={`fable-card ${role}${card.mark ? ` mark-${card.mark}` : ""}${origin ? " fable-step" : ""}${tapped ? " tapped" : ""}`}
      data-combat-card={combat ? card.id : undefined}
      style={`left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;--w:${w.toFixed(1)}px${
        origin ? `;--step-x:${origin.x - x - w / 2}px;--step-y:${origin.y - y - h / 2}px;--step-scale:${origin.w / w}` : ""
      }`}
    >
      {card.image ? <img src={card.image} alt={card.name} draggable={false} /> : <span class="name">{card.name}</span>}
      {card.stats !== null ? <b class="pt" key={card.stats} style={{ color: card.statInk }}>{card.stats}</b> : null}
      {children}
    </div>
  );
}

/** A pile uses the board's die image when its cards are copies, or a count on the tag for mixed cards. */
export function Pile({ name, image, label, count, die, style, focusKey, open }: {
  name: string;
  image: string | null;
  label: string;
  count: number;
  die?: string | undefined;
  style?: string | undefined;
  focusKey?: string | undefined;
  open: () => void;
}): JSX.Element {
  const face = (
    <>
      {image ? <img class="top-card" src={image} alt="" draggable={false} /> : <span class="top-card">{name}</span>}
      {die ? <img class="pile-die" src={die} alt="" draggable={false} /> : null}
      <span class="pile-tag">{label}{!die ? ` ×${count}` : ""}</span>
    </>
  );
  const aria = `${label}, ${count} ${count === 1 ? "card" : "cards"}`;
  return <button type="button" class="card-pile" style={style} aria-label={aria} data-fk={focusKey} onClick={open}>{face}</button>;
}
