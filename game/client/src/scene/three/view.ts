// The stage's view in three.js: piece objects created, patched or swapped by piece id and form (a new form rebuilds,
// new mods patch in place), every one posed from the stage's sample each frame; flying cards, lanes and the stack's
// arcs likewise, and every effect ticked on the frame's clock. It decides nothing: where things are and how they look
// is the stage's.
import { AdditiveBlending, Box3, Color, Euler, Group, Matrix4, Mesh, MeshBasicMaterial, NormalBlending, Quaternion, Raycaster, Vector2, Vector3 } from "three";
import type { Camera, Material, Object3D } from "three";
import type { HighlightTone } from "../stage/types";
import { materials } from "../../theme";
import { batched } from "./batch";
import type { Lease } from "./textures";
import type { PieceKind, Sample, StageView } from "../stage/types";
import { Arc, FxKit, Ribbon, strikeFx } from "./fx";
import type { Effect } from "./fx";
import type { Host } from "./host";
import { ABOVE } from "./focus-pass";
import { CARD } from "./cards";
import type { CardState } from "./cards";
import { COVERS, PILE_PART } from "./geometry";
import { GROUND, GhostPiece, LABEL, SIGN_ALTS, artWanted, createPiece, placeGroup } from "./pieces";
import type { LabelTag, SignAlts } from "./pieces";
import { CW } from "../../layout/geometry";
import { LABEL_PX } from "../stage/labels";
import type { Clock, PieceEnv, PieceView } from "./pieces";

/** An object's place on screen (CSS px): its bounding box, and for a page the quad of its outline. */
export interface ScreenBox {
  readonly id: string;
  readonly kind: PieceKind | "ghost";
  readonly visible: boolean;
  readonly box: readonly [number, number, number, number];
  readonly quad?: readonly (readonly [number, number])[];
}

/** A label as last drawn (CSS px): its box on screen and its smallest line's text size there. */
export interface DrawnLabel {
  readonly id: string;
  readonly visible: boolean;
  readonly box: readonly [number, number, number, number];
  readonly px: number;
}

/**
 * A card face as it was last drawn, for the layout audit (CSS px): its quad (foot-left, foot-right, top-right, top-left
 * of the card's own face, however it is turned); its width on screen as a floor measures it, across its middle with the
 * tap's turn taken out (a turned card is no smaller: layout/shape.ts and arrange/audit.ts measure the same); whether it
 * stands (leans up off the table) rather than lies; and, for a stack card, whether it stands up as the table's focus.
 */
export interface DrawnFace {
  readonly kind: PieceKind | "ghost";
  readonly visible: boolean;
  readonly quad: readonly (readonly [number, number])[];
  readonly width: number;
  readonly standing: boolean;
  readonly up: boolean;
}

/**
 * A highlighted card's halo: a soft glow in its meaning's colour just behind the card it rings, so only its edge shows
 * (light for ember and gold; blood is laid on, not added, so it reads on cream vellum).
 */
class Halo {
  readonly mesh: Mesh;
  private readonly mat: MeshBasicMaterial;
  constructor(
    private readonly lease: Lease,
    geo: Mesh["geometry"],
    readonly tone: HighlightTone,
    readonly on: Object3D,
  ) {
    const threat = tone === "threat";
    this.mat = new MeshBasicMaterial({
      map: lease.texture,
      color: new Color(materials.highlight.tones[tone]).multiplyScalar(threat ? 1 : 0.7),
      transparent: true,
      depthWrite: false,
      opacity: 0,
      blending: threat ? NormalBlending : AdditiveBlending,
      toneMapped: false,
    });
    this.mesh = batched(new Mesh(geo, this.mat));
    this.mesh.position.z = -materials.card.thickness - 0.003;
    this.mesh.renderOrder = 2;
    on.add(this.mesh);
  }
  set(k: number): void {
    this.mat.opacity = 0.65 * Math.max(0, Math.min(1, k));
  }
  dispose(): void {
    this.mesh.removeFromParent();
    this.mat.dispose();
    this.lease.release();
  }
}

/** A seed from an id: the same lane or arc draws the same particles. */
const hash = (id: string): number => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 17);

interface Entry {
  readonly kind: PieceKind;
  readonly form: string;
  mods: string;
  readonly view: PieceView | null;
  /** A stack card standing up as the table's focus (the audit sets it aside). */
  up: boolean;
  /** Drawn above the stack's scrim. */
  above: boolean;
  /** Standing on the clash's plane (no shadow). */
  aloft?: boolean;
  labelSample?: Sample;
}

/** The channels that move a face or its label in the projection. */
function sameLabelPose(a: Sample | undefined, b: Sample): boolean {
  return !!a && a.pos.x === b.pos.x && a.pos.y === b.pos.y && a.pos.z === b.pos.z &&
    a.rx === b.rx && a.ry === b.ry && a.s === b.s && a.tap === b.tap && a.lift === b.lift;
}

/**
 * Put an object on the layer drawn above the stack's scrim, or back on the table's. What lies on the page under it (its
 * ground: the sigil, ash and shadow) stays under the scrim.
 */
function setAbove(o: Object3D, above: boolean): void {
  if (o.userData[GROUND]) return;
  if (above) o.layers.set(ABOVE);
  else o.layers.set(0);
  for (const c of o.children) setAbove(c, above);
}

export class StageRenderer {
  private readonly root = new Group();
  private readonly pieces = new Map<string, Entry>();
  private readonly ghosts = new Map<string, GhostPiece>();
  private readonly lanes = new Map<string, Ribbon>();
  private readonly bolts = new Map<string, Arc>();
  /** The halos of the pieces stepped out of the light, by piece. */
  private readonly halos = new Map<string, Halo>();
  /** Plates' bursts, each riding its plate's object while it lasts. */
  private readonly strikes = new Map<string, Effect>();
  private readonly laneGroup = new Group();
  private readonly arcs = new Map<string, Arc>();
  private readonly arcGroup = new Group();
  private kit: FxKit | null = null;
  private readonly labelCamera = new Matrix4();
  private readonly labelProjection = new Matrix4();
  private labelWidth = 0;
  private labelHeight = 0;
  /** Art that arrived since the last draw: the pieces whose faces want it repaint (a flying card repaints every frame). */
  private arrived = new Set<string>();
  /** The visible ray targets of the last frame, collected once when a tap or an audit needs them. */
  private rayCache: { meshes: Mesh[]; owner: Map<Object3D, string>; pileBounds: Box3[] } | null = null;

  constructor(
    private readonly host: Host,
    private readonly pitch: () => number,
  ) {
    host.scene.add(this.root, this.laneGroup, this.arcGroup);
  }

  /** The effects' sprites, leased from the host's painter (again after a rebuilt context). */
  private get fx(): FxKit {
    this.kit ??= new FxKit(
      (k) => this.host.painter.fx(k),
      () => this.host.renderer.getPixelRatio(),
    );
    return this.kit;
  }

  private env(): PieceEnv {
    return { host: this.host, fx: this.fx, pitch: this.pitch() };
  }

  /** Art arrived for `url`: the faces waiting for it repaint on the next draw, and nothing else does. */
  artArrived(url: string): void {
    this.arrived.add(url);
  }

  draw(view: StageView): void {
    this.rayCache = null;
    const clock: Clock = { t: view.now / 1000, still: view.still };
    const seen = new Set<string>();
    const { camera, size } = this.host;
    let labelsChanged = false;
    if (camera && size && (this.labelWidth !== size.w || this.labelHeight !== size.h ||
      !this.labelCamera.equals(camera.matrixWorld) || !this.labelProjection.equals(camera.projectionMatrix))) {
      labelsChanged = true;
      this.labelWidth = size.w;
      this.labelHeight = size.h;
      this.labelCamera.copy(camera.matrixWorld);
      this.labelProjection.copy(camera.projectionMatrix);
    }
    for (const v of view.actors) {
      seen.add(v.id);
      let e = this.pieces.get(v.id);
      if (e && e.form !== v.form) {
        this.drop(v.id, e);
        e = undefined;
      }
      if (!e) {
        labelsChanged ||= v.kind === "unit" && v.visible;
        const pv = createPiece(this.env(), v);
        e = { kind: v.kind, form: v.form, mods: v.mods, view: pv, up: false, above: false };
        if (pv) this.root.add(pv.group);
        this.pieces.set(v.id, e);
      } else if (e.mods !== v.mods || (this.arrived.size > 0 && artWanted(v).some((u) => this.arrived.has(u)))) {
        if (e.view?.patch(v) && v.visible) labelsChanged = true;
        e.mods = v.mods;
      }
      e.up = v.draw.t === "stack" && v.draw.up;
      if (!e.view) continue;
      if (e.kind === "unit") {
        if (e.view.group.visible !== v.visible || (v.visible && !sameLabelPose(e.labelSample, v.sample))) labelsChanged = true;
        e.labelSample = v.sample;
      }
      placeGroup(e.view.group, v.sample);
      e.view.group.visible = v.visible;
      e.view.look(v, clock);
      this.halo(v.id, e.view, v.hl);
      // Above the stack's scrim, or back on the table (its effects are made as it goes, so every frame while above).
      const above = view.scrim > 0 && view.above.has(v.id);
      if (above || e.above) setAbove(e.view.group, above);
      e.above = above;
      // A fighter standing on the clash's plane throws no shadow onto the table far below it.
      const aloft = view.aloft?.has(v.id) ?? false;
      if (aloft !== e.aloft) {
        e.view.group.traverse((o) => {
          const st = o.userData[CARD] as CardState | undefined;
          if (st) {
            st.shadow = !aloft;
            st.aloft = aloft;
          }
        });
        e.aloft = aloft;
      }
    }
    for (const [id, e] of [...this.pieces]) if (!seen.has(id)) {
      this.drop(id, e);
      labelsChanged ||= e.kind === "unit" && !!e.view?.group.visible;
    }
    if (labelsChanged) {
      for (const e of this.pieces.values()) if (e.view?.group.visible) this.fitLabels(e.view.group);
      this.settleSigns();
    }

    const flying = new Set<string>();
    for (const g of view.ghosts) {
      flying.add(g.id);
      let p = this.ghosts.get(g.id);
      if (!p) {
        p = new GhostPiece(this.host, g);
        this.ghosts.set(g.id, p);
        this.root.add(p.group);
      }
      p.update(g);
      if (g.above) setAbove(p.group, view.scrim > 0);
    }
    for (const [id, p] of [...this.ghosts])
      if (!flying.has(id)) {
        this.root.remove(p.group);
        p.dispose();
        this.ghosts.delete(id);
      }
    // The lanes and bolts of a combat: each kept by id while it lasts, its points moved with its pieces.
    const laned = new Set<string>();
    for (const l of view.lanes) {
      laned.add(l.id);
      const spec = { points: l.points, colour: l.colour };
      let r = this.lanes.get(l.id);
      if (!r) {
        r = new Ribbon(this.fx, spec, hash(l.id));
        this.lanes.set(l.id, r);
        this.laneGroup.add(r.object);
      } else r.set(spec);
      r.tick(clock.t, 1, clock.still);
    }
    for (const [id, r] of [...this.lanes]) if (!laned.has(id)) this.dropLane(id, r);
    const struck = new Set<string>();
    for (const b of view.bolts) {
      struck.add(b.id);
      const spec = { points: b.points, colours: b.colours, faint: false, flare: true, source: true, width: 0.05, jitter: 0.1 };
      let arc = this.bolts.get(b.id);
      if (!arc) {
        arc = new Arc(this.fx, spec, hash(b.id));
        this.bolts.set(b.id, arc);
        this.laneGroup.add(arc.object);
      } else arc.set(spec);
      // Out before the row has closed: full, then gone over its last fifth.
      arc.tick(clock.t, b.k < 0.8 ? 1 : Math.max(0, (1 - b.k) / 0.2), clock.still);
    }
    for (const [id, arc] of [...this.bolts])
      if (!struck.has(id)) {
        this.laneGroup.remove(arc.object);
        arc.dispose();
        this.bolts.delete(id);
      }
    // A struck plate: its burst rides the plate (made again with it if the plate is rebuilt), timed by the frame's clock.
    const hit = new Set<string>();
    for (const x of view.strikes) {
      const plate = this.pieces.get(x.plate)?.view?.group;
      if (!plate) continue;
      hit.add(x.id);
      let fx = this.strikes.get(x.id);
      if (!fx) {
        fx = strikeFx(this.fx, x.seed, x.t0 / 1000);
        this.strikes.set(x.id, fx);
      }
      if (fx.object.parent !== plate) plate.add(fx.object);
      fx.tick(clock.t, 1, clock.still);
    }
    for (const [id, fx] of [...this.strikes]) if (!hit.has(id)) this.dropStrike(id, fx);
    const aimed = new Set<string>();
    for (const a of view.aims) {
      aimed.add(a.id);
      const spec = { points: a.points, colours: a.colours, faint: a.faint, flare: a.flare };
      let arc = this.arcs.get(a.id);
      if (!arc) {
        arc = new Arc(this.fx, spec, hash(a.id));
        this.arcs.set(a.id, arc);
        this.arcGroup.add(arc.object);
      } else arc.set(spec);
      arc.tick(clock.t, 1, clock.still);
    }
    for (const [id, arc] of [...this.arcs]) if (!aimed.has(id)) this.dropArc(id, arc);
    setAbove(this.arcGroup, view.scrim > 0);
    this.host.setScrim(view.scrim, view.ground ?? null);
    this.host.setTableTone(view.tableTone);
    this.arrived.clear();
  }

  /** A piece's halo while it is stepped out of the light, on the body of the card it shows on top. */
  private halo(id: string, view: PieceView, hl: { readonly tone: HighlightTone; readonly halo: number } | null): void {
    const on = view.front?.()?.parent ?? null;
    let h = this.halos.get(id);
    if (h && (!hl || hl.halo <= 0.001 || h.tone !== hl.tone || h.on !== on)) {
      h.dispose();
      this.halos.delete(id);
      h = undefined;
    }
    if (!hl || hl.halo <= 0.001 || !on) return;
    if (!h) {
      h = new Halo(this.host.painter.highlight(), this.host.kit.geo.halo, hl.tone, on);
      this.halos.set(id, h);
    }
    h.set(hl.halo);
  }

  private dropLane(id: string, r: Ribbon): void {
    this.laneGroup.remove(r.object);
    r.dispose();
    this.lanes.delete(id);
  }

  private dropStrike(id: string, fx: Effect): void {
    fx.object.removeFromParent();
    fx.dispose();
    this.strikes.delete(id);
  }

  private dropArc(id: string, arc: Arc): void {
    this.arcGroup.remove(arc.object);
    arc.dispose();
    this.arcs.delete(id);
  }

  private drop(id: string, e: Entry): void {
    this.halos.get(id)?.dispose();
    this.halos.delete(id);
    if (e.view) {
      this.root.remove(e.view.group);
      e.view.dispose();
    }
    this.pieces.delete(id);
  }

  /** Let go of every object (a rebuilt context, a fault): the next draw builds them again. */
  clear(): void {
    this.rayCache = null;
    for (const [id, e] of [...this.pieces]) this.drop(id, e);
    for (const p of this.ghosts.values()) {
      this.root.remove(p.group);
      p.dispose();
    }
    this.ghosts.clear();
    for (const [id, r] of [...this.lanes]) this.dropLane(id, r);
    for (const [id, arc] of [...this.bolts]) {
      this.laneGroup.remove(arc.object);
      arc.dispose();
      this.bolts.delete(id);
    }
    for (const [id, arc] of [...this.arcs]) this.dropArc(id, arc);
    for (const [id, fx] of [...this.strikes]) this.dropStrike(id, fx);
    this.kit?.dispose();
    this.kit = null;
  }

  /** Where every object it holds is on screen, for a viewport of `w` x `h` (the recorder's track; not per frame in the app). */
  screen(camera: Camera, w: number, h: number): ScreenBox[] {
    const v = new Vector3();
    const at = (x: number, y: number, z: number): [number, number] => {
      v.set(x, y, z).project(camera);
      return [Math.round(((v.x + 1) / 2) * w * 10) / 10, Math.round(((1 - v.y) / 2) * h * 10) / 10];
    };
    const one = (id: string, kind: ScreenBox["kind"], o: Object3D): ScreenBox | null => {
      o.updateWorldMatrix(true, true);
      const b = new Box3().setFromObject(o);
      if (b.isEmpty()) return null;
      const pts: [number, number][] = [];
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) pts.push(at(x, y, z));
      const xs = pts.map((p) => p[0]),
        ys = pts.map((p) => p[1]);
      let visible = true;
      for (let q: Object3D | null = o; q; q = q.parent) if (!q.visible) visible = false;
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
      if (kind !== "page") return { id, kind, visible, box };
      const y = (b.min.y + b.max.y) / 2;
      return { id, kind, visible, box, quad: [at(b.min.x, y, b.min.z), at(b.max.x, y, b.min.z), at(b.max.x, y, b.max.z), at(b.min.x, y, b.max.z)] };
    };
    const out: ScreenBox[] = [];
    for (const [id, e] of this.pieces) {
      const s = e.view ? one(id, e.kind, e.view.group) : null;
      if (s) out.push(s);
    }
    for (const [id, g] of this.ghosts) {
      const s = one(id, "ghost", g.group);
      if (s) out.push(s);
    }
    return out;
  }

  /** Every card face it holds as last drawn, by piece id (the layout audit's measures; not per frame in the app). */
  measure(camera: Camera, w: number, h: number): Record<string, DrawnFace> {
    const v = new Vector3(), q = new Quaternion(), e = new Euler(), unturned = new Matrix4(), axis = new Vector3();
    const at = (x: number, y: number, z: number, m: Matrix4): [number, number] => {
      v.set(x, y, z).applyMatrix4(m).project(camera);
      return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
    };
    const out: Record<string, DrawnFace> = {};
    const one = (id: string, kind: DrawnFace["kind"], group: Object3D, front: Mesh | null | undefined, up: boolean): void => {
      if (!front) return;
      group.updateWorldMatrix(true, true);
      const g = front.geometry;
      g.computeBoundingBox();
      const b = g.boundingBox!, z = (b.min.z + b.max.z) / 2, mid = (b.min.y + b.max.y) / 2;
      const m = front.matrixWorld;
      const quad = [at(b.min.x, b.min.y, z, m), at(b.max.x, b.min.y, z, m), at(b.max.x, b.max.y, z, m), at(b.min.x, b.max.y, z, m)];
      // The tap turns the card's body in its own plane (cards.ts: its rotation about z, and nothing else): without it.
      const body = front.parent;
      if (body?.parent) {
        e.set(body.rotation.x, body.rotation.y, 0, body.rotation.order);
        unturned.compose(body.position, q.setFromEuler(e), body.scale).premultiply(body.parent.matrixWorld).multiply(front.matrix);
      } else unturned.copy(m);
      // Across the printed face (the stock's top, max z), not halfway through the card's thickness.
      const a = at(b.min.x, mid, b.max.z, unturned), c = at(b.max.x, mid, b.max.z, unturned);
      // Standing: its unturned up leans less than 60 degrees from the world's (a standee leans back 25; a lying card is level).
      const standing = axis.set(0, 1, 0).transformDirection(unturned).y > 0.5;
      let visible = true;
      for (let o: Object3D | null = front; o; o = o.parent) if (!o.visible) visible = false;
      out[id] = { kind, visible, quad, width: Math.hypot(c[0] - a[0], c[1] - a[1]), standing, up };
    };
    for (const [id, e] of this.pieces) if (e.view) one(id, e.kind, e.view.group, e.view.front?.(), e.up);
    for (const [id, g] of this.ghosts) one(id, "ghost", g.group, g.front(), false);
    return out;
  }

  /**
   * Keep every label at its text size on screen (its tag's `want`, CSS px): measured where it is drawn now and scaled
   * to it, so a label reads the same wherever its card stands; a tab stays standing on its card's top edge, overlapping
   * it by its tag's few px.
   */
  private fitLabels(group: Object3D): void {
    const cam = this.host.camera, size = this.host.size;
    if (!cam || !size?.w || !size.h) return;
    const { w, h } = size;
    const v = new Vector3();
    const at = (x: number, y: number, m: Object3D): [number, number] => {
      v.set(x, y, 0).applyMatrix4(m.matrixWorld).project(cam);
      return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
    };
    let updated = false;
    group.traverse((o) => {
      const tag = o.userData[LABEL] as LabelTag | undefined;
      const m = o as Mesh;
      if (!tag?.want || !m.isMesh) return;
      if (!updated) {
        group.updateWorldMatrix(true, true);
        updated = true;
      }
      const ph = (m.geometry as unknown as { parameters?: { height: number } }).parameters?.height ?? 1;
      const base = m.userData["baseX"] as number | undefined;
      if (base !== undefined) {
        m.position.x = base;
        m.updateMatrixWorld(true);
      }
      const top = at(0, ph / 2, m), foot = at(0, -ph / 2, m), tall = Math.hypot(top[0] - foot[0], top[1] - foot[1]);
      if (tall < 1e-3) return;
      // Reserve a fraction of a pixel for perspective as a sign is moved along its plane.
      const k = ((tag.want + 0.2) * tag.h) / Math.max(...tag.fonts) / tall;
      m.scale.x *= k;
      m.scale.y *= k;
      if (tag.foot !== undefined) {
        const local = ph * m.scale.y, perPx = local / (tall * k);
        m.position.y = tag.foot + local / 2 - (tag.overlap ?? 0) * perPx;
      }
      m.updateMatrixWorld(true);
    });
  }

  /**
   * The signs that lie on the page (a well's, a zone's) where they are drawn now, kept off every other label and every
   * other card's name strip and foot: slid along their row by up to a quarter of a card, at their size, then smaller
   * while every line holds the floor's 11 px; a two-line sign then on one line (its second line would cross the floor
   * first), at its size and at the floor; and failing all, its count as a chip on its card's face (`SIGN_ALTS`), which
   * cannot meet anything. Pile tabs start where the stage's ledger put them and use the same fallback.
   */
  private settleSigns(): void {
    const cam = this.host.camera, size = this.host.size;
    if (!cam || !size?.w || !size.h) return;
    const { w, h } = size;
    type Box = [number, number, number, number];
    const v = new Vector3();
    const at = (x: number, y: number, z: number, m: Object3D): [number, number] => {
      v.set(x, y, z).applyMatrix4(m.matrixWorld).project(cam);
      return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
    };
    const boxOf = (pts: [number, number][]): Box => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    const meets = (a: Box, b: Box): boolean => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 2 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 2;
    const planeBox = (m: Mesh): Box => {
      const g = m.geometry as unknown as { parameters?: { width: number; height: number } };
      const pw = (g.parameters?.width ?? 1) / 2, ph = (g.parameters?.height ?? 1) / 2;
      return boxOf([at(-pw, -ph, 0, m), at(pw, -ph, 0, m), at(pw, ph, 0, m), at(-pw, ph, 0, m)]);
    };
    const fixed: { id: string; box: Box }[] = [], signs: { id: string; m: Mesh; tag: LabelTag }[] = [];
    // Each sign starts the frame whole, its lesser forms put away.
    for (const [, e] of this.pieces)
      e.view?.group.traverse((o) => {
        const alts = o.userData[SIGN_ALTS] as SignAlts | undefined;
        if (!alts) return;
        o.visible = true;
        if (alts.line) alts.line.visible = false;
        if (alts.chip) alts.chip.visible = false;
      });
    for (const [id, e] of this.pieces) {
      if (!e.view || !e.view.group.visible) continue;
      const front = e.kind === "unit" ? e.view.front?.() : null;
      if (front) {
        front.updateWorldMatrix(true, false);
        const g = front.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        const b = g.boundingBox!, z = (b.min.z + b.max.z) / 2, y0 = b.min.y, y1 = b.max.y, d = (y1 - y0) / 6;
        for (const y of [y1 - d, y0]) fixed.push({ id, box: boxOf([at(b.min.x, y, z, front), at(b.max.x, y, z, front), at(b.min.x, y + d, z, front), at(b.max.x, y + d, z, front)]) });
      }
      e.view.group.traverse((o) => {
        const tag = o.userData[LABEL] as LabelTag | undefined, m = o as Mesh;
        if (!tag || !m.isMesh || !m.visible) return;
        if (tag.want && !tag.compact) signs.push({ id, m, tag });
        else fixed.push({ id, box: planeBox(m) });
      });
    }
    // Its sizes, largest first, at which its smallest line still holds the floor.
    const sizes = (tag: LabelTag): number[] => {
      const want = tag.want ?? LABEL_PX.floor, least = Math.min(...tag.fonts) / Math.max(...tag.fonts);
      return [...new Set([want, LABEL_PX.floor])].filter((px) => px * least >= LABEL_PX.floor - 1e-6).map((px) => px / want);
    };
    // (In its parent's units a card is CW wide: a slide of an eighth of a card a step, a quarter at most.)
    const step = CW / 8;
    // Zone and mana signs keep their room and lines before pile tabs look for one.
    signs.sort((a, b) => Number(a.tag.foot !== undefined) - Number(b.tag.foot !== undefined));
    for (const s of signs) {
      const alts = s.m.userData[SIGN_ALTS] as SignAlts | undefined;
      const line = alts?.line ?? null, lineTag = line?.userData[LABEL] as LabelTag | undefined;
      const forms = [...sizes(s.tag).map((k) => ({ m: s.m, k, tag: s.tag })), ...(line && lineTag ? sizes(lineTag).map((k) => ({ m: line, k, tag: lineTag })) : [])];
      const show = (m: Mesh | null): void => {
        s.m.visible = m === s.m;
        if (line) line.visible = m === line;
      };
      let done = false;
      for (const { m, k, tag } of forms) {
        show(m);
        const tab = s.tag.foot !== undefined;
        const base = (m.userData["baseX"] as number | undefined) ?? m.position.x;
        m.userData["baseX"] = base;
        const sx = m.scale.x, sy = m.scale.y, y = m.position.y;
        const geometry = m.geometry as unknown as { parameters?: { height: number } };
        const halfHeight = (geometry.parameters?.height ?? 1) / 2;
        const minHeight = LABEL_PX.floor * tag.h / Math.min(...tag.fonts);
        const height = (): number => {
          const top = at(0, halfHeight, 0, m), foot = at(0, -halfHeight, 0, m);
          return Math.hypot(top[0] - foot[0], top[1] - foot[1]);
        };
        find: for (const dy of tab ? [0, 0.12, 0.24] : [0])
          for (const dx of [0, 1, -1, 2, -2]) {
            m.scale.x = sx * k;
            m.scale.y = sy * k;
            m.position.setX(base + dx * step).setY(y + dy);
            m.updateMatrixWorld(true);
            // Moving along the plane can shrink a sign in perspective. Fit the floor here before checking clearance.
            const tall = height();
            if (tall < minHeight) {
              if (tall < 1e-3) continue;
              const fit = (minHeight + 0.1) / tall;
              m.scale.x *= fit;
              m.scale.y *= fit;
              m.updateMatrixWorld(true);
              if (height() < minHeight) continue;
            }
            const box = planeBox(m);
            if (box[1] < 0 || fixed.some((f) => (tab || f.id !== s.id) && meets(f.box, box))) continue;
            fixed.push({ id: s.id, box });
            done = true;
            break find;
          }
        if (done) break;
        m.scale.x = sx;
        m.scale.y = sy;
        m.position.x = base;
        m.position.y = y;
        m.updateMatrixWorld(true);
      }
      if (done) continue;
      if (alts?.chip) {
        show(null);
        const chip = alts.chip;
        chip.visible = true;
        if (chip.userData[LABEL]) {
          const base = (chip.userData["baseX"] as number | undefined) ?? chip.position.x;
          chip.userData["baseX"] = base;
          // Keep the chip on its face, with room between any neighboring strips.
          const offset = [0, 1, -1].find((dx) => {
            chip.position.x = base + dx * step;
            chip.updateMatrixWorld(true);
            const box = planeBox(chip);
            return !fixed.some((f) => f.id !== s.id && meets(f.box, box));
          });
          if (offset === undefined) {
            chip.position.x = base;
            chip.updateMatrixWorld(true);
          }
          fixed.push({ id: s.id, box: planeBox(chip) });
        }
        continue;
      }
      // (A sign with no lesser form left: drawn whole where it stands, for the audit to see.)
      show(s.m);
      fixed.push({ id: s.id, box: planeBox(s.m) });
    }
  }

  /** Every label it holds as last drawn, by its piece (the layout audit's label checks; not per frame in the app). */
  labels(camera: Camera, w: number, h: number): DrawnLabel[] {
    const v = new Vector3();
    const at = (x: number, y: number, m: Object3D): [number, number] => {
      v.set(x, y, 0).applyMatrix4(m.matrixWorld).project(camera);
      return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
    };
    const out: DrawnLabel[] = [];
    for (const [id, e] of this.pieces) {
      if (!e.view) continue;
      e.view.group.updateWorldMatrix(true, true);
      e.view.group.traverse((o) => {
        const tag = o.userData[LABEL] as { fonts: readonly number[]; h: number } | undefined;
        const m = o as Mesh;
        if (!tag || !m.isMesh) return;
        const g = m.geometry as unknown as { parameters?: { width: number; height: number } };
        const pw = g.parameters?.width ?? 1, ph = g.parameters?.height ?? 1;
        const corners = [at(-pw / 2, -ph / 2, m), at(pw / 2, -ph / 2, m), at(pw / 2, ph / 2, m), at(-pw / 2, ph / 2, m)];
        const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
        const top = at(0, ph / 2, m), foot = at(0, -ph / 2, m), tall = Math.hypot(top[0] - foot[0], top[1] - foot[1]);
        let visible = true;
        for (let q: Object3D | null = m; q; q = q.parent) if (!q.visible) visible = false;
        out.push({ id, visible, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], px: (Math.min(...tag.fonts) / tag.h) * tall });
      });
    }
    return out;
  }

  /**
   * The piece drawn on top at (x, y) CSS px, by id, or null (the table, a page or an effect): the first card, edge or
   * label a ray from the eye meets, where what is drawn without a depth test (the plates) is over what is drawn before
   * it. Pieces in `skip` are looked through (a focus set aside). The layout audit's cover; not per frame in the app.
   */
  under(camera: Camera, x: number, y: number, w: number, h: number, skip: ReadonlySet<string> = new Set(), face?: string): string | null {
    const { meshes, owner } = this.rayTargets();
    const ray = this.rayAt(camera, x, y, w, h);
    let near: { id: string; order: number } | null = null, flat: { id: string; order: number } | null = null;
    for (const hit of ray.intersectObjects(meshes, false)) {
      const m = hit.object as Mesh;
      const mat = ([] as Material[]).concat(m.material)[0];
      if (!mat || (mat.transparent && mat.opacity < 0.1)) continue;
      const id = owner.get(m)!;
      if (skip.has(id)) continue;
      const part = m.userData[PILE_PART];
      const cover = face === id && part === "stock" ? "its own heap" : face === id && part === "die" ? "its own dice" : id;
      const it = { id: cover, order: m.renderOrder };
      if (mat.depthTest === false) {
        if (!flat || it.order > flat.order) flat = it;
      } else near ??= it;
    }
    // A plate writes no depth and draws late: over what is drawn before it, under what is drawn after.
    if (flat && near) return near.order > flat.order ? near.id : flat.id;
    return (flat ?? near)?.id ?? null;
  }

  private rayTargets(): NonNullable<StageRenderer["rayCache"]> {
    if (this.rayCache) return this.rayCache;
    this.root.updateWorldMatrix(true, true);
    const meshes: Mesh[] = [], owner = new Map<Object3D, string>(), pileBounds: Box3[] = [], part = new Box3();
    const collect = (id: string, group: Group): void => {
      const box = new Box3();
      group.traverseVisible((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh || !mesh.userData[COVERS]) return;
        meshes.push(mesh);
        owner.set(mesh, id);
        if (!mesh.userData[PILE_PART]) return;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const local = mesh.geometry.boundingBox;
        if (local) box.union(part.copy(local).applyMatrix4(mesh.matrixWorld));
      });
      if (!box.isEmpty()) pileBounds.push(box);
    };
    for (const [id, e] of this.pieces) if (e.view) collect(id, e.view.group);
    for (const [id, g] of this.ghosts) collect(id, g.group);
    return this.rayCache = { meshes, owner, pileBounds };
  }

  /**
   * What a ray from the eye through (x, y) CSS px meets first as drawn: a card, edge or label of a piece (its id and the
   * point), where what stands above the scrim is drawn over everything else (the focus pass); else the table's plane (no
   * piece). Pieces in `skip` are looked through, and with `only`, every piece it refuses (an open sift: only its cards).
   * With `pileOnly`, only a foremost hit on a copy pile counts. This fills in the stock beyond the layout's regions
   * under the table camera. Under a composed camera, the ray owns the entire pick (stage `pickHit`).
   */
  pickAt(
    camera: Camera,
    x: number,
    y: number,
    w: number,
    h: number,
    skip: ReadonlySet<string> = new Set(),
    only?: (id: string) => boolean,
    pileOnly = false,
  ): { id: string | null; point: Vector3 } | null {
    const ray = this.rayAt(camera, x, y, w, h);
    const { meshes, owner, pileBounds } = this.rayTargets();
    if (pileOnly && !pileBounds.some((box) => ray.ray.intersectsBox(box))) return null;
    let near: { id: string; point: Vector3; pile: boolean } | null = null;
    for (const hit of ray.intersectObjects(meshes, false)) {
      const id = owner.get(hit.object)!;
      if (!this.pieces.has(id) || skip.has(id) || (only && !only(id))) continue;
      // Above the scrim it is drawn over whatever is nearer: the first such hit wins outright.
      const at = { id, point: hit.point, pile: !!hit.object.userData[PILE_PART] };
      if (hit.object.layers.isEnabled(ABOVE)) return !pileOnly || at.pile ? at : null;
      near ??= at;
    }
    if (pileOnly) return near?.pile ? near : null;
    if (near) return near;
    const d = ray.ray.direction, o = ray.ray.origin;
    if (Math.abs(d.y) < 1e-6) return null;
    const t = -o.y / d.y;
    return t > 0 ? { id: null, point: o.clone().addScaledVector(d, t) } : null;
  }

  /** Where a ray from the eye through (x, y) CSS px meets the level `y` (null: parallel to it, or behind the eye). */
  onLevel(camera: Camera, x: number, y: number, w: number, h: number): (level: number) => Vector3 | null {
    const r = this.rayAt(camera, x, y, w, h).ray;
    return (level) => {
      if (Math.abs(r.direction.y) < 1e-9) return null;
      const t = (level - r.origin.y) / r.direction.y;
      return t > 0 ? r.origin.clone().addScaledVector(r.direction, t) : null;
    };
  }

  private rayAt(camera: Camera, x: number, y: number, w: number, h: number): Raycaster {
    const ray = new Raycaster();
    ray.layers.enableAll();
    ray.setFromCamera(new Vector2((x / w) * 2 - 1, -(y / h) * 2 + 1), camera);
    return ray;
  }

  /** How many objects it holds (the workbench and tests read it). */
  counts(): { pieces: number; ghosts: number } {
    return { pieces: this.pieces.size, ghosts: this.ghosts.size };
  }

  dispose(): void {
    this.clear();
    this.host.scene.remove(this.root, this.laneGroup, this.arcGroup);
  }
}
