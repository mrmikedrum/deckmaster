import type { Ms } from "../../platform";
import type { CardId } from "../../protocol";
import type { HandView } from "../view";

/** Hold decoded pixels for the hand. The recorder preloads the same images. */
interface CardImage {
  readonly image: HTMLImageElement;
  readonly decoded: Promise<void>;
  ready: boolean;
}
const preloaded = new Map<string, CardImage>();

function loadImage(url: string): CardImage {
  const cached = preloaded.get(url);
  if (cached) return cached;
  const image = new Image();
  image.src = url;
  const decoded = image.decode().then(
    () => { entry.ready = true; },
    () => {},
  );
  const entry: CardImage = { image, decoded, ready: false };
  return entry;
}

export async function preloadHandImage(url: string): Promise<void> {
  if (typeof Image === "undefined") return;
  const image = loadImage(url);
  preloaded.set(url, image);
  await image.decoded;
  if (!image.ready) preloaded.delete(url);
}

/** Give a draw the next few frames to reveal its print. If it misses that window, keep the text face. */
const PRINT_WAIT_MS = 250;

interface DrawPrint {
  readonly until: Ms;
  url: string | null;
  request: CardImage | null;
  /** Undefined holds the reveal, null selects text, an image supplies the printed face. */
  face: HTMLImageElement | null | undefined;
}

export class HandPrints {
  private readonly draws = new Map<CardId, DrawPrint>();
  private gen: number | undefined;

  clear(): void {
    this.draws.clear();
  }

  step(hand: HandView, now: Ms, loose: readonly { readonly id: CardId }[]): { faces: ReadonlyMap<CardId, HTMLImageElement | null | undefined>; pending: boolean } {
    if (this.gen !== hand.gen) {
      this.clear();
      this.gen = hand.gen;
    }
    const ids = new Set(hand.cards.map((c) => c.id));
    const held = new Set(loose.map((card) => card.id));
    for (const id of this.draws.keys()) if (!ids.has(id) && !held.has(id)) this.draws.delete(id);
    for (const id of hand.fresh)
      if (ids.has(id) && !this.draws.has(id)) this.draws.set(id, { until: now + PRINT_WAIT_MS, url: null, request: null, face: undefined });

    const faces = new Map<CardId, HTMLImageElement | null | undefined>();
    let pending = false;
    for (const card of hand.cards) {
      const draw = this.draws.get(card.id);
      if (!draw) continue;
      if (draw.face === undefined) {
        if (card.image !== draw.url) {
          draw.url = card.image;
          draw.request = card.image && typeof Image !== "undefined" ? loadImage(card.image) : null;
        }
        if (draw.request?.ready) draw.face = draw.request.image;
        else if (now >= draw.until) draw.face = null;
      }
      faces.set(card.id, draw.face);
      if (draw.face === undefined) pending = true;
    }
    for (const id of held) {
      const draw = this.draws.get(id);
      if (draw) faces.set(id, draw.face);
    }
    return { faces, pending };
  }
}
