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
  /** The table's light: 1, or dimmed under a sift. */
  tone(k: number): void;
  dispose(): void;
}

/**
 * The lamp, its shadow map fitted to the table. The lamp's cone lights far more than the table, and looks at it on a
 * slant, so the shadow camera is turned to the table's own axes (its up is the table's far side) and looks only at the
 * window of the cone that holds what the table can show (`shadow.covers`: every seat's outer piles, a card in flight
 * from the hand, and where their shadows land). Nothing outside the cone needs the map: the lamp does not reach it.
 */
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
  // The window: the covered box's corners as the cone's camera sees them (-1..1 across the cone), no wider than the cone.
  const cam = lamp.shadow.camera, c = sh.covers, t = Math.tan(l.angle), v = new Vector3();
  cam.up.set(0, 0, -1);
  cam.position.copy(lamp.position);
  cam.lookAt(lamp.target.position);
  cam.updateMatrixWorld();
  let x0 = 1, y0 = 1, x1 = -1, y1 = -1;
  for (const x of c.x) for (const y of c.y) for (const z of c.z) {
    v.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
    const nx = Math.max(-1, Math.min(1, v.x / (-v.z * t))), ny = Math.max(-1, Math.min(1, v.y / (-v.z * t)));
    x0 = Math.min(x0, nx);
    x1 = Math.max(x1, nx);
    y0 = Math.min(y0, ny);
    y1 = Math.max(y1, ny);
  }
  cam.setViewOffset(1, 1, (x0 + 1) / 2, (1 - y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2);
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
    tone: (k) => mat.color.setScalar(k),
    dispose: () => {
      geo.dispose();
      mat.dispose();
      nmap?.dispose();
      lamp.shadow.dispose();
    },
  };
}
