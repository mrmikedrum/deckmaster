// The world under the cards: the tome the table is, the lamp over it and the room's fill. Static; pieces are added by
// the stage. The lamp is the only light that casts: a spot whose soft shadow map falls on the tome, the pages and the
// cards (the host redraws it only while something moves).
import { ABOVE } from "./focus-pass";
import {
  Color,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  PlaneGeometry,
  RepeatWrapping,
  SpotLight,
  Texture,
  Vector2,
  Vector3,
} from "three";
import { pinhole } from "../../layout/projector";
import type { CameraSpec } from "../../layout/projector";
import type { V3, Viewport } from "../../layout/types";
import { colour, materials } from "../../theme";
import type { Source } from "../../theme";
import type { Lease } from "./textures";

const { lights, surface } = materials;
const PLANE = { w: 60, d: 50, z: -4 } as const;

export interface World {
  readonly group: Group;
  readonly background: Color;
  /** The lamp: the one shadow-casting light. */
  readonly lamp: SpotLight;
  readonly fill: HemisphereLight;
  /** The table's light: 1, or dimmed under a sift. */
  tone(k: number): void;
  dispose(): void;
}

/**
 * What a screen shows of the world under the lamp, as points to fit the shadow map to: the corners of the view on the
 * page and at `shadow.covers.screen` above it (a card let go anywhere on screen flies no higher). Whatever is on screen
 * and no higher lies between them. Null where a corner looks over the horizon (a tall, narrow screen): the view has no
 * far edge on the page, so no points bound it.
 */
export function screenReach(camera: CameraSpec, viewport: Viewport): V3[] | null {
  const proj = pinhole(camera, viewport), { w, h } = viewport, out: V3[] = [];
  for (const y of [0, lights.lamp.shadow.covers.screen]) for (const [sx, sy] of [[0, 0], [w, 0], [0, h], [w, h]] as const) {
    // (A ray that misses the level comes back as a point elsewhere: it does not project to where it was asked for.)
    const p = proj.onTable(sx, sy, y), back = proj.project(p);
    if (Math.hypot(back.x - sx, back.y - sy) > 1) return null;
    out.push(p);
  }
  return out;
}

/**
 * Fit the lamp's shadow map. The lamp's cone lights far more than the table, and looks at it on a slant, so the shadow
 * camera is turned to the table's own axes (its up is the table's far side) and looks only at the window of the cone
 * that holds the table (`shadow.covers`: every seat's outer piles and where their shadows land) and what this screen
 * shows (`screen`, from `screenReach`: a card let go anywhere on it, and its shadow). Nothing outside the cone needs the
 * map: the lamp does not reach it. A wider screen shows more of the world, so its map is a little coarser; a screen
 * with no bound (`screen` null) takes the lamp's whole cone.
 */
export function fitLampShadow(lamp: SpotLight, screen: readonly V3[] | null = []): void {
  const l = lights.lamp, c = l.shadow.covers, cam = lamp.shadow.camera, t = Math.tan(l.angle), v = new Vector3();
  cam.up.set(0, 0, -1);
  cam.position.copy(lamp.position);
  cam.lookAt(lamp.target.position);
  cam.updateMatrixWorld();
  // The window: each point as the cone's camera sees it (-1..1 across the cone), no wider than the cone.
  let x0 = 1, y0 = 1, x1 = -1, y1 = -1;
  const take = (x: number, y: number, z: number): void => {
    v.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
    const nx = Math.max(-1, Math.min(1, v.x / (-v.z * t))), ny = Math.max(-1, Math.min(1, v.y / (-v.z * t)));
    x0 = Math.min(x0, nx);
    x1 = Math.max(x1, nx);
    y0 = Math.min(y0, ny);
    y1 = Math.max(y1, ny);
  };
  for (const x of c.x) for (const y of c.y) for (const z of c.z) take(x, y, z);
  for (const p of screen ?? []) take(p.x, p.y, p.z);
  if (!screen) [x0, y0, x1, y1] = [-1, -1, 1, 1];
  cam.setViewOffset(1, 1, (x0 + 1) / 2, (1 - y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2);
}

/** The lamp: the one light that casts, its shadow map fitted to the table (the host fits it to its screen too). */
export function createLamp(): SpotLight {
  const l = lights.lamp, sh = l.shadow;
  const lamp = new SpotLight(l.colour, l.intensity, 0, l.angle, l.penumbra, l.decay);
  lamp.position.set(l.at.x, l.at.y, l.at.z);
  lamp.target.position.set(l.aim.x, l.aim.y, l.aim.z);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(sh.size, sh.size);
  lamp.shadow.camera.near = sh.near;
  lamp.shadow.camera.far = sh.far;
  lamp.shadow.bias = sh.bias;
  lamp.shadow.normalBias = sh.normalBias;
  lamp.shadow.radius = sh.radius;
  fitLampShadow(lamp);
  return lamp;
}

/** The table plane, with the tome painted on it (a lease the caller holds) and its normal map; the lamp and the fill. */
export function createWorld(tome: Lease, normal: Source | null): World {
  const group = new Group();
  let nmap: Texture | null = null;
  if (normal) {
    nmap = new Texture(normal as HTMLImageElement);
    nmap.wrapS = nmap.wrapT = RepeatWrapping;
    nmap.repeat.set(surface.table.normalRepeat[0], surface.table.normalRepeat[1]);
    nmap.colorSpace = NoColorSpace; // a normal map is data, not colour
    nmap.needsUpdate = true;
  }
  const geo = new PlaneGeometry(PLANE.w, PLANE.d);
  const mat = new MeshStandardMaterial({ map: tome.texture, roughness: surface.table.roughness });
  if (nmap) {
    mat.normalMap = nmap;
    mat.normalScale = new Vector2(surface.table.normalScale, surface.table.normalScale);
  }
  // It is the bottom of everything, so it writes no depth: across a plane this large, depth is not fine enough to keep a
  // page 3 mm above it in front from every point of view.
  mat.depthWrite = false;
  const table = new Mesh(geo, mat);
  table.rotation.x = -Math.PI / 2;
  table.position.z = PLANE.z;
  table.receiveShadow = true;
  table.renderOrder = -4;
  group.add(table);
  const lamp = createLamp();
  const fill = new HemisphereLight(lights.fill.sky, lights.fill.ground, lights.fill.intensity);
  group.add(lamp, lamp.target, fill);
  // The lights reach what the focus draws above its scrim, too.
  for (const x of [lamp, fill]) x.layers.enable(ABOVE);
  return {
    group,
    background: new Color(colour.table),
    lamp,
    fill,
    tone: (k) => mat.color.setScalar(k),
    dispose: () => {
      geo.dispose();
      mat.dispose();
      nmap?.dispose();
      lamp.shadow.dispose();
    },
  };
}
