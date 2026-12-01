import { describe, expect, it } from "vitest";
import { InstancedMesh, Scene, Texture } from "three";
import { DICE_SHEET } from "../../src/theme";
import { Dice, DiceDeck, diceFor, numberCell } from "../../src/scene/three/dice";
import { ABOVE } from "../../src/scene/three/focus-pass";
import type { Host } from "../../src/scene/three/host";

describe("copy-pile dice", () => {
  it("uses a d6 through 6, a d20 through 20, then percentile tens and ordinary digits", () => {
    expect(diceFor(1)).toEqual([]);
    expect(diceFor(2)).toEqual([{ kind: "d6", face: 2 }]);
    expect(diceFor(6)).toEqual([{ kind: "d6", face: 6 }]);
    expect(diceFor(7)).toEqual([{ kind: "d20", face: 7 }]);
    expect(diceFor(20)).toEqual([{ kind: "d20", face: 20 }]);
    expect(diceFor(24)).toEqual([{ kind: "d10", face: 20, percentile: true }, { kind: "d10", face: 4 }]);
    expect(diceFor(99)).toEqual([{ kind: "d10", face: 90, percentile: true }, { kind: "d10", face: 9 }]);
    expect(diceFor(104)).toEqual([{ kind: "d10", face: 1 }, { kind: "d10", face: 0, percentile: true }, { kind: "d10", face: 4 }]);
    expect(diceFor(121).map((d) => d.face)).toEqual([1, 20, 1]);
    expect(diceFor(104).map(numberCell)).toEqual([DICE_SHEET.d10 + 1, DICE_SHEET.tens, DICE_SHEET.d10 + 4]);
  });

  it("includes only the highlighted pile's dice in the focus pass", () => {
    const texture = new Texture(), deck = new DiceDeck(texture), scene = new Scene();
    const host = { dieSolid: deck.solid.bind(deck), painter: { drop: () => ({ texture, release() {} }) } } as unknown as Host;
    const regular = new Dice(host, 1), highlighted = new Dice(host, 2);
    regular.set(37);
    highlighted.set(24);
    highlighted.group.traverse((o) => o.layers.set(ABOVE));
    scene.add(regular.group, highlighted.group);
    scene.updateMatrixWorld();
    deck.sync(scene);
    const batches = deck.group.children as InstancedMesh[];
    expect(batches.map((m) => m.count)).toEqual([2, 2]);
    expect(batches.filter((m) => m.layers.isEnabled(ABOVE)).map((m) => [m.count, m.layers.isEnabled(0)])).toEqual([[2, true]]);
    highlighted.group.traverse((o) => o.layers.set(0));
    deck.sync(scene);
    expect(batches.map((m) => m.count)).toEqual([4, 0]);
    regular.dispose();
    highlighted.dispose();
    deck.dispose();
    texture.dispose();
  });

  it("batches different numbers together and marks only the level top face for the numeric atlas offset", () => {
    const texture = new Texture(), deck = new DiceDeck(texture), scene = new Scene();
    const host = { dieSolid: deck.solid.bind(deck), painter: { drop: () => ({ texture, release() {} }) } } as unknown as Host;
    const piles = [2, 6, 7, 20, 24, 104].map((count) => {
      const pile = new Dice(host, count);
      pile.set(count);
      scene.add(pile.group);
      return pile;
    });
    scene.updateMatrixWorld();
    deck.sync(scene);
    const batches = deck.group.children as InstancedMesh[];
    expect(batches.map((mesh) => mesh.count)).toEqual([2, 2, 5]);
    const { cols, rows, rune, blank } = DICE_SHEET;
    for (const [index, mesh] of batches.entries()) {
      const { position, normal, uv, dieNumber, dieNumberOffset } = mesh.geometry.attributes;
      const expectedTopFaces = [2, 1, 2]; // Triangles making up the top of a cube, icosahedron and trapezohedron.
      let numeric = 0;
      for (let i = 0; i < position!.count; i += 3) {
        const top = dieNumber!.getX(i) === 1;
        const cells = new Set([i, i + 1, i + 2].map((v) => Math.floor(uv!.getX(v) * cols) + cols * Math.floor((1 - uv!.getY(v)) * rows)));
        expect(cells.size).toBe(1);
        if (top) {
          numeric++;
          expect(normal!.getY(i)).toBeCloseTo(1);
          expect(cells.has(0)).toBe(true);
        } else {
          const [cell] = cells;
          expect(cell).toBeGreaterThanOrEqual(rune);
          expect(cell).toBeLessThanOrEqual(blank);
        }
      }
      expect(numeric).toBe(expectedTopFaces[index]);
      const actualCells = Array.from({ length: mesh.count }, (_, i) => Math.round(dieNumberOffset!.getX(i) * cols) - cols * Math.round(dieNumberOffset!.getY(i) * rows));
      expect(actualCells).toEqual([2, 6, 7, 20, 24, 104].flatMap(diceFor).filter((d) => d.kind === (["d6", "d20", "d10"] as const)[index]).map(numberCell));
    }
    for (const pile of piles) pile.dispose();
    deck.dispose();
    texture.dispose();
  });
});
