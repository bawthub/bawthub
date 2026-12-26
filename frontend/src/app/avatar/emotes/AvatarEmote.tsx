import { useFrame, useThree } from "@react-three/fiber";
import { useRef, type RefObject } from "react";
import * as THREE from "three";
import type { ActiveStream } from "../../chat/stream/streamTypes";
import { EMOTE_REGISTRY } from "./emoteRegistry";
import { liveTurnEmote } from "./livePhase";
import { desiredEmote, newEmotePacer, paceEmote, silenceEmote, type EmoteKind } from "./emoteState";
import { AVATAR_EMOTE_CSS } from "./avatarEmotesCss";

/** Set by AvatarModel on its scene so the anchor can find the head bone. */
export const EMOTE_HEAD_KEY = "emoteHead";

/** Record the bone the mark rides beside on a model's scene. */
export function markEmoteHead(scene: THREE.Object3D, head: THREE.Object3D | null | undefined): void {
  scene.userData[EMOTE_HEAD_KEY] = head ?? null;
}

/** TASK-3574: the mark itself, a DOM sibling of the avatar canvas. EmoteAnchor
 *  moves it every frame; `kind` changes only when the shown mark changes. */
export function AvatarEmoteMark({ elRef, kind }: { elRef: RefObject<HTMLDivElement | null>; kind: EmoteKind | null }) {
  const entry = kind ? EMOTE_REGISTRY[kind] : null;
  return (
    <>
    <style>{AVATAR_EMOTE_CSS}</style>
    <div ref={elRef} className="avatar-emote" data-visible={entry ? "true" : "false"} data-emote={kind ?? ""} aria-label={entry?.label}>
      {entry?.svg}
    </div>
    </>
  );
}

const _head = new THREE.Vector3();
const _right = new THREE.Vector3();
const _box = new THREE.Box3();

/** Pixels from the canvas top that the app bar and the viewer's own button
 *  row cover; a mark pushed to the top of the frame stays below them. */
function coveredTop(canvas: HTMLElement): number {
  const css = getComputedStyle(document.documentElement);
  const px = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
  const bars = (px("--app-nav-cover") || px("--app-nav-height")) + px("--event-row-offset") + px("--ops-strip-offset");
  return Math.max(0, bars - canvas.getBoundingClientRect().top) + 48;
}

/** The marked head bone and the model it belongs to (not the whole scene,
 *  which also holds the floor and props). */
export function findHead(scene: THREE.Object3D): { head: THREE.Object3D; model: THREE.Object3D } | null {
  let found: { head: THREE.Object3D; model: THREE.Object3D } | null = null;
  scene.traverse((o) => {
    if (!found && o.userData?.[EMOTE_HEAD_KEY]) found = { head: o.userData[EMOTE_HEAD_KEY] as THREE.Object3D, model: o };
  });
  return found;
}

/** Inside the Canvas: paces the live turn into a mark and keeps it beside the head. */
export function EmoteAnchor({
  bot,
  busyRef,
  speakingRef,
  streamRef,
  elRef,
  onKind,
}: {
  bot: string | null | undefined;
  /** The bot rail's "working" signal for this bot (useStreamingBotIds). */
  busyRef: RefObject<boolean>;
  /** The avatar is reading a reply aloud (incl. gaps between its chunks). */
  speakingRef: RefObject<boolean>;
  streamRef: RefObject<ActiveStream | null>;
  elRef: RefObject<HTMLDivElement | null>;
  onKind: (kind: EmoteKind | null) => void;
}) {
  const { scene, camera, size, gl } = useThree();
  const pacer = useRef(newEmotePacer());
  const shown = useRef<EmoteKind | null>(null);
  const head = useRef<THREE.Object3D | null>(null);
  const headSearchAt = useRef(0);
  // How far the top of the model sits above its head bone, measured once per
  // head: a big-headed creature's bone is at the neck, far below its crown.
  const crown = useRef(0);
  const topSafe = useRef(48);

  useFrame(() => {
    const now = performance.now();
    // This tab's own send streams first; otherwise the bot's server turns.
    const local = streamRef.current;
    const desired = local?.status === "streaming"
      ? desiredEmote(local)
      : liveTurnEmote(bot, busyRef.current);
    const kind = speakingRef.current ? silenceEmote(pacer.current) : paceEmote(pacer.current, desired, now);
    if (kind !== shown.current) {
      shown.current = kind;
      onKind(kind);
    }
    const el = elRef.current;
    // Why the mark is what it is, for inspecting a live page.
    const why = `busy=${busyRef.current ? 1 : 0} speaking=${speakingRef.current ? 1 : 0} want=${desired ?? "none"}`;
    if (el && el.dataset.why !== why) el.dataset.why = why;
    if (!kind || !el) return;

    if (!head.current?.parent && now - headSearchAt.current > 1000) {
      headSearchAt.current = now;
      topSafe.current = coveredTop(gl.domElement);
      const found = findHead(scene);
      head.current = found?.head ?? null;
      if (found) {
        found.head.getWorldPosition(_head);
        _box.setFromObject(found.model);
        crown.current = _box.isEmpty() ? 0.16 : Math.max(0.16, _box.max.y - _head.y);
      }
    }
    let lift: number;
    let side = 0.14;
    if (head.current) {
      head.current.getWorldPosition(_head);
      lift = crown.current + 0.02;
      side = Math.max(0.14, crown.current * 0.6);
    } else {
      // Models without a humanoid head: the top of everything drawn.
      _box.setFromObject(scene);
      if (_box.isEmpty()) return;
      _box.getCenter(_head);
      _head.y = _box.max.y;
      lift = 0.02;
    }
    _right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _head.addScaledVector(_right, side);
    _head.y += lift;
    _head.project(camera);
    if (_head.z > 1) return; // behind the camera
    // Kept inside the frame: in a close-up the crown is off the top, so the
    // mark rests in the top corner beside the head instead of being cut off.
    const pad = 8;
    const x = Math.min(Math.max(((_head.x + 1) / 2) * size.width - 12, pad), size.width - el.offsetWidth - pad);
    const y = Math.max(((1 - _head.y) / 2) * size.height - el.offsetHeight, topSafe.current);
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  });
  return null;
}
