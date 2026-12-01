// Dice count copies, and nothing else: a pile of identical cards has dice on it saying how many it holds. They are real
// dice: a cube, a pentagonal trapezohedron and an icosahedron, every face numbered as on the die in your hand (opposite
// faces of a d6 sum to 7, of a d10 to 9, of a d20 to 21), resting flat on a face, turned to my seat so the count's
// numeral is upright to me and its neighbours show round it. The count picks the die that says it plainest from where I
// sit: 2 to 6 a d6 (the largest faces, the count on top); 7 to 20 a d20 (it has a face square to my seat, `d20`); and
// from 21 a d10 for each digit, read left to right. A d10 says nothing alone: its top face is seen edge-on between
// neighbours as large as itself, and it has no 10 (its 0 means ten only to people who roll them).
//
// Every die of a kind is one instance of one mesh, all kinds reading one sheet of faces (theme `paintDiceSheet`), so the
// table's dice cost a draw call per kind however many there are. A die in the scene graph is a proxy, as a card is: the
// deck of dice (`DiceDeck.sync`) draws the shown ones each frame. A die tumbles to its new face when the count changes
// (not under reduced motion).
import { BufferAttribute, BufferGeometry, Color, DataTexture, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion, Vector3 } from "three";
import type { Scene, Texture } from "three";
import { DICE_SHEET, materials } from "../../theme";
import { batched } from "./batch";
import type { Host } from "./host";
import type { Lease } from "./textures";

const P = materials.dice;

export type DieKind = "d6" | "d10" | "d20";

/** The dice a count takes: each its kind and the face it shows. */
export function diceFor(n: number): { kind: DieKind; face: number }[] {
  if (n < 2) return [];
  if (n <= 6) return [{ kind: "d6", face: n }];
  if (n <= 20) return [{ kind: "d20", face: n }];
  return [...String(n)].map((d) => ({ kind: "d10" as const, face: Number(d) }));
}

// ---- the solids -----------------------------------------------------------------------------------------------------

/** One face of a die: its corners (any winding), the number on it, which way the numeral's top points, where it sits
 *  (the face's middle unless said), and how much of the die the numeral's cell spans. */
interface Face {
  readonly value: number;
  readonly verts: readonly Vector3[];
  readonly up: Vector3;
  readonly at?: Vector3;
}

/** A die as built: its mesh, how wide it stands, and for each number the turn that shows it and how high its middle then rests. */
export interface Solid {
  readonly geometry: BufferGeometry;
  readonly width: number;
  readonly rest: ReadonlyMap<number, { readonly turn: Quaternion; readonly height: number }>;
}

const SHOWN = new Matrix4().makeBasis(new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, -1));

/**
 * A convex die from its faces: each face drawn a little inside its outline with its numeral from the sheet, the gaps
 * between faces filled with bevels whose normals run from one face's to the next, so the lamp rolls round its edges and
 * corners as on polished bone. `span`: the size on the die that a sheet cell covers; `first`: the cell of its lowest number.
 */
function solid(faces: readonly Face[], span: number, first: number, lowest: number, width: number): Solid {
  const { cols, rows, blank } = DICE_SHEET;
  const pos: number[] = [], nor: number[] = [], uv: number[] = [];
  const cell = (k: number): readonly [number, number] => [k % cols, Math.floor(k / cols)];
  const [bx, by] = cell(blank);
  const bare: readonly [number, number] = [(bx + 0.5) / cols, 1 - (by + 0.5) / rows];
  type Pt = { readonly p: Vector3; readonly n: Vector3; readonly t: readonly [number, number] };
  const tri = (a: Pt, b: Pt, c: Pt): void => {
    // Wound to face out of the die, whatever order its corners came in.
    const out = new Vector3().subVectors(b.p, a.p).cross(new Vector3().subVectors(c.p, a.p)).dot(new Vector3().add(a.p).add(b.p).add(c.p)) >= 0;
    for (const q of out ? [a, b, c] : [a, c, b]) {
      pos.push(q.p.x, q.p.y, q.p.z);
      nor.push(q.n.x, q.n.y, q.n.z);
      uv.push(q.t[0], q.t[1]);
    }
  };
  const key = (v: Vector3): string => `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)},${Math.round(v.z * 1e4)}`;
  const corners = new Map<string, { at: Vector3; pts: Pt[] }>();
  const edges = new Map<string, { a: Pt; b: Pt }[]>();
  const rest = new Map<number, { turn: Quaternion; height: number }>();
  for (const f of faces) {
    const c = f.verts.reduce((s, v) => s.add(v), new Vector3()).divideScalar(f.verts.length);
    const n = new Vector3().subVectors(f.verts[1]!, f.verts[0]!).cross(new Vector3().subVectors(f.verts[2]!, f.verts[0]!)).normalize();
    if (n.dot(c) < 0) n.negate();
    const up = f.up.clone().addScaledVector(n, -f.up.dot(n)).normalize(), right = new Vector3().crossVectors(up, n);
    const mid = f.at ?? c, [cx, cy] = cell(first + f.value - lowest);
    const pts = f.verts.map((v): Pt => {
      const p = c.clone().addScaledVector(new Vector3().subVectors(v, c), 1 - P.bevel), d = new Vector3().subVectors(p, mid);
      return { p, n, t: [(cx + 0.5 + d.dot(right) / span) / cols, 1 - (cy + 0.5 - d.dot(up) / span) / rows] };
    });
    for (let i = 1; i + 1 < pts.length; i++) tri(pts[0]!, pts[i]!, pts[i + 1]!);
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
    rest.set(f.value, { turn: new Quaternion().setFromRotationMatrix(SHOWN.clone().multiply(new Matrix4().makeBasis(right, n, up).transpose())), height: c.dot(n) });
  }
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
  geometry.computeBoundingSphere();
  return { geometry, width, rest };
}

/** A cube: opposite faces sum to 7. */
function d6(): Solid {
  const h = P.d6 / 2;
  const side = (value: number, n: Vector3, up: Vector3): Face => {
    const r = new Vector3().crossVectors(up, n);
    const at = (a: number, b: number): Vector3 => n.clone().addScaledVector(r, a).addScaledVector(up, b).multiplyScalar(h);
    return { value, verts: [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], up };
  };
  const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1), neg = (a: Vector3): Vector3 => a.clone().negate();
  // Each numeral is turned so that, whichever number is on top and upright, the face toward me under it lies on its
  // side: a second upright numeral there would read as a second digit.
  return solid([side(1, Y, neg(Z)), side(6, neg(Y), Z), side(2, Z, X), side(5, neg(Z), X), side(3, X, Y), side(4, neg(X), Y)], P.d6, DICE_SHEET.d6, 1, P.d6);
}

/** How far a d10's girdle zigzags off its middle, and its poles' height, for a girdle of radius 1: what makes its ten kites flat. */
const D10 = { girdle: 0.1056, pole: 1 } as const;

/** A pentagonal trapezohedron: ten kites, odd numbers round one pole and even round the other, opposite faces summing to 9. */
function d10(): Solid {
  const r = P.d10, ring = (deg: number, y: number): Vector3 => new Vector3(Math.cos((deg * Math.PI) / 180) * r, y * r, Math.sin((deg * Math.PI) / 180) * r);
  const top = new Vector3(0, D10.pole * r, 0), foot = new Vector3(0, -D10.pole * r, 0);
  const hi = (k: number): Vector3 => ring(72 * k, D10.girdle), lo = (k: number): Vector3 => ring(72 * k + 36, -D10.girdle);
  const odd = [1, 7, 3, 9, 5], faces: Face[] = [];
  for (let k = 0; k < 5; k++) {
    // The numeral stands in the kite's wide end, its top toward the pole.
    const far = lo(k), opp = hi(k + 3);
    faces.push({ value: odd[k]!, verts: [top, hi(k), far, hi(k + 1)], up: new Vector3().subVectors(top, far), at: top.clone().lerp(far, 0.6) });
    // The face opposite (through the die's middle) is the kite round the other pole whose far corner is hi(k + 3).
    faces.push({ value: 9 - odd[k]!, verts: [foot, lo(k + 2), opp, lo(k + 3)], up: new Vector3().subVectors(foot, opp), at: foot.clone().lerp(opp, 0.6) });
  }
  return solid(faces, 2 * r, DICE_SHEET.d10, 0, 2 * r);
}

/** An icosahedron: twenty triangles, each numeral's top toward a corner, opposite faces summing to 21. */
function d20(): Solid {
  const R = P.d20, g = (1 + Math.sqrt(5)) / 2, vs: Vector3[] = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) vs.push(new Vector3(0, a, b * g), new Vector3(a, b * g, 0), new Vector3(a * g, 0, b));
  for (const v of vs) v.normalize().multiplyScalar(R);
  const edge = vs[0]!.distanceTo(vs.reduce((best, v) => (v !== vs[0] && v.distanceTo(vs[0]!) < best.distanceTo(vs[0]!) ? v : best), vs[1]!));
  const near = (a: Vector3, b: Vector3): boolean => Math.abs(a.distanceTo(b) - edge) < edge * 0.01;
  const tris: Vector3[][] = [];
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) if (near(vs[i]!, vs[j]!) && near(vs[j]!, vs[k]!) && near(vs[i]!, vs[k]!)) tris.push([vs[i]!, vs[j]!, vs[k]!]);
  const mid = (t: readonly Vector3[]): Vector3 => new Vector3().add(t[0]!).add(t[1]!).add(t[2]!).divideScalar(3);
  // One of each opposite pair takes a number, its opposite what makes 21 with it.
  const lows = [1, 18, 4, 13, 7, 15, 10, 19, 5, 12], value = new Map<Vector3[], number>();
  let next = 0;
  for (const t of tris) {
    if (value.has(t)) continue;
    const v = lows[next++]!, c = mid(t).negate();
    value.set(t, v);
    value.set(tris.reduce((best, o) => (mid(o).distanceTo(c) < mid(best).distanceTo(c) ? o : best), tris[0]!), 21 - v);
  }
  // Faces are numbered in pairs across an edge. A d20 resting on a face has a face tilted 42° off level on each side of
  // the top one, and my seat looks down at 41° off level: with the die turned so one of them faces me, I see that face
  // square on, as large as a d20's face can be seen, and the top face above it edge-on to a quarter less. So a d20 says
  // its count there (`P.d20Says` "facing"): the count's partner is on top and the count's numeral, its top toward the
  // edge they share, is upright to me; the partner's, written the same way, is upside down above it. Said on top
  // instead ("top"), numerals point away from the shared edge, and the face square to me is the upside-down one.
  const shares = (a: readonly Vector3[], b: readonly Vector3[]): boolean => a !== b && a.filter((v) => b.includes(v)).length === 2;
  const partner = new Map<Vector3[], Vector3[]>();
  const pair = (): boolean => {
    const a = tris.find((t) => !partner.has(t));
    if (!a) return true;
    for (const b of tris) {
      if (partner.has(b) || !shares(a, b)) continue;
      partner.set(a, b).set(b, a);
      if (pair()) return true;
      partner.delete(a);
      partner.delete(b);
    }
    return false;
  };
  pair();
  const facing = P.d20Says === "facing";
  const faces = tris.map((t): Face => ({ value: value.get(t)!, verts: t, up: new Vector3().subVectors(t.find((v) => !partner.get(t)!.includes(v))!, mid(t)).multiplyScalar(facing ? -1 : 1) }));
  const made = solid(faces, 1.3 * R, DICE_SHEET.d20, 1, 1.9 * R);
  if (!facing) return made;
  // Resting with the partner on top, turned half round: the partner's numeral then points at me, and the count faces me.
  const half = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI), rest = new Map<number, { turn: Quaternion; height: number }>();
  for (const t of tris) {
    const on = made.rest.get(value.get(partner.get(t)!)!)!;
    rest.set(value.get(t)!, { turn: half.clone().multiply(on.turn), height: on.height });
  }
  return { ...made, rest };
}

let built: Readonly<Record<DieKind, Solid>> | null = null;
/** The three dice, built once: each its mesh, its width, and for each number the turn that shows it. */
export function solids(): Readonly<Record<DieKind, Solid>> {
  return (built ??= { d6: d6(), d10: d10(), d20: d20() });
}

// ---- the deck of dice: every die drawn --------------------------------------------------------------------------------

/** Marks a die's proxy: what the deck of dice reads each frame. */
const DIE = "die";
interface DieState {
  readonly kind: DieKind;
  /** Its light: 1, less where its pile is dimmed. */
  tone: number;
}

/** A batch unused for this many frames is disposed. */
const IDLE_FRAMES = 120;

/** Every die on the table, one instanced mesh per kind, all in the one material that reads the dice sheet. */
export class DiceDeck {
  readonly group = new Group();
  private readonly material: MeshStandardMaterial;
  private readonly room: DataTexture;
  private readonly batches = new Map<DieKind, { mesh: InstancedMesh; capacity: number; idle: number }>();
  private readonly c = new Color();

  constructor(sheet: Texture) {
    // The room's light reaches a die's sides less than the lamp reaches its top (`P.room`), so the number on top is the
    // brightest face: an occlusion map of one grey texel, which dims only the light that is not the lamp's.
    this.room = new DataTexture(new Uint8Array([255 * P.room, 255 * P.room, 255 * P.room, 255]), 1, 1);
    this.room.needsUpdate = true;
    this.material = new MeshStandardMaterial({ map: sheet, roughness: P.roughness, metalness: 0, envMapIntensity: P.env, aoMap: this.room, aoMapIntensity: 1 });
    this.group.matrixAutoUpdate = false;
  }

  /**
   * Draw every shown die under `root` (once a frame, matrices updated). Returns a number that changes when a die moves,
   * comes or goes: dice throw shadows, so the shadow map is stale then.
   */
  sync(root: Scene | Object3D): number {
    const found = new Map<DieKind, Object3D[]>();
    root.traverseVisible((o) => {
      const s = o.userData[DIE] as DieState | undefined;
      if (!s) return;
      let list = found.get(s.kind);
      if (!list) found.set(s.kind, (list = []));
      list.push(o);
    });
    for (const [k, b] of this.batches) {
      if (found.has(k)) {
        b.idle = 0;
        continue;
      }
      b.mesh.count = 0;
      if (++b.idle > IDLE_FRAMES) {
        this.group.remove(b.mesh);
        b.mesh.dispose();
        this.batches.delete(k);
      }
    }
    let sum = 0, w = 1;
    for (const [kind, list] of found) {
      let b = this.batches.get(kind);
      if (!b || b.capacity < list.length) {
        if (b) {
          this.group.remove(b.mesh);
          b.mesh.dispose();
        }
        let capacity = 8;
        while (capacity < list.length) capacity *= 2;
        const mesh = new InstancedMesh(solids()[kind].geometry, this.material, capacity);
        mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
        mesh.frustumCulled = false;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        b = { mesh, capacity, idle: 0 };
        this.batches.set(kind, b);
        this.group.add(mesh);
      }
      list.forEach((o, i) => {
        b.mesh.setMatrixAt(i, o.matrixWorld);
        b.mesh.setColorAt(i, this.c.setScalar((o.userData[DIE] as DieState).tone));
        for (const e of o.matrixWorld.elements) sum += e * (w = (w * 31) % 1009);
      });
      b.mesh.count = list.length;
      b.mesh.instanceMatrix.needsUpdate = true;
      if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
    }
    return sum;
  }

  /** How many dice are drawn now and in how many batches. */
  stats(): { dice: number; batches: number } {
    let dice = 0, batches = 0;
    for (const b of this.batches.values())
      if (b.mesh.count) {
        dice += b.mesh.count;
        batches++;
      }
    return { dice, batches };
  }

  dispose(): void {
    for (const b of this.batches.values()) {
      this.group.remove(b.mesh);
      b.mesh.dispose();
    }
    this.batches.clear();
    this.material.dispose();
    this.room.dispose();
    // (The solids' buffers are shared by every deck; a new context uploads them again.)
    for (const s of Object.values(solids())) s.geometry.dispose();
  }
}

// ---- a pile's dice ----------------------------------------------------------------------------------------------------

class Die {
  readonly group = new Group();
  /** The die itself, which hops and tumbles about its middle; its contact shade stays where it rests. */
  readonly spin = new Group();
  readonly width: number;
  /** Its own little turn, so dice are never perfectly square (a d6 more than the dice read off a slanted face). */
  private readonly jitter: number;
  private readonly state: DieState;
  private readonly rests: number;
  private readonly shade: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly lease: Lease;
  constructor(host: Host, kind: DieKind, face: number, toss: number) {
    const s = solids()[kind], pose = s.rest.get(face) ?? [...s.rest.values()][0]!;
    this.width = s.width;
    this.rests = pose.height;
    const proxy = new Object3D();
    proxy.userData[DIE] = this.state = { kind, tone: 1 };
    proxy.quaternion.copy(pose.turn);
    this.spin.position.y = pose.height;
    this.spin.add(proxy);
    // Seated on what it rests on: a soft dark contact under it (the lamp's own shadow falls beside it).
    this.lease = host.painter.drop();
    const size = s.width * P.shade.grow;
    this.shade = batched(new Mesh(new PlaneGeometry(size, size), new MeshBasicMaterial({ map: this.lease.texture, color: 0x000000, transparent: true, opacity: P.shade.opacity, depthWrite: false, toneMapped: false })));
    this.shade.rotation.x = -Math.PI / 2;
    this.shade.position.y = 0.0015;
    this.shade.renderOrder = -1;
    this.group.add(this.shade, this.spin);
    this.jitter = toss * P.yaw[kind];
    this.group.rotation.y = this.jitter;
  }
  /** Turn it (about its own middle) to face `yaw` from its row's frame: toward my seat. */
  aim(yaw: number): void {
    this.group.rotation.y = this.jitter + yaw;
  }
  /** `k`: how far through its tumble (1: at rest). */
  pose(k: number): void {
    this.spin.rotation.x = (1 - k) * Math.PI * 2;
    this.spin.position.y = this.rests + Math.sin(Math.PI * k) * P.hop;
  }
  tone(k: number): void {
    this.state.tone = k;
    this.shade.material.opacity = P.shade.opacity * k;
  }
  dispose(): void {
    this.lease.release();
    this.shade.geometry.dispose();
    this.shade.material.dispose();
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
  constructor(
    private readonly host: Host,
    private readonly seed: number,
  ) {}
  /** Show `n` copies (under 2: no dice). */
  set(n: number): void {
    if (n === this.n) return;
    if (this.n >= 2 && n >= 2) this.pending = true;
    this.n = n;
    for (const d of this.dice) {
      this.group.remove(d.group);
      d.dispose();
    }
    this.span = 0;
    this.depth = 0;
    this.dice = diceFor(n).map((spec, i) => {
      // A little turn each (-1..1 of its kind's), seeded by the pile.
      const toss = (((this.seed * 7919 + i * 104729) % 1000) / 1000 - 0.5) * 2;
      const die = new Die(this.host, spec.kind, spec.face, toss);
      die.aim(this.yaw);
      if (i) this.span += die.width * (P.gap - 1);
      die.group.position.x = this.span + die.width / 2;
      this.span += die.width;
      this.depth = Math.max(this.depth, die.width);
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
  dispose(): void {
    for (const d of this.dice) d.dispose();
  }
}
