// A focus in the composer (the stack, the clash): the table as drawn falls back (`materials.dim`: into shadow, out of
// focus or to an ink wash, its bright labels and dice quietened with it), then what stands above it (the stack's cards,
// what they aim at, the arcs, the clash's fighters) is drawn again over that in its own place, sharp and at full colour. What stands above is marked by a layer (ABOVE); everything is still drawn in the first pass, so its
// shadows fall as before. The clash also asks for a calm ground under its fighters: a soft-edged panel of the page's own
// tone over the area it covers (`FocusWell`), so the boards behind it stop showing through, while the shade over the rest
// of the table stays light.
import { Color, ShaderMaterial, Vector2, Vector3, Vector4 } from "three";
import type { Texture } from "three";
import type { Camera, Scene, WebGLRenderer, WebGLRenderTarget } from "three";
import { FullScreenQuad, Pass } from "three/addons/postprocessing/Pass.js";
import { materials } from "../../theme";

/** The layer the focus draws above its scrim. */
export const ABOVE = 1;

/**
 * The scrim is laid in linear light, before tone mapping and the display's curve; its alpha is the look's, as over the
 * finished picture (where 0.55 leaves 45% of the light). Through the display's gamma that is 1 - 0.45^2.2 of linear light.
 */
export const linearAlpha = (a: number): number => 1 - Math.pow(1 - Math.max(0, Math.min(1, a)), 2.2);

/** A calm ground under a focus: a rect on screen (CSS px), its soft edge (px), its tone and how much it covers. */
export interface FocusWell {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
  readonly feather: number;
  readonly colour: number;
  readonly alpha: number;
}

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Taps of the soft focus: a disc of this many samples in a golden spiral. */
const TAPS = 20;

const FRAG = /* glsl */ `
uniform sampler2D tTable;
uniform vec2 uPx;       // one target pixel, in uv
uniform float uBlur;    // the soft focus's radius, target px
uniform vec3 uScrim;
uniform float uAlpha;
uniform float uKnee;
uniform float uCrush;
uniform vec3 uWash;
uniform float uDrain;
uniform vec4 uRect;     // l, t, r, b in px from the top left
uniform vec2 uSize;     // the viewport, px
uniform float uFeather;
uniform vec3 uWell;
uniform float uWellAlpha;
varying vec2 vUv;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
void main() {
  vec3 c = texture2D(tTable, vUv).rgb;
  if (uBlur > 0.0) {
    for (int i = 0; i < ${TAPS}; i++) {
      float r = sqrt((float(i) + 0.5) / ${TAPS}.0) * uBlur, a = float(i) * 2.39996;
      c += texture2D(tTable, vUv + vec2(cos(a), sin(a)) * r * uPx).rgb;
    }
    c /= ${TAPS + 1}.0;
  }
  // What is brighter than the lit page (a label's bone, a die, a rim's flame) comes down toward it.
  float l = dot(c, LUMA);
  c *= (l - max(l - uKnee, 0.0) * uCrush) / max(l, 1e-4);
  // Colour drains toward the page's ink wash.
  c = mix(c, dot(c, LUMA) * uWash, uDrain);
  vec2 p = vec2(vUv.x, 1.0 - vUv.y) * uSize;
  vec2 m = (uRect.xy + uRect.zw) * 0.5, h = (uRect.zw - uRect.xy) * 0.5;
  vec2 q = abs(p - m) - h + uFeather;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uFeather;
  float k = uWellAlpha > 0.0 ? 1.0 - smoothstep(-uFeather, uFeather, d) : 0.0;
  c = mix(mix(c, uScrim, uAlpha), mix(c, uWell, uWellAlpha), k);
  gl_FragColor = vec4(c, 1.0);
}`;

export type DimMode = keyof typeof materials.dim.modes;

export class FocusPass extends Pass {
  /** How far the table falls back, as the look's scrim alpha: 0 draws nothing. */
  alpha = 0;
  /** How the table falls back. */
  mode: DimMode = materials.dim.mode;
  /** The calm ground under the clash, or null. */
  well: FocusWell | null = null;
  /** The viewport, CSS px (the well's rect is in it). */
  size = { w: 1, h: 1 };
  /** The well last written to the uniforms (the stage hands the same object while it is unchanged). */
  private wellShown: FocusWell | null = null;
  private readonly material: ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly veil: Color;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    colour: number,
  ) {
    super();
    this.needsSwap = false;
    this.veil = new Color(colour);
    this.material = new ShaderMaterial({
      uniforms: {
        tTable: { value: null as Texture | null },
        uPx: { value: new Vector2(1, 1) },
        uBlur: { value: 0 },
        uScrim: { value: new Color(colour) },
        uAlpha: { value: 0 },
        uKnee: { value: 1 },
        uCrush: { value: 0 },
        uWash: { value: new Vector3(1, 1, 1) },
        uDrain: { value: 0 },
        uRect: { value: new Vector4() },
        uSize: { value: new Vector2(1, 1) },
        uFeather: { value: 1 },
        uWell: { value: new Color() },
        uWellAlpha: { value: 0 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.material.toneMapped = false;
    this.quad = new FullScreenQuad(this.material);
  }

  override render(renderer: WebGLRenderer, write: WebGLRenderTarget, read: WebGLRenderTarget): void {
    // With no focus the table passes through untouched (nothing is drawn, the buffers are not swapped).
    this.needsSwap = this.alpha > 0;
    if (this.alpha <= 0) return;
    const autoClear = renderer.autoClear, shadows = renderer.shadowMap.autoUpdate, background = this.scene.background;
    const layers = this.camera.layers.mask;
    renderer.setRenderTarget(write);
    renderer.autoClear = false;
    // (Uniforms are updated in place, and only when what they say changed: nothing is allocated per frame.)
    const u = this.material.uniforms, w = this.well, D = materials.dim, look = D.modes[this.mode];
    // How far in the focus is: its effects come in with the scrim and are whole from `D.full` up.
    const k = Math.min(1, this.alpha / D.full);
    u["tTable"]!.value = read.texture;
    (u["uPx"]!.value as Vector2).set(1 / read.width, 1 / read.height);
    u["uBlur"]!.value = look.blur * k * (read.height / D.design);
    (u["uScrim"]!.value as Color).set(look.shade ?? this.veil);
    u["uAlpha"]!.value = linearAlpha(this.alpha * look.dark);
    u["uKnee"]!.value = look.knee;
    u["uCrush"]!.value = look.crush * k;
    (u["uWash"]!.value as Vector3).fromArray(look.wash);
    u["uDrain"]!.value = look.drain * k;
    (u["uSize"]!.value as Vector2).set(this.size.w, this.size.h);
    u["uWellAlpha"]!.value = w ? linearAlpha(w.alpha) : 0;
    if (w && w !== this.wellShown) {
      (u["uRect"]!.value as Vector4).set(w.l, w.t, w.r, w.b);
      u["uFeather"]!.value = Math.max(1, w.feather);
      (u["uWell"]!.value as Color).setHex(w.colour);
    }
    this.wellShown = w;
    this.quad.render(renderer);
    // Above it: only what is marked, over a fresh depth (it never meets the table's depth), with the shadow map the
    // first pass made.
    renderer.clearDepth();
    renderer.shadowMap.autoUpdate = false;
    this.scene.background = null;
    this.camera.layers.set(ABOVE);
    renderer.render(this.scene, this.camera);
    this.camera.layers.mask = layers;
    this.scene.background = background;
    renderer.shadowMap.autoUpdate = shadows;
    renderer.autoClear = autoClear;
  }

  override dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}
