// Dice are real: every die of a kind is one solid, numbered once, and a count is shown by how the die rests. So for
// every count: the die that says it shows that number's face where it is read (on top; a d20's on the face square to
// my seat, theme `dice.d20Says`), its numeral upright to me, read from that number's cell of the dice sheet; and the
// other face that could be taken for it never shows a second upright numeral.
import { describe, expect, it } from "vitest";
import { Vector3 } from "three";
import { DICE_SHEET, materials } from "../../src/theme";
import { diceFor, solids } from "../../src/scene/three/dice";
import type { DieKind } from "../../src/scene/three/dice";

const FIRST: Readonly<Record<DieKind, readonly [number, number]>> = { d6: [DICE_SHEET.d6, 1], d10: [DICE_SHEET.d10, 0], d20: [DICE_SHEET.d20, 1] };
/** The way to my seat from the table (the camera looks down 49°), and up my screen. */
const EYE = new Vector3(0, Math.sin(0.855), Math.cos(0.855)), SCREEN_UP = new Vector3(0, Math.cos(0.855), -Math.sin(0.855));

interface Seen {
  /** Its normal, as the die rests. */
  readonly n: Vector3;
  /** Which way its numeral's top and right point, as the die rests. */
  readonly top: Vector3;
  readonly right: Vector3;
  readonly cell: number;
}

/** The faces of `kind` as it rests showing `face` (bevels left out: a face's own triangles are flat). */
function faces(kind: DieKind, face: number): Seen[] {
  const s = solids()[kind], rest = s.rest.get(face)!;
  const pos = s.geometry.getAttribute("position"), nor = s.geometry.getAttribute("normal"), uv = s.geometry.getAttribute("uv");
  const out: Seen[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const ns = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(nor, i + k).applyQuaternion(rest.turn));
    if (ns[0]!.distanceTo(ns[1]!) > 1e-4 || ns[0]!.distanceTo(ns[2]!) > 1e-4) continue;
    const p = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(pos, i + k).applyQuaternion(rest.turn));
    const e1 = p[1]!.clone().sub(p[0]!), e2 = p[2]!.clone().sub(p[0]!);
    const du1 = uv.getX(i + 1) - uv.getX(i), dv1 = uv.getY(i + 1) - uv.getY(i), du2 = uv.getX(i + 2) - uv.getX(i), dv2 = uv.getY(i + 2) - uv.getY(i);
    const det = du1 * dv2 - du2 * dv1;
    const u = (uv.getX(i) + uv.getX(i + 1) + uv.getX(i + 2)) / 3, v = (uv.getY(i) + uv.getY(i + 1) + uv.getY(i + 2)) / 3;
    out.push({
      n: ns[0]!,
      right: e1.clone().multiplyScalar(dv2).addScaledVector(e2, -dv1).divideScalar(det).normalize(),
      top: e2.clone().multiplyScalar(du1).addScaledVector(e1, -du2).divideScalar(det).normalize(),
      cell: Math.floor(u * DICE_SHEET.cols) + DICE_SHEET.cols * Math.floor((1 - v) * DICE_SHEET.rows),
    });
  }
  return out;
}

const onTop = (fs: readonly Seen[]): Seen => fs.reduce((a, b) => (b.n.y > a.n.y ? b : a));
const facingMe = (fs: readonly Seen[]): Seen => fs.filter((f) => f.n.y < 0.9999).reduce((a, b) => (b.n.dot(EYE) > a.n.dot(EYE) + 1e-6 ? b : a));
/** Where a die of `kind` is read, and the other face that could be taken for it. */
const read = (kind: DieKind, fs: readonly Seen[]): { says: Seen; other: Seen } =>
  kind === "d20" && materials.dice.d20Says === "facing" ? { says: facingMe(fs), other: onTop(fs) } : { says: onTop(fs), other: facingMe(fs) };

describe("dice", () => {
  it("picks the die with the fewest faces that can say the count", () => {
    expect(diceFor(1)).toEqual([]);
    expect(diceFor(2)).toEqual([{ kind: "d6", face: 2 }]);
    expect(diceFor(6)).toEqual([{ kind: "d6", face: 6 }]);
    expect(diceFor(7)).toEqual([{ kind: "d10", face: 7 }]);
    expect(diceFor(9)).toEqual([{ kind: "d10", face: 9 }]);
    expect(diceFor(10)).toEqual([{ kind: "d20", face: 10 }]);
    expect(diceFor(20)).toEqual([{ kind: "d20", face: 20 }]);
    expect(diceFor(21)).toEqual([{ kind: "d10", face: 2 }, { kind: "d10", face: 1 }]);
    expect(diceFor(104)).toEqual([{ kind: "d10", face: 1 }, { kind: "d10", face: 0 }, { kind: "d10", face: 4 }]);
  });

  it("numbers every face once, and rests flat on a face for every number", () => {
    for (const [kind, n] of [["d6", 6], ["d10", 10], ["d20", 20]] as const) {
      const rest = solids()[kind].rest;
      expect(rest.size).toBe(n);
      const [first, lowest] = FIRST[kind];
      for (const face of rest.keys()) {
        const fs = faces(kind, face);
        expect(new Set(fs.map((f) => f.cell)).size, `${kind} ${face}`).toBe(n);
        expect(onTop(fs).n.y, `${kind} ${face} level`).toBeCloseTo(1, 5);
        // Opposite faces sum as on the die in your hand: 7, 9 (a d10 runs 0 to 9), 21.
        const under = fs.reduce((a, b) => (b.n.y < a.n.y ? b : a));
        expect(onTop(fs).cell - first + lowest + (under.cell - first + lowest), `${kind} ${face} opposite`).toBe(n + 2 * lowest - 1);
      }
    }
  });

  it("says the count where the die is read, upright to my seat", () => {
    for (const kind of ["d6", "d10", "d20"] as const) {
      const [first, lowest] = FIRST[kind];
      for (const face of solids()[kind].rest.keys()) {
        const { says } = read(kind, faces(kind, face));
        expect(says.cell, `${kind} ${face}`).toBe(first + face - lowest);
        expect(says.right.x, `${kind} ${face} right`).toBeCloseTo(1, 4);
        expect(says.top.dot(SCREEN_UP), `${kind} ${face} upright`).toBeGreaterThan(0.6);
        // (As square to me as that kind of die allows: a d20's count faces me to within a few degrees.)
        if (kind === "d20" && materials.dice.d20Says === "facing") expect(says.n.dot(EYE), `${kind} ${face} square`).toBeGreaterThan(0.99);
      }
    }
  });

  it("never shows a second upright numeral on the other face it could be read from", () => {
    for (const kind of ["d6", "d10", "d20"] as const)
      for (const face of solids()[kind].rest.keys()) expect(read(kind, faces(kind, face)).other.top.dot(SCREEN_UP), `${kind} ${face}`).toBeLessThan(0.3);
  });
});
