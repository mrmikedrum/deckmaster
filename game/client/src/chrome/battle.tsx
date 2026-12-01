// The battle focus: one focus that holds a combat from the moment I may attack to its end.
// Printed cards stand in two lines over the dimmed table, mine below and an opponent's above; the marks between them
// say who strikes whom (battle-focus-marks.tsx). The faces take no pointer events: the canvas's gesture path picks them
// by `data-combat-card`, so a tap or a drag on one is the tap or drag on that card, whatever the decision.
import type { JSX } from "preact";
import { render } from "preact";
import { useState } from "preact/hooks";
import { fableFights, fablePages } from "./battle-layout";
import type { BattlePile, FableCard, FableLayout, FablePage, FableRoom, Pt, Strike } from "./battle-layout";
import { MarkDefs, Marks } from "./battle-marks";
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
  const declaring = view.choosing === "attack";
  const has = (p: FablePage): boolean => p.seat === tab;
  // Declaring attackers, the page is the opponent I am aiming at.
  const page = pages.find(has) ?? pages.find((p) => p.fights.length) ?? pages[0] ?? { fights: [], seat: null };
  const tabs = new Map<string, FableTab>();
  for (const seat of seats)
    tabs.set(
      seat,
      declaring && seat !== view.me
        ? {
            role: seat === page.seat ? "defender" : "out",
            shown: seat === page.seat,
            switchable: !view.attackableSeats.has(seat) && seat !== page.seat,
            seal: null,
          }
        : { role: seat === view.sourceSeat ? "attacker" : "out", shown: false, switchable: false, seal: null },
    );
  for (const f of fights) {
    const on = page.fights.includes(f);
    const dealt = view.resolved;
    tabs.set(f.seat, {
      role: "defender",
      shown: on,
      // (my attack decision keeps the plates for choosing whom to attack)
      switchable: !on && (!declaring || !view.attackableSeats.has(f.seat)),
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
  const f = c.fighter,
    b = c.box,
    count = c.copies.length;
  return (
    <div
      class={[
        "fable-card",
        c.role,
        f.fallen ? "fallen" : "",
        f.walker ? "is-walker" : "",
        f.tapped && c.role === "aside" ? "tapped" : "",
        f.mark ? `mark-${f.mark}` : "",
        origin ? "fable-step" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-combat-card={f.id}
      style={`left:${b.x.toFixed(1)}px;top:${b.y.toFixed(1)}px;width:${b.w.toFixed(1)}px;height:${b.h.toFixed(1)}px;--w:${b.w.toFixed(1)}px${
        origin ? `;--step-x:${origin.x - b.x - b.w / 2}px;--step-y:${origin.y - b.y - b.h / 2}px;--step-scale:${origin.w / b.w}` : ""
      }`}
    >
      {f.image ? <img src={f.image} alt={f.name} draggable={false} /> : <span class="name">{f.name}</span>}
      {f.stats !== null ? (
        <b class="pt" key={f.stats} style={{ color: f.statInk }}>
          {f.stats}
        </b>
      ) : null}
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
    </div>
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
  const [opened, open] = useState<{ key: string; aimCard: BattleView["aimCard"] } | null>(null);
  const [pageNumber, go] = useState(0);
  // After aiming at a planeswalker, the next pick is an attacker back in the fight.
  const spread = opened?.aimCard === view.aimCard ? opened.key : null;
  if (opened && spread === null) open(null);
  const flow = layout.flow;
  const pileKey = spread?.startsWith(`${page.seat}:`) ? spread.slice(String(page.seat).length + 1) : null;
  const group = layout.cards.find((c) => `copies:${c.id}` === pileKey && c.copies.length > 1);
  const pile = layout.piles.find((p) => p.key === pileKey);
  const expanded = pile?.cards ?? group?.copies;
  const show = (key: string | null): void => {
    open(key === null ? null : { key: `${page.seat}:${key}`, aimCard: view.aimCard });
    go(0);
  };
  const button = ({ key, label, cards, box }: BattlePile) => (
    <button
      key={key}
      class="fable-pile"
      type="button"
      aria-label={`${label}, ${cards.length} cards`}
      style={`left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`}
      onClick={() => show(key)}
    >
      {label} · {cards.length}
    </button>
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
      class={`battle-focus flow-${flow} stage-${view.stage}${view.choosing ? ` choosing-${view.choosing}` : ""}${view.resolved ? " resolved" : ""}`}
      aria-label="Combat"
      data-fable-page={page.seat ?? page.fights.map((f) => f.seat).join(",")}
      style={`--card:${layout.cardW.toFixed(1)}px`}
    >
      {layout.cards.map((c) => (
        <Card key={`c${c.id}`} c={c} die={copyDice.get(c.copies.length)}
          origin={c.role === (view.outgoing ? "attacker" : "blocker") ? boardCard?.(c.id) : undefined}
          expand={() => show(`copies:${c.id}`)} />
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
      {layout.sign ? (
        <span class="fable-sign" style={`left:${layout.sign.at.x.toFixed(1)}px;top:${layout.sign.at.y.toFixed(1)}px`}>
          {layout.sign.text}
        </span>
      ) : null}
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
      {expanded ? (
        <BattleSpread
          cards={expanded}
          title={pile?.label ?? group?.fighter.name ?? ""}
          room={room}
          page={pageNumber}
          go={go}
          close={() => show(null)}
        />
      ) : null}
      <button class="fable-close" type="button" aria-label="Dismiss combat" onClick={() => send({ t: "aside-battle" })}>
        ✕
      </button>
    </section>
  );
}

/** Expanded piles are paged like a table spread, with the same combat card hit targets. */
function BattleSpread({
  cards,
  title,
  room,
  page,
  go,
  close,
}: {
  cards: readonly FableCard["fighter"][];
  title: string;
  room: Omit<FableRoom, "plateX">;
  page: number;
  go: (page: number) => void;
  close: () => void;
}): JSX.Element {
  const { vw, vh, u } = room;
  const w = Math.min(132 * u, (vh - 335 * u) / 2.9),
    h = (w * 88) / 63,
    gap = 16 * u;
  const cols = Math.max(1, Math.floor((vw - 100 * u) / (w + gap)));
  const size = cols * 2,
    pages = Math.ceil(cards.length / size),
    at = Math.min(page, pages - 1);
  const x = (vw - (cols * (w + gap) - gap)) / 2,
    y = 160 * u;
  return (
    <section class="fable-spread" aria-label={title} data-battle-spread="">
      <header style={`top:${y - 52 * u}px`}>
        <button type="button" onClick={close}>
          Back to combat
        </button>
        <span>{title}</span>
        {pages > 1 ? (
          <span>
            <button type="button" disabled={at === 0} onClick={() => go(at - 1)}>
              Previous
            </button>
            {at + 1} / {pages}
            <button type="button" disabled={at === pages - 1} onClick={() => go(at + 1)}>
              Next
            </button>
          </span>
        ) : null}
      </header>
      {cards.slice(at * size, (at + 1) * size).map((fighter, i) => (
        <Card
          key={fighter.id}
          c={{
            id: fighter.id,
            fighter,
            role: "stand",
            copies: [fighter],
            box: { x: x + (i % cols) * (w + gap), y: y + Math.floor(i / cols) * (h + gap), w, h },
          }}
        />
      ))}
    </section>
  );
}
