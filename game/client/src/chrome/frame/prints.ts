import type { Ms } from "../../platform";
import type { CardId } from "../../protocol";
import type { HandView } from "../view";

/** Hold decoded pixels for the hand. The recorder preloads the same images. */
interface CardImage {
  readonly image: HTMLImageElement;
  readonly decoded: Promise<void>;
  ready: boolean;
}
// A large print is about 2.4 MiB decoded. Retain at most sixteen for speculative reuse.
const PRINT_CACHE_SIZE = 16;
const PREFETCH_CONCURRENCY = 3;
const preloaded = new Map<string, CardImage>();
let visible: ReadonlySet<string> = new Set();
let waiting: string[] = [];
let fetching = 0;

function loadImage(url: string, speculative = false): CardImage {
  const cached = preloaded.get(url);
  if (cached) {
    preloaded.delete(url);
    preloaded.set(url, cached);
    return cached;
  }
  const image = new Image();
  if (speculative) image.fetchPriority = "low";
  image.src = url;
  const decoded = image.decode().then(
    () => { entry.ready = true; },
    () => { if (preloaded.get(url) === entry) preloaded.delete(url); },
  );
  const entry: CardImage = { image, decoded, ready: false };
  preloaded.set(url, entry);
  if (preloaded.size > PRINT_CACHE_SIZE) {
    const oldest = preloaded.keys().next().value;
    if (oldest !== undefined) preloaded.delete(oldest);
  }
  return entry;
}

export async function preloadHandImage(url: string): Promise<void> {
  if (typeof Image === "undefined") return;
  await loadImage(url).decoded;
}

/** Prefer the newest visible prints and limit speculative work alongside art and the active hand. */
export function prefetchPrints(urls: ReadonlySet<string>): void {
  if (typeof Image === "undefined") return;
  const queued = new Set(waiting);
  waiting = [...urls].filter((url) => !visible.has(url) || queued.has(url));
  visible = urls;
  pumpPrints();
}

function pumpPrints(): void {
  while (fetching < PREFETCH_CONCURRENCY && waiting.length) {
    const url = waiting.shift()!;
    if (preloaded.has(url)) continue;
    fetching++;
    void loadImage(url, true).decoded.then(() => {
      fetching--;
      pumpPrints();
    });
  }
}

/** Reveal a text face if the print misses the draw animation's wait. The full print can still arrive afterward. */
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

  constructor(private readonly wake: () => void) {}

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
      if (!draw.face) {
        if (card.image !== draw.url) {
          draw.url = card.image;
          draw.request = card.image && typeof Image !== "undefined" ? loadImage(card.image) : null;
          void draw.request?.decoded.then(this.wake);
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
