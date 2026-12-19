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

function findHead(scene: THREE.Object3D): THREE.Object3D | null {
  let head: THREE.Object3D | null = null;
  scene.traverse((o) => {
    if (!head && o.userData?.[EMOTE_HEAD_KEY]) head = o.userData[EMOTE_HEAD_KEY] as THREE.Object3D;
  });
  return head;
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
  const { scene, camera, size } = useThree();
  const pacer = useRef(newEmotePacer());
  const shown = useRef<EmoteKind | null>(null);
  const head = useRef<THREE.Object3D | null>(null);
  const headSearchAt = useRef(0);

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
      head.current = findHead(scene);
    }
    let lift: number;
    if (head.current) {
      head.current.getWorldPosition(_head);
      lift = 0.16;
    } else {
      // Models without a humanoid head: the top of everything drawn.
      _box.setFromObject(scene);
      if (_box.isEmpty()) return;
      _box.getCenter(_head);
      _head.y = _box.max.y;
      lift = 0.02;
    }
    _right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _head.addScaledVector(_right, 0.14);
    _head.y += lift;
    _head.project(camera);
    if (_head.z > 1) return; // behind the camera
    const x = ((_head.x + 1) / 2) * size.width;
    const y = ((1 - _head.y) / 2) * size.height;
    el.style.transform = `translate(${Math.round(x - 12)}px, ${Math.round(y - el.offsetHeight)}px)`;
  });
  return null;
}
