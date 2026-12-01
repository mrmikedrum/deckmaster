// Wash the table, then redraw the exempt subjects in full colour.
import { Color, ShaderMaterial, Vector2, Vector3 } from "three";
import type { Texture } from "three";
import type { Camera, Scene, WebGLRenderer, WebGLRenderTarget } from "three";
import { FullScreenQuad, Pass } from "three/addons/postprocessing/Pass.js";
import { materials } from "../../theme";

/** Drawing layer for full-colour focus subjects, including eligible combat picks in their table positions. */
export const ABOVE = 1;

/**
 * The scrim is laid in linear light, before tone mapping and the display's curve; its alpha is the look's, as over the
 * finished picture (where 0.55 leaves 45% of the light). Through the display's gamma that is 1 - 0.45^2.2 of linear light.
 */
export const linearAlpha = (a: number): number => 1 - Math.pow(1 - Math.max(0, Math.min(1, a)), 2.2);

/** A calm ground under a focus: a rect on screen (CSS px), its soft edge (px), its tone and how much it covers. */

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
  c = mix(c, uScrim, uAlpha);
  gl_FragColor = vec4(c, 1.0);
}`;

export class FocusPass extends Pass {
  /** How far the table falls back, as the look's scrim alpha: 0 draws nothing. */
  alpha = 0;
  private readonly material: ShaderMaterial;
  private readonly quad: FullScreenQuad;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {
    super();
    this.needsSwap = false;
    this.material = new ShaderMaterial({
      uniforms: {
        tTable: { value: null as Texture | null },
        uPx: { value: new Vector2(1, 1) },
        uBlur: { value: 0 },
        uScrim: { value: new Color(materials.dim.shade) },
        uAlpha: { value: 0 },
        uKnee: { value: materials.dim.knee },
        uCrush: { value: 0 },
        uWash: { value: new Vector3(...materials.dim.wash) },
        uDrain: { value: 0 },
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
    const u = this.material.uniforms, D = materials.dim;
    // How far in the focus is: its effects come in with the scrim and are whole from `D.full` up.
    const k = Math.min(1, this.alpha / D.full);
    u["tTable"]!.value = read.texture;
    (u["uPx"]!.value as Vector2).set(1 / read.width, 1 / read.height);
    u["uBlur"]!.value = D.blur * k * (read.height / D.design);
    u["uAlpha"]!.value = linearAlpha(this.alpha * D.dark);
    u["uCrush"]!.value = D.crush * k;
    u["uDrain"]!.value = D.drain * k;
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
