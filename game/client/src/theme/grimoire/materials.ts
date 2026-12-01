// Material and light parameters of the table, named: the numbers old h.js and fx.js set inline. The scene's three.js
// host reads these; nothing here imports three.
import { fx, signal } from "../tokens";

/**
 * A card in world units: it is 1 tall (88 mm), so 0.3 mm of card stock is 0.0034. (Layout's CW, CH and TH are the same
 * numbers; a test holds them equal.)
 */
export const card = { w: 0.716, h: 1, thickness: 0.0034, corner: 0.045, curveSegments: 4 } as const;

/**
 * A card as an object on the table: lit card stock at its true thickness, so a pile of 14 lands is 5 mm and a library of
 * 67 about 2 cm. Its faces are lit paper with a faint grain; its cut edges are cream stock; a pile's walls show a fine
 * line per card.
 */
export const slab = {
  /** One card's stock, world units (its true thickness). */
  depth: card.thickness,
  /** The stock's colour where it is cut (a token's a little greyer), and how rough the paper is. */
  stock: 0xe2d3ac,
  tokenStock: 0xcdbf98,
  roughness: 0.85,
  /** A face: how glossy the card stock is, how much of the room it reflects, and its grain (a bump, its tile per card). */
  face: { roughness: 0.52, env: 0.5, grain: 0.0009, grainTiles: [5, 7] as const },
  /** What each card under the top one adds to a block (its true thickness), and the most a block rises. */
  step: card.thickness,
  cap: 0.5,
  /** A mixed pile is a staircase: each card lies on the one under it, turned this much past it. */
  stairTurn: 0.035,
  stairShow: 5,
  /** The contact shade under a single lying card (too thin for the lamp's shadow map): this much larger than it, this dark. */
  contact: { grow: 1.1, opacity: 0.5 },
  /** A standing card's foot rests on the vellum: its lowest corner this far off it. */
  standOff: 0.004,
} as const;

/**
 * A pile of copies under its top card is tossed, never squared: each card a little off the one over it and turned a
 * little, the same every time for the same pile. `loose` cards are drawn whole (the rest are the block under them).
 * Under a standing copy the pile lies on the page beneath its foot and forward of the foot line (`lip`), where its edges
 * and its die show: a standing card leaned to face me hides the page behind it for more than a card's length. It lies a
 * little out to the lit side (`out`, toward the lamp) but stays inside its own place, since a tapped neighbour lies
 * flat right up to its edge.
 */
export const heap = {
  loose: 6,
  /** How far a tossed card strays (world units) and turns (radians), and a whole heap's own turn. */
  stray: 0.04,
  turn: 0.1,
  yaw: 0.05,
  out: 0.06,
  lip: 0.38,
  /** A heap at the screen's edge is drawn in toward its card until its lit corner (and its dice) are this far inside, a share of the screen's half width. */
  edge: 0.012,
  /** The block under a standing copy's loose cards rises no higher than this (its foot stands in it). */
  cap: 0.06,
} as const;

/**
 * Dice count copies: polished bone, numerals cut and inked, lit by the lamp and the room as the cards are and shaded by
 * the lamp's shadow alone. They are a size up
 * from life (a card is 88 mm: the d6 is 19 mm, the d20 29 mm across), because the table is seen at a fifth of life size
 * and a numeral must still be read. `d6` is its edge, `d10` its girdle's radius, `d20` its corners' radius; `bevel` the
 * share of each face given to its rounded edge.
 */
export const dice = {
  d6: 0.215,
  d10: 0.152,
  d20: 0.185,
  bevel: 0.13,
  roughness: 0.38,
  env: 1.6,
  /** Dice side by side leave this much space (a share of their width), with a slight individual turn. */
  gap: 1.06,
  yaw: { d6: 0.14, d10: 0.05, d20: 0.05 },
  /** Turn partly toward the seat so numerals stay close to upright at the edge of the screen. */
  aim: 0.6,
  /** A die whose count changed hops and tumbles to its new face: how long (s) and how high. */
  tumble: 0.35,
  hop: 0.12,
} as const;

/** What a card's edge burns with, by signal: the band's width in uv (a fraction of the card). */
export const rim = {
  /** No signal: the rim is dark and thin. */
  idle: 0.028,
  /** What you can act on: a soft ember ring that breathes. */
  option: 0.024,
  /** What a moment brings forward: the lamp's light round its edge, soft and still (just under the hard band). */
  lit: 0.036,
  /** How bright that edge burns: enough to find at a glance across the table, still under the ember's flame. */
  litGain: 1.3,
  /** Chosen: a gilt band three embers wide, crisp and unlit, a line of ink round it. */
  selected: 0.072,
  /** Danger: a narrower band of blood, darkening and deepening with a heartbeat but never lit. */
  danger: 0.04,
  /** Where the band switches from soft ember glow to a hard gilt band. */
  hardAbove: 0.039,
  /** The option's breath: its colour scaled by 0.7 + 0.3 sin. The danger's heartbeat: 0.72 + 0.28 sin^4. */
  optionBreath: { base: 0.7, swing: 0.3 },
  dangerBeat: { base: 0.72, swing: 0.28 },
} as const;

/** The face shader's tone for the two looks: tapped keeps its colour but darkens and cools; dim greys out what is in the background. */
export const faceTone = {
  tap: { mix: 0.5, tint: [0.5, 0.5, 0.56] },
  dim: { grey: 0.42, amount: 0.88 },
} as const;

export const tone = { exposure: 0.95, msaaSamples: 2 } as const;

/** The pixel ratio cap for the renderer and composer. */
export const pixelRatio = { renderer: 2 } as const;

/** The camera's clip planes (its fov and place are layout's template). */
export const camera = { near: 1, far: 120 } as const;

/**
 * The light: one warm lamp up and to the left of the table, a little toward me, so standing cards face it and throw their
 * shade back and to the right across the page; its cone and distance make a pool that falls off toward the far corners.
 * The table's texture paints no lamplight of its own (the lamp does it). A warm fill from the room, and a faint
 * reflection of it for the card stock's sheen. Soft shadow maps, drawn again only while something moves. The shadow
 * map looks at the table alone (`focus`, a share of the lamp's cone), so its texels are fine enough to hold a die's
 * shadow and a heap's.
 */
export const lights = {
  lamp: {
    colour: 0xffcf98,
    intensity: 2800,
    angle: 0.62,
    penumbra: 1,
    decay: 2,
    at: { x: -11, y: 23, z: 6 },
    aim: { x: 0.5, y: 0, z: -3 },
    shadow: { size: 2048, radius: 3.5, near: 14, far: 48, bias: -0.00008, normalBias: 0.003, focus: 0.58 },
  },
  fill: { sky: 0xffe4c0, ground: 0x2a1a0e, intensity: 0.32 },
  room: { intensity: 0.08, blur: 0.04 },
} as const;

export const surface = {
  edge: { roughness: 0.8 },
  edgeDark: { roughness: 0.7 },
  bronze: { metalness: 0.75, roughness: 0.6 },
  chip: { metalness: 0.6, roughness: 0.5, radius: 0.16, height: 0.06, segments: 28 },
  /** The table plane: the tome's normal map repeats 6 x 5 at 0.6 strength. */
  table: { roughness: 0.95, normalScale: 0.6, normalRepeat: [6, 5] as const },
  /** A stack card's drop shadow, and a standee's cast shade (colour and opacity). */
  drop: { opacity: 0.75 },
  shade: { colour: 0x2a1806, opacity: 0.85, lift: 0.006 },
  /** The halo plane around a card is this many cards wide and tall. */
  halo: { w: 1.62, h: 1.46 },
} as const;

/** The FX palette stays with the tokens; re-exported so a renderer finds light and its colours together. */
export const palette = fx;

/**
 * A highlight steps chosen cards out of the table's light: they rise a little toward me, are drawn flat (1 is the face as
 * painted, unlit), and a thin halo in their meaning's colour rings them, while a scrim dims the rest of the table (its
 * alpha). Each moment has its look; `ms` is how long a card takes to step out or back. The tones: ember for mine (what I
 * may choose, what my spell aims at), blood for a threat (a spell aimed at what is mine), gold for a spell.
 */
export const highlight = {
  ms: 200,
  /** The stack as the focus: the spell held up, and what it aims at. The table stays plainly lit under it (the owner:
   *  much lighter than the render study's 0.55). */
  stack: { dim: 0.16, lift: 0.14, flat: 0.85, halo: 1 },
  /** Choosing targets: the cards I may choose. A lighter touch still: the table stays readable round them. */
  target: { dim: 0.12, lift: 0.12, flat: 0.8, halo: 1 },
  tones: { mine: signal.option, threat: signal.dangerRim, spell: signal.giltRim },
} as const;

/**
 * How the table falls back behind a focus (the stack, targets, a fight). Every focus asks for a strength (its scrim
 * alpha above); the mode says what that strength does to the table as drawn. `dark`: how much of the scrim's darkness is
 * kept, and toward what `shade` (null: the scrim's own near-black). `knee` and `crush`: light above the lit page's own
 * level (a label's bone, a die, a rim's flame) comes down toward it by this share, so nothing behind the focus outshines
 * it. `drain`: colour gives way to the `wash` (a tint on its own grey). `blur`: a soft focus's radius, design px. The
 * effects come in with the scrim and are whole from `full` up. `design`: the viewport height the px are for.
 *   veil    the old look: a near-black scrim and nothing else
 *   shadow  the page falls into warm shadow: bone and flame come down to the page's level
 *   soft    the table goes out of focus under a light shadow: its small print stops competing
 *   ink     the table drains to a sepia drawing of itself, a touch soft: colour and a hard edge are the focus's alone
 */
export const dim = {
  mode: "ink",
  full: 0.16,
  design: 834,
  modes: {
    veil: { dark: 1, shade: null, knee: 1, crush: 0, drain: 0, wash: [1, 1, 1], blur: 0 },
    shadow: { dark: 1.2, shade: 0x1c0f06, knee: 0.2, crush: 0.85, drain: 0.3, wash: [1.1, 0.96, 0.78], blur: 0 },
    soft: { dark: 1, shade: 0x1c0f06, knee: 0.25, crush: 0.7, drain: 0.2, wash: [1.1, 0.96, 0.78], blur: 2.5 },
    ink: { dark: 0.9, shade: 0x1c0f06, knee: 0.25, crush: 0.7, drain: 0.88, wash: [1.2, 0.95, 0.62], blur: 1.1 },
  },
} as const satisfies { mode: string; full: number; design: number; modes: Record<string, { dark: number; shade: number | null; knee: number; crush: number; drain: number; wash: readonly [number, number, number]; blur: number }> };

/**
 * The clash's shade: a light scrim over the table (`clash`, the owner found a deep one far too dark), and under the
 * fighters a calm ground of the page's own tone over the clash's area (`ground`: its colour and how much it covers,
 * `feather` px of soft edge), so no pile or name behind the fight shows through. Tuned on stills: nothing behind the
 * fight competes with it, and nothing reads as a hole in the table. A fighter on the plane takes `fighters` of the lamp
 * it would have on the table beneath: the plane stands over the bright near middle, and its cards come from the leaves.
 */
export const shade = { clash: 0.24, ground: { colour: 0xc9b48a, alpha: 0.86, feather: 26, pad: 14 }, fighters: 0.9 } as const;

/**
 * A camera move onto a card or an area, and back: never free navigation, always a composed view. It comes down lower
 * than the table's camera (`elevation` from the table, radians) and a little from the right (`yaw`), narrower (`fov`,
 * degrees), near enough that its subject fills `fill` of the screen's height, over `ms` (eased in and out; reduced
 * motion cuts).
 */
export const zoom = { ms: 650, fov: 30, elevation: 0.66, yaw: 0.32, fill: 0.46, seatFill: 0.9 } as const;
