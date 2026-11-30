import { render } from "preact";
import type { JSX } from "preact";
import { SEAT_GLYPHS } from "../theme";
import type { CombatPrototypeView } from "./view";

type Point = readonly [number, number];
interface Stroke {
  readonly key: string;
  readonly path: string;
  readonly ink: string;
  readonly head: boolean;
  readonly fine?: boolean;
  readonly dashed?: boolean;
}
interface Badge {
  readonly key: string;
  readonly at: Point;
  readonly ink: string;
  readonly amount?: number;
  readonly label?: string;
  readonly shape?: string;
}
interface Drawing {
  readonly paths: Stroke[];
  readonly badges: Badge[];
}

const CRESTS: Readonly<Record<string, string>> = {
  left: "M-7 -7 H7 V7 H-7 Z",
  across: "M0 -9 L8 0 L0 9 L-8 0 Z",
  right: "M-5 -7 H5 L9 0 L5 7 H-5 L-9 0 Z",
  walker: "M0 -10 L9 0 L0 10 L-9 0 Z M0 -5 L5 0 L0 5 L-5 0 Z",
};
const crest = (el: HTMLElement, walker = false) => (walker ? "walker" : el.dataset["place"]);

const top = (r: DOMRect): Point => [r.x + r.width / 2, r.top - 5];
const bottom = (r: DOMRect): Point => [r.x + r.width / 2, r.bottom + 4];
const line = (a: Point, b: Point) => `M${a} L${b}`;
const bend = (a: Point, b: Point) => {
  const y = (a[1] + b[1]) / 2;
  return `M${a} C${a[0]},${y} ${b[0]},${y} ${b}`;
};

function directions(root: HTMLElement, view: CombatPrototypeView): Drawing {
  const paths: Stroke[] = [],
    badges: Badge[] = [];
  const plates = [...root.ownerDocument.querySelectorAll<HTMLElement>("[data-plate]")];
  const plate = (seat: string | null) => plates.find((p) => p.dataset["plate"] === seat);
  const inkOf = (el: HTMLElement) =>
    `color-mix(in srgb, ${getComputedStyle(el).getPropertyValue("--seat").trim() || "#d0ad78"} 76%, #fff1cb)`;
  const source = plate(view.sourceSeat);
  if (!source) return { paths, badges };
  const flags = view.arrows === "standards";
  const columns = new Map(
    [...root.querySelectorAll<HTMLElement>("[data-combat-column]")].map((el) => [
      Number(el.dataset["combatColumn"]),
      el,
    ]),
  );
  const cards = [...columns.values()].flatMap((el) =>
    [...el.querySelectorAll<HTMLElement>("[data-combat-card]")].map((c) => c.getBoundingClientRect()),
  );
  if (!cards.length) return { paths, badges };
  const rankTop = Math.min(...cards.map((r) => r.top));
  const rankBottom = Math.max(...cards.map((r) => r.bottom));
  const left = Math.max(20, Math.min(...cards.map((r) => r.left)) - 23);
  const right = Math.min(innerWidth - 20, Math.max(...cards.map((r) => r.right)) + 23);
  const sourceRect = source.getBoundingClientRect();
  const sourceAt = view.outgoing ? top(sourceRect) : bottom(sourceRect);
  const attackStart = view.outgoing ? bottom : top;
  const attackEnd = view.outgoing ? top : bottom;
  const sign = view.outgoing ? -1 : 1;
  const sourceInk = inkOf(source);
  const hub: Point = [sourceAt[0], view.outgoing ? rankBottom + 24 : rankTop - 22];
  paths.push({ key: "source", path: line(sourceAt, hub), ink: sourceInk, head: true });
  badges.push({ key: "source", at: sourceAt, ink: sourceInk, shape: crest(source) ?? "near" });
  if (flags) {
    const starts = [...columns.values()].flatMap((c) => {
      const face = c.querySelector("[data-combat-card]");
      return face ? [attackStart(face.getBoundingClientRect())[0]] : [];
    });
    paths.push({
      key: "rank",
      path: line([Math.min(hub[0], ...starts), hub[1]], [Math.max(hub[0], ...starts), hub[1]]),
      ink: sourceInk,
      head: false,
    });
  }

  for (const [index, f] of view.fronts.entries()) {
    const targetPlate = plate(f.targetSeat);
    const walker =
      f.targetCard &&
      [...root.querySelectorAll<HTMLElement>("[data-combat-destination]")].find(
        (el) => el.dataset["combatDestination"] === f.key,
      );
    const targetRect = (walker || targetPlate)?.getBoundingClientRect();
    if (!targetRect || !targetPlate) continue;
    const incoming = !walker && targetPlate.classList.contains("mine");
    const ink = inkOf(targetPlate);
    const end = incoming ? top(targetRect) : bottom(targetRect);
    const total: Point = [end[0], end[1] + (incoming ? -26 : 23)];
    const summary = view.resolved ? f.dealt : f.unblocked;
    badges.push({
      key: f.key,
      at: total,
      ink,
      amount: summary,
      label: `${f.target}: ${summary} ${view.resolved ? "damage dealt" : "unblocked power"}`,
      shape: crest(targetPlate, !!walker) ?? "near",
    });
    // Side and walker attacks loop out from the rank and return to the target's actual seat or card.
    const sideX = end[0] < innerWidth / 2 ? left - index * 7 : right + index * 7;
    const lowY = Math.min(innerHeight - 132 + index * 7, rankBottom + 18 + index * 8);
    const wing = f.pairings.flatMap((p) => {
      const el = columns.get(p.attacker.id);
      return el ? [el.getBoundingClientRect()] : [];
    });
    const wingX = wing.length
      ? (Math.min(...wing.map((r) => r.left)) + Math.max(...wing.map((r) => r.right))) / 2
      : end[0];
    const joined = flags || view.outgoing;
    const gate: Point = view.outgoing ? [wingX, rankTop - 24] : [end[0], lowY];
    const laneEnd = (from: Point) => {
      if (incoming || view.outgoing) return bend(from, end);
      return `M${from} C${from[0]},${lowY} ${sideX},${lowY} ${sideX},${lowY} V${total[1] + 26} Q${sideX},${total[1] + 14} ${end[0]},${total[1] + 13} L${end}`;
    };

    let continues = false;
    for (const p of f.pairings) {
      const card = columns.get(p.attacker.id);
      const faces = [...(card?.querySelectorAll<HTMLElement>("[data-combat-card]") ?? [])];
      const [attacker, ...blockers] = faces.map((el) => el.getBoundingClientRect());
      if (!attacker) continue;
      const k = String(p.attacker.id);
      const aTop = attackStart(attacker),
        aBottom = attackEnd(attacker);
      const feed = flags ? line([aTop[0], hub[1]], aTop) : bend(hub, aTop);
      paths.push({ key: `${k}-in`, path: feed, ink: sourceInk, head: true, fine: !flags });
      if (flags || view.fronts.length > 1)
        badges.push({
          key: `${k}-flag`,
          at: [aTop[0] + attacker.width / 2 - 11, aTop[1] - sign * 7],
          ink,
          shape: crest(targetPlate, !!walker) ?? "near",
        });

      for (const [i, b] of blockers.entries())
        paths.push({ key: `${k}-block-${i}`, path: bend(aBottom, attackStart(b)), ink: sourceInk, head: true });
      if (p.blocked && !blockers.length)
        paths.push({
          key: `${k}-stop`,
          path: line(aBottom, [aBottom[0], aBottom[1] + sign * 14]),
          ink: sourceInk,
          head: false,
        });

      const bypass = p.blocked && (p.dealt > 0 || (!view.resolved && p.attacker.keywords.includes("Trample")));
      if (p.blocked && !bypass) continue;
      const edge = Math.max(attacker.right, ...blockers.map((b) => b.right)) + 6;
      const after: Point = bypass
        ? [
            edge,
            view.outgoing
              ? Math.min(attacker.top - 44, ...blockers.map((b) => b.top)) - 5
              : Math.max(attacker.bottom + 44, ...blockers.map((b) => b.bottom)) + 5,
          ]
        : aBottom;
      if (bypass)
        paths.push({
          key: `${k}-bypass`,
          path: `M${aBottom} Q${edge},${aBottom[1]} ${edge},${aBottom[1] + sign * 22} L${after}`,
          ink,
          head: false,
          dashed: !p.dealt,
        });
      continues = true;
      const tail = joined ? bend(after, gate) : laneEnd(after);
      paths.push({ key: `${k}-out`, path: tail, ink, head: !joined, fine: joined, dashed: bypass && !p.dealt });
    }
    if (joined && continues) paths.push({ key: `${f.key}-rail`, path: laneEnd(gate), ink, head: true });
    // This short end cap links even a zero summary to the corresponding target.
    paths.push({ key: `${f.key}-end`, path: line(total, end), ink, head: true, fine: true });
  }
  return { paths, badges };
}

function Crest({ shape }: { shape: string | undefined }): JSX.Element {
  const path = shape && CRESTS[shape];
  return path ? (
    <path class="combat-route-rune" d={path} fill-rule="evenodd" />
  ) : (
    <circle class="combat-route-rune" r="7" />
  );
}

const lastDrawing = new WeakMap<HTMLElement, string>();

/** Measure the printed faces and plates after the chrome has committed both. */
export function paintCombatDirection(layer: HTMLElement, view?: CombatPrototypeView): void {
  if (!view || view.design !== "ranks" || (view.arrows !== "flow" && view.arrows !== "standards")) return;
  const root = layer.querySelector<HTMLElement>(".combat-prototype.with-directions");
  const host = root?.querySelector<HTMLElement>(".combat-direction-host");
  if (!root || !host) return;
  const drawing = directions(root, view);
  const key = JSON.stringify([view.arrows, view.step, view.resolved, drawing]);
  if (lastDrawing.get(host) === key) return;
  lastDrawing.set(host, key);
  render(<CombatDirection drawing={drawing} view={view} />, host);
}

function CombatDirection({ drawing, view }: { drawing: Drawing; view: CombatPrototypeView }): JSX.Element {
  return (
    <svg
      class={`combat-directions ${view.arrows}`}
      role="img"
      aria-label={view.step ? `Combat routes from ${view.source}, ${view.step}` : `Combat routes from ${view.source}`}
    >
      {drawing.paths.map((p, i) => (
        <g key={p.key} style={{ "--route-ink": p.ink }}>
          {p.head ? (
            <defs>
              <marker
                id={`combat-arrow-${i}`}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="13"
                markerHeight="13"
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <path d="M0 0 L8 4 L0 8 Z" class="combat-arrowhead" />
              </marker>
            </defs>
          ) : null}
          <path d={p.path} class="combat-route-shadow" />
          <path
            d={p.path}
            class={`combat-route${p.fine ? " fine" : ""}${p.dashed ? " dashed" : ""}`}
            marker-end={p.head ? `url(#combat-arrow-${i})` : undefined}
          />
        </g>
      ))}
      {drawing.badges.map(({ key, at, ink, amount, label, shape }) => (
        <g key={key} transform={`translate(${at})`} style={{ "--route-ink": ink }}>
          {amount === undefined ? (
            <Crest shape={shape} />
          ) : (
            <>
              <title>{label}</title>
              <rect class="combat-route-counter" x="-31" y="-15" width="62" height="30" rx="5" />
              <svg x="-26" y="-7" width="14" height="14" viewBox="0 0 24 24" class="combat-route-icon">
                {SEAT_GLYPHS.power.map((p, i) => (
                  <path key={i} d={p.d} transform={p.turn ? `rotate(${p.turn.join(" ")})` : undefined} />
                ))}
              </svg>
              <text class="combat-route-number" text-anchor="middle" dominant-baseline="central">
                {amount}
              </text>
              <g transform="translate(0,-17)">
                <Crest shape={shape} />
              </g>
              {view.resolved ? (
                <path class="combat-route-state" d="M21 -7 L23 -2 L28 0 L23 2 L21 7 L19 2 L14 0 L19 -2 Z" />
              ) : (
                <path class="combat-route-state pending" d="M18 -4 L23 0 L18 4" />
              )}
            </>
          )}
        </g>
      ))}
    </svg>
  );
}
