// The battle focus's marks: what says an attack's direction, that it is blocked, how much is unblocked, trample, and
// damage. Three languages drawn from the Grimoire's own materials, switchable while the direction is chosen
// (?marks=ember|bronze|rubric):
//   ember   the table's fire: a lance of banked ember from the attacker to what it meets, burnt brands for figures
//   bronze  the chrome's cast plates: a bronze blade with a lit inner line, figures in dark insets like a plate's life
//   rubric  the scribe's hand: a slip of vellum carrying a red-ink stroke and the old serif
// Pure SVG from the layout's strikes; nothing here measures the page.
import type { JSX } from "preact";
import { SEAT_GLYPHS } from "../theme";
import bronzeTex from "../theme/grimoire/tex/bronze.jpg";
import type { Flow, Pt, Strike } from "./combat-fable-layout";
import parchmentTex from "./style/parchment-ui.jpg";

export type MarkLanguage = "ember" | "bronze" | "rubric";
export const markLanguageOf = (v: string | null): MarkLanguage => (v === "bronze" || v === "rubric" ? v : "ember");

const P = (p: Pt): string => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const dist = (a: Pt, b: Pt): number => Math.hypot(b.x - a.x, b.y - a.y);

/** A path's corners rounded: a dense polyline, the same ends. */
function rounded(pts: readonly Pt[], r: number): Pt[] {
  if (pts.length < 3) return [...pts];
  const out: Pt[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]!, b = pts[i]!, c = pts[i + 1]!;
    const ra = Math.min(r, dist(a, b) / 2), rc = Math.min(r, dist(b, c) / 2);
    const p0 = lerp(b, a, ra / (dist(a, b) || 1)), p1 = lerp(b, c, rc / (dist(b, c) || 1));
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      out.push(lerp(lerp(p0, b, t), lerp(b, p1, t), t));
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

const lineOf = (pts: readonly Pt[]): string => pts.map((p, i) => `${i ? "L" : "M"}${P(p)}`).join(" ");

/** A fixed scatter in [0, 1): the same for the same seed, so a still is always the same. */
function scatter(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) >>> 0) % 10000) / 10000;
}

/** A band along a path whose width runs from `w0` to `w1`, its edges wandering a little: a flame, a pen stroke. */
function band(pts: readonly Pt[], w0: number, w1: number, wander: number, seed: number): string {
  const line = rounded(pts, w0 * 1.1);
  const lens = [0];
  for (let i = 1; i < line.length; i++) lens.push(lens[i - 1]! + dist(line[i - 1]!, line[i]!));
  const total = lens[lens.length - 1]! || 1;
  // (resampled evenly, so the wander has the same grain along a long mark and a short one)
  const n = Math.max(6, Math.round(total / 9)), rand = scatter(seed);
  const left: Pt[] = [], right: Pt[] = [];
  let j = 1;
  for (let k = 0; k <= n; k++) {
    const d = (total * k) / n;
    while (j < line.length - 1 && lens[j]! < d) j++;
    const a = line[j - 1]!, b = line[j]!, seg = lens[j]! - lens[j - 1]! || 1;
    const p = lerp(a, b, (d - lens[j - 1]!) / seg);
    const nx = -(b.y - a.y) / seg, ny = (b.x - a.x) / seg, t = k / n;
    const half = (w0 + (w1 - w0) * t) / 2;
    const jl = (rand() - 0.5) * wander * (k && k < n ? 1 : 0), jr = (rand() - 0.5) * wander * (k && k < n ? 1 : 0);
    left.push({ x: p.x + nx * (half + jl), y: p.y + ny * (half + jl) });
    right.push({ x: p.x - nx * (half + jr), y: p.y - ny * (half + jr) });
  }
  return `${lineOf(left)} ${right.reverse().map((p) => `L${P(p)}`).join(" ")}Z`;
}

/** The mark's end: where it points, and a frame to draw a head in (along the last leg, across it). */
function tipOf(pts: readonly Pt[]): { tip: Pt; at: (along: number, side: number) => Pt; angle: number } {
  const tip = pts[pts.length - 1]!, from = pts[pts.length - 2]!;
  const len = dist(from, tip) || 1, dx = (tip.x - from.x) / len, dy = (tip.y - from.y) / len;
  return { tip, at: (along, side) => ({ x: tip.x - dx * along - dy * side, y: tip.y - dy * along + dx * side }), angle: (Math.atan2(dy, dx) * 180) / Math.PI };
}

/** A leaf-shaped blade ending at the tip: a spearhead. */
function blade(pts: readonly Pt[], L: number, W: number, back = 0): string {
  const { at } = tipOf(pts), a = (along: number, side: number): Pt => at(along + back, side);
  return `M${P(a(0, 0))} Q${P(a(L * 0.42, W * 0.52))} ${P(a(L * 0.8, W * 0.5))} Q${P(a(L * 0.98, W * 0.4))} ${P(a(L, W * 0.2))} L${P(a(L, -W * 0.2))} Q${P(a(L * 0.98, -W * 0.4))} ${P(a(L * 0.8, -W * 0.5))} Q${P(a(L * 0.42, -W * 0.52))} ${P(a(0, 0))}Z`;
}

/** The shared paint: the bronze and vellum of the chrome, and the soft edges of fire and ink. */
export function MarkDefs(): JSX.Element {
  return (
    <defs>
      <pattern id="fable-bronze" patternUnits="userSpaceOnUse" width="300" height="300">
        <rect width="300" height="300" fill="#8a6a3a" />
        <image href={bronzeTex} width="300" height="300" preserveAspectRatio="xMidYMid slice" />
        <rect width="300" height="300" fill="#3a2410" opacity="0.38" />
      </pattern>
      <pattern id="fable-vellum" patternUnits="userSpaceOnUse" width="420" height="420">
        <rect width="420" height="420" fill="#e3d3ab" />
        <image href={parchmentTex} width="420" height="420" preserveAspectRatio="xMidYMid slice" />
      </pattern>
      <linearGradient id="fable-lamp" x1="0" y1="0" x2="0.6" y2="1">
        <stop offset="0" stop-color="#ffebbe" stop-opacity="0.3" />
        <stop offset="0.45" stop-color="#fff" stop-opacity="0" />
        <stop offset="1" stop-color="#000" stop-opacity="0.45" />
      </linearGradient>
      <radialGradient id="fable-brand" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="#1c0b05" stop-opacity="0.96" />
        <stop offset="0.72" stop-color="#170904" stop-opacity="0.94" />
        <stop offset="0.9" stop-color="#3a1a08" stop-opacity="0.7" />
        <stop offset="1" stop-color="#602e0e" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="fable-hot" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="#fff6d8" />
        <stop offset="0.5" stop-color="#ffc65c" />
        <stop offset="0.85" stop-color="#ff7a1a" stop-opacity="0.9" />
        <stop offset="1" stop-color="#c8321e" stop-opacity="0" />
      </radialGradient>
      <filter id="fable-flame" x="-40%" y="-40%" width="180%" height="180%">
        <feGaussianBlur stdDeviation="5" />
      </filter>
      <filter id="fable-soft" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur stdDeviation="1.1" />
      </filter>
      <filter id="fable-pen" x="-10%" y="-10%" width="120%" height="120%">
        <feTurbulence type="fractalNoise" baseFrequency="0.09" numOctaves="2" seed="7" result="n" />
        <feDisplacementMap in="SourceGraphic" in2="n" scale="2.6" />
      </filter>
    </defs>
  );
}

const SHIELD_D = "M12 2.4L19.6 5.2V11C19.6 16 16.3 19.7 12 21.6C7.7 19.7 4.4 16 4.4 11V5.2Z";

/** Where a blocker stops an attack: a bronze boss, the same in every language (bronze is what stops things here). */
function Boss({ at, size, quiet = false }: { at: Pt; size: number; quiet?: boolean }): JSX.Element {
  const k = size / 18.4;
  return (
    <g class={`fable-boss${quiet ? " quiet" : ""}`} transform={`translate(${(at.x - 12 * k).toFixed(1)} ${(at.y - 12 * k).toFixed(1)}) scale(${k.toFixed(3)})`}>
      <path class="rim" d={SHIELD_D} />
      <path class="metal" d={SHIELD_D} />
      <path class="lamp" d={SHIELD_D} />
      <path class="ridge" d="M12 4.6V19.4" />
      <circle class="stud" cx="12" cy="10.6" r="2.3" />
    </g>
  );
}

const sword = (x: number, y: number, size: number, cls: string): JSX.Element => (
  <g class={cls} transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${(size / 24).toFixed(3)})`}>
    {SEAT_GLYPHS.power.map((part, i) => (
      <path key={i} d={part.d} transform={part.turn ? `rotate(${part.turn.join(" ")})` : undefined} />
    ))}
  </g>
);

/** The ring of the danger sigil, as a brand leaves it: a ring, a finer one inside, short rays between. */
function sigil(r: number): string {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    return `M${(Math.cos(a) * r * 0.8).toFixed(1)} ${(Math.sin(a) * r * 0.8).toFixed(1)}L${(Math.cos(a) * r * 0.95).toFixed(1)} ${(Math.sin(a) * r * 0.95).toFixed(1)}`;
  }).join(" ");
  return rays;
}

/** A figure on a mark. */
function Figure({ lang, at, n, dealt, r }: { lang: MarkLanguage; at: Pt; n: number; dealt: boolean; r: number }): JSX.Element {
  const text = String(n), move = `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`;
  if (lang === "ember") {
    // Burnt into the page: a dark brand with the figure in what heat is left; white-hot once it is damage.
    const R = r * 1.25;
    return (
      <g class={`fable-figure ember${dealt ? " dealt" : ""}`} transform={move}>
        <circle class="burn" r={R * 1.22} />
        {dealt ? <circle class="hot" r={R * 1.02} /> : null}
        <circle class="ring" r={R * 0.98} />
        <circle class="ring fine" r={R * 0.78} />
        <path class="rays" d={sigil(R)} />
        <text y={R * 0.36} font-size={R * 1.12}>
          {text}
        </text>
      </g>
    );
  }
  if (lang === "bronze") {
    // Set into the metal like a plate's life: a dark inset, cream figures; oxblood enamel once it is damage.
    const font = r * 1.3, icon = r * 0.95, wide = icon + text.length * font * 0.52 + r * 1.0;
    return (
      <g class={`fable-figure bronze${dealt ? " dealt" : ""}`} transform={move}>
        <rect class="rim" x={-wide / 2 - 2.5} y={-r - 2.5} width={wide + 5} height={r * 2 + 5} rx="5" />
        <rect class="rim metal" x={-wide / 2 - 2.5} y={-r - 2.5} width={wide + 5} height={r * 2 + 5} rx="5" />
        <rect class="inset" x={-wide / 2} y={-r} width={wide} height={r * 2} rx="3" />
        {sword(-wide / 2 + r * 0.36, -icon / 2, icon, "glyph")}
        <text x={wide / 2 - r * 0.42} y={font * 0.35} font-size={font} text-anchor="end">
          {text}
        </text>
      </g>
    );
  }
  // Written on a slip of vellum in the scribe's red; a blot of the same ink once it is damage.
  const R = r * 1.18;
  return (
    <g class={`fable-figure rubric${dealt ? " dealt" : ""}`} transform={move}>
      <circle class="slip" r={R * 1.16} />
      <circle class={dealt ? "blot" : "ring"} r={dealt ? R * 1.02 : R * 0.94} filter="url(#fable-pen)" />
      <text y={R * 0.38} font-size={R * 1.28}>
        {text}
      </text>
    </g>
  );
}

/** One attacker's marks, in a language. */
export function Marks({ lang, strikes, flow, u }: { lang: MarkLanguage; strikes: readonly Strike[]; flow: Flow; u: number }): JSX.Element {
  const seed = strikes[0] ? [...strikes[0].group].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) : 1;
  const solid = strikes.filter((s) => s.state !== "possible"), maybe = strikes.filter((s) => s.state === "possible");
  const vertical = flow === "up" || flow === "down";
  return (
    <g class={`fable-marks ${lang}`}>
      {maybe.map((s) => (
        <Possible key={s.key} lang={lang} s={s} seed={seed} />
      ))}
      {lang === "ember" ? <Ember strikes={solid} seed={seed} /> : lang === "bronze" ? <Bronze strikes={solid} /> : <Rubric strikes={solid} seed={seed} />}
      {strikes.map((s) => (s.shield ? <Boss key={`b${s.key}`} at={s.shield.at} size={s.shield.size} /> : null))}
      {strikes.map((s) => (s.figure ? <Figure key={`f${s.key}${s.figure.dealt ? "d" : ""}`} lang={lang} {...s.figure} /> : null))}
      {strikes.map((s) => {
        if (!s.label) return null;
        const turn = s.label.along && vertical ? ` rotate(${flow === "down" ? 90 : -90})` : "";
        const dy = !s.label.along && !vertical ? 20 * u : 0;
        return (
          <text key={`l${s.key}`} class={`fable-word ${lang}${s.label.along ? " along" : ""}`} transform={`translate(${s.label.at.x.toFixed(1)} ${(s.label.at.y + dy).toFixed(1)})${turn}`} text-anchor={s.label.along || !vertical ? "middle" : "start"} dominant-baseline="central">
            {s.label.text}
          </text>
        );
      })}
    </g>
  );
}

/** Ember: the attack scorches its way across the page, as the danger brand is burnt into it: a charred line with the
 *  fire still live inside, hottest where it has got to, a flare where it lands and sparks drifting off it. */
function Ember({ strikes, seed }: { strikes: readonly Strike[]; seed: number }): JSX.Element {
  const parts = strikes.map((s, i) => {
    const dealt = s.state === "dealt", w = s.width * (dealt ? 1.1 : 1), { tip, at } = tipOf(s.pts), rand = scatter(seed + i * 29);
    return {
      s, w, tip,
      char: band(s.pts, s.branch ? w * 0.86 : w * 1.2, w * 0.7, w * 0.2, seed + i * 17),
      fire: band(s.pts, s.branch ? w * 0.5 : w * 0.74, w * 0.36, w * 0.14, seed + i * 17 + 1),
      heart: band(s.pts, w * 0.2, w * 0.2, w * 0.05, seed + i * 17 + 3),
      tongue: blade(s.pts, w * 1.5, w * 1.24),
      second: s.heads === 2 ? blade(s.pts, w * 1.5, w * 1.24, w * 0.9) : null,
      glint: blade(s.pts, w * 0.9, w * 0.4, w * 0.22),
      flare: at(w * 0.5, 0),
      sparks: Array.from({ length: s.state === "raised" ? 5 : 8 }, () => ({ ...at(-w * 0.3 + rand() * w * 3, (rand() - 0.5) * w * 2.6), r: 0.9 + rand() * 1.5 })),
    };
  });
  return (
    <>
      {parts.map(({ s, char, tongue, second }) => (
        <g key={`c${s.key}`} class="ember char">
          <path class="singe" d={`${char} ${tongue}`} />
          <path class="burn" d={char} />
          <path class="burn" d={tongue} />
          {second ? <path class="burn" d={second} /> : null}
        </g>
      ))}
      {parts.map(({ s, w, fire, heart, tongue, second, glint, flare, sparks }) => (
        <g key={`f${s.key}`} class={`ember live ${s.state}`}>
          <path class="haze" d={`${fire} ${tongue}`} />
          <path class="fire" d={fire} />
          {second ? <path class="point back" d={second} /> : null}
          <path class="point" d={tongue} />
          <path class="heart" d={heart} />
          <circle class="flare" cx={flare.x.toFixed(1)} cy={flare.y.toFixed(1)} r={(w * 0.72).toFixed(1)} />
          <path class="glint" d={glint} />
          {sparks.map((p, k) => (
            <circle key={k} class={`spark s${k % 3}`} cx={p.x.toFixed(1)} cy={p.y.toFixed(1)} r={p.r.toFixed(1)} />
          ))}
        </g>
      ))}
    </>
  );
}

/** Bronze: a cast blade riveted to the attacker, an ember lit down its middle while it is live. */
function Bronze({ strikes }: { strikes: readonly Strike[] }): JSX.Element {
  const parts = strikes.map((s) => {
    const line = rounded(s.pts, s.width * 0.9), { at } = tipOf(s.pts), L = s.width * 1.55, W = s.width * 1.5;
    return { s, head: blade(s.pts, L, W), second: s.heads === 2 ? blade(s.pts, L, W, s.width * 0.9) : null, shaft: lineOf([...line.slice(0, -1), at(L * 0.8, 0)]), ridge: `M${P(at(3, 0))} L${P(at(L * 0.86, 0))}` };
  });
  return (
    <>
      {parts.map(({ s, head, second, shaft }) => (
        <g key={`r${s.key}`} class="bronze rim" style={`--s:${s.width.toFixed(1)}px`}>
          <path class="bar" d={shaft} />
          <path class="tip" d={head} />
          {second ? <path class="tip" d={second} /> : null}
        </g>
      ))}
      {parts.map(({ s, head, second, shaft, ridge }) => (
        <g key={`m${s.key}`} class={`bronze metal ${s.state}`} style={`--s:${s.width.toFixed(1)}px`}>
          <path class="bar" d={shaft} />
          <path class="bar lamp" d={shaft} />
          {second ? <path class="tip" d={second} /> : null}
          <path class="tip" d={head} />
          <path class="tip lamp" d={head} />
          <path class="lit" d={shaft} />
          <path class="ridge" d={ridge} />
          {s.branch ? null : <circle class="rivet" cx={s.pts[0]!.x} cy={s.pts[0]!.y} r={s.width * 0.2} />}
        </g>
      ))}
    </>
  );
}

/** Rubric: a slip of vellum laid between the cards, a stroke of red ink on it ending in a drawn point. */
function Rubric({ strikes, seed }: { strikes: readonly Strike[]; seed: number }): JSX.Element {
  const parts = strikes.map((s, i) => {
    const line = rounded(s.pts, s.width * 0.9), { at } = tipOf(s.pts), w = s.width;
    const slipEnd = `M${P(at(w * 1.25, w * 0.72))} L${P(at(-1, 0))} L${P(at(w * 1.25, -w * 0.72))}Z`;
    return {
      s,
      slip: lineOf([...line.slice(0, -1), at(w * 1.2, 0)]),
      slipEnd,
      stroke: band([...s.pts.slice(0, -1), at(w * 0.5, 0)], w * 0.3, w * 0.16, w * 0.07, seed + i * 13),
      barb: `M${P(at(w * 0.95, w * 0.44))} Q${P(at(w * 0.45, w * 0.12))} ${P(at(w * 0.12, 0))} Q${P(at(w * 0.45, -w * 0.12))} ${P(at(w * 0.95, -w * 0.44))}`,
      barb2: s.heads === 2 ? `M${P(at(w * 1.6, w * 0.44))} Q${P(at(w * 1.1, w * 0.12))} ${P(at(w * 0.78, 0))} Q${P(at(w * 1.1, -w * 0.12))} ${P(at(w * 1.6, -w * 0.44))}` : null,
    };
  });
  return (
    <>
      {parts.map(({ s, slip, slipEnd }) => (
        <g key={`e${s.key}`} class="rubric edge" style={`--s:${s.width.toFixed(1)}px`}>
          <path class="slip" d={slip} />
          <path class="end" d={slipEnd} />
        </g>
      ))}
      {parts.map(({ s, slip, slipEnd }) => (
        <g key={`v${s.key}`} class="rubric vellum" style={`--s:${s.width.toFixed(1)}px`}>
          <path class="slip" d={slip} />
          <path class="end" d={slipEnd} />
        </g>
      ))}
      {parts.map(({ s, stroke, barb, barb2 }) => (
        <g key={`i${s.key}`} class={`rubric ink ${s.state}`} style={`--s:${s.width.toFixed(1)}px`} filter="url(#fable-pen)">
          <path class="stroke" d={stroke} />
          <path class="barb" d={barb} />
          {barb2 ? <path class="barb" d={barb2} /> : null}
        </g>
      ))}
    </>
  );
}

/** Trample that may yet go through: only the promise of the mark, in each language. */
function Possible({ lang, s, seed }: { lang: MarkLanguage; s: Strike; seed: number }): JSX.Element {
  const line = rounded(s.pts, s.width), { at } = tipOf(s.pts), w = s.width;
  if (lang === "ember") {
    // Sparks drifting where the fire would go; nothing burns yet.
    const lens = [0];
    for (let i = 1; i < line.length; i++) lens.push(lens[i - 1]! + dist(line[i - 1]!, line[i]!));
    const total = lens[lens.length - 1]!, rand = scatter(seed + 91), n = Math.max(6, Math.round(total / 11));
    const dots = Array.from({ length: n }, (_, k) => {
      const d = (total * (k + 0.5)) / n;
      let j = 1;
      while (j < line.length - 1 && lens[j]! < d) j++;
      const p = lerp(line[j - 1]!, line[j]!, (d - lens[j - 1]!) / (lens[j]! - lens[j - 1]! || 1));
      return { x: p.x + (rand() - 0.5) * w * 0.5, y: p.y + (rand() - 0.5) * w * 0.5, r: 1.3 + rand() * 1.6 };
    });
    return (
      <g class="ember possible">
        {dots.map((p, k) => (
          <circle key={k} class={`spark s${k % 3}`} cx={p.x.toFixed(1)} cy={p.y.toFixed(1)} r={p.r.toFixed(1)} />
        ))}
        <path class="point unlit" d={blade(s.pts, w * 1.5, w * 1.35)} />
      </g>
    );
  }
  if (lang === "bronze")
    // An empty channel: two thin rails and an open socket where the blade would seat.
    return (
      <g class="bronze possible" style={`--s:${w.toFixed(1)}px`}>
        <path class="rails" d={lineOf([...line.slice(0, -1), at(w * 1.2, 0)])} />
        <path class="channel" d={lineOf([...line.slice(0, -1), at(w * 1.2, 0)])} />
        <path class="socket" d={blade(s.pts, w * 1.55, w * 1.5)} />
      </g>
    );
  // Pricked out for the pen, not yet inked.
  return (
    <g class="rubric possible" style={`--s:${w.toFixed(1)}px`}>
      <path class="slip" d={lineOf([...line.slice(0, -1), at(w * 0.2, 0)])} />
      <path class="pricked" d={lineOf([...line.slice(0, -1), at(w * 0.3, 0)])} />
      <path class="pricked barb" d={`M${P(at(w * 0.95, w * 0.44))} L${P(at(w * 0.12, 0))} L${P(at(w * 0.95, -w * 0.44))}`} />
    </g>
  );
}

/** The total over my plate (or under a defender's): what is coming, or what was dealt. */
export function Total({ lang, at, n, dealt, r }: { lang: MarkLanguage; at: Pt; n: number; dealt: boolean; r: number }): JSX.Element {
  const text = String(n), move = `translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`;
  if (lang === "ember")
    return (
      <g class={`fable-total ember${dealt ? " dealt" : ""}`} transform={move}>
        <circle class="burn" r={r * 1.3} />
        {dealt ? <circle class="hot" r={r * 1.08} /> : null}
        <circle class="ring" r={r} />
        <circle class="ring fine" r={r * 0.8} />
        <path class="rays" d={sigil(r)} />
        <text y={r * 0.36} font-size={r * 1.08}>
          {text}
        </text>
      </g>
    );
  if (lang === "bronze") {
    const font = r * 1.26, icon = r * 0.9, wide = icon + text.length * font * 0.52 + r * 1.3, tall = r * 1.9;
    return (
      <g class={`fable-total bronze${dealt ? " dealt" : ""}`} transform={move}>
        <rect class="plate" x={-wide / 2 - 7} y={-tall / 2 - 7} width={wide + 14} height={tall + 14} rx="6" />
        <rect class="plate metal" x={-wide / 2 - 7} y={-tall / 2 - 7} width={wide + 14} height={tall + 14} rx="6" />
        <rect class="plate lamp" x={-wide / 2 - 7} y={-tall / 2 - 7} width={wide + 14} height={tall + 14} rx="6" />
        <rect class="inset" x={-wide / 2} y={-tall / 2} width={wide} height={tall} rx="3" />
        {sword(-wide / 2 + r * 0.4, -icon / 2, icon, "glyph")}
        <text x={wide / 2 - r * 0.5} y={font * 0.35} font-size={font} text-anchor="end">
          {text}
        </text>
      </g>
    );
  }
  const font = r * 1.5, wide = text.length * font * 0.56 + r * 2.2, tall = r * 2.1;
  return (
    <g class={`fable-total rubric${dealt ? " dealt" : ""}`} transform={move}>
      <rect class="slip" x={-wide / 2} y={-tall / 2} width={wide} height={tall} rx="4" />
      <path class="rule" d={`M${(-wide / 2 + 6).toFixed(1)} ${(tall / 2 - 5).toFixed(1)} H${(wide / 2 - 6).toFixed(1)}`} filter="url(#fable-pen)" />
      {sword(-wide / 2 + r * 0.45, -r * 0.5, r, "glyph")}
      <text x={wide / 2 - r * 0.55} y={font * 0.33} font-size={font} text-anchor="end">
        {text}
      </text>
    </g>
  );
}
