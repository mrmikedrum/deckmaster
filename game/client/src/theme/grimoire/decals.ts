// Soft shapes laid under and around cards: the halos of the signals, a stack card's drop shadow, a standee's shade and
// a held page's shadow. Ported from old h.js `buildGeometry` and `haloCanvas`; white where the material tints them.
import { begin, rr, seeded } from "./shapes";
import type { Canvas } from "./shapes";

export type HaloKind = "option" | "selected" | "danger";

export const HALO_PX = { w: 240, h: 300 } as const;

/** A halo, drawn white and tinted by its material, laid out like a plane around a card (1.62 x 1.46 of it). */
export function paintHalo(canvas: Canvas, kind: HaloKind): void {
  const g = begin(canvas, HALO_PX.w, HALO_PX.h),
    X = 39,
    Y = 39,
    W = 162,
    Hh = 222;
  g.strokeStyle = g.shadowColor = g.fillStyle = "#fff";
  if (kind === "selected") {
    // a thick, steady band
    g.shadowBlur = 26;
    g.lineWidth = 24;
    rr(g, X - 2, Y - 2, W + 4, Hh + 4, 20);
    g.stroke();
    g.stroke();
  } else if (kind === "danger") {
    // a ring inside target brackets
    g.shadowBlur = 22;
    g.lineWidth = 15;
    rr(g, X, Y, W, Hh, 16);
    g.stroke();
    g.stroke();
    g.shadowBlur = 10;
    g.lineWidth = 12;
    g.lineCap = "round";
    const o = 22,
      L = 40;
    for (const [x, y, dx, dy] of [
      [X - o, Y - o, 1, 1],
      [X + W + o, Y - o, -1, 1],
      [X - o, Y + Hh + o, 1, -1],
      [X + W + o, Y + Hh + o, -1, -1],
    ] as const) {
      g.beginPath();
      g.moveTo(x, y + dy * L);
      g.lineTo(x, y);
      g.lineTo(x + dx * L, y);
      g.stroke();
    }
  } else {
    // a soft ring that breathes
    g.shadowBlur = 28;
    g.lineWidth = 16;
    rr(g, X, Y, W, Hh, 18);
    g.stroke();
    g.stroke();
  }
}

/** A soft mask fitted to the card's outline, for its drop shadow or highlight. */
export function paintDrop(canvas: Canvas, light = false): void {
  const x = begin(canvas, 160, 200);
  x.shadowColor = x.fillStyle = light ? "#fff" : "#000";
  x.shadowBlur = light ? 20 : 24;
  rr(x, 30, 30, 100, 140, 10);
  x.fill();
}

export const SHADE_PX = { w: 128, h: 192 } as const;

/**
 * A standee's shadow: a soft card-shaped shade, darkest along the foot where the card meets the page, fading toward where
 * its top hangs over. The card covers its middle, so the shade is full right out to the card's outline (24..104, 24..168
 * here) and softens only beyond it: what shows past the card is its darkest edge, never a hard one.
 */
export function paintShade(canvas: Canvas): void {
  const x = begin(canvas, SHADE_PX.w, SHADE_PX.h);
  x.shadowColor = "#000";
  x.shadowBlur = 12;
  x.fillStyle = "#000";
  rr(x, 20, 20, 88, 152, 12);
  x.fill();
  const fall = x.createLinearGradient(0, 192, 0, 0);
  fall.addColorStop(0, "rgba(0,0,0,1)");
  fall.addColorStop(0.3, "rgba(0,0,0,.85)");
  fall.addColorStop(1, "rgba(0,0,0,.45)");
  x.shadowColor = "transparent";
  x.globalCompositeOperation = "destination-in";
  x.fillStyle = fall;
  x.fillRect(0, 0, 128, 192);
}

/** A page's shadow on the table while it is held up: its shape, soft all round. */
export function paintPageShade(canvas: Canvas): void {
  const x = begin(canvas, 256, 256);
  x.shadowColor = "#000";
  x.shadowBlur = 28;
  x.fillStyle = "#000";
  x.fillRect(40, 40, 176, 176);
}

/**
 * The dice's faces on one sheet, a cell each: a d6's six, a d10's ten digits, a d20's twenty, and a blank of bare bone for
 * the worn edges between faces. A die's geometry reads its faces from here (scene dice.ts), so every die on the table is
 * one texture.
 */
export const DICE_SHEET = { cols: 8, rows: 5, cell: 128, d6: 0, d10: 6, d20: 16, blank: 36 } as const;
/** A numeral's height on its cell, by die: the cell spans the face, so this is how much of the face the numeral fills. */
const DIE_NUMERAL = { d6: 0.6, d10: 0.4, d20: 0.4, d20wide: 0.35 } as const;

/**
 * The dice sheet: aged bone, a little darker toward each face's edge where hands have worn it, its numerals cut in and
 * filled with dark ink in the table's numeral face. A 6 and a 9 are underlined, as on any die that can be read both ways
 * (the d6's 6 too: across the table a small 6 is taken for a 9 before the die is taken for a cube).
 */
export function paintDiceSheet(canvas: Canvas): void {
  const { cols, rows, cell, d6, d10, d20 } = DICE_SHEET;
  const x = begin(canvas, cols * cell, rows * cell);
  x.fillStyle = "#dccba4";
  x.fillRect(0, 0, cols * cell, rows * cell);
  const rand = seeded(417);
  // Bone's mottle: faint warm clouds and a few darker pores, the same on every load.
  for (let i = 0; i < 900; i++) {
    const px = rand() * cols * cell, py = rand() * rows * cell, r = 3 + rand() * 14;
    x.fillStyle = rand() < 0.5 ? "rgba(255,246,222,0.07)" : "rgba(150,118,70,0.06)";
    x.beginPath();
    x.arc(px, py, r, 0, Math.PI * 2);
    x.fill();
  }
  for (let i = 0; i < 500; i++) {
    x.fillStyle = "rgba(96,70,36,0.16)";
    x.fillRect(rand() * cols * cell, rand() * rows * cell, 1 + rand(), 1 + rand());
  }
  const at = (k: number): readonly [number, number] => [(k % cols) * cell + cell / 2, Math.floor(k / cols) * cell + cell / 2];
  const numeral = (k: number, text: string, share: number, mark: boolean): void => {
    const [cx, cy] = at(k), px = Math.round(cell * share / 0.72);
    x.font = `700 ${px}px "Barlow Condensed", "Arial Narrow", sans-serif`;
    x.textAlign = "center";
    x.textBaseline = "alphabetic";
    const base = cy + (cell * share) / 2;
    // The cut's far lip catches the lamp: a pale line under the ink.
    x.fillStyle = "rgba(255,248,228,0.55)";
    x.fillText(text, cx + 1, base + 1.5);
    x.fillStyle = "#22140a";
    x.fillText(text, cx, base);
    if (mark) x.fillRect(cx - cell * share * 0.24, base + cell * 0.045, cell * share * 0.48, Math.max(3, cell * 0.035));
  };
  for (let n = 1; n <= 6; n++) numeral(d6 + n - 1, String(n), DIE_NUMERAL.d6, n === 6);
  for (let n = 0; n <= 9; n++) numeral(d10 + n, String(n), DIE_NUMERAL.d10, n === 6 || n === 9);
  for (let n = 1; n <= 20; n++) numeral(d20 + n - 1, String(n), n > 9 ? DIE_NUMERAL.d20wide : DIE_NUMERAL.d20, n === 6 || n === 9);
}
