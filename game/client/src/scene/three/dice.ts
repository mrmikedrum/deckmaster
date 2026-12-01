// One instanced mesh per solid and focus layer, all reading one sheet of numbers, runes and bare bone. Each die has one numeric
// face. The per-instance atlas offset changes that face's number without creating another material or draw call.
import {
  BufferAttribute, BufferGeometry, Color, Group, HalfFloatType, InstancedBufferAttribute,
  InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, OrthographicCamera,
  Scene, Vector3, WebGLRenderTarget,
} from "three";
import type { Object3D, Texture } from "three";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { DICE_SHEET, materials } from "../../theme";
import { ABOVE } from "./focus-pass";
import { COVERS, PILE_PART } from "./geometry";
import type { Host } from "./host";
import type { World } from "./world";

const P = materials.dice;

export type DieKind = "d6" | "d10" | "d20";

interface DieSpec {
  readonly kind: DieKind;
  readonly face: number;
  readonly percentile?: true;
}

/** From 21, read left to right: higher digits, the percentile tens die, then the units die. `one`: a count of one is
 *  shown too (a die counting what is picked from a pile; a pile of one has no die). */
export function diceFor(n: number, one = false): DieSpec[] {
  if (n < (one ? 1 : 2)) return [];
  if (n <= 6) return [{ kind: "d6", face: n }];
  if (n <= 20) return [{ kind: "d20", face: n }];
  const digits = String(n);
  return Array.from(digits, (digit, i) => i === digits.length - 2
    ? { kind: "d10", face: Number(digit) * 10, percentile: true }
    : { kind: "d10", face: Number(digit) });
}

export function numberCell(spec: DieSpec): number {
  if (spec.percentile) return DICE_SHEET.tens + spec.face / 10;
  return DICE_SHEET[spec.kind] + spec.face - (spec.kind === "d10" ? 0 : 1);
}

interface Face {
  readonly verts: readonly Vector3[];
  readonly up: Vector3;
  readonly at?: Vector3;
}

export interface Solid {
  readonly geometry: BufferGeometry;
  readonly width: number;
  readonly height: number;
}

const SHOWN = new Matrix4().makeBasis(new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, -1));

/** Bevel a convex die and seat it on a flat face, with the first face level on top and upright to the seat. */
function solid(faces: readonly Face[], span: number, width: number): Solid {
  const { cols, rows, blank, rune, runeCount } = DICE_SHEET;
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], number: number[] = [];
  const cell = (k: number): readonly [number, number] => [k % cols, Math.floor(k / cols)];
  const [bx, by] = cell(blank);
  const bare: readonly [number, number] = [(bx + 0.5) / cols, 1 - (by + 0.5) / rows];
  type Pt = { readonly p: Vector3; readonly n: Vector3; readonly t: readonly [number, number] };
  const tri = (a: Pt, b: Pt, c: Pt, top = false): void => {
    const out = new Vector3().subVectors(b.p, a.p).cross(new Vector3().subVectors(c.p, a.p)).dot(new Vector3().add(a.p).add(b.p).add(c.p)) >= 0;
    for (const q of out ? [a, b, c] : [a, c, b]) {
      pos.push(q.p.x, q.p.y, q.p.z);
      nor.push(q.n.x, q.n.y, q.n.z);
      uv.push(q.t[0], q.t[1]);
      number.push(top ? 1 : 0);
    }
  };
  const corners = new Map<string, { at: Vector3; pts: Pt[] }>();
  const edges = new Map<string, { a: Pt; b: Pt }[]>();
  const key = (v: Vector3): string => v.toArray().join(",");
  let pose = new Matrix4(), height = 0;
  faces.forEach((f, index) => {
    const c = f.verts.reduce((s, v) => s.add(v), new Vector3()).divideScalar(f.verts.length);
    const n = new Vector3().subVectors(f.verts[1]!, f.verts[0]!).cross(new Vector3().subVectors(f.verts[2]!, f.verts[0]!)).normalize();
    if (n.dot(c) < 0) n.negate();
    const up = f.up.clone().addScaledVector(n, -f.up.dot(n)).normalize(), right = new Vector3().crossVectors(up, n);
    const top = index === 0;
    if (top) {
      pose = SHOWN.clone().multiply(new Matrix4().makeBasis(right, n, up).transpose());
      height = c.dot(n);
    }
    const mid = f.at ?? c, [cx, cy] = cell(top ? 0 : rune + (index - 1) % runeCount);
    const pts = f.verts.map((v): Pt => {
      const p = c.clone().addScaledVector(new Vector3().subVectors(v, c), 1 - P.bevel), d = new Vector3().subVectors(p, mid);
      return { p, n, t: [(cx + 0.5 + d.dot(right) / span) / cols, 1 - (cy + 0.5 - d.dot(up) / span) / rows] };
    });
    for (let i = 1; i + 1 < pts.length; i++) tri(pts[0]!, pts[i]!, pts[i + 1]!, top);
    f.verts.forEach((v, i) => {
      const k = key(v), w = f.verts[(i + 1) % f.verts.length]!, kw = key(w);
      const plain = (q: Pt): Pt => ({ p: q.p, n: q.n, t: bare });
      let corner = corners.get(k);
      if (!corner) corners.set(k, (corner = { at: v, pts: [] }));
      corner.pts.push(plain(pts[i]!));
      const ek = k < kw ? `${k}|${kw}` : `${kw}|${k}`, a = plain(pts[i]!), b = plain(pts[(i + 1) % pts.length]!);
      let edge = edges.get(ek);
      if (!edge) edges.set(ek, (edge = []));
      edge.push(k < kw ? { a, b } : { a: b, b: a });
    });
  });
  for (const pair of edges.values()) {
    const [m, o] = pair;
    if (!m || !o) continue;
    tri(m.a, m.b, o.b);
    tri(m.a, o.b, o.a);
  }
  for (const { at, pts } of corners.values()) {
    // Round the corner in order: by angle about the line from the die's middle through it.
    const axis = at.clone().normalize(), e1 = new Vector3().subVectors(pts[0]!.p, at).addScaledVector(axis, -new Vector3().subVectors(pts[0]!.p, at).dot(axis)).normalize(), e2 = new Vector3().crossVectors(axis, e1);
    const turn = (q: Pt): number => Math.atan2(new Vector3().subVectors(q.p, at).dot(e2), new Vector3().subVectors(q.p, at).dot(e1));
    const ring = [...pts].sort((a, b) => turn(a) - turn(b));
    for (let i = 1; i + 1 < ring.length; i++) tri(ring[0]!, ring[i]!, ring[i + 1]!);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  geometry.setAttribute("normal", new BufferAttribute(new Float32Array(nor), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  geometry.setAttribute("dieNumber", new BufferAttribute(new Float32Array(number), 1));
  geometry.applyMatrix4(pose);
  geometry.computeBoundingSphere();
  return { geometry, width, height };
}

function d6(): Solid {
  const h = P.d6 / 2;
  const side = (n: Vector3, up: Vector3): Face => {
    const r = new Vector3().crossVectors(up, n);
    const at = (a: number, b: number): Vector3 => n.clone().addScaledVector(r, a).addScaledVector(up, b).multiplyScalar(h);
    return { verts: [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], up };
  };
  const x = new Vector3(1, 0, 0), y = new Vector3(0, 1, 0), z = new Vector3(0, 0, 1), neg = (a: Vector3): Vector3 => a.clone().negate();
  return solid([side(y, neg(z)), side(neg(y), z), side(z, x), side(neg(z), x), side(x, y), side(neg(x), y)], P.d6, P.d6);
}

/** A pentagonal trapezohedron: ten kites between two poles and a zigzag girdle. */
function d10(): Solid {
  const r = P.d10, ring = (deg: number, y: number): Vector3 => new Vector3(Math.cos((deg * Math.PI) / 180) * r, y * r, Math.sin((deg * Math.PI) / 180) * r);
  const top = new Vector3(0, r, 0), foot = new Vector3(0, -r, 0);
  const hi = Array.from({ length: 5 }, (_, k) => ring(72 * k, 0.1056));
  const lo = Array.from({ length: 5 }, (_, k) => ring(72 * k + 36, -0.1056));
  const kite = (pole: Vector3, a: Vector3, far: Vector3, b: Vector3): Face => ({
    verts: [pole, a, far, b],
    up: new Vector3().subVectors(pole, far),
    at: pole.clone().lerp(far, 0.6),
  });
  const faces = hi.flatMap((v, k) => [
    kite(top, v, lo[k]!, hi[(k + 1) % 5]!),
    kite(foot, lo[(k + 4) % 5]!, v, lo[k]!),
  ]);
  return solid(faces, 2.15 * r, 2 * r);
}

function d20(): Solid {
  const r = P.d20, g = (1 + Math.sqrt(5)) / 2, vs: Vector3[] = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) vs.push(new Vector3(0, a, b * g), new Vector3(a, b * g, 0), new Vector3(a * g, 0, b));
  for (const v of vs) v.normalize().multiplyScalar(r);
  const edge = 2 * r / Math.hypot(1, g);
  const near = (a: Vector3, b: Vector3): boolean => Math.abs(a.distanceTo(b) - edge) < edge * 0.01;
  const faces: Face[] = [];
  for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) for (let k = j + 1; k < vs.length; k++) {
    const [a, b, c] = [vs[i]!, vs[j]!, vs[k]!];
    if (near(a, b) && near(b, c) && near(c, a)) faces.push({ verts: [a, b, c], up: a.clone().sub(b.clone().lerp(c, 0.5)) });
  }
  return solid(faces, 1.3 * r, 1.9 * r);
}

// ---- the deck of dice: every die drawn --------------------------------------------------------------------------------

/** Marks a die's proxy: what the deck of dice reads each frame. */
const DIE = "die";
interface DieState {
  readonly kind: DieKind;
  readonly cell: number;
  /** Its light: 1, less where its pile is dimmed. */
  tone: number;
  /** It counts what is picked from its pile: gilt. */
  picked: boolean;
}

/** A batch unused for this many frames is disposed. */
const IDLE_FRAMES = 120;

/** Every die on the table, batched by kind and focus layer in one material that reads the dice sheet. */
export class DiceDeck {
  readonly group = new Group();
  private readonly material: MeshStandardMaterial;
  private readonly batches = new Map<string, { mesh: InstancedMesh; offset: InstancedBufferAttribute; capacity: number; idle: number }>();
  private readonly solids = { d6: d6(), d10: d10(), d20: d20() };
  private readonly c = new Color();
  private readonly gilt = new Color(P.picked.tint).multiplyScalar(P.picked.gain);

  constructor(sheet: Texture) {
    // Lit as everything on the table is: the lamp, its shadow map and the room's fill.
    this.material = new MeshStandardMaterial({ map: sheet, roughness: P.roughness, metalness: 0, envMapIntensity: P.env });
    this.material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace("#include <uv_pars_vertex>", `
        #include <uv_pars_vertex>
        attribute float dieNumber;
        attribute vec2 dieNumberOffset;
      `).replace("#include <uv_vertex>", `
        #include <uv_vertex>
        vMapUv += dieNumber * dieNumberOffset;
      `);
    };
    this.group.matrixAutoUpdate = false;
  }

  /**
   * Draw every shown die under `root` (once a frame, matrices updated). Returns a number that changes when a die moves,
   * comes or goes: dice throw shadows, so the shadow map is stale then.
   */
  sync(root: Scene | Object3D): number {
    const found = new Map<string, { kind: DieKind; above: boolean; dice: Object3D[] }>();
    root.traverseVisible((o) => {
      const s = o.userData[DIE] as DieState | undefined;
      if (!s) return;
      const above = o.layers.isEnabled(ABOVE);
      const key = `${s.kind}|${above}`;
      let batch = found.get(key);
      if (!batch) found.set(key, (batch = { kind: s.kind, above, dice: [] }));
      batch.dice.push(o);
    });
    for (const [k, b] of this.batches) {
      if (found.has(k)) {
        b.idle = 0;
        continue;
      }
      b.mesh.count = 0;
      if (++b.idle > IDLE_FRAMES) {
        this.group.remove(b.mesh);
        b.mesh.geometry.dispose();
        b.mesh.dispose();
        this.batches.delete(k);
      }
    }
    let sum = 0, w = 1;
    for (const [key, { kind, above, dice: list }] of found) {
      let b = this.batches.get(key);
      if (!b || b.capacity < list.length) {
        if (b) {
          this.group.remove(b.mesh);
          b.mesh.geometry.dispose();
          b.mesh.dispose();
        }
        let capacity = 8;
        while (capacity < list.length) capacity *= 2;
        const geometry = this.solids[kind].geometry.clone();
        const offset = new InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
        geometry.setAttribute("dieNumberOffset", offset);
        const mesh = new InstancedMesh(geometry, this.material, capacity);
        mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
        mesh.frustumCulled = false;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        b = { mesh, offset, capacity, idle: 0 };
        if (above) mesh.layers.enable(ABOVE);
        this.batches.set(key, b);
        this.group.add(mesh);
      }
      list.forEach((o, i) => {
        b.mesh.setMatrixAt(i, o.matrixWorld);
        const { cell, tone, picked } = o.userData[DIE] as DieState;
        const { cols, rows } = DICE_SHEET;
        b.offset.setXY(i, (cell % cols) / cols, -Math.floor(cell / cols) / rows);
        b.mesh.setColorAt(i, picked ? this.c.copy(this.gilt).multiplyScalar(tone) : this.c.setScalar(tone));
        for (const e of o.matrixWorld.elements) sum += e * (w = (w * 31) % 1009);
      });
      b.mesh.count = list.length;
      b.mesh.instanceMatrix.needsUpdate = true;
      b.offset.needsUpdate = true;
      if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
    }
    return sum;
  }

  solid(kind: DieKind): Solid {
    return this.solids[kind];
  }

  dispose(): void {
    for (const b of this.batches.values()) {
      this.group.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh.dispose();
    }
    this.batches.clear();
    this.material.dispose();
    for (const s of Object.values(this.solids)) s.geometry.dispose();
  }
}

// ---- a pile's dice ----------------------------------------------------------------------------------------------------

const dieProxy = new MeshBasicMaterial({ visible: false });

class Die {
  readonly group = new Group();
  /** The die itself, which hops and tumbles about its middle. Its shadow is the lamp's. */
  readonly spin = new Group();
  /** Its own little turn, so dice are never perfectly square. */
  private readonly jitter: number;
  private readonly state: DieState;
  private readonly height: number;
  constructor(spec: DieSpec, { height, geometry }: Solid, toss: number, picked = false) {
    const proxy = new Mesh(geometry, dieProxy);
    proxy.userData[COVERS] = true;
    proxy.userData[PILE_PART] = "die";
    proxy.userData[DIE] = this.state = { kind: spec.kind, cell: numberCell(spec), tone: 1, picked };
    this.spin.position.y = height;
    this.spin.add(proxy);
    this.height = height;
    this.group.add(this.spin);
    this.jitter = toss * P.yaw[spec.kind];
    this.group.rotation.y = this.jitter;
  }
  /** Turn it (about its own middle) to face `yaw` from its row's frame: toward my seat. */
  aim(yaw: number): void {
    this.group.rotation.y = this.jitter + yaw;
  }
  /** `k`: how far through its tumble (1: at rest). */
  pose(k: number): void {
    this.spin.rotation.x = (1 - k) * Math.PI * 2;
    this.spin.position.y = this.height + Math.sin(Math.PI * k) * P.hop;
  }
  tone(k: number): void {
    this.state.tone = k;
  }
}

/** A row of dice for a count: its left edge at its group's origin, growing to the right, resting on y = 0. */
export class Dice {
  readonly group = new Group();
  /** How wide the row stands, and how deep its largest die. */
  span = 0;
  depth = 0;
  private dice: Die[] = [];
  private n = 0;
  private level = 1;
  private yaw = 0;
  private changedAt: number | null = null;
  private pending = false;
  private picked = false;
  constructor(
    private readonly host: Host,
    private readonly seed: number,
  ) {}
  /** Show `n` copies (under 2: no dice). `picked`: it counts what I picked up from the pile instead (from one, gilt). */
  set(n: number, picked = false): void {
    if (n === this.n && picked === this.picked) return;
    if (this.n >= 1 && n >= 1) this.pending = true;
    this.n = n;
    this.picked = picked;
    for (const d of this.dice) this.group.remove(d.group);
    this.span = 0;
    this.depth = 0;
    this.dice = diceFor(n, picked).map((spec, i) => {
      // A little turn each (-1..1 of its kind's), seeded by the pile.
      const toss = (((this.seed * 7919 + i * 104729) % 1000) / 1000 - 0.5) * 2;
      const size = this.host.dieSolid(spec.kind);
      const die = new Die(spec, size, toss, picked);
      die.aim(this.yaw);
      if (i) this.span += size.width * (P.gap - 1);
      die.group.position.x = this.span + size.width / 2;
      this.span += size.width;
      this.depth = Math.max(this.depth, size.width);
      die.tone(this.level);
      this.group.add(die.group);
      return die;
    });
  }
  /**
   * Turn every die to my seat: `yaw` is the way to the camera from the pile, in the row's frame. A die's count is
   * upright to whoever looks from there, so a pile at the table's side reads as one in the middle does.
   */
  aim(yaw: number): void {
    if (Math.abs(yaw - this.yaw) < 1e-4) return;
    this.yaw = yaw;
    for (const d of this.dice) d.aim(yaw);
  }
  /** Dimmed with its pile (1: lit). */
  tone(k: number): void {
    if (k === this.level) return;
    this.level = k;
    for (const d of this.dice) d.tone(k);
  }
  /** Every frame: a die whose count changed tumbles to its new face (hops and turns once), unless motion is reduced. */
  tick(t: number, still: boolean): void {
    if (this.pending) {
      this.pending = false;
      this.changedAt = t;
    }
    const k = this.changedAt === null || still ? 1 : Math.min(1, (t - this.changedAt) / P.tumble);
    for (const d of this.dice) d.pose(k);
    if (k >= 1) this.changedAt = null;
  }
}

/** Photograph the board's dice for the chrome, with the board's light and output pass. */
export function renderDiceImage(host: Host, world: World, sheet: Texture, count: number): string | undefined {
  const canvas = host.canvas.ownerDocument.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dice = new Dice(host, 0);
  dice.set(count);
  const deck = new DiceDeck(sheet);
  const lamp = world.lamp.clone();
  lamp.castShadow = false;
  const scene = new Scene();
  scene.environment = host.scene.environment;
  scene.environmentIntensity = host.scene.environmentIntensity;
  dice.group.position.x = -dice.span / 2;
  scene.add(lamp, lamp.target, world.fill.clone(), dice.group, deck.group);
  scene.updateMatrixWorld();
  deck.sync(scene);

  const h = 0.38;
  const w = Math.max(h, dice.span + 0.08);
  const camera = new OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, 5);
  camera.position.set(0, 2, 1.25);
  camera.lookAt(0, 0.12, 0);
  const height = 128;
  const width = Math.ceil(height * w / h);
  const linear = new WebGLRenderTarget(width, height, { type: HalfFloatType, samples: 4 });
  const output = new WebGLRenderTarget(width, height);
  const pass = new OutputPass();
  const renderer = host.renderer;
  const previous = renderer.getRenderTarget();
  const alpha = renderer.getClearAlpha();
  try {
    renderer.setClearAlpha(0);
    renderer.setRenderTarget(linear);
    renderer.render(scene, camera);
    pass.render(renderer, output, linear, 0, false);
    const pixels = new Uint8Array(width * height * 4);
    renderer.readRenderTargetPixels(output, 0, 0, width, height, pixels);
    canvas.width = width;
    canvas.height = height;
    const image = ctx.createImageData(width, height);
    const stride = width * 4;
    for (let y = 0; y < height; y++) {
      const row = (height - 1 - y) * stride;
      image.data.set(pixels.subarray(row, row + stride), y * stride);
    }
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL();
  } finally {
    renderer.setRenderTarget(previous);
    renderer.setClearAlpha(alpha);
    pass.dispose();
    output.dispose();
    linear.dispose();
    deck.dispose();
  }
}
