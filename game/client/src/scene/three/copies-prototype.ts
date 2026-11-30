// Throwaway copy-pile designs for the live scene. Select one with ?copies=stock|socket|pull|clasp.
import { BoxGeometry, CanvasTexture, Group, Mesh, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace } from "three";
import { CW } from "../../layout/geometry";

const choice = new URLSearchParams(globalThis.location?.search ?? "").get("copies");
export const copyDesign = choice === "stock" || choice === "socket" || choice === "pull" || choice === "clasp" ? choice : null;

/** One marker made of table materials, inside the existing count strip and hit area. */
export class CopyMarker {
  readonly group = new Group();
  private readonly metal: MeshStandardMaterial;
  private readonly parts: Mesh[] = [];
  private readonly face: CanvasTexture | null;
  private readonly canvas: HTMLCanvasElement | null;
  private count = 0;

  constructor(private readonly design: "socket" | "pull" | "clasp") {
    this.metal = new MeshStandardMaterial({ color: design === "pull" ? 0x785234 : 0x9b6c3b, roughness: 0.55, metalness: 0.25 });
    if (design === "socket") {
      // A bronze shoe runs under the card's foot to the well for its dice.
      this.box(CW * 0.86, 0.027, 0.31, 0, 0.014, 0.12);
      for (const x of [-0.293, 0.293]) this.box(0.033, 0.027, 0.25, x, 0.04, 0.12);
      this.box(CW * 0.86, 0.023, 0.025, 0, 0.038, 0.267);
      this.canvas = null;
      this.face = null;
      return;
    }
    const pull = design === "pull";
    const width = pull ? 0.46 : 0.52;
    if (pull) {
      // A vellum drawer tab slides out from under the stack. The pictogram shows what a tap opens.
      this.box(0.27, 0.014, 0.165, 0, 0.008, 0.03);
    } else {
      // The clasp's two jaws cross the foot line. The sloping enamel plate joins them.
      for (const x of [-0.245, 0.245]) {
        this.box(0.063, 0.022, 0.23, x, 0.014, 0.065);
        this.box(0.063, 0.085, 0.035, x, 0.043, 0.163);
      }
    }
    const height = pull ? 0.185 : 0.218;
    this.canvas = document.createElement("canvas");
    this.canvas.width = 320;
    this.canvas.height = 132;
    this.face = new CanvasTexture(this.canvas);
    this.face.colorSpace = SRGBColorSpace;
    const tilt = -Math.PI / 2 + (pull ? 0.31 : 0.77);
    const plate = this.box(width, height, 0.016, 0, pull ? 0.043 : 0.088, pull ? 0.177 : 0.15);
    plate.rotation.x = tilt;
    const stamp = new Mesh(new PlaneGeometry(width - 0.023, height - 0.014),
      new MeshStandardMaterial({ map: this.face, roughness: 0.78 }));
    stamp.position.z = 0.009;
    stamp.userData["covers"] = true;
    plate.add(stamp);
    this.parts.push(stamp);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number): Mesh {
    const box = new Mesh(new BoxGeometry(w, h, d), this.metal);
    box.position.set(x, y, z);
    box.userData["covers"] = true;
    this.group.add(box);
    this.parts.push(box);
    return box;
  }

  set(n: number): void {
    this.group.visible = n > 1;
    if (n < 2 || n === this.count || this.canvas === null || this.face === null) return;
    this.count = n;
    const ctx = this.canvas.getContext("2d")!;
    const pull = this.design === "pull";
    ctx.fillStyle = pull ? "#e9d5a0" : "#39251e";
    ctx.fillRect(0, 0, 320, 132);
    ctx.strokeStyle = pull ? "#83592c" : "#b7894f";
    ctx.lineWidth = 3;
    ctx.strokeRect(8, 8, 304, 116);
    ctx.fillStyle = ctx.strokeStyle = pull ? "#4b2c18" : "#ffe3aa";
    ctx.font = `bold ${n > 99 ? 67 : 90}px Georgia`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`×${n}`, pull ? 191 : 160, 69, pull ? 197 : 284);
    ctx.lineWidth = 5;
    if (pull) {
      for (const angle of [-0.38, 0.38, 0]) {
        ctx.save();
        ctx.translate(63, 98);
        ctx.rotate(angle);
        ctx.strokeRect(-18, -64, 36, 58);
        ctx.restore();
      }
    }
    this.face.needsUpdate = true;
  }

  dispose(): void {
    for (const part of this.parts) {
      part.geometry.dispose();
      if (part.material !== this.metal && part.material instanceof MeshStandardMaterial) part.material.dispose();
    }
    this.metal.dispose();
    this.face?.dispose();
  }
}
