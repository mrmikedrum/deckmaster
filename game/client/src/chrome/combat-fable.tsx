// The fable combat focus (prototype, ?combat=fable): printed cards in two ranks over the dimmed table, mine below and
// an opponent's above, joined by red arrows that stay inside the focus. The faces take no pointer events: the canvas's
// gesture path picks them by `data-combat-card`, so a tap or a drag on one is the tap or drag on that card.
import type { JSX } from "preact";
import { SEAT_GLYPHS } from "../theme";
import { fableFights, fablePages, layoutFable } from "./combat-fable-layout";
import type { FableArrow, FableCard, FableFight, FableRoom, Flow, Pt } from "./combat-fable-layout";
import { Icon } from "./plates";
import type { PlateFight } from "./plates";
import type { Send } from "./send";
import type { CombatPrototypeView } from "./view";
import "./combat-fable.css";

/** What a seat's nameplate is in the combat shown: the tab of a fight, the attacker, or out of it. */
export type FableTab = PlateFight;

export interface FableState {
  readonly fights: readonly FableFight[];
  readonly shown: readonly FableFight[];
  readonly tabs: ReadonlyMap<string, FableTab>;
}

/** The combat as tabs: which fights are on screen for the tab asked for, and what every plate says. */
export function fableStateOf(view: CombatPrototypeView, seats: readonly string[], room: Omit<FableRoom, "plateX">, tab: string | null): FableState {
  const fights = fableFights(view);
  const pages = fablePages(view, fights, { ...room, plateX: () => null });
  const declaring = view.choosing === "attack";
  // Declaring attackers, the page is the defender I am aiming at: empty until something is sent there.
  const page = pages.length === 1 ? pages[0]! : (pages.find((p) => tab !== null && p.includes(tab)) ?? (declaring && tab !== null ? [] : (pages[0] ?? [])));
  const shown = fights.filter((f) => page.includes(f.seat));
  const tabs = new Map<string, FableTab>();
  for (const seat of seats)
    tabs.set(seat, declaring && seat !== view.sourceSeat ? { role: "defender", shown: seat === tab, switchable: false, seal: null } : { role: seat === view.sourceSeat ? "attacker" : "out", shown: false, switchable: false, seal: null });
  for (const f of fights) {
    const on = page.includes(f.seat);
    const dealt = view.resolved && f.dealt > 0;
    tabs.set(f.seat, {
      role: "defender",
      shown: declaring ? f.seat === tab : on,
      // (my attack decision keeps the plates for choosing whom to attack)
      switchable: !on && !declaring,
      // An attack on me that is on screen ends in its own total over my plate.
      seal: on && f.mine ? null : { n: dealt ? f.dealt : f.unblocked, dealt },
    });
  }
  return { fights, shown, tabs };
}

const P = (p: Pt): string => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;

/** A swept, barbed head at the end of the arrow's last leg: its outline, its two facets, and where the shaft stops. */
function headOf(pts: readonly Pt[], width: number, back = 0): { d: string; lit: string; ridge: string; neck: Pt } {
  const tip0 = pts[pts.length - 1]!, from = pts[pts.length - 2]!;
  const len = Math.hypot(tip0.x - from.x, tip0.y - from.y) || 1;
  const dx = (tip0.x - from.x) / len, dy = (tip0.y - from.y) / len, nx = -dy, ny = dx;
  const L = width * 1.18, W = width * 1.14;
  const tip = { x: tip0.x - dx * back, y: tip0.y - dy * back };
  const at = (along: number, side: number): Pt => ({ x: tip.x - dx * along + nx * side, y: tip.y - dy * along + ny * side });
  const half = (k: number): string => `Q${P(at(L * 0.5, k * W * 0.4))} ${P(at(L * 1.14, k * W))} Q${P(at(L * 0.86, k * W * 0.52))} ${P(at(L * 0.7, k * width * 0.5))}`;
  const d = `M${P(tip)} ${half(1)} L${P(at(L * 0.7, -width * 0.5))} Q${P(at(L * 0.86, -W * 0.52))} ${P(at(L * 1.14, -W))} Q${P(at(L * 0.5, -W * 0.4))} ${P(tip)}Z`;
  return { d, lit: `M${P(tip)} ${half(1)} L${P(at(L * 0.7, 0))}Z`, ridge: `M${P(at(2, 0))} L${P(at(L * 0.7, 0))}`, neck: at(L * 0.76, 0) };
}

/** Two chevrons of fletching just past the root of a long shaft. */
function fletchOf(pts: readonly Pt[], width: number): string | null {
  const a = pts[0]!, b = pts[1]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < width * 4.2) return null;
  const dx = (b.x - a.x) / len, dy = (b.y - a.y) / len, nx = -dy, ny = dx, h = width * 0.5;
  const v = (along: number): string => `M${P({ x: a.x + dx * along + nx * h, y: a.y + dy * along + ny * h })} L${P({ x: a.x + dx * (along + h * 0.8), y: a.y + dy * (along + h * 0.8) })} L${P({ x: a.x + dx * along - nx * h, y: a.y + dy * along - ny * h })}`;
  return `${v(width * 0.62)} ${v(width * 1.08)}`;
}

const lineOf = (pts: readonly Pt[]): string => pts.map((p, i) => `${i ? "L" : "M"}${P(p)}`).join(" ");

/** One attacker's arrows as one shape: every outline under every body, so a fork or a branch has no seam. */
function Arrows({ arrows }: { arrows: readonly FableArrow[] }): JSX.Element {
  const parts = arrows.map((a) => {
    const head = headOf(a.pts, a.width), second = a.heads === 2 ? headOf(a.pts, a.width, a.width * 0.8) : null;
    return { a, head, second, shaft: lineOf([...a.pts.slice(0, -1), head.neck]), solid: a.tone !== "ghost", style: `--s:${a.width.toFixed(1)}px` };
  });
  const ghost = arrows.every((a) => a.tone === "ghost");
  // What is only possible is an empty arrow: a dashed rim, cut out of the stroke by a mask, nothing inside.
  if (ghost)
    return (
      <g class="fable-arrow ghost">
        {parts.map(({ a, head, shaft, style }) => (
          <g key={a.key} style={style}>
            <mask id={`fable-rim-${a.key}`} maskUnits="userSpaceOnUse" x="-50" y="-50" width="4000" height="4000">
              <path class="rim-out" d={shaft} />
              <path class="rim-in" d={shaft} />
              <path class="rim-cut" d={head.d} />
            </mask>
            <path class="veil" d={shaft} />
            <path class="veil head" d={head.d} />
            <path class="rim" d={shaft} mask={`url(#fable-rim-${a.key})`} />
            <path class="rim head" d={head.d} />
          </g>
        ))}
      </g>
    );
  return (
    <g class="fable-arrow">
      {(["edge", "ink"] as const).map((pass) =>
        parts.map(({ a, head, second, shaft, style }) => (
          <g key={`${pass}${a.key}`} class={a.tone} style={style}>
            <path class={pass} d={shaft} />
            <path class={`${pass} head`} d={head.d} />
            {second ? <path class={`${pass} head`} d={second.d} /> : null}
          </g>
        )),
      )}
      {parts.map(({ a, head, second, shaft, solid, style }) => (
        <g key={`b${a.key}`} class={a.tone} style={style}>
          <path class="body" d={shaft} />
          {second ? <path class="body head back" d={second.d} /> : null}
          {second && solid ? <path class="ridge" d={second.ridge} /> : null}
          <path class="body head" d={head.d} />
          {solid ? <path class="facet" d={head.lit} /> : null}
        </g>
      ))}
      {parts.map(({ a, head, shaft, solid, style }) => {
        const fletch = solid && !a.branch ? fletchOf(a.pts, a.width) : null;
        return (
          <g key={`c${a.key}`} class={a.tone} style={style}>
            <path class="core" d={shaft} />
            {solid ? <path class="ridge" d={head.ridge} /> : null}
            {fletch ? <path class="fletch" d={fletch} /> : null}
            {solid && !a.branch ? <circle class="stud" cx={a.pts[0]!.x} cy={a.pts[0]!.y} r={a.width * 0.3} /> : null}
          </g>
        );
      })}
    </g>
  );
}

const SHIELD = SEAT_GLYPHS.shield[0]!.d;

function Shield({ at, size }: { at: Pt; size: number }): JSX.Element {
  const k = size / 19.2;
  return (
    <g class="fable-shield" transform={`translate(${(at.x - 12 * k).toFixed(1)} ${(at.y - 12 * k).toFixed(1)}) scale(${k.toFixed(3)})`}>
      <path class="plate" d="M12 2.4L19.6 5.2V11C19.6 16 16.3 19.7 12 21.6C7.7 19.7 4.4 16 4.4 11V5.2Z" />
      <path class="boss" d={SHIELD} />
    </g>
  );
}

/** A burst behind a figure Forge reported as dealt. */
const burst = (r: number): string =>
  Array.from({ length: 24 }, (_, i) => {
    const a = (i * Math.PI) / 12, k = i % 2 ? r * 0.74 : r * 1.16;
    return `${i ? "L" : "M"}${(Math.cos(a) * k).toFixed(1)} ${(Math.sin(a) * k).toFixed(1)}`;
  }).join(" ") + "Z";

/** A figure on an arrow: a dark cartouche with the sword while it is power on its way, a gold burst once it is damage. */
function Medal({ at, n, dealt, r }: { at: Pt; n: number; dealt: boolean; r: number }): JSX.Element {
  const text = String(n), font = r * 1.28;
  if (dealt)
    return (
      <g class="fable-medal dealt" transform={`translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`}>
        <path class="burst" d={burst(r * 1.08)} />
        <text y={font * 0.35} font-size={font * 1.04}>
          {text}
        </text>
      </g>
    );
  const icon = r * 1.02, wide = icon + text.length * font * 0.5 + r * 0.9;
  return (
    <g class="fable-medal" transform={`translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`}>
      <rect x={-wide / 2} y={-r} width={wide} height={r * 2} rx={r} />
      <g class="glyph" transform={`translate(${(-wide / 2 + r * 0.42).toFixed(1)} ${(-icon / 2).toFixed(1)}) scale(${(icon / 24).toFixed(3)})`}>
        {SEAT_GLYPHS.power.map((part, i) => (
          <path key={i} d={part.d} transform={part.turn ? `rotate(${part.turn.join(" ")})` : undefined} />
        ))}
      </g>
      <text x={wide / 2 - r * 0.5} y={font * 0.35} font-size={font} text-anchor="end">
        {text}
      </text>
    </g>
  );
}

function Label({ l, flow, u }: { l: NonNullable<FableArrow["label"]>; flow: Flow; u: number }): JSX.Element {
  const vertical = flow === "up" || flow === "down";
  const turn = l.along && vertical ? ` rotate(${flow === "down" ? 90 : -90})` : "";
  const anchor = l.along || !vertical ? "middle" : "start";
  const dy = !l.along && !vertical ? 20 * u : 0;
  return (
    <text class={`fable-label${l.along ? " along" : ""}`} transform={`translate(${l.at.x.toFixed(1)} ${(l.at.y + dy).toFixed(1)})${turn}`} text-anchor={anchor} dominant-baseline="central">
      {l.text}
    </text>
  );
}

function Card({ c }: { c: FableCard }): JSX.Element {
  const f = c.fighter, b = c.box;
  return (
    <div
      class={["fable-card", c.role, f.fallen ? "fallen" : "", f.mark ? `mark-${f.mark}` : "", c.count > 1 ? "stacked" : ""].filter(Boolean).join(" ")}
      data-combat-card={f.id}
      style={`left:${b.x.toFixed(1)}px;top:${b.y.toFixed(1)}px;width:${b.w.toFixed(1)}px;height:${b.h.toFixed(1)}px;--w:${b.w.toFixed(1)}px`}
    >
      {f.image ? <img src={f.image} alt={f.name} draggable={false} /> : <span class="name">{f.name}</span>}
      {f.stats !== null ? <b class="pt">{f.stats}</b> : null}
      {c.count > 1 ? (
        <b class="count" aria-label={`${c.count} identical attackers`}>
          ×{c.count}
        </b>
      ) : null}
      {f.damage || f.fallen ? (
        <span class="hit">
          {f.damage ? <b>{f.damage}</b> : null}
          {f.fallen ? <Icon kind="graveyard" /> : null}
        </span>
      ) : null}
      {c.role === "walker" ? <i class="aim" aria-label="Attacked" /> : null}
    </div>
  );
}

/** Where a seat's nameplate stands, CSS px: a fight sits under (or over) the plate it belongs to. */
export type PlateSpots = Readonly<Record<string, { readonly x: number; readonly top: number; readonly bottom: number }>>;

/** The plates as drawn (the chrome renderer measures them each frame it draws the focus). */
export function plateSpots(root: ParentNode): PlateSpots {
  const out: Record<string, { x: number; top: number; bottom: number }> = {};
  for (const el of root.querySelectorAll<HTMLElement>(".l-plate[data-plate]")) {
    const r = el.getBoundingClientRect();
    out[el.dataset["plate"]!] = { x: Math.round(r.left + r.width / 2), top: Math.round(r.top), bottom: Math.round(r.bottom) };
  }
  return out;
}

export function CombatFable({ view, state, room, plates, send }: { view: CombatPrototypeView; state: FableState; room: Omit<FableRoom, "plateX">; plates: PlateSpots; send: Send }): JSX.Element | null {
  const first = state.shown[0];
  if (!first && view.choosing !== "attack") return null;
  const { u, vw, vh } = room;
  const seals = [...state.tabs.values()].some((t) => t.seal !== null);
  const layout = layoutFable(view, state.shown, { ...room, seals, plateX: (seat) => (seat !== null ? (plates[seat]?.x ?? null) : null) });
  const flow = layout.flow;
  // An attack on me ends in one arrow at my plate carrying the total: what is coming, then what was dealt.
  const mine = first && flow === "down" ? plates[first.seat] : undefined;
  const dealt = view.resolved && !!first && first.dealt > 0;
  const total = first && flow === "down" ? (dealt ? first.dealt : first.unblocked) : 0;
  const totalFrom = Math.max(...layout.ends.map((e) => e.at.y), ...layout.cards.filter((c) => c.role === "bench").map((c) => c.box.y + c.box.h)) + 10 * u;
  const totalTo = (mine?.top ?? vh - 54 * u) - 9 * u;
  const totalX = mine?.x ?? vw / 2;
  const totalArrow: FableArrow | null =
    flow === "down" && total > 0 && totalTo - totalFrom > 70 * u
      ? {
          key: "total",
          group: "total",
          tone: dealt ? "dealt" : "strike",
          heads: 1,
          width: 44 * u,
          pts: [{ x: totalX, y: totalFrom }, { x: totalX, y: totalTo }],
          medal: { at: { x: totalX, y: totalFrom + (totalTo - totalFrom) * 0.4 }, n: total, dealt, r: 27 * u },
        }
      : null;
  // Declaring attackers with nothing yet sent at the defender I aim at: an empty arrow shows where they will go.
  const aimAt = view.choosing === "attack" && view.aim !== null && !state.shown.some((f) => f.seat === view.aim) ? plates[view.aim] : undefined;
  const benchTop = Math.min(...layout.cards.filter((c) => c.role === "bench").map((c) => c.box.y), vh - 228 * u);
  const aimArrow: FableArrow | null = aimAt ? { key: "aim", group: "aim", tone: "ghost", heads: 1, width: 30 * u, pts: [{ x: aimAt.x, y: benchTop - 18 * u }, { x: aimAt.x, y: aimAt.bottom + 16 * u }] } : null;
  const arrows = [...layout.arrows, ...(totalArrow ? [totalArrow] : []), ...(aimArrow ? [aimArrow] : [])];
  // One shape per attacker; what is only possible lies under what is declared.
  const shapes = new Map<string, FableArrow[]>();
  for (const a of arrows) {
    const k = `${a.tone === "ghost" ? "0" : "1"}${a.group}`;
    shapes.set(k, [...(shapes.get(k) ?? []), a]);
  }
  const ordered = [...shapes].sort(([a], [b]) => Number(a[0]) - Number(b[0]));
  return (
    <section
      class={`combat-fable flow-${flow}${view.choosing ? ` choosing-${view.choosing}` : ""}${view.resolved ? " resolved" : ""}`}
      aria-label="Combat"
      data-fable-page={state.shown.map((f) => f.seat).join(",")}
      style={`--card:${layout.cardW.toFixed(1)}px`}
    >
      {layout.cards.map((c) => (
        <Card key={`${c.role === "bench" ? "r" : "c"}${c.id}`} c={c} />
      ))}
      <svg class="fable-arrows" width={vw} height={vh} viewBox={`0 0 ${vw} ${vh}`} aria-hidden="true">
        {layout.dividers.map(([a, b], i) => (
          <path key={`d${i}`} class="fable-divider" d={`M${P(a)} L${P(b)}`} />
        ))}
        {ordered.map(([k, group]) => (
          <Arrows key={`${k}:${group.map((a) => `${a.key}${a.tone}${a.pts.length}`).join()}`} arrows={group} />
        ))}
        {arrows.map((a) => (a.shield ? <Shield key={`s${a.key}`} at={a.shield.at} size={a.shield.size} /> : null))}
        {arrows.map((a) => (a.medal ? <Medal key={`m${a.key}:${a.medal.dealt ? "d" : "p"}`} {...a.medal} /> : null))}
        {arrows.map((a) => (a.label ? <Label key={`l${a.key}`} l={a.label} flow={flow} u={u} /> : null))}
      </svg>
      <button class="fable-close" type="button" aria-label="Dismiss combat" onClick={() => send({ t: "dismiss" })}>
        ✕
      </button>
    </section>
  );
}
