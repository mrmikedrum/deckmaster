// The hand (live.js `renderHeld`): the fan in the bottom-left corner, cards that were let go held where they were,
// and the peek. A pure projection of the HandView and the hand's motion for this commit (chrome/frame/hand.ts): the
// gestures are read on the host element by the renderer, not here. Cards are focusable: Enter taps, arrows turn.
import type { JSX } from "preact";
import { useCallback } from "preact/hooks";
import type { CardId } from "../protocol";
import type { ScreenPose } from "../play";
import type { HandFrame } from "./frame";
import { Pips } from "./pips";
import type { CardLook, HandCard, HandView } from "./view";

interface HandProps {
  readonly hand: HandView;
  readonly frame: HandFrame;
  readonly looks: ReadonlyMap<CardId, CardLook>;
  readonly prints: ReadonlyMap<CardId, HTMLImageElement | null | undefined>;
  /** The fan's origin on screen and the card's size (CSS px). */
  readonly ox: number;
  readonly oy: number;
  readonly vh: number;
  readonly cardW: number;
  readonly cardH: number;
  readonly onKey: (card: CardId, key: string) => boolean;
}

const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
const deg = (n: number): string => `${Math.round(n * 1000) / 1000}deg`;
function Face({ card, tight = false, printed, drawn = false }: {
  card: HandCard;
  tight?: boolean;
  printed: string | HTMLImageElement | null | undefined;
  drawn?: boolean;
}): JSX.Element {
  const image = typeof printed === "string" ? null : printed;
  const paint = useCallback((canvas: HTMLCanvasElement | null) => {
    if (canvas && image) canvas.getContext("2d")?.drawImage(image, 0, 0);
  }, [image]);
  return (
    <div class={printed === undefined ? "l-hand-face pending" : "l-hand-face"}>
      {!drawn || printed === null ? <StandIn card={card} tight={tight} showArt={!drawn} /> : null}
      {typeof printed === "string" ? <img class="l-hand-print" src={printed} alt="" /> : null}
      {image ? <canvas class="l-hand-print" width={image.naturalWidth} height={image.naturalHeight} ref={paint} /> : null}
    </div>
  );
}

/** The vellum ribbon shows the current quote, or marks mana that depends on a payment choice. */
function Ribbon({ card }: { card: HandCard }): JSX.Element {
  const preview = card.castCost;
  const quote = preview && "mana" in preview ? preview : null;
  const mark = quote?.change === "reduced" ? "↓" : quote?.change === "increased" ? "↑" : quote ? "↔" : preview ? "~" : "";
  return (
    <div class={`l-hand-cost ${quote?.change ?? ""}`} aria-hidden="true">
      {mark ? <b class="l-cost-mark">{mark}</b> : null}
      {quote || !preview ? <Pips text={quote?.mana ?? card.cost ?? ""} /> : null}
    </div>
  );
}

function StandIn({ card, tight, showArt }: { card: HandCard; tight: boolean; showArt: boolean }): JSX.Element {
  return (
    <>
      {showArt && card.art ? <div class="l-hand-art" style={`background-image:url("${card.art}")`} /> : null}
      <div class={tight ? "l-hand-label tight" : "l-hand-label"}>
        {card.name}
        {card.cost ? (
          <>
            {" "}
            <span class="cost">
              <Pips text={card.cost} />
            </span>
          </>
        ) : null}
      </div>
      {card.rules ? (
        <div class="l-hand-rules">
          <Pips text={card.rules} />
        </div>
      ) : null}
    </>
  );
}

function lookOf(id: CardId, cards: ReadonlyMap<CardId, HandCard>, looks: ReadonlyMap<CardId, CardLook>): HandCard {
  const c = cards.get(id);
  if (c) return c;
  const l = looks.get(id);
  return { id, name: l?.name ?? "", cost: l?.cost ?? null, art: l?.art ?? null, image: l?.image ?? null, rules: null, playable: false };
}

/** A card held at a screen pose: its box centred on the pose's rect, pivoting on its bottom middle like the fan's. */
function looseStyle(pose: ScreenPose, w: number, h: number): string {
  const cx = (pose.rect.left + pose.rect.right) / 2;
  const s = w > 0 ? (pose.rect.right - pose.rect.left) / w : 1;
  return `left:${px(cx - w / 2)};top:${px(pose.rect.bottom - h)};transform:rotate(${deg(pose.rotation)}) scale(${s});z-index:39`;
}

export function Hand(p: HandProps): JSX.Element {
  const cards = new Map(p.hand.cards.map((c) => [c.id, c]));
  const fresh = new Set(p.hand.fresh);
  const face = (card: HandCard, tight = false): JSX.Element => {
    const drawn = p.prints.has(card.id);
    return <Face card={card} tight={tight} printed={drawn ? p.prints.get(card.id) : card.image} drawn={drawn} />;
  };
  const peek = p.frame.peek ? cards.get(p.frame.peek.id) : undefined;
  return (
    <div class={p.hand.away ? "g-hand away" : "g-hand"} data-audit="hand" style={`--hw:${px(p.cardW)};--hh:${px(p.cardH)}`}>
      <div class="held" style={`left:${px(p.ox)};bottom:${px(p.vh - p.oy)}`}>
        {p.frame.cards.map((d) => {
          const c = lookOf(d.id, cards, p.looks);
          const cls = [
            "hcard",
            c.playable ? "playable" : "",
            d.reading ? "reading" : "",
            d.dragging ? "dragging" : "",
            d.ready ? "ready" : "",
            fresh.has(d.id) ? "drawn" : "",
          ];
          const bunched = !d.dragging && p.frame.focus !== d.id && d.label < p.cardW * 0.8;
          const scale = d.scale !== 1 ? ` scale(${d.scale})` : "";
          return (
            <div
              key={d.id}
              class={cls.filter(Boolean).join(" ")}
              data-id={d.id}
              data-fk={`h:${d.id}`}
              role="button"
              tabIndex={p.hand.away ? -1 : 0}
              aria-label={c.name}
              aria-description={c.castCost && ("mana" in c.castCost ? `Costs ${c.castCost.mana} now` : c.castCost.reducibleBy.join(", "))}
              aria-current={p.frame.focus === d.id ? "true" : undefined}
              style={`transform:translate(${px(d.x)}, ${px(d.y)}) rotate(${deg(d.rot)})${scale};z-index:${d.z};--label-w:${Math.ceil(d.label)}px${d.fit.k < 1 ? `;--label-k:${d.fit.k}` : ""}`}
              onKeyDown={(e) => {
                if (p.onKey(d.id, e.key)) e.preventDefault();
              }}
            >
              {face(c, d.fit.tight)}
              {!d.dragging && (c.castCost || (bunched && c.cost)) ? <Ribbon card={c} /> : null}
            </div>
          );
        })}
      </div>
      <div class="l-loose">
        {p.frame.loose.map((l) => {
          const card = lookOf(l.id, cards, p.looks);
          return (
            <div key={l.id} class="hcard casting" data-card={l.id} aria-hidden="true" style={looseStyle(l.pose, p.cardW, p.cardH)}>
              {face(card)}
            </div>
          );
        })}
      </div>
      {p.frame.peek && peek?.image ? (
        <div
          class="g-peek"
          aria-hidden="true"
          style={`left:${px(p.frame.peek.left)};top:${px(p.frame.peek.top)};width:${px(p.frame.peek.width)};background-image:url("${peek.image}")`}
        />
      ) : null}
    </div>
  );
}
