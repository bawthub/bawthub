import { useEffect, useRef, useState } from "react";
import type { VRM } from "@pixiv/three-vrm";
import { CreatureMotion, type ConversationState } from "./CreatureMotion";
import { motionPathFor, type CreatureMotionFile } from "./motionData";

/** What the conversation is doing, for the creature's body (TASK-3153). */
export interface CreatureConversation {
  /** Id of the reply being spoken, or null between replies. */
  replyKey: string | null;
  /** The reply's text so far (markdown). */
  replyText: string;
  /** The reply has finished arriving. */
  replyFinal: boolean;
  /** The bot is working on a reply that isn't being spoken yet. */
  botBusy: boolean;
  /** Time (performance.now) the user last typed into the composer. */
  userTypedAtRef: React.MutableRefObject<number>;
  /** Idle only, no reply gestures (the bones tab is open). */
  paused: boolean;
}

const fileCache = new Map<string, Promise<CreatureMotionFile | null>>();

function loadMotionFile(path: string): Promise<CreatureMotionFile | null> {
  let p = fileCache.get(path);
  if (!p) {
    p = fetch(path)
      .then(async (r) => {
        if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
        const file = (await r.json()) as CreatureMotionFile;
        return file?.version === 3 && Array.isArray(file.clips) && file.clips.length && file.bind?.length === file.bones.length * 4 ? file : null;
      })
      .catch(() => null);
    fileCache.set(path, p);
  }
  return p;
}

/**
 * Loads a model's own motion file (models/motion/<Model>.json) if it has one.
 * Models without one — imported VRMs — get null and keep the old animation
 * path unchanged.
 */
export function useCreatureMotion(vrm: VRM | undefined, modelPath: string): {
  motionRef: React.MutableRefObject<CreatureMotion | null>;
  ready: boolean;
} {
  const ref = useRef<CreatureMotion | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const path = motionPathFor(modelPath);
    if (!vrm || !path) return undefined;
    let cancelled = false;
    let created: CreatureMotion | null = null;
    loadMotionFile(path).then((file) => {
      if (cancelled || !file) return;
      created = new CreatureMotion(vrm, file);
      ref.current = created;
      setReady(true);
    });
    return () => {
      cancelled = true;
      created?.dispose();
      if (ref.current === created) ref.current = null;
      setReady(false);
    };
  }, [vrm, modelPath]);
  return { motionRef: ref, ready };
}

/** Typing counts as "listening" for this long after the last keystroke. */
const TYPING_HOLD_MS = 2500;

export function conversationState(c: CreatureConversation | undefined, speaking: boolean, now: number): ConversationState {
  if (!c) return speaking ? "talking" : "idle";
  if (speaking) return "talking";
  if (c.botBusy) return "thinking";
  if (now - c.userTypedAtRef.current < TYPING_HOLD_MS) return "listening";
  return "idle";
}
