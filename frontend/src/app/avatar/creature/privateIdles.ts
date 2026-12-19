import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { isVrm0 } from "./motionData";

type Group = "quiet" | "expressive";
interface Clip { group: Group; duration: number; data: Int16Array }
interface Pack { version: number; bones: VRMHumanBoneName[]; clips: { group: Group; duration: number; samples: string }[] }

/** Each model supplies its own fitted, normalized local poses. A frame contains
 * one xyzw per joint, then a hips offset in metres, all signed 16-bit. */
export function decodeIdles(value: unknown) {
  const pack = value as Pack;
  if (pack?.version !== 1 || !Array.isArray(pack.bones) || !pack.bones.includes("hips") || pack.bones.length > 64
    || new Set(pack.bones).size !== pack.bones.length || !Array.isArray(pack.clips) || !pack.clips.length || pack.clips.length > 128) return null;
  const stride = 4 * pack.bones.length + 3;
  const clips: Clip[] = [];
  for (const { group, duration, samples } of pack.clips) {
    if ((group !== "quiet" && group !== "expressive") || !Number.isFinite(duration) || duration < 3 || duration > 120) return null;
    const bin = atob(samples);
    if (bin.length % (stride * 2) || bin.length < stride * 4) return null;
    const data = new Int16Array(Uint8Array.from(bin, c => c.charCodeAt(0)).buffer);
    for (let i = 0; i < data.length; i += stride) {
      for (let j = i; j < i + stride - 3; j += 4) {
        const norm = data[j] ** 2 + data[j + 1] ** 2 + data[j + 2] ** 2 + data[j + 3] ** 2;
        if (norm < 0.95 * 32767 ** 2 || norm > 1.05 * 32767 ** 2) return null;
      }
    }
    clips.push({ group, duration, data });
  }
  return { bones: pack.bones, clips, stride };
}
type Decoded = NonNullable<ReturnType<typeof decodeIdles>>;

export async function loadPrivateIdles(modelPath: string, signal: AbortSignal) {
  const match = /^\/models\/([^/]+)\.vrm$/i.exec(modelPath);
  if (!match) return null;
  try {
    const model = encodeURIComponent(decodeURIComponent(match[1]));
    const res = await fetch(`/api/avatar/private-idles/${model}`, { signal, cache: "no-store", credentials: "same-origin", redirect: "error" });
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
    return decodeIdles(await res.json());
  } catch { return null; } // Optional, including on installs without owner sessions.
}

const ease = (t: number) => t * t * (3 - 2 * t);
const FADE = 1.2;

/** Blend the fitted pose over the ordinary controller only while idle. The
 * controller keeps advancing underneath so speech can take over at any time. */
export class PrivateIdles {
  private readonly nodes: THREE.Object3D[];
  private readonly hips: THREE.Object3D;
  private readonly origin: THREE.Vector3;
  private readonly sign: number;
  private readonly recent: Clip[] = [];
  private readonly a = new THREE.Quaternion();
  private readonly b = new THREE.Quaternion();
  private readonly temp = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private current: Clip;
  private next?: Clip;
  private elapsed = 0;
  private weight = 0;

  constructor(vrm: VRM, private readonly pack: Decoded, private readonly random = Math.random, origin?: THREE.Vector3) {
    this.nodes = pack.bones.map(name => {
      const node = vrm.humanoid.getNormalizedBoneNode(name);
      if (!node) throw Error("Incompatible idle pack");
      return node;
    });
    this.hips = this.nodes[pack.bones.indexOf("hips")];
    this.origin = (origin ?? this.hips.position).clone();
    this.sign = isVrm0(vrm) ? -1 : 1;
    this.current = this.choose();
  }

  private choose() {
    const available = this.pack.clips.filter(c => !this.recent.includes(c));
    const expressive = this.recent.length > 0 && this.recent.at(-1)?.group !== "expressive" && this.random() < 0.2;
    const preferred = available.filter(c => c.group === (expressive ? "expressive" : "quiet"));
    const pool = preferred.length ? preferred : available;
    const clip = pool[Math.floor(this.random() * pool.length)];
    this.recent.push(clip);
    if (this.recent.length > Math.min(8, this.pack.clips.length - 1)) this.recent.shift();
    return clip;
  }

  private sample(clip: Clip, time: number, index: number, out: THREE.Quaternion) {
    const { stride } = this.pack;
    const frame = time / clip.duration * (clip.data.length / stride - 1);
    const row = Math.floor(frame), t = frame - row;
    const i = row * stride + index * 4, j = Math.min(i + stride, clip.data.length - stride + index * 4);
    const d = clip.data, s = this.sign;
    out.set(s * d[i], d[i + 1], s * d[i + 2], d[i + 3]).normalize();
    this.temp.set(s * d[j], d[j + 1], s * d[j + 2], d[j + 3]).normalize();
    out.slerp(this.temp, t);
  }

  private offset(clip: Clip, time: number, axis: number) {
    const { stride } = this.pack;
    const frame = time / clip.duration * (clip.data.length / stride - 1);
    const row = Math.floor(frame), i = (row + 1) * stride - 3 + axis;
    return THREE.MathUtils.lerp(clip.data[i], clip.data[Math.min(i + stride, clip.data.length - 3 + axis)], frame - row)
      * (axis === 1 ? 1 : this.sign) / 32767;
  }

  update(dt: number, idle: boolean) {
    this.weight = THREE.MathUtils.clamp(this.weight + dt / (idle ? 0.9 : -0.45), 0, 1);
    if (!this.weight) return;
    this.elapsed += dt;
    let overlap = this.elapsed - (this.current.duration - FADE);
    if (overlap >= 0) this.next ??= this.choose();
    if (this.next && this.elapsed >= this.current.duration) {
      this.current = this.next;
      this.next = undefined;
      this.elapsed = overlap;
      overlap = 0;
    }
    const mix = ease(Math.max(0, overlap) / FADE), weight = ease(this.weight);
    for (let i = 0; i < this.nodes.length; i++) {
      this.sample(this.current, this.elapsed, i, this.a);
      if (this.next) {
        this.sample(this.next, overlap, i, this.b);
        this.a.slerp(this.b, mix);
      }
      this.nodes[i].quaternion.slerp(this.a, weight);
    }
    this.position.copy(this.origin);
    for (let axis = 0; axis < 3; axis++) {
      const a = this.offset(this.current, this.elapsed, axis);
      const value = this.next ? THREE.MathUtils.lerp(a, this.offset(this.next, overlap, axis), mix) : a;
      this.position.setComponent(axis, this.origin.getComponent(axis) + value);
    }
    this.hips.position.lerp(this.position, weight);
  }
}
