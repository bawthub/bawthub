import * as THREE from "three";
import { sampleCurve, type EmitterSpec, type RGBA } from "./particleSpec";

// ─── Particle emitters on a loaded model ────────────────────────────────────
// A small CPU simulation per emitter, drawn as one instanced quad mesh. The
// meshes live in the root scene (world space), so "world" emitters leave
// their particles behind as the hand moves, as Unity's world simulation
// space does. Sizes, speeds and gravity follow the model's world scale.

const VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec3 iVel;
attribute float iSize;
attribute float iRot;
attribute vec4 iColor;
attribute float iFrame;
uniform float uStretch;
uniform float uLengthScale;
uniform float uVelScale;
uniform vec2 uTiles;
varying vec2 vUv;
varying vec2 vQuad;
varying vec4 vColor;
void main() {
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  vec2 c = position.xy;
  if (uStretch > 0.5) {
    vec3 vv = (viewMatrix * vec4(iVel, 0.0)).xyz;
    vec2 dir = length(vv.xy) > 1e-6 ? normalize(vv.xy) : vec2(0.0, 1.0);
    vec2 side = vec2(-dir.y, dir.x);
    float len = iSize * (uLengthScale + length(iVel) * uVelScale);
    // The texture's +U runs along the velocity, as Unity's stretched billboards.
    mv.xy += dir * c.x * len + side * c.y * iSize;
  } else {
    float s = sin(iRot), co = cos(iRot);
    mv.xy += mat2(co, -s, s, co) * c * iSize;
  }
  gl_Position = projectionMatrix * mv;
  float f = floor(iFrame + 0.5);
  float col = mod(f, uTiles.x);
  float row = floor(f / uTiles.x);
  // glTF textures are not flipped: v = 0 is the image's top row, where
  // Unity's sheet frame 0 sits.
  vUv = vec2((col + uv.x) / uTiles.x, (row + 1.0 - uv.y) / uTiles.y);
  vQuad = c;
  vColor = iColor;
}`;

const FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uHasMap;
uniform vec4 uTint;
uniform float uAdditive;
varying vec2 vUv;
varying vec2 vQuad;
varying vec4 vColor;
void main() {
  vec4 t = uHasMap > 0.5 ? texture2D(uMap, vUv) : vec4(1.0, 1.0, 1.0, smoothstep(0.5, 0.0, length(vQuad)));
  vec4 c = t * vColor * uTint;
  c.a = clamp(c.a, 0.0, 1.0);
  if (uAdditive > 0.5) gl_FragColor = vec4(c.rgb * c.a, 0.0);
  else gl_FragColor = vec4(c.rgb, c.a);
}`;

const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);

/** Gradient over life: colour keys [t, r, g, b], alpha keys [t, a]. */
function gradient(g: NonNullable<EmitterSpec["colorOverLife"]>, t: number, out: number[]) {
  const c = g.color;
  if (t <= c[0][0] || c.length === 1) { out[0] = c[0][1]; out[1] = c[0][2]; out[2] = c[0][3]; }
  else {
    let i = 1;
    while (i < c.length - 1 && t > c[i][0]) i++;
    const a = c[i - 1], b = c[i];
    const f = t >= b[0] ? 1 : b[0] === a[0] ? 1 : (t - a[0]) / (b[0] - a[0]);
    for (let k = 0; k < 3; k++) out[k] = a[k + 1] + (b[k + 1] - a[k + 1]) * f;
  }
  out[3] = sampleCurve(g.alpha, t);
}

const _m = new THREE.Matrix4();
const _shape = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _s = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class EmitterRuntime {
  readonly spec: EmitterSpec;
  readonly node: THREE.Object3D;
  readonly mesh: THREE.Mesh;
  private readonly cap: number;
  private n = 0;
  private pos: Float32Array;
  private vel: Float32Array;
  private age: Float32Array;
  private life: Float32Array;
  private size: Float32Array;
  private rot: Float32Array;
  private spin: Float32Array;
  private grav: Float32Array;
  private col: Float32Array;
  private seed: Float32Array;
  private aPos: THREE.InstancedBufferAttribute;
  private aVel: THREE.InstancedBufferAttribute;
  private aSize: THREE.InstancedBufferAttribute;
  private aRot: THREE.InstancedBufferAttribute;
  private aColor: THREE.InstancedBufferAttribute;
  private aFrame: THREE.InstancedBufferAttribute;
  private geometry: THREE.InstancedBufferGeometry;
  private material: THREE.ShaderMaterial;
  private acc = 0;
  private onFor = -1;
  private last = new THREE.Vector3();
  private hasLast = false;
  private time = 0;
  private color: { min: RGBA; max: RGBA };

  constructor(spec: EmitterSpec, node: THREE.Object3D, map: THREE.Texture | null) {
    this.spec = spec;
    this.node = node;
    const maxLife = Math.max(spec.lifetime[0], spec.lifetime[1], 0.01);
    // Enough for the steady state plus fast hand movement, within the authored cap.
    this.cap = Math.max(8, Math.min(spec.maxParticles, Math.ceil((spec.rate + spec.rateOverDistance * 2) * maxLife * 1.5) + 8, 1024));
    const cap = this.cap;
    this.pos = new Float32Array(cap * 3);
    this.vel = new Float32Array(cap * 3);
    this.age = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.size = new Float32Array(cap);
    this.rot = new Float32Array(cap);
    this.spin = new Float32Array(cap);
    this.grav = new Float32Array(cap);
    this.col = new Float32Array(cap * 4);
    this.seed = new Float32Array(cap);
    this.color = { min: spec.startColor.min ?? spec.startColor.max, max: spec.startColor.max };

    const quad = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = quad.index;
    g.setAttribute("position", quad.getAttribute("position"));
    g.setAttribute("uv", quad.getAttribute("uv"));
    const inst = (size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.aPos = inst(3); this.aVel = inst(3); this.aSize = inst(1); this.aRot = inst(1); this.aColor = inst(4); this.aFrame = inst(1);
    g.setAttribute("iPos", this.aPos); g.setAttribute("iVel", this.aVel); g.setAttribute("iSize", this.aSize);
    g.setAttribute("iRot", this.aRot); g.setAttribute("iColor", this.aColor); g.setAttribute("iFrame", this.aFrame);
    g.instanceCount = 0;
    this.geometry = g;
    const additive = spec.render.blend === "additive";
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uMap: { value: map },
        uHasMap: { value: map ? 1 : 0 },
        uTint: { value: new THREE.Vector4(...spec.render.tint) },
        uAdditive: { value: additive ? 1 : 0 },
        uStretch: { value: spec.render.mode === "stretch" ? 1 : 0 },
        uLengthScale: { value: spec.render.lengthScale },
        uVelScale: { value: spec.render.velocityScale },
        uTiles: { value: new THREE.Vector2(spec.sheet?.tilesX ?? 1, spec.sheet?.tilesY ?? 1) },
      },
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.CustomBlending : THREE.NormalBlending,
      ...(additive ? { blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation } : {}),
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.name = `particles:${spec.id}`;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.matrixAutoUpdate = false;
    // Raycasts (camera picking) must not hit particles.
    this.mesh.raycast = () => {};
  }

  /** Current start colours (after menu recolour actions). */
  setColor(c: { min: RGBA; max: RGBA }) { this.color = c; }

  /** The emitter's texture once loaded (a soft round dot until then). */
  setMap(map: THREE.Texture | null) {
    this.material.uniforms.uMap.value = map;
    this.material.uniforms.uHasMap.value = map ? 1 : 0;
  }

  get count() { return this.n; }

  private chainVisible(): boolean {
    for (let o: THREE.Object3D | null = this.node; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  private spawn(scale: number) {
    if (this.n >= this.cap) return;
    const s = this.spec, sh = s.shape;
    // Point and direction in the shape's canonical Unity space (axis +Z).
    let px = 0, py = 0, pz = 0, dx = 0, dy = 0, dz = 1;
    const arc = (sh.arc * Math.PI) / 180;
    const radial = (u: number) => sh.radius * (1 - sh.radiusThickness + sh.radiusThickness * u);
    if (sh.type === "sphere" || sh.type === "hemisphere") {
      const z = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r0 = Math.sqrt(1 - z * z);
      dx = r0 * Math.cos(a); dy = r0 * Math.sin(a); dz = sh.type === "hemisphere" ? Math.abs(z) : z;
      const r = radial(Math.cbrt(Math.random()));
      px = dx * r; py = dy * r; pz = dz * r;
    } else if (sh.type === "cone" || sh.type === "circle") {
      const a = Math.random() * arc, u = Math.sqrt(Math.random());
      const rho = radial(u);
      px = rho * Math.cos(a); py = rho * Math.sin(a);
      if (sh.type === "circle") { dx = Math.cos(a); dy = Math.sin(a); dz = 0; }
      else {
        const tilt = ((sh.angle * Math.PI) / 180) * (sh.radius > 0 ? rho / sh.radius : 0);
        dx = Math.sin(tilt) * Math.cos(a); dy = Math.sin(tilt) * Math.sin(a); dz = Math.cos(tilt);
      }
    } else if (sh.type === "box") {
      px = Math.random() - 0.5; py = Math.random() - 0.5; pz = Math.random() - 0.5;
    }
    _shape.fromArray(sh.matrix);
    _m.multiplyMatrices(this.node.matrixWorld, _shape);
    _p.set(px, py, pz).applyMatrix4(_m);
    _d.set(dx, dy, dz).transformDirection(_m);
    const i = this.n++;
    const speed = rand(s.speed) * scale;
    this.pos[i * 3] = _p.x; this.pos[i * 3 + 1] = _p.y; this.pos[i * 3 + 2] = _p.z;
    this.vel[i * 3] = _d.x * speed; this.vel[i * 3 + 1] = _d.y * speed; this.vel[i * 3 + 2] = _d.z * speed;
    this.age[i] = 0;
    this.life[i] = Math.max(0.01, rand(s.lifetime));
    this.size[i] = rand(s.size) * scale;
    this.rot[i] = rand(s.rotation);
    this.spin[i] = s.spin ? rand(s.spin) : 0;
    this.grav[i] = rand(s.gravity) * 9.81 * scale;
    const f = Math.random(), { min, max } = this.color;
    for (let k = 0; k < 4; k++) this.col[i * 4 + k] = min[k] + (max[k] - min[k]) * f;
    this.seed[i] = Math.random() * 100;
  }

  private kill(i: number) {
    const j = --this.n;
    if (i === j) return;
    for (let k = 0; k < 3; k++) { this.pos[i * 3 + k] = this.pos[j * 3 + k]; this.vel[i * 3 + k] = this.vel[j * 3 + k]; }
    for (let k = 0; k < 4; k++) this.col[i * 4 + k] = this.col[j * 4 + k];
    this.age[i] = this.age[j]; this.life[i] = this.life[j]; this.size[i] = this.size[j];
    this.rot[i] = this.rot[j]; this.spin[i] = this.spin[j]; this.grav[i] = this.grav[j]; this.seed[i] = this.seed[j];
  }

  clear() {
    this.n = 0;
    this.acc = 0;
    this.onFor = -1;
    this.hasLast = false;
    this.geometry.instanceCount = 0;
  }

  update(dt: number) {
    const s = this.spec;
    dt = Math.min(dt, 0.1);
    this.time += dt;
    const on = !s.hidden && this.chainVisible();
    this.mesh.visible = on;
    if (!on) {
      // A deactivated GameObject's particles vanish at once in Unity.
      if (this.n || this.onFor >= 0) this.clear();
      return;
    }
    this.node.updateWorldMatrix(true, false);
    this.node.matrixWorld.decompose(_p, _q, _s);
    const scale = Math.abs(_s.x) || 1;
    const here = _p.clone();
    if (this.onFor < 0) this.onFor = 0;
    else this.onFor += dt;
    const emitting = this.onFor >= s.delay && (s.looping || this.onFor - s.delay < s.duration);
    if (emitting) {
      let want = s.rate * dt;
      if (this.hasLast && s.rateOverDistance > 0) want += (here.distanceTo(this.last) / scale) * s.rateOverDistance;
      this.acc += want;
      // Whole births only, bounded by free slots; excess births are dropped
      // (a huge rate must not spin here: 1e20 - 1 === 1e20).
      const whole = Math.floor(this.acc);
      this.acc -= whole;
      const births = Math.min(whole, this.cap - this.n);
      for (let b = 0; b < births; b++) this.spawn(scale);
    }
    this.last.copy(here);
    this.hasLast = true;

    // Simulate.
    const nz = s.noise;
    for (let i = 0; i < this.n; ) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) { this.kill(i); continue; }
      this.vel[i * 3 + 1] -= this.grav[i] * dt;
      let ox = 0, oy = 0, oz = 0;
      if (nz && nz.strength > 0) {
        const f = nz.frequency, sd = this.seed[i], tt = this.time * (1 + nz.scroll * 10);
        const x = this.pos[i * 3] / scale, y = this.pos[i * 3 + 1] / scale, z = this.pos[i * 3 + 2] / scale;
        ox = Math.sin(f * y * 6.283 + sd + tt * 3) * nz.strength * scale;
        oy = Math.sin(f * z * 6.283 + sd * 1.7 + tt * 2.3) * nz.strength * scale;
        oz = Math.sin(f * x * 6.283 + sd * 2.3 + tt * 2.7) * nz.strength * scale;
      }
      this.pos[i * 3] += (this.vel[i * 3] + ox) * dt;
      this.pos[i * 3 + 1] += (this.vel[i * 3 + 1] + oy) * dt;
      this.pos[i * 3 + 2] += (this.vel[i * 3 + 2] + oz) * dt;
      this.rot[i] += this.spin[i] * dt;
      i++;
    }

    // Write instance attributes.
    const tmp = [1, 1, 1, 1];
    const sheet = s.sheet;
    const frames = sheet ? sheet.tilesX * sheet.tilesY : 1;
    const P = this.aPos.array as Float32Array, V = this.aVel.array as Float32Array, S = this.aSize.array as Float32Array;
    const R = this.aRot.array as Float32Array, C = this.aColor.array as Float32Array, F = this.aFrame.array as Float32Array;
    for (let i = 0; i < this.n; i++) {
      const t = this.age[i] / this.life[i];
      for (let k = 0; k < 3; k++) { P[i * 3 + k] = this.pos[i * 3 + k]; V[i * 3 + k] = this.vel[i * 3 + k]; }
      S[i] = this.size[i] * (s.sizeOverLife ? sampleCurve(s.sizeOverLife, t) : 1);
      R[i] = this.rot[i];
      if (s.colorOverLife) gradient(s.colorOverLife, t, tmp);
      for (let k = 0; k < 4; k++) C[i * 4 + k] = this.col[i * 4 + k] * tmp[k];
      F[i] = sheet ? (Math.floor(sampleCurve(sheet.frames, t) * sheet.cycles * frames) + sheet.startFrame) % frames : 0;
    }
    for (const a of [this.aPos, this.aVel, this.aSize, this.aRot, this.aColor, this.aFrame]) a.needsUpdate = true;
    this.geometry.instanceCount = this.n;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
