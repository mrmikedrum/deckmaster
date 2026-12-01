// Numbered, flat-shaded polyhedra for the copy-pile prototype. Each die uses one textured draw.
import {
  BufferGeometry, CanvasTexture, Float32BufferAttribute, IcosahedronGeometry, Matrix4,
  Mesh, MeshStandardMaterial, SRGBColorSpace, Vector3,
} from "three";

type Kind = "d6" | "d10" | "d20";
export type DieSpec = { kind: Kind; face: number; offset?: number };

export function polyDiceFor(n: number): DieSpec[] {
  if (n < 2) return [];
  if (n <= 6) return [{ kind: "d6", face: n }];
  if (n <= 10) return [{ kind: "d10", face: n - 1, offset: 1 }];
  if (n <= 20) return [{ kind: "d20", face: n }];
  // Read left to right. For 123 the tens die reads 12 and the units die reads 3.
  return [{ kind: "d10", face: Math.floor(n / 10) % 10, offset: Math.floor(n / 100) * 10 }, { kind: "d10", face: n % 10 }];
}

function facets(kind: Kind): Vector3[][] {
  if (kind === "d6") {
    const axes = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
    return axes.map(([x, y, z]) => {
      const n = new Vector3(x, y, z);
      const v = y ? new Vector3(0, 0, -1) : new Vector3(0, 1, 0);
      const u = v.clone().cross(n);
      return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => n.clone().addScaledVector(u, a!).addScaledVector(v, b!));
    });
  }
  if (kind === "d10") {
    // The two poles and alternating waist vertices meet in ten planar kites.
    const cos = Math.cos(Math.PI / 5);
    const waist = (1 - cos) / (1 + cos);
    const ring = Array.from({ length: 10 }, (_, i) => new Vector3(
      Math.cos(i * Math.PI / 5), i % 2 ? waist : -waist, Math.sin(i * Math.PI / 5),
    ));
    return ring.map((p, i) => [new Vector3(0, i % 2 ? -1 : 1, 0), ring[(i + 1) % 10]!, p, ring[(i + 9) % 10]!]);
  }
  const shape = new IcosahedronGeometry(1, 0);
  const p = shape.getAttribute("position");
  const triangles = Array.from({ length: 20 }, (_, i) => [0, 1, 2].map((j) => new Vector3().fromBufferAttribute(p, 3 * i + j)));
  shape.dispose();
  return triangles;
}

function faceOf(points: Vector3[]) {
  const center = points.reduce((p, q) => p.add(q), new Vector3()).multiplyScalar(1 / points.length);
  const n = points[1]!.clone().sub(points[0]!).cross(points[2]!.clone().sub(points[0]!)).normalize();
  if (n.dot(center) < 0) {
    points.reverse();
    n.negate();
  }
  const v = points[0]!.clone().sub(center).normalize();
  return { points, center, n, v };
}

export function polyDie(spec: DieSpec): Mesh<BufferGeometry, MeshStandardMaterial> {
  const { kind, face, offset = 0 } = spec;
  const faces = facets(kind).map(faceOf);
  const low = kind === "d10" ? 0 : 1;
  const high = low + faces.length - 1;
  // Opposite faces add to the same value, as on a conventional die.
  const numbers = Array<number>(faces.length).fill(-1);
  let next = low;
  for (const [i, f] of faces.entries()) {
    if (numbers[i]! >= 0) continue;
    const opposite = faces.findIndex((g) => g.n.dot(f.n) < -0.999);
    if (opposite < 0) throw new Error("die face has no opposite");
    numbers[i] = next;
    numbers[opposite] = high + low - next++;
  }
  const showing = faces[numbers.indexOf(face)]!;
  // The cube presents its broad upper face. The other dice stand on a face with the count on the adjoining slope.
  const top = kind === "d6" ? showing : faces.reduce((best, f) => {
    return f !== showing && f.n.dot(showing.n) > best.n.dot(showing.n) ? f : best;
  }, faces[numbers.indexOf(high + low - face)]!);
  const toward = top === showing ? showing.v.clone().negate()
    : showing.n.clone().addScaledVector(top.n, -showing.n.dot(top.n)).normalize();
  const rotation = new Matrix4().makeBasis(top.n.clone().cross(toward), top.n, toward).transpose();

  const tile = 128, columns = 5, rows = Math.ceil(faces.length / columns);
  const canvas = document.createElement("canvas");
  canvas.width = columns * tile;
  canvas.height = rows * tile;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = spec.offset === undefined ? "#eddfbf" : "#ead8ae";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const positions: number[] = [], uv: number[] = [];
  for (const [i, f] of faces.entries()) {
    const col = i % columns, row = Math.floor(i / columns);
    const vertical = top.n.dot(f.n);
    const v = Math.abs(vertical) > 0.999 ? toward.clone().negate()
      : top.n.clone().addScaledVector(f.n, -vertical).normalize();
    const u = v.clone().cross(f.n);
    const x = (col + 0.5) * tile, y = (row + 0.5) * tile;
    const numeral = String(numbers[i]! + offset);
    const countFace = f === showing;
    ctx.fillStyle = countFace ? "#211606" : "#766249";
    const size = kind === "d6" ? (countFace ? 70 : 61) : kind === "d20" ? 42 : 39;
    ctx.font = `bold ${countFace && kind !== "d6" ? size + 7 : size}px Georgia`;
    ctx.fillText(numeral, x, y + 2, kind === "d6" ? 70 : 50);
    if (numeral === "6" || numeral === "9") ctx.fillRect(x - 7, y + (kind === "d6" ? 20 : 13), 14, 2);
    const span = Math.max(...f.points.map((p) => {
      const q = p.clone().sub(f.center);
      return Math.max(Math.abs(q.dot(u)), Math.abs(q.dot(v)));
    }));
    const scale = tile * 0.43 / span;
    for (let j = 1; j < f.points.length - 1; j++) {
      for (const p of [f.points[0]!, f.points[j]!, f.points[j + 1]!]) {
        const q = p.clone().sub(f.center);
        positions.push(p.x, p.y, p.z);
        uv.push((x + scale * q.dot(u)) / canvas.width, 1 - (y - scale * q.dot(v)) / canvas.height);
      }
    }
  }
  const geometry = new BufferGeometry()
    .setAttribute("position", new Float32BufferAttribute(positions, 3))
    .setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.applyMatrix4(rotation);
  // A d6 stays squat. The numbered facets of the polyhedra get a little more area.
  const radius = kind === "d6" ? 0.091 : 0.133;
  geometry.scale(radius, radius, radius);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.translate(0, -geometry.boundingBox!.min.y, 0);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  const mesh = new Mesh(geometry, new MeshStandardMaterial({ map: texture, roughness: 0.62 }));
  mesh.userData["covers"] = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
