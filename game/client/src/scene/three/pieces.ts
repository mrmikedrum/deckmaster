// The stage's pieces as three.js objects: a unit (its top card, the copies under it, its title sign and chips; a standee
// in its ash on its shadow, Auras and Equipment peeking out from behind it; a well of its mana's light under its signed
// lands), a plate's place, a stack card (sleeved in its
// owner's colour on its drop shadow, its mana crackling off its rim, igniting as it is cast) with its owner's tag, a
// page (its turn's edge handed over in 300 ms), a card on a sheet and the sheet's shade, and a flying card (a ghost) with its
// flare. A mark brings its effect: embers under what you can act on, gilt under what you chose, the sigil under what is
// in danger. Each is built for a `form`, patched for its `mods` and posed every frame from the stage's sample. Ported
// from old h.js `cardMesh`, `standee`/`flat`/`well`, `zonePile`/`zoneLean`, `banner`, `buildStack`, `sift` and the floors;
// the static table's page and plate share the builders here.
import {
  AdditiveBlending,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  Vector3,
} from "three";
import type { Material, Object3D, Texture } from "three";
import { CH, CW, TAP_LEAN, TH } from "../../layout/geometry";
import { STAND_OFF } from "../../layout";
import { SIGN_FONT, SIGN_U, colour, faceKey, materials, motion, seatInk } from "../../theme";
import type { FaceSpec, SeatPlace } from "../../theme";
import type { ActorView, Draw, GhostView, Sample } from "../stage/types";
import { siftRoll } from "../stage/poses";
import { LABEL_PX } from "../stage/labels";
import type { PlacedLabel } from "../stage/labels";
import { SIFT_SHADE } from "../stage/describe";
import { createCard, setLook, setSignal } from "./cards";
import type { Signal } from "./materials";
import { Block, Contact, blockHeight } from "./slab";
import { Dice } from "./dice";
import { COVERS, PILE_PART } from "./geometry";
import type { CardObject, CardOptions } from "./cards";
import { burstFx, chosenFx, emberFx, moteFx, sigilFx, spellFx, standFx, wellFx } from "./fx";
import type { StandTone } from "./fx";
import type { Effect, FxKit } from "./fx";
import type { Host } from "./host";
import type { Lease } from "./textures";

const { slab, heap } = materials;

/** Stands (or is propped nearly upright): its stock runs behind it and its shadow is the lamp's, cast behind it. */
const uprightOf = (p: Extract<Draw, { t: "unit" }>["posture"]): boolean => p === "stand" || p === "prop";

/** Sizes the pieces are drawn at (old h.js), world units: a card is 1 tall. */
const SIZE = {
  /** Copies under a pile's top card, each a little behind and up (old standee: up to three stacked). */
  copies: 3,
  copyStep: { x: 0.035, y: 0.045, z: -0.03 },
  /** Counter chips: on the face, from the right just above the foot, stepping left (h.js `chipsOn`). */
  chip: 0.26,
  chipStep: 0.27,
  chipAt: { x: CW / 2 - 0.12, y: -CH / 2 + 0.34, z: TH / 2 + 0.03 },
  /** A stack card's tag under it (h.js `buildStack`: 0.62 x 0.2). */
  tag: { w: 0.62, h: 0.2, y: -CH / 2 - 0.02 },
  /** The plaque (static table: 3.2 x 0.8, standing 0.42 up). */
  plate: { w: 3.2, h: 0.8, y: 0.42 },
  /** The flare where a card burns out or an ability is done: how big it grows. */
  flare: 1.6,
  /** A well's lands lie a little proud of the page, its pool under them; at most this many show (h.js `well`). */
  well: { proud: 0.03, step: TH + 0.002, glow: 0.028, show: 4 },
  /** A well's sign (h.js: propped up 0.95 from flat, in front of mine, over the card on theirs), its world size. */
  wellSign: { tilt: 0.95, mine: [-0.14, -0.66] as const, theirs: -CH * 0.32, up: 0.12, upFar: 0.2, theirsFit: CW * 1.15 },
  /** Auras and Equipment peek out from behind their host, up and to the right, a size smaller (h.js `standee`). */
  dressing: { s: 0.8, x: 0.16, dx: 0.1, y: 0.34, dy: 0.2, z: -0.03, dz: -0.02, turn: -0.08 },
  /** A stack card's drop shadow (h.js `buildStack`), keeping it off the page. */
  drop: { x: 0.05, y: -0.08, z: -TH * 3, s: 0.95 },
} as const;

/** A number in 0..1 from a seed: the same seed, the same number (a pile is tossed the same way every time it is drawn). */
function chance(seed: number): number {
  let x = (seed | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
/** How the `i`th card of pile `seed` strays from square: across, along and in turn, each -1..1. */
const toss = (seed: number, i: number): { x: number; y: number; r: number } => ({
  x: chance(seed * 31 + i * 3) * 2 - 1,
  y: chance(seed * 31 + i * 3 + 1) * 2 - 1,
  r: chance(seed * 31 + i * 3 + 2) * 2 - 1,
});

/**
 * Where a pile's dice rest. Under a standing copy: on the heap's lip, in from its lit corner (`in`). On a lying pile: on
 * its top card, their row's middle here on its face (over the art's foot, clear of its name and its stats).
 */
const DICE_ON = { in: 0.035, lyingZ: 0.04 } as const;
/** A standing copy's heap lies this far over its foot's ground: over the light it stands in (fx.ts `standFx`, 0.008). */
const HEAP_OVER = 0.0095;

/** The frame's clock for the effects: seconds, and whether motion is reduced. */
export interface Clock {
  readonly t: number;
  readonly still: boolean;
}

/** How strong a piece's effects are at its dim (h.js: to a quarter in the background of a side leaned in on). */
const fxLevel = (fade: number): number => Math.round((1 - 0.75 * Math.min(1, fade / 0.92)) * 50) / 50;


const VELLUM_TILE = 9;

/** What every piece view does. */
export interface PieceView {
  readonly group: Group;
  /** Repaint what it shows. Return true when a label or its obstacles changed shape. */
  patch(v: ActorView): boolean | void;
  /** Every frame: the cheap channels (tap, dim, the mark's glow) and its effects' clock. */
  look(v: ActorView, clock: Clock): void;
  /** The face of the card it shows on top, for the layout audit's measures (view.ts `measure`); none for a page or plate. */
  front?(): Mesh | null;
  dispose(): void;
}

/** Marks a label (a pile's title, a well's or a zone's sign): its lines' font sizes on its canvas, and the canvas's
 * height, so the layout audit can read its text's size on screen (view.ts `labels`). */
export const LABEL = "label";
/**
 * A label's tag: its lines' fonts and its canvas's height; the text size it keeps on screen (`want`, CSS px: the renderer
 * scales it each frame, `fitLabels`); and for a tab standing on a card, the card's top edge it stands on and how far it
 * overlaps it (px).
 */
export interface LabelTag {
  readonly fonts: readonly number[];
  readonly h: number;
  readonly want?: number;
  readonly foot?: number;
  readonly overlap?: number;
  /** A compact caption fixed to its own pile, sized on screen like a tab. */
  readonly compact?: true;
}
/**
 * A sign's lesser forms (a well's, a zone's), on its mesh: hidden until the renderer falls back on one where the sign
 * would meet another label (view.ts `settleSigns`): the sign on one line (its second dropped, never shrunk under the
 * floor), then its count as a chip on its card's face, which cannot meet anything.
 */
export const SIGN_ALTS = "signAlts";
export interface SignAlts {
  readonly line: Mesh | null;
  readonly chip: Mesh | null;
}
const labelled = (d: { mesh: Mesh }, lease: Lease, fonts: readonly number[], want?: number): void =>
  void (d.mesh.userData[LABEL] = { fonts, h: lease.height, ...(want ? { want } : {}) } satisfies LabelTag);
const covers = (o: Mesh): Mesh => ((o.userData[COVERS] = true), o);

/** What pieces are made with: the host, its effects kit and the camera's pitch. */
export interface PieceEnv {
  readonly host: Host;
  readonly fx: FxKit;
  readonly pitch: number;
}

/** The pose channels onto a group: position (lifted), rotation (yaw then pitch), scale. */
export function placeGroup(g: Group, s: Sample): void {
  g.position.set(s.pos.x, s.pos.y + s.lift, s.pos.z);
  g.rotation.order = "YXZ";
  g.rotation.set(s.rx, s.ry, 0);
  g.scale.setScalar(Math.max(1e-4, s.s));
}

/**
 * Leases a face's texture, with its art only once it is decoded (a face repaints when its art arrives). A face already
 * painted with its art is kept as it is: its bitmap may since have been evicted, and asking for it again would load
 * it again for nothing (and, with more art on show than the decoded-art budget holds, for ever).
 */
function faceLease(host: Host, spec: FaceSpec | null): Lease {
  if (!spec) return host.painter.back();
  if (!spec.art) return host.painter.face(spec);
  const painted = host.painter.paintedFace(spec);
  if (painted) return painted;
  return host.painter.face(host.art(spec.art) ? spec : { ...spec, art: null });
}

/** The art urls a view's faces want: the art arriving for one of them is what repaints it. */
export function artWanted(v: ActorView): readonly string[] {
  const urls: string[] = [];
  if (v.face?.art) urls.push(v.face.art);
  if (v.draw.t === "unit") {
    for (const d of v.draw.dressed) if (d.face.art) urls.push(d.face.art);
    for (const c of v.draw.copies) if (c.face?.art) urls.push(c.face.art);
  }
  if (v.draw.t === "stack" && v.draw.img) urls.push(v.draw.img);
  return urls;
}

/** One card: its object and the face it wears, re-leased when the face changes. */
class CardPart {
  readonly obj: CardObject;
  private lease: Lease;
  constructor(
    private readonly host: Host,
    spec: FaceSpec | null,
    options: CardOptions = {},
  ) {
    this.lease = faceLease(host, spec);
    this.obj = createCard(host.kit, this.lease, options);
    covers(this.obj.front);
  }
  face(spec: FaceSpec | null): void {
    const next = faceLease(this.host, spec);
    if (next.key === this.lease.key) return next.release();
    this.obj.face(next);
    this.lease.release();
    this.lease = next;
  }
  /** `turn`: how far it is turned (a quarter at 1). `tapped`: shaded as tapped, whatever its turn (a spent well's card,
   * a sifted tapped card, a card a tap turns only a notch). `flat`: how far a highlight has stepped it out of the light. */
  look(turn: number, fade: number, mark: Signal | null, glow: number, tapped = false, flat = 0): void {
    this.obj.body.rotation.z = -turn * (Math.PI / 2);
    setLook(this.obj, { tap: tapped ? 1 : 0, dim: fade, flat });
    setSignal(this.obj, glow > 0.5 ? mark : null);
  }
  dispose(): void {
    this.lease.release();
    this.obj.dispose();
  }
}

/** A textured plane, its lease and material owned. */
class Decal {
  readonly mesh: Mesh;
  private readonly geo: PlaneGeometry;
  private readonly mat: MeshBasicMaterial;
  constructor(
    private lease: Lease,
    w: number,
    h: number,
    opts: { depthTest?: boolean; renderOrder?: number; covers?: boolean } = {},
  ) {
    this.geo = new PlaneGeometry(w, h);
    this.mat = new MeshBasicMaterial({ map: lease.texture, transparent: true, depthWrite: false, depthTest: opts.depthTest ?? true });
    this.mat.toneMapped = false;
    this.mesh = new Mesh(this.geo, this.mat);
    this.mesh.renderOrder = opts.renderOrder ?? 5;
    if (opts.covers !== false) covers(this.mesh);
  }
  set(lease: Lease): void {
    if (lease.key === this.lease.key) return lease.release();
    this.lease.release();
    this.lease = lease;
    this.mat.map = lease.texture;
  }
  tone(k: number): void {
    this.mat.color.setScalar(k);
  }
  dispose(): void {
    this.lease.release();
    this.geo.dispose();
    this.mat.dispose();
  }
}

// ---- a unit ---------------------------------------------------------------------------------------------------------

/**
 * A group lying on the page at a card's foot, its axes the world's (+y up off the page, +z toward me), however the card
 * stands: where ash, shadows, brands, pools and a well's sign lie. Re-aimed every frame against the card's pitch.
 */
/** Marks a ground: what lies on the page stays under the stack's scrim when its piece stands above it. */
export const GROUND = "ground";

class Ground {
  readonly group = new Group();
  constructor(parent: Group, underScrim = true) {
    this.group.userData[GROUND] = underScrim;
    this.group.position.set(0, -CH / 2, 0);
    parent.add(this.group);
  }
  follow(rx: number): void {
    this.group.rotation.x = -rx;
  }
}

/** The effect a mark brings, under a piece: embers (option), gilt (selected) or the sigil (danger). */
class MarkFx {
  private effect: Effect | null = null;
  private kind: ActorView["mark"] = null;
  constructor(
    private readonly kit: FxKit,
    private readonly ground: Group,
    private readonly seed: number,
    private readonly embers: boolean,
    private readonly flat: boolean,
  ) {}
  set(mark: ActorView["mark"]): void {
    if (mark === this.kind) return;
    this.clear();
    this.kind = mark;
    if (mark === "danger") this.effect = sigilFx(this.kit, this.seed);
    else if (mark === "option" && this.embers) this.effect = emberFx(this.kit, this.seed);
    else if (mark === "selected") {
      this.effect = chosenFx(this.kit);
      if (this.flat) this.effect.object.scale.set(1.1, 1, 1.2);
    }
    if (this.effect) this.ground.add(this.effect.object);
  }
  tick(c: Clock, level: number): void {
    this.effect?.tick(c.t, level, c.still);
  }
  clear(): void {
    if (this.effect) {
      this.ground.remove(this.effect.object);
      this.effect.dispose();
    }
    this.effect = null;
    this.kind = null;
  }
}

/**
 * A pile's tapped copy shows this share of a card's height past the front card's right edge (a creature's place is 1.06
 * card heights: this much still clears a turned neighbour's stats); a well's lies turned 15°.
 */
const TAPPED_SHOW = 0.18;
const WELL_TURN = Math.PI / 12;

class UnitView implements PieceView {
  readonly group = new Group();
  /** What lies under the cards and turns with the pile's tap: its block and its contact shadow. */
  private readonly pile = new Group();
  private readonly cardsAt = new Group();
  private readonly heapGround: Ground | null;
  private block: Block | null = null;
  private contact: Contact | null = null;
  private dice: Dice | null = null;
  /** On a lying pile's top card: its dice's frame (their up the card's face, their far side the card's top). */
  private readonly diceAt = new Group();
  /**
   * The copies under (lying) or beneath the foot of (standing) the one drawn at the unit's place, lying flat and tossed,
   * the lowest first; their frame a card lying there (x across, y up the card, z off the page).
   */
  private heap: CardPart[] = [];
  private readonly heapAt = new Group();
  private heapContact: Contact | null = null;
  /** A standing card's foot: the soft dark where it meets the page (the lamp's shadow falls behind it). */
  private foot: Contact | null = null;
  private lift = 0;
  /** How high the heap (its block and its loose cards) rises off the page. */
  private heapTop = 0;
  private cards: CardPart[] = [];
  private dress: CardPart[] = [];
  private dressKey = "";
  private sign: Decal | null = null;
  private signKey = "";
  private chips: Decal[] = [];
  private chipKey = "";
  private copyKey = "";
  private readonly ground: Ground;
  private readonly marks: MarkFx;
  /** The light it stands in: a pale pool, or mist while it is not yet awake. */
  private stand: { effect: Effect; tone: StandTone } | null = null;
  /** The cue on a pile that holds something that matters. */
  private mote: { effect: Effect; cue: NonNullable<Extract<Draw, { t: "unit" }>["cue"]> } | null = null;
  private well: { effect: Effect; key: string } | null = null;
  private wellSign: Decal | null = null;
  private wellSignKey = "";
  private wellAlts: Decal[] = [];

  constructor(
    private readonly env: PieceEnv,
    v: ActorView,
  ) {
    const d = v.draw as Extract<Draw, { t: "unit" }>;
    this.group.add(this.pile, this.cardsAt);
    this.ground = new Ground(this.group);
    this.heapGround = uprightOf(d.posture) ? new Ground(this.group, false) : null;
    (this.heapGround?.group ?? this.pile).add(this.heapAt);
    this.diceAt.rotation.x = Math.PI / 2;
    this.pile.add(this.diceAt);
    this.marks = new MarkFx(env.fx, this.ground.group, d.seed, d.unit !== "well", d.posture !== "stand");
    this.patch(v);
  }

  private get host(): Host {
    return this.env.host;
  }

  front(): Mesh | null {
    return this.cards[0]?.obj.front ?? null;
  }

  patch(v: ActorView): boolean {
    const d = v.draw as Extract<Draw, { t: "unit" }>;
    const well = d.well;
    const copies = Math.min(Math.max(1, d.copies.length), well ? Math.max(1, Math.min(well.shown, v.shown)) : Math.max(1, Math.min(SIZE.copies, v.shown)));
    // Each copy stands for members of the pile and wears their state (while members are still arriving, the first).
    const plan = d.copies.length ? d.copies.slice(0, copies) : [{ face: null, tapped: false }];
    const drawn = this.drawnOf(plan, d);
    const under = this.heapOf(d, v, drawn);
    const mixed = d.mixed;
    const copyKey = plan.map((c) => (c.tapped ? "t" : "r")).join("") + `|${copies}|${d.posture}|${mixed}|` + under.map((c) => (c.tapped ? "t" : "r")).join("");
    const rebuilt = this.cards.length !== drawn.length || this.copyKey !== copyKey;
    const lift = this.lift, heapTop = this.heapTop;
    if (rebuilt) {
      for (const c of this.cards) {
        this.cardsAt.remove(c.obj.group);
        c.dispose();
      }
      for (const c of this.heap) {
        this.heapAt.remove(c.obj.group);
        c.dispose();
      }
      this.cards = [];
      this.copyKey = copyKey;
      this.lift = 0;
      // The copies under the one drawn at its place: tossed, each strayed and turned a little; a tapped one lies turned.
      this.heap = under.map((cp, i) => {
        const c = new CardPart(this.host, cp.face ?? v.face, { token: d.token });
        const at = toss(d.seed, i + 1);
        c.obj.group.position.set(at.x * heap.stray, at.y * heap.stray, 0);
        c.obj.group.rotation.z = at.r * heap.turn - (cp.tapped ? Math.PI / 2 : 0);
        c.obj.group.userData["tapped"] = cp.tapped;
        c.obj.front.userData[PILE_PART] = "stock";
        this.heapAt.add(c.obj.group);
        return c;
      });
      const mixedTap = drawn.some((c) => c.tapped) && drawn.some((c) => !c.tapped);
      const upright = uprightOf(d.posture);
      const ready = drawn.filter((c) => !c.tapped).length;
      drawn.forEach((cp, i) => {
        const c = new CardPart(this.host, cp.face ?? v.face, { token: d.token });
        if (well) {
          // A well's lands lie in a short stack, the top one first; its tapped ones at the bottom, turned 15° about the
          // stack's middle (all of them, when every one is spent). Each is one slab over the one under it.
          c.obj.group.position.set(0, 0, slab.depth * (drawn.length - 1 - i));
          if (cp.tapped) c.obj.group.rotation.z = -WELL_TURN;
        } else if (mixedTap && cp.tapped) {
          // Behind the ready ones, turned as a lone tapped card is, a share of it showing past the front card's right
          // edge, feet on the front card's foot line (a standee leans back as a tapped one does).
          const cx = CW / 2 + TAPPED_SHOW * CH - CH / 2, cy = -CH / 2 + CW / 2, z = -slab.depth * (i - ready + 1);
          if (d.posture === "stand") {
            c.obj.group.rotation.x = -TAP_LEAN;
            c.obj.group.position.set(cx, cy - (CW / 2) * (1 - Math.cos(TAP_LEAN)), z - (CW / 2) * Math.sin(TAP_LEAN));
          } else c.obj.group.position.set(cx, cy, z);
        } else {
          // Unlike cards are a staircase: each one slab under the one over it, turned a little past it, its edge showing.
          const st = SIZE.copyStep;
          c.obj.group.position.set(st.x * i, st.y * i, upright ? -slab.depth * i : slab.depth * (Math.max(ready - 1, 0) - i));
          c.obj.group.rotation.z = slab.stairTurn * i;
        }
        c.obj.group.userData["tapped"] = cp.tapped && (mixedTap || !!well);
        this.cards.push(c);
        this.cardsAt.add(c.obj.group);
      });
    } else {
      this.cards.forEach((c, i) => c.face(drawn[i]?.face ?? v.face));
      this.heap.forEach((c, i) => c.face(under[i]?.face ?? v.face));
    }
    this.presence(v, d);
    this.light(d, v.mark);
    this.dressing(d);
    const wellChanged = this.wellLook(d, rebuilt);
    const geometryChanged = rebuilt || this.lift !== lift || this.heapTop !== heapTop || wellChanged;
    const turned = !!v.face?.tapped;
    // A pile of identical cards says how many with dice resting on it, never a tab or a chip on a card.
    const counted = !well && !mixed && v.shown > 1;
    const front = this.front();
    if (front) front.userData[PILE_PART] = counted ? "face" : null;
    if (counted && !this.dice) {
      this.dice = new Dice(this.host, d.seed);
      (this.heapGround?.group ?? this.diceAt).add(this.dice.group);
    }
    this.dice?.set(counted ? v.shown : 0);
    if (this.dice) {
      // Keep three or more dice on the card stock, even when their row would be wider than the heap.
      const scale = CW / Math.max(CW, this.dice.span);
      this.dice.group.scale.setScalar(scale);
      if (uprightOf(d.posture)) this.dice.group.position.z = heap.lip - DICE_ON.in - this.dice.depth * scale / 2;
      else {
        this.dice.group.position.set(-this.dice.span * scale / 2, 0, DICE_ON.lyingZ);
        this.diceAt.position.z = TH / 2 + this.lift;
      }
    }
    // The tab can give way to the count chip when its projected bounds crowd another label or face.
    const chip = v.shown > 1 && !well && !counted;
    const label = d.label ?? (mixed ? { name: "Mixed", px: LABEL_PX.floor, slide: 0 } : null);
    const signKey = d.title && label && chip ? JSON.stringify([d.title, d.tapNote, label, turned]) : "";
    const signChanged = signKey !== this.signKey;
    if (signChanged) {
      this.signKey = signKey;
      this.sign?.mesh.removeFromParent();
      this.sign?.dispose();
      this.sign = signKey ? this.titleTab(d, label!, turned) : null;
    }
    const compact = chip && mixed ? { text: `Mix ${v.shown}`, colour: null, sub: d.tapNote } : null;
    const chipKey = JSON.stringify([d.chips, chip ? v.shown : 0, compact]);
    let compactChanged = false;
    if (rebuilt || chipKey !== this.chipKey) {
      this.chipKey = chipKey;
      compactChanged = !!compact || this.chips.some(({ mesh }) => mesh.userData[LABEL]);
      for (const c of this.chips) {
        c.mesh.removeFromParent();
        c.dispose();
      }
      // A well's count is on its sign.
      const specs = [...d.chips, ...(chip && !compact ? [{ text: `×${v.shown}`, ink: colour.ink, sub: null }] : [])];
      this.chips = specs.map((spec, i) => {
        const decal = new Decal(this.host.painter.chip(spec), SIZE.chip, SIZE.chip, { renderOrder: 6 });
        decal.mesh.position.set(SIZE.chipAt.x - i * SIZE.chipStep, SIZE.chipAt.y, SIZE.chipAt.z);
        this.cards[0]!.obj.body.add(decal.mesh);
        return decal;
      });
      if (compact) {
        const lease = this.host.painter.sign(compact);
        const decal = new Decal(lease, lease.width * SIGN_U, lease.height * SIGN_U, { renderOrder: 6 });
        const fonts = compact.sub ? [SIGN_FONT.text, SIGN_FONT.sub] : [SIGN_FONT.text];
        const want = LABEL_PX.floor * SIGN_FONT.text / Math.min(...fonts);
        decal.mesh.userData[LABEL] = { fonts, h: lease.height, want, compact: true } satisfies LabelTag;
        decal.mesh.position.set(0, compact.sub ? -0.25 : -0.1, compact.sub ? 0.18 : 0.16);
        if (compact.sub) decal.mesh.scale.x = 0.82;
        this.cards[0]!.obj.group.add(decal.mesh);
        this.chips.push(decal);
      }
    }
    const fallback = chip ? this.chips[d.chips.length]?.mesh : undefined;
    if (fallback) {
      fallback.visible = !this.sign?.mesh.visible;
      if (this.sign) this.sign.mesh.userData[SIGN_ALTS] = { line: null, chip: fallback } satisfies SignAlts;
    }
    return geometryChanged || signChanged || compactChanged;
  }

  /**
   * The light under it: a presented (standing) card is lifted on a pale pool, or stands in mist while it is not yet
   * awake; the moment brightens the pool under what answers it (and lights its edge: `look`) and puts out the light of
   * what it leaves out; a pile holding something that matters glows low under it and a mote rises from it.
   */
  private light(d: Extract<Draw, { t: "unit" }>, mark: ActorView["mark"]): void {
    // (a lying card's moment light is on its edge alone: a pool under it would show through it)
    const stands = d.posture === "stand";
    const tone: StandTone | null =
      mark === "option" ? "ember" : !stands ? null : d.light === "forward" ? "lit" : d.light === "down" ? null : d.sick ? "mist" : "pale";
    if (this.stand && this.stand.tone !== tone) {
      this.ground.group.remove(this.stand.effect.object);
      this.stand.effect.dispose();
      this.stand = null;
    }
    if (tone && !this.stand) {
      this.stand = { effect: standFx(this.env.fx, tone), tone };
      this.ground.group.add(this.stand.effect.object);
    }
    if (this.mote && this.mote.cue !== d.cue) {
      this.ground.group.remove(this.mote.effect.object);
      this.mote.effect.dispose();
      this.mote = null;
    }
    if (d.cue && !this.mote) {
      this.mote = { effect: moteFx(this.env.fx, d.seed, d.cue === "answer" ? "news" : d.cue), cue: d.cue };
      // On the page under the pile's middle: behind a standing pile's foot, a card's length in from a lying one's.
      this.ground.group.add(this.mote.effect.object);
      this.mote.effect.object.position.set(0, 0, uprightOf(d.posture) ? -0.25 : -CH / 2);
    }
  }

  /**
   * The cards a unit draws whole: a well's short stack; a staircase of mixed cards; of identical cards only the top one
   * (and a tapped copy behind it), the rest being the block under it.
   */
  private drawnOf(plan: readonly { face: FaceSpec | null; tapped: boolean }[], d: Extract<Draw, { t: "unit" }>): readonly { face: FaceSpec | null; tapped: boolean }[] {
    if (d.well) return plan;
    if (d.mixed) return plan.slice(0, slab.stairShow);
    const top = plan.find((c) => !c.tapped) ?? plan[0];
    // (Lying, its tapped copies are in the heap under it, turned; standing, one stands turned behind the front copy.)
    const spent = uprightOf(d.posture) ? plan.find((c) => c.tapped) : undefined;
    return [top, top !== spent ? spent : undefined].filter((c): c is { face: FaceSpec | null; tapped: boolean } => !!c);
  }

  /**
   * The copies of a pile of identical cards that lie tossed under the one drawn at its place, the lowest first: up to
   * `heap.loose` of them drawn whole (the rest are the block under them), its tapped members' share of them turned (at
   * least one where any is tapped, and one ready where any is ready), the tapped ones lowest. A pile tapped whole turns
   * as one (`look`), so none of its cards is turned on its own.
   */
  private heapOf(d: Extract<Draw, { t: "unit" }>, v: ActorView, drawn: readonly { face: FaceSpec | null; tapped: boolean }[]): readonly { face: FaceSpec | null; tapped: boolean }[] {
    if (d.well || d.mixed || v.shown < 2) return [];
    const n = v.shown, t = Math.min(d.tapped, n);
    let spent = t >= n ? 0 : Math.max(0, t - drawn.filter((c) => c.tapped).length);
    let ready = Math.max(0, n - drawn.length - spent);
    const m = Math.min(heap.loose, ready + spent);
    if (ready + spent > m) {
      const share = Math.min(ready ? m - 1 : m, Math.max(spent ? 1 : 0, Math.round((m * spent) / (ready + spent))));
      spent = share;
      ready = m - share;
    }
    const turned = d.copies.find((c) => c.tapped)?.face ?? null;
    return [...Array.from({ length: spent }, () => ({ face: turned, tapped: true })), ...Array.from({ length: ready }, () => ({ face: null, tapped: false }))];
  }

  /**
   * The unit as a thing on the vellum: the block of the cards it does not draw whole under (lying) or behind (standing)
   * the ones it does, its height its count; a lying unit rides on its block, its contact shadow under the lot.
   */
  private presence(v: ActorView, d: Extract<Draw, { t: "unit" }>): void {
    const upright = uprightOf(d.posture);
    const loose = this.heap.length, heaped = upright && loose > 0;
    const rest = Math.max(0, v.shown - this.cards.length - loose);
    const h = d.well || d.mixed ? blockHeight(rest, slab.depth) : blockHeight(rest, slab.step, heaped ? heap.cap : slab.cap);
    const ready = this.cards.filter((c) => c.obj.group.userData["tapped"] !== true).length;
    const base = TH / 2 - slab.depth;
    if (h > 0 && !this.block) this.block = new Block(this.host, d.token);
    // (A standing copy's heap lies on the page beneath its foot, its block with it.)
    if (this.block && this.block.mesh.parent !== (heaped ? this.heapAt : this.pile)) (heaped ? this.heapAt : this.pile).add(this.block.mesh);
    this.block?.set(rest, h);
    if (this.block) {
      const copyStock = !d.well && !d.mixed;
      this.block.front.userData[COVERS] = copyStock;
      this.block.front.userData[PILE_PART] = copyStock ? "stock" : null;
    }
    // Standing on no heap (mixed cards), the block stands behind the hindmost card; else it lies under the lowest card,
    // and everything over it rides up on it.
    if (this.block) this.block.mesh.position.z = upright && !heaped ? base - slab.depth * Math.max(0, ready - 1) : base + h;
    this.heap.forEach((c, i) => (c.obj.group.position.z = base + h + slab.depth * (i + 1)));
    if (heaped && !this.heapContact) {
      this.heapContact = new Contact(this.host);
      this.heapContact.mesh.position.z = base - 0.002;
      this.heapAt.add(this.heapContact.mesh);
    }
    if (this.heapContact) this.heapContact.mesh.visible = heaped;
    this.heapTop = h + slab.depth * loose;
    const lift = upright ? 0 : this.heapTop;
    if (lift !== this.lift) {
      for (const c of this.cards) c.obj.group.position.z += lift - this.lift;
      this.lift = lift;
    }
    if (!upright && !this.contact) {
      this.contact = new Contact(this.host);
      this.pile.add(this.contact.mesh);
    }
    if (this.contact) this.contact.mesh.position.z = base - 0.002;
    if (upright && !this.foot) {
      // Lying on the page along the foot, a little behind it, where the card's weight is.
      this.foot = new Contact(this.host, slab.foot.opacity);
      this.foot.mesh.rotation.x = -Math.PI / 2;
      this.foot.mesh.position.set(0, 0.0005, -slab.foot.depth * 0.2);
      this.ground.group.add(this.foot.mesh);
    }
  }

  /**
   * How far a standing copy's heap lies out to its lit side: `heap.out`, less where that would put its corner (and its
   * dice) off the screen's edge; there it is drawn in toward its card, never across to the side its stats are on.
   */
  private heapOut(): number {
    const cam = this.env.host.camera, g = this.ground.group;
    if (!this.heap.length || !cam) return heap.out;
    const at = (x: number): number => this.reach.set(x, 0, heap.lip).applyMatrix4(g.matrixWorld).project(cam).x;
    const corner = at(-(CW / 2 + heap.out)), per = (at(0) - corner) / (CW / 2 + heap.out);
    return per > 1e-6 && corner < heap.edge - 1 ? Math.max(-0.1, heap.out - (heap.edge - 1 - corner) / per) : heap.out;
  }
  private readonly reach = new Vector3();

  /**
   * A pile's title on a tab standing up from its top card's top edge, as the ledger placed it (stage labels.ts): one
   * line, its text kept at its size on screen by the renderer (`fitLabels`), slid along the edge by its share of a card.
   */
  private titleTab(d: Extract<Draw, { t: "unit" }>, l: PlacedLabel, turned: boolean): Decal {
    const count = /(\d+)$/.exec(d.title ?? "")?.[1] ?? "";
    const lease = this.host.painter.sign({ text: [l.name, count, d.tapNote].filter(Boolean).join(" "), colour: null, sub: null });
    const top = turned ? CW / 2 : CH / 2, across = turned ? CH : CW;
    const tab = new Decal(lease, lease.width * SIGN_U, lease.height * SIGN_U);
    tab.mesh.userData[LABEL] = { fonts: [SIGN_FONT.text], h: lease.height, want: l.px, foot: top, overlap: LABEL_PX.overlap } satisfies LabelTag;
    tab.mesh.position.set(l.slide * across, top, TH / 2 + 0.03);
    this.group.add(tab.mesh);
    return tab;
  }

  /** Auras and Equipment on the top card, peeking out from behind it (h.js `standee`/`flat`: up and to the right). */
  private dressing(d: Extract<Draw, { t: "unit" }>): void {
    const want = d.dressed.map((x) => x.face);
    const key = want.map(faceKey).join(",");
    // The same cards: each re-leases its face only if its art has since arrived (a painted face replaces the plain one).
    if (key === this.dressKey) {
      this.dress.forEach((c, k) => c.face(want[k]!));
      return;
    }
    this.dressKey = key;
    for (const c of this.dress) {
      this.cardsAt.remove(c.obj.group);
      c.dispose();
    }
    const z = SIZE.dressing;
    this.dress = want.map((face, k) => {
      const c = new CardPart(this.host, face, { token: face.token });
      c.obj.group.scale.setScalar(z.s);
      c.obj.group.position.set(z.x + k * z.dx, z.y + k * z.dy, z.z + k * z.dz);
      c.obj.group.rotation.z = z.turn;
      this.cardsAt.add(c.obj.group);
      return c;
    });
  }

  /** A well's pool under its lands and its sign (mine in front, alternating rows; theirs over the card in its seat's colour). */
  private wellLook(d: Extract<Draw, { t: "unit" }>, rebuilt: boolean): boolean {
    const w = d.well;
    const key = w ? `${w.colours.join("")}|${w.spent}|${d.seed}` : "";
    if (this.well && this.well.key !== key) {
      this.group.remove(this.well.effect.object);
      this.well.effect.dispose();
      this.well = null;
    }
    if (w && !this.well) {
      const effect = wellFx(this.env.fx, w.colours, d.seed, w.spent, CW, CH);
      // Its light lies on the vellum under the lands, spilling round them.
      effect.object.position.set(0, 0, -TH / 2 - 0.0005);
      this.group.add(effect.object);
      this.well = { effect, key };
    }
    const signKey = w ? JSON.stringify([w.sign, w.sub, w.theirs, w.alt, w.small, d.seatColour, this.lift]) : "";
    if (this.wellSignKey === signKey && !(w && rebuilt)) return false;
    this.wellSignKey = signKey;
    if (this.wellSign) {
      this.ground.group.remove(this.wellSign.mesh);
      this.wellSign.dispose();
      this.wellSign = null;
    }
    for (const a of this.wellAlts) {
      a.mesh.removeFromParent();
      a.dispose();
    }
    this.wellAlts = [];
    if (!w) return true;
    const ws = SIZE.wellSign, z = w.theirs ? ws.theirs : ws.mine[w.alt ? 1 : 0];
    const signOf = (sub: string | null): Decal => {
      const lease = this.host.painter.sign({ text: w.sign, colour: w.theirs ? d.seatColour : null, sub });
      const sign = new Decal(lease, lease.width * SIGN_U, lease.height * SIGN_U);
      labelled(sign, lease, sub ? [SIGN_FONT.text, SIGN_FONT.sub] : [SIGN_FONT.text], LABEL_PX.theirs);
      sign.mesh.rotation.x = -Math.PI / 2 + ws.tilt;
      // Its size in the world: theirs fits the card's width; mine is a sign's own size, a little smaller in a long row.
      const fit = w.theirs ? Math.min(1, ws.theirsFit / (lease.width * SIGN_U)) : w.small ? 0.8 : 1;
      const clear = ((lease.height * SIGN_U * fit) / 2) * Math.sin(ws.tilt) + 0.05;
      sign.mesh.position.set(0, Math.max(z < 0 ? ws.upFar : ws.up, clear) + this.lift, z);
      sign.mesh.renderOrder = 6;
      this.ground.group.add(sign.mesh);
      return sign;
    };
    const sign = signOf(w.sub), line = w.sub ? signOf(null) : null;
    const chip = this.cards[0] ? countChip(this.host, w.sign, this.cards[0].obj.body) : null;
    this.wellAlts = [line, chip].filter((x): x is Decal => x !== null);
    for (const a of this.wellAlts) a.mesh.visible = false;
    sign.mesh.userData[SIGN_ALTS] = { line: line?.mesh ?? null, chip: chip?.mesh ?? null } satisfies SignAlts;
    this.wellSign = sign;
    return true;
  }

  look(v: ActorView, clock: Clock): void {
    const d = v.draw as Extract<Draw, { t: "unit" }>;
    const s = v.sample;
    // A well's card lies square however spent it is: its shade (and its badge) say tapped, never a turn.
    const spent = !!d.well?.spent;
    // A copy standing for tapped members is turned (a pile's) or shaded (a well's) on its own; the rest follow the pile.
    const flat = v.hl?.flat ?? 0;
    // (what the moment brings forward wears the lamp's light round its edge, unless a mark says more)
    const signal: Signal | null = v.mark ?? (d.light === "forward" ? "lit" : null);
    for (const c of this.cards) {
      const own = c.obj.group.userData["tapped"] === true;
      // Shaded by what the card is (tapped), never by how far it has turned: a tap may turn it only a notch.
      c.look(d.well ? 0 : own ? 1 : s.tap, s.fade, signal, s.glow, spent || own || (!d.well && !!v.face?.tapped), flat);
    }
    for (const c of this.heap) c.look(0, s.fade, null, 0, c.obj.group.userData["tapped"] === true || !!v.face?.tapped, flat);
    for (const c of this.dress) c.look(0, s.fade, null, 0, false, flat);
    const compact = this.chips[d.chips.length];
    if (compact?.mesh.userData[LABEL]) {
      compact.mesh.rotation.x = -this.env.pitch - s.rx - this.cards[0]!.obj.group.rotation.x;
      compact.tone(1 - 0.8 * s.fade);
    }
    this.sign?.tone(1 - 0.8 * s.fade);
    this.ground.follow(s.rx);
    for (const sign of this.wellSign ? [this.wellSign, ...this.wellAlts] : []) {
      sign.tone(1 - 0.8 * s.fade);
    }
    const level = fxLevel(s.fade);
    this.marks.set(v.mark);
    this.marks.tick(clock, level);
    // Tapped loses the light (but what I can act on keeps its ember); gilt and the sigil replace the pale pool.
    const lit = this.stand?.tone === "ember" ? 1 : s.tap > 0.5 || v.mark ? 0 : 1;
    this.stand?.effect.tick(clock.t, level * lit, clock.still);
    this.mote?.effect.tick(clock.t, level, clock.still);
    this.dice?.tick(clock.t, clock.still);
    this.dice?.tone(1 - 0.75 * s.fade);
    // (Dice turn toward my seat: `dice.aim` of the way to the camera from the pile, less the pile's own turn.)
    const eye = this.env.host.camera?.position;
    const pileTurn = uprightOf(d.posture) ? s.ry : s.ry - s.tap * (Math.PI / 2);
    if (this.dice && eye) this.dice.aim(materials.dice.aim * Math.atan2(eye.x - s.pos.x, eye.z - s.pos.z) - pileTurn);
    if (this.heapGround) {
      this.heapGround.follow(s.rx);
      // On the vellum: a standing card's foot (where its ground is) stands a little off the page. Its heap lies there,
      // out to the lit side and forward of the foot; tapped whole, it turns as one about the corner its dice rest by.
      // (Just over the pool of light the copy stands in, which lies on the page: the heap is on it, not in it.)
      const page = Math.max(HEAP_OVER, -STAND_OFF / Math.max(1e-3, s.s) + slab.depth), k = Math.min(1, Math.max(0, s.tap));
      const across = CW + (CH - CW) * k, along = CH + (CW - CH) * k, left = -(CW / 2 + this.heapOut());
      // Lift along the page normal, keeping the heap, dice and effects on the page.
      const rise = this.heap.length ? page + this.heapTop + (TH / 2) * Math.abs(Math.sin(s.rx)) : 0;
      this.cardsAt.position.set(0, rise * Math.cos(s.rx), -rise * Math.sin(s.rx));
      this.heapAt.position.set(left + across / 2, page, heap.lip - along / 2);
      this.heapAt.rotation.set(-Math.PI / 2, 0, (chance(d.seed) * 2 - 1) * heap.yaw - k * (Math.PI / 2));
      if (this.dice) {
        this.dice.group.position.x = left + DICE_ON.in;
        this.dice.group.position.y = page + this.heapTop;
      }
    }
    this.heapContact?.fade(1 - 0.5 * s.fade);
    this.well?.effect.tick(clock.t, level, clock.still);
    // The block and the contact shadow turn with the pile; the cast shadow is the lamp's own.
    this.pile.rotation.z = d.well ? 0 : -s.tap * (Math.PI / 2);
    this.block?.tone(1 - 0.75 * s.fade);
    this.contact?.fade(1 - 0.5 * s.fade);
    if (this.foot) {
      // As wide as the edge it stands on: its width, or its height turned a quarter (tapped).
      const across = CW + (CH - CW) * Math.min(1, Math.max(0, d.well ? 0 : s.tap));
      this.foot.mesh.scale.set(across / CW, slab.foot.depth / (CH * 1.43 * slab.contact.grow) / 0.7, 1);
      this.foot.fade(1 - 0.6 * s.fade);
    }
  }

  dispose(): void {
    for (const c of this.cards) c.dispose();
    for (const c of this.heap) c.dispose();
    for (const c of this.dress) c.dispose();
    this.heapContact?.dispose();
    this.sign?.dispose();
    this.wellSign?.dispose();
    for (const a of this.wellAlts) a.dispose();
    for (const c of this.chips) c.dispose();
    this.marks.clear();
    this.stand?.effect.dispose();
    this.mote?.effect.dispose();
    this.well?.effect.dispose();
    this.block?.dispose();
    this.contact?.dispose();
    this.foot?.dispose();
    this.dice?.dispose();
  }
}

/** A sign's count ("Mountain ×4", "Graveyard 3": its last number) as a chip on its card's face, where the counter chips sit. */
function countChip(host: Host, sign: string, on: Object3D): Decal {
  const n = /(\d+)\s*$/.exec(sign)?.[1] ?? "";
  const chip = new Decal(host.painter.chip({ text: `×${n}`, ink: colour.ink, sub: null }), SIZE.chip, SIZE.chip, { renderOrder: 6 });
  chip.mesh.position.set(SIZE.chipAt.x, SIZE.chipAt.y, SIZE.chipAt.z);
  on.add(chip.mesh);
  return chip;
}

// ---- a plate --------------------------------------------------------------------------------------------------------

/** A plaque standing at its placement, leaned back by the camera's pitch, drawn over everything on the table. */
export function buildPlate(lease: Lease, pitch: number): { outer: Group; decal: Decal; set(l: Lease): void; dispose(): void } {
  const decal = new Decal(lease, SIZE.plate.w, SIZE.plate.h, { depthTest: false, renderOrder: 10 });
  decal.mesh.position.y = SIZE.plate.y;
  const pivot = new Group(),
    outer = new Group();
  pivot.add(decal.mesh);
  pivot.rotation.x = -pitch;
  outer.add(pivot);
  return { outer, decal, set: (l) => decal.set(l), dispose: () => decal.dispose() };
}

/**
 * A seat's plate on the table: the nameplate is the chrome's now (chrome/plates.tsx), so this draws nothing and leases
 * nothing. It keeps only its place, which a player's arcs and lanes land on.
 */
class PlateAnchor implements PieceView {
  readonly group = new Group();
  patch(): void {}
  look(): void {}
  dispose(): void {}
}

// ---- a stack card ---------------------------------------------------------------------------------------------------

/**
 * A spell or ability on the stack: the card on a drop shadow (never a glow, so it can't be read as a halo), its owner's
 * tag under it (the size it was set aside, however large the card stands as the focus), its mana crackling off its rim
 * (an ability's half as strong), igniting as it comes. As the table's focus it draws over everything on the table.
 */
/** How long the printed card takes to come up over the painted face as the stack rises (and back as it is set aside). */
const PRINT_FADE_S = motion.stackPrint / 1000;
/** Set aside, a stack card is edged in its controller's seat ink (about 3 px at that size) instead of its tag. */
const STACK_EDGE = 0.06;
/** The tag's least scale under a card held up (about 22 px tall at the focus's size). */
const STACK_TAG_MIN = 0.26;

class StackView implements PieceView {
  readonly group = new Group();
  private readonly card: CardPart;
  private readonly tag: Decal;
  private readonly drop: Decal;
  private readonly crackle: Effect;
  private burst: Effect | null = null;
  private born: number | null = null;
  private up = false;
  /** The printed card over the painted face, and the seat's edge round it set aside. */
  private readonly print: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private printLease: Lease | null = null;
  private printUrl: string | null = null;
  private readonly edge: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private slip: Decal | null = null;
  private slipText: string | null = null;
  /** When `up` last changed (the clock's seconds; null: not yet drawn), and how far the print had come then. */
  private turned: number | null = null;
  private fadeFrom = 0;
  private fade = 0;
  private wanted = 0;
  private tagScale = 1;
  constructor(
    private readonly env: PieceEnv,
    v: ActorView,
  ) {
    const host = env.host;
    const d = v.draw as Extract<Draw, { t: "stack" }>;
    // (Held up over the table, it throws no shadow onto it: its drop says where it stands.)
    this.card = new CardPart(host, v.face, { shadow: false });
    this.tag = new Decal(host.painter.tag(d.tag, d.colour), SIZE.tag.w, SIZE.tag.h, { renderOrder: 6 });
    this.tag.mesh.position.set(0, SIZE.tag.y, 0.02);
    this.drop = new Decal(host.painter.drop(), CW * 1.62 * SIZE.drop.s, CH * 1.46 * SIZE.drop.s, { renderOrder: 4, covers: false });
    this.drop.mesh.position.set(SIZE.drop.x, SIZE.drop.y, SIZE.drop.z);
    (this.drop.mesh.material as MeshBasicMaterial).opacity = materials.surface.drop.opacity;
    this.print = new Mesh(new PlaneGeometry(CW, CH), new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
    this.print.position.z = TH / 2 + 0.002;
    this.print.visible = false;
    covers(this.print);
    this.edge = new Mesh(new PlaneGeometry(CW + STACK_EDGE, CH + STACK_EDGE * (CW / CH) * 1.4), new MeshBasicMaterial({ color: new Color(d.colour), toneMapped: false }));
    this.edge.position.z = -0.001;
    const seed = typeof v.id === "string" ? [...v.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) : 7;
    this.crackle = spellFx(env.fx, d.colours, seed, d.ability ? 0.5 : 1, CW);
    this.burst = burstFx(env.fx, d.colours, seed, Number.NaN);
    this.group.add(this.drop.mesh, this.edge, this.card.obj.group, this.print, this.tag.mesh, this.crackle.object, this.burst.object);
    this.dress(d);
    this.raise(d.up);
    this.sizeTag(d.tagScale);
  }
  /** Over everything on the table while it is the focus (h.js: renderOrder 10). */
  private raise(up: boolean): void {
    this.up = up;
    this.group.traverse((o) => {
      if (o === this.crackle.object || o.parent === this.crackle.object || o === this.burst?.object) return;
      if ((o as Mesh).isMesh) o.renderOrder = up ? (o === this.print ? 12 : o === this.tag.mesh || o === this.slip?.mesh ? 13 : 11) : o === this.drop.mesh ? 4 : o === this.tag.mesh ? 6 : o === this.print ? 1 : 0;
    });
  }
  /** The printed image (leased once it is decoded) and an ability's slip. */
  private dress(d: Extract<Draw, { t: "stack" }>): void {
    if (d.img !== this.printUrl || !this.printLease) {
      const next = d.img ? this.env.host.painter.printed(d.img) : null;
      if (next && next.key === this.printLease?.key) next.release();
      else {
        this.printLease?.release();
        this.printLease = next;
        this.print.material.map = next ? next.texture : null;
        this.print.material.needsUpdate = true;
      }
      this.printUrl = d.img;
    }
    if (d.slip !== this.slipText) {
      if (this.slip) {
        this.group.remove(this.slip.mesh);
        this.slip.dispose();
        this.slip = null;
      }
      if (d.slip) {
        const lease = this.env.host.painter.slip(d.slip);
        const w = CW * 1.15, h = (w * lease.height) / lease.width;
        this.slip = new Decal(lease, w, h, { renderOrder: 6 });
        this.slip.mesh.position.set(0, SIZE.tag.y - SIZE.tag.h / 2 - 0.015 - h / 2, 0.02);
        this.group.add(this.slip.mesh);
        if (this.up) this.raise(true);
        this.sizeTag(this.tagScale);
      }
      this.slipText = d.slip;
    }
  }
  front(): Mesh | null {
    return this.card.obj.front;
  }
  patch(v: ActorView): void {
    const d = v.draw as Extract<Draw, { t: "stack" }>;
    this.card.face(v.face);
    this.tag.set(this.env.host.painter.tag(d.tag, d.colour));
    this.edge.material.color.set(d.colour);
    this.dress(d);
    if (d.up !== this.up) this.raise(d.up);
    this.sizeTag(d.tagScale);
  }
  /** A held spell wears its caster's tag on its top edge. An ability keeps its tag and slip together below. */
  private sizeTag(k: number): void {
    this.tagScale = k;
    const s = this.up ? Math.max(STACK_TAG_MIN, k) : k;
    this.tag.mesh.scale.setScalar(s);
    this.tag.mesh.position.y = this.up
      ? this.slip ? -CH / 2 - 0.01 - (SIZE.tag.h * s) / 2 : CH / 2 + (SIZE.tag.h * s) / 2 - 0.008
      : SIZE.tag.y;
    if (this.slip) {
      const h = (this.slip.mesh.geometry as PlaneGeometry).parameters.height;
      this.slip.mesh.position.y = this.tag.mesh.position.y - (SIZE.tag.h * s) / 2 - 0.012 - h / 2;
    }
  }
  look(v: ActorView, clock: Clock): void {
    this.card.look(0, v.sample.fade, v.mark, v.sample.glow, false, v.hl?.flat ?? 0);
    // It ignites the first frame it is drawn (h.js `buildStack`: a burst as it is cast).
    if (this.born === null) {
      if (!v.visible) return;
      this.born = clock.t;
      if (this.burst) {
        this.group.remove(this.burst.object);
        this.burst.dispose();
      }
      this.burst = burstFx(this.env.fx, (v.draw as Extract<Draw, { t: "stack" }>).colours, 11, clock.t);
      this.group.add(this.burst.object);
      if (this.up) this.raise(true);
    }
    // The printed card comes up over the painted face as it rises, and goes as it is set aside (no motion of its own).
    const want = this.up ? 1 : 0;
    if (this.turned === null && v.visible) this.fade = want;
    if (this.turned === null || want !== this.wanted) {
      this.turned = clock.t;
      this.fadeFrom = this.fade;
      this.wanted = want;
    }
    const k = clock.still ? 1 : Math.min(1, Math.max(0, (clock.t - this.turned) / PRINT_FADE_S));
    this.fade = this.fadeFrom + (want - this.fadeFrom) * k;
    const shown = this.printLease ? this.fade : 0;
    this.print.material.opacity = shown;
    this.print.visible = shown > 0.001;
    this.tag.mesh.visible = this.up;
    this.edge.visible = !this.up;
    if (this.slip) {
      (this.slip.mesh.material as MeshBasicMaterial).opacity = this.fade;
      this.slip.mesh.visible = this.fade > 0.001;
    }
    const level = fxLevel(v.sample.fade);
    this.crackle.tick(clock.t, level, clock.still);
    this.burst?.tick(clock.t, level, clock.still);
  }
  dispose(): void {
    this.card.dispose();
    this.tag.dispose();
    this.drop.dispose();
    this.crackle.dispose();
    this.burst?.dispose();
    this.printLease?.release();
    this.print.geometry.dispose();
    this.print.material.dispose();
    this.edge.geometry.dispose();
    this.edge.material.dispose();
    this.slip?.dispose();
  }
}

// ---- a page ---------------------------------------------------------------------------------------------------------

export interface PageParts {
  readonly group: Group;
  tone(k: number): void;
  /** The turn's edge, 0 (none) .. 1 (inked in). */
  glow(k: number): void;
  dispose(): void;
}

/** A seat's page: vellum laid in world units under a ragged mask, its ink (rules, mounts) on top, the turn's edge. */
export function buildPage(host: Host, w: number, d: number, place: SeatPlace, mine: boolean, seed: number): PageParts {
  const painter = host.painter;
  const leases: Lease[] = [];
  const own: { dispose(): void }[] = [];
  const lease = (l: Lease) => (leases.push(l), l);
  const spec = { w, d, ink: seatInk[place], seed };
  const tile = lease(painter.vellumTile(mine, colour.page.base)).texture;
  tile.wrapS = tile.wrapT = RepeatWrapping;
  const vel: Texture = tile.clone();
  own.push(vel);
  vel.needsUpdate = true;
  vel.repeat.set(w / VELLUM_TILE, d / VELLUM_TILE);
  const geo = new PlaneGeometry(w, d);
  own.push(geo);
  const baseMat = new MeshStandardMaterial({
    map: vel,
    alphaMap: lease(painter.page({ ...spec, layer: "mask" })).texture,
    transparent: true,
    roughness: 0.95,
    depthWrite: false,
  });
  // The ink is on the page: lit by the lamp and shaded by what stands on it, as the vellum is.
  const inkMat = new MeshLambertMaterial({ map: lease(painter.page({ ...spec, layer: "ink" })).texture, transparent: true, depthWrite: false });
  const glowMat = new MeshBasicMaterial({ map: lease(painter.page({ ...spec, layer: "glow" })).texture, transparent: true, depthWrite: false, opacity: 0 });
  own.push(baseMat, inkMat, glowMat);
  const layer = (m: Material, y: number, order: number) => {
    const mesh = new Mesh(geo, m);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    mesh.renderOrder = order;
    mesh.receiveShadow = m !== glowMat;
    return mesh;
  };
  const group = new Group();
  group.add(layer(baseMat, 0, -3), layer(inkMat, 0.0002, -2), layer(glowMat, 0.0003, -2));
  return {
    group,
    tone: (k) => {
      baseMat.color.setScalar(k);
      inkMat.color.setScalar(k);
    },
    glow: (k) => {
      glowMat.opacity = Math.max(0, Math.min(1, k));
    },
    dispose: () => {
      for (const l of leases) l.release();
      for (const o of own) o.dispose();
    },
  };
}

/** The turn's edge handed from page to page (h.js `floorGlowTex`, LOOK.md): out in the first half, in in the second. */
const HANDOFF_S = motion.turnHandoff / 1000;

class PageView implements PieceView {
  readonly group = new Group();
  private parts: PageParts | null = null;
  private w = 0;
  private d = 0;
  private turn: boolean;
  /** When the turn last changed on this page (s), or null for never (it shows as it is). */
  private turnAt: number | null = null;
  private changed = false;
  constructor(
    private readonly host: Host,
    v: ActorView,
  ) {
    this.turn = (v.draw as Extract<Draw, { t: "page" }>).turn;
    this.build(v);
  }
  private build(v: ActorView): void {
    const d = v.draw as Extract<Draw, { t: "page" }>;
    if (this.parts) {
      this.group.remove(this.parts.group);
      this.parts.dispose();
    }
    this.w = Math.max(0.5, v.sample.w);
    this.d = Math.max(0.5, v.sample.d);
    this.parts = buildPage(this.host, this.w, this.d, d.place, d.mine, d.seed);
    this.parts.glow(d.turn ? 1 : 0);
    this.group.add(this.parts.group);
  }
  patch(v: ActorView): void {
    const turn = (v.draw as Extract<Draw, { t: "page" }>).turn;
    if (turn !== this.turn) {
      this.turn = turn;
      this.changed = true;
    }
  }
  look(v: ActorView, clock: Clock): void {
    // A page grows or shrinks with its rows: stretched while it moves, painted again at its new size once it rests.
    const sx = v.sample.w / this.w,
      sz = v.sample.d / this.d;
    const off = Math.abs(sx - 1) > 0.01 || Math.abs(sz - 1) > 0.01;
    if (off && this.settled(v)) this.build(v);
    else this.parts?.group.scale.set(sx, 1, sz);
    this.parts?.tone((1 - v.sample.fade) * 1.1);
    if (this.changed) {
      this.changed = false;
      this.turnAt = clock.t;
    }
    // The old page's edge clears in the first half of the handover, the new one's inks in over the second.
    const k = this.turnAt === null || clock.still ? 1 : Math.max(0, Math.min(1, (clock.t - this.turnAt) / HANDOFF_S));
    const half = Math.max(0, Math.min(1, this.turn ? k * 2 - 1 : 1 - k * 2));
    this.parts?.glow(this.turnAt === null || clock.still ? (this.turn ? 1 : 0) : half);
  }
  private last: { w: number; d: number } | null = null;
  private settled(v: ActorView): boolean {
    const same = !!this.last && Math.abs(this.last.w - v.sample.w) < 1e-4 && Math.abs(this.last.d - v.sample.d) < 1e-4;
    this.last = { w: v.sample.w, d: v.sample.d };
    return same;
  }
  dispose(): void {
    this.parts?.dispose();
  }
}

// ---- a sift ---------------------------------------------------------------------------------------------------------

/** A pile's card fanned out in front of the camera: a tapped one turned 15° and shaded, as it lies on the table. */
class SiftView implements PieceView {
  readonly group = new Group();
  private readonly card: CardPart;
  constructor(host: Host, v: ActorView) {
    // Sift cards share the transparent pass with the vellum so render order puts them above it.
    this.card = new CardPart(host, v.face, { transparent: true, order: 16, shadow: false });
    this.group.add(this.card.obj.group);
  }
  front(): Mesh | null {
    return this.card.obj.front;
  }
  patch(v: ActorView): void {
    this.card.face(v.face);
  }
  look(v: ActorView): void {
    const d = v.draw as Extract<Draw, { t: "sift" }>;
    this.card.look(0, 0, v.mark, v.sample.glow, d.tapped);
    // (Turned as it lies, as far as it has risen.)
    this.card.obj.body.rotation.z = siftRoll(d.tapped, v.sample.alpha);
  }
  dispose(): void {
    this.card.dispose();
  }
}

/**
 * The shade a sift lays over the table, square to the camera (its pose spans the screen's height: one unit here is the
 * screen's height), and the sheet of vellum its cards lie on.
 */
class ScrimView implements PieceView {
  readonly group = new Group();
  private readonly shade: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly back: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly lease: Lease;
  constructor(host: Host, v: ActorView) {
    this.shade = new Mesh(new PlaneGeometry(4, 4), new MeshBasicMaterial({ color: colour.siftShade, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
    this.shade.renderOrder = 15;
    this.lease = host.painter.vellumTile(true, colour.page.base);
    this.back = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: this.lease.texture, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
    this.back.renderOrder = 15;
    this.group.add(this.shade, this.back);
    this.patch(v);
  }
  patch(v: ActorView): void {
    const d = v.draw as Extract<Draw, { t: "scrim" }>;
    const r = d.back,
      u = 1 / d.screen.h;
    this.back.scale.set((r.right - r.left) * u, (r.bottom - r.top) * u, 1);
    this.back.position.set(((r.left + r.right) / 2 - d.screen.w / 2) * u, (d.screen.h / 2 - (r.top + r.bottom) / 2) * u, 0.01);
  }
  look(v: ActorView): void {
    const k = Math.max(0, Math.min(1, v.sample.alpha));
    this.shade.material.opacity = k;
    this.back.material.opacity = Math.min(1, (k / SIFT_SHADE) * 1.25);
  }
  dispose(): void {
    this.shade.geometry.dispose();
    this.shade.material.dispose();
    this.back.geometry.dispose();
    this.back.material.dispose();
    this.lease.release();
  }
}

/** A piece view for an actor's form. */
export function createPiece(env: PieceEnv, v: ActorView): PieceView | null {
  switch (v.draw.t) {
    case "unit":
      return new UnitView(env, v);
    case "plate":
      return new PlateAnchor();
    case "stack":
      return new StackView(env, v);
    case "page":
      return new PageView(env.host, v);
    case "sift":
      return new SiftView(env.host, v);
    case "scrim":
      return new ScrimView(env.host, v);
    case "hidden":
      return null;
  }
}

// ---- a flying card and its flare ----------------------------------------------------------------------------------

export class GhostPiece {
  readonly group = new Group();
  private readonly card: CardPart;
  private print: Decal | null = null;
  private flare: { mesh: Mesh; mat: MeshBasicMaterial; geo: PlaneGeometry; lease: Lease } | null = null;
  constructor(
    private readonly host: Host,
    v: GhostView,
  ) {
    this.card = new CardPart(host, v.face, { token: v.token });
    this.group.add(this.card.obj.group);
  }
  front(): Mesh {
    return this.card.obj.front;
  }
  update(v: GhostView): void {
    placeGroup(this.group, v.sample);
    this.card.face(v.face);
    this.card.look(v.sample.tap, v.sample.fade, null, 0);
    if (v.print && v.print.alpha > 0 && !this.print) {
      const lease = this.host.painter.printed(v.print.url);
      if (lease) {
        this.print = new Decal(lease, CW, CH, { renderOrder: 7 });
        this.print.mesh.position.z = TH / 2 + 0.002;
        this.card.obj.body.add(this.print.mesh);
      }
    }
    if (this.print) {
      (this.print.mesh.material as MeshBasicMaterial).opacity = v.print?.alpha ?? 0;
      this.print.mesh.visible = !!v.print && v.print.alpha > 0;
    }
    if (v.flare === null) return;
    if (!this.flare) {
      // The soft ring of mana light expands as the card flies.
      const lease = this.host.painter.halo("option");
      const geo = new PlaneGeometry(CW * SIZE.flare, CH * SIZE.flare);
      const mat = new MeshBasicMaterial({ map: lease.texture, transparent: true, depthWrite: false, blending: AdditiveBlending });
      mat.toneMapped = false;
      mat.color = new Color(v.colours[0] ?? "#ffd9a0").multiplyScalar(2.6);
      const mesh = new Mesh(geo, mat);
      mesh.renderOrder = 8;
      this.group.add(mesh);
      this.flare = { mesh, mat, geo, lease };
    }
    const k = v.flare;
    // Up fast, out slow: the flare peaks a fifth of the way in and is gone at the end.
    const level = k < 0.2 ? k / 0.2 : 1 - (k - 0.2) / 0.8;
    this.flare.mat.opacity = Math.max(0, level);
    this.flare.mesh.scale.setScalar(1 + k * 0.8);
  }
  dispose(): void {
    this.card.dispose();
    this.print?.dispose();
    if (this.flare) {
      this.flare.lease.release();
      this.flare.geo.dispose();
      this.flare.mat.dispose();
    }
  }
}
