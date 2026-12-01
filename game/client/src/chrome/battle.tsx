// The battle focus: one focus that holds a combat from the moment I may attack to its end.
// Printed cards stand in two lines over the dimmed table, mine below and an opponent's above; the marks between them
// say who strikes whom (battle-focus-marks.tsx). The faces take no pointer events: the canvas's gesture path picks them
// by `data-combat-card`, so a tap or a drag on one is the tap or drag on that card, whatever the decision.
import type { JSX } from "preact";
import { render } from "preact";
import { fableFights, fablePages, pileCopies } from "./battle-layout";
import type { BattlePile, FableCard, FableLayout, FablePage, FableRoom, Pt, Strike } from "./battle-layout";
import { MarkDefs, Marks } from "./battle-marks";
import { CardPrint, Pile } from "./card-print";
import { Icon } from "./plates";
import type { PlateFight } from "./plates";
import type { Send } from "./send";
import type { BattleView, ChromePorts, CombatFighter } from "./view";
import "./battle.css";

/** What a seat's nameplate is in the combat shown: the tab of a fight, the attacker, or out of it. */
export type FableTab = PlateFight;

export interface FableState {
  /** The page on screen. */
  readonly page: FablePage;
  readonly tabs: ReadonlyMap<string, FableTab>;
}

/** The combat as tabs: the page on screen for the tab asked for, and what every plate says. */
export function fableStateOf(view: BattleView, seats: readonly string[], tab: string | null): FableState {
  const fights = fableFights(view);
  const pages = fablePages(view, fights, seats);
  // A plan of my attack pages through every opponent, attacked or not: their side is what I am weighing.
  const paging = view.plan && view.outgoing;
  const has = (p: FablePage): boolean => p.seat === tab;
  const page = pages.find(has) ?? pages.find((p) => p.fights.length) ?? pages[0] ?? { fights: [], seat: null };
  const tabs = new Map<string, FableTab>();
  for (const seat of seats)
    tabs.set(
      seat,
      paging && seat !== view.me
        ? { role: seat === page.seat ? "defender" : "out", shown: seat === page.seat, switchable: seat !== page.seat, seal: null }
        : { role: seat === view.sourceSeat ? "attacker" : "out", shown: false, switchable: false, seal: null },
    );
  for (const f of fights) {
    const on = page.fights.includes(f);
    const dealt = view.resolved;
    tabs.set(f.seat, {
      role: "defender",
      shown: on,
      switchable: !on,
      // The defending plate holds the total.
      seal: { n: dealt ? f.dealt : f.unblocked, dealt },
    });
  }
  if (view.targeting || view.stackSeats.size) {
    for (const p of pages) {
      if (!p.seat || p.seat === page.seat) continue;
      const was = tabs.get(p.seat);
      tabs.set(p.seat, { role: "defender", shown: false, switchable: true, seal: was?.seal ?? null });
    }
  }
  if (page.seat && (view.targeting || view.stackSeats.size)) {
    const was = tabs.get(page.seat);
    tabs.set(page.seat, { role: "defender", shown: true, switchable: false, seal: was?.seal ?? null });
  }
  return { page, tabs };
}

/** Where a seat's nameplate stands, CSS px: a fight sits under (or over) the plate it belongs to. */
export type PlateSpots = Readonly<
  Record<string, { readonly x: number; readonly top: number; readonly bottom: number }>
>;

/** The plates as drawn (the chrome renderer measures them each frame it draws the focus). */
export function plateSpots(root: ParentNode): PlateSpots {
  const out: Record<string, { x: number; top: number; bottom: number }> = {};
  for (const el of root.querySelectorAll<HTMLElement>(".l-plate[data-plate]")) {
    const r = el.getBoundingClientRect();
    out[el.dataset["plate"]!] = {
      x: Math.round(r.left + r.width / 2),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
    };
  }
  return out;
}

function Card({ c, die, origin, expand }: {
  c: FableCard;
  die?: string | undefined;
  origin?: ReturnType<NonNullable<ChromePorts["boardCard"]>>;
  expand?: () => void;
}): JSX.Element {
  const f = c.fighter, count = c.copies.length;
  return (
    <CardPrint card={f} box={c.box} role={`${c.role}${f.fallen ? " fallen" : ""}${f.target ? " is-target" : ""}`} origin={origin} combat>
      {count > 1 && expand ? (
        <button class={die ? "copy-die" : "copy-count"} type="button" aria-label={`Expand ${count} copies of ${f.name}`} onClick={expand}>
          {die ? <img src={die} alt="" draggable={false} /> : `×${count}`}
        </button>
      ) : null}
      {f.damage || (f.fallen && f.gone !== "away") ? (
        <span class="hit">
          {f.damage ? <b aria-label={`${f.damage} combat damage`}>{f.damage}</b> : null}
          {f.fallen && f.gone !== "away" ? (
            <Icon kind={f.gone === "hand" ? "hand" : f.gone === "exile" ? "exile" : "graveyard"} />
          ) : null}
        </span>
      ) : null}
    </CardPrint>
  );
}

/** A table pick under the pointer uses the same print it will wear in the line. */
export function dragCombatPrint(root: Element, fighter: CombatFighter, x: number, y: number, w: number): HTMLElement {
  const host = root.ownerDocument.createElement("div");
  const h = w * 88 / 63;
  render(<Card c={{ id: fighter.id, fighter, role: "stand", copies: [fighter], box: { x: x - w / 2, y: y - h / 2, w, h } }} />, host);
  const print = host.firstElementChild as HTMLElement;
  print.removeAttribute("data-combat-card");
  print.classList.add("fable-drag");
  print.inert = true;
  root.append(print);
  return print;
}

/** A spell's line to what it aims at: the pale thread of the stack's own focus. */
function thread(from: Pt, to: Pt): string {
  const mx = (from.x + to.x) / 2,
    my = (from.y + to.y) / 2,
    d = Math.hypot(to.x - from.x, to.y - from.y);
  // (bowed toward the middle of the table, as a line let fall would hang)
  return `M${from.x.toFixed(1)} ${from.y.toFixed(1)} Q${mx.toFixed(1)} ${(my + Math.min(60, d * 0.18)).toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
}

export function CombatFable({
  view,
  page,
  layout,
  copyDice,
  room,
  plates,
  boardCard,
  send,
}: {
  view: BattleView;
  page: FablePage;
  layout: FableLayout;
  copyDice: ReadonlyMap<number, string>;
  room: Omit<FableRoom, "plateX">;
  plates: PlateSpots;
  boardCard: ChromePorts["boardCard"];
  send: Send;
}): JSX.Element | null {
  const { u, vw, vh } = room;
  const flow = layout.flow;
  const show = (key: string, title: string, cards: readonly CombatFighter[], seat: string | null): void => {
    if (seat) send({ t: "battlePile", key, seat, title, ids: cards.map((c) => c.id) });
  };
  const button = ({ key, label, cards, box }: BattlePile) => (
    <Pile key={key} name={cards[0]!.name} image={cards[0]!.image} label={label} count={cards.length}
      die={pileCopies(cards) ? copyDice.get(cards.length) : undefined}
      style={`left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`}
      focusKey={`battle-pile:${key}`}
      open={() => show(key, label, cards, key === "mine" ? view.me : page.seat)} />
  );
  // One shape per attacker.
  const groups = new Map<string, Strike[]>();
  for (const s of layout.strikes) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  const boxOf = new Map(layout.cards.map((c) => [c.id as number, c.box]));
  const centre = (id: number): Pt | null => {
    const b = boxOf.get(id);
    return b ? { x: b.x + b.w / 2, y: b.y + b.h * 0.42 } : null;
  };
  const aimed = layout.strikes.filter((s) => s.aimed);
  return (
    <section
      class={`battle-focus flow-${flow} stage-${view.stage}${view.choosing ? ` choosing-${view.choosing}` : ""}${view.resolved ? " resolved" : ""}${view.plan ? " plan" : ""}`}
      aria-label={view.plan ? "Combat plan" : "Combat"}
      {...(view.plan ? { "data-battle-plan": "" } : {})}
      data-fable-page={page.seat ?? page.fights.map((f) => f.seat).join(",")}
      style={`--card:${layout.cardW.toFixed(1)}px`}
    >
      {layout.cards.map((c) => (
        <Card key={`c${c.id}`} c={c} die={copyDice.get(c.copies.length)}
          origin={c.role === (view.outgoing ? "attacker" : "blocker") ? boardCard?.(c.id) : undefined}
          expand={() => show(`copies:${c.id}`, c.fighter.name, c.copies,
            c.role === "attacker" ? (view.outgoing ? view.me : view.sourceSeat) : page.seat)} />
      ))}
      {[...layout.stack].reverse().map(({ spell, box }) => (
        <div
          key={`s${spell.id}`}
          class={`fable-spell${spell.mine ? " mine" : ""}${spell.id === layout.stack[0]?.spell.id ? "" : " under"}${spell.spell ? "" : " ability"}`}
          {...(spell.card !== null ? { "data-combat-card": spell.card } : {})}
          style={`left:${box.x.toFixed(1)}px;top:${box.y.toFixed(1)}px;width:${box.w.toFixed(1)}px;height:${box.h.toFixed(1)}px;--w:${box.w.toFixed(1)}px`}
        >
          {spell.image ? (
            <img src={spell.image} alt={spell.name} draggable={false} />
          ) : (
            <span class="name">{spell.name}</span>
          )}
        </div>
      ))}
      <svg class="fable-arrows" width={vw} height={vh} viewBox={`0 0 ${vw} ${vh}`} aria-hidden="true">
        <MarkDefs />
        {[...groups].map(([k, group]) => (
          <g key={`${k}:${group.map((s) => `${s.key}${s.state}${s.pts.length}`).join()}`} class="fable-strike">
            <Marks strikes={group} flow={flow} />
          </g>
        ))}
        {layout.stack.flatMap(({ spell, box }, i) =>
          i
            ? []
            : spell.targets.flatMap((t, k) => {
                const seat = t.seat !== undefined ? plates[t.seat] : undefined;
                const to =
                  t.card !== undefined
                    ? centre(t.card)
                    : seat
                      ? { x: seat.x, y: seat.bottom < vh / 2 ? seat.bottom + 4 : seat.top - 4 }
                      : null;
                if (!to) return [];
                const d = thread({ x: box.x + 6, y: box.y + box.h * 0.4 }, to);
                return [
                  <g key={`th${spell.id}:${k}`} class={`fable-thread${spell.mine ? " mine" : ""}`}>
                    <path class="glow" d={d} />
                    <path class="line" d={d} />
                    <circle class="pool" cx={to.x} cy={to.y} r={9 * u} />
                    <circle class="knot" cx={to.x} cy={to.y} r={3.2 * u} />
                  </g>,
                ];
              }),
        )}
      </svg>
      {aimed.map((s) => {
        const tip = s.pts[s.pts.length - 1]!,
          r = Math.max(14 * u, s.width * 0.6);
        return (
          <span
            key={`aim${s.key}`}
            class="fable-aimed"
            title={s.aimed!.name}
            style={`left:${(tip.x - r).toFixed(1)}px;top:${(tip.y - r * 0.45).toFixed(1)}px;width:${(r * 2).toFixed(1)}px;height:${(r * 2).toFixed(1)}px;${s.aimed!.image ? `background-image:url("${s.aimed!.image}")` : ""}`}
          />
        );
      })}
      {layout.piles.map(button)}
      <button class="fable-close" type="button" aria-label={view.plan ? "Close the plan" : "Dismiss combat"} onClick={() => send({ t: "aside-battle" })}>
        ✕
      </button>
    </section>
  );
}
