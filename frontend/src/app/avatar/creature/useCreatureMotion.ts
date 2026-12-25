import { useEffect, useRef, useState } from "react";
import type { VRM } from "@pixiv/three-vrm";
import { CreatureMotion, type ConversationState } from "./CreatureMotion";
import { motionPathFor, sharedMotionPathsFor, type CreatureMotionFile } from "./motionData";
import { loadPrivateIdles, PrivateIdles } from "./privateIdles";
import { loadHistory, MotionSelector, saveHistory } from "./motionSelector";
import { loadClipTuning, MotionDecisionLog } from "./motionDecisionLog";
import { clearActiveMotion, setActiveMotion } from "../clipReview/activeMotion";
import { onAppResync } from "@/app/chat/stream/appResync";
import { loadClipOverrides } from "../clipEdit/clipEdit";
import { AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT, parseClipTuningChanged } from "@/lib/avatarClipReview";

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

export function loadMotionFile(path: string): Promise<CreatureMotionFile | null> {
  let p = fileCache.get(path);
  if (!p) {
    p = fetch(path)
      .then(async (r) => {
        if (!r.ok && r.status !== 404) throw new Error(`motion file ${r.status}`);
        if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
        const file = (await r.json()) as CreatureMotionFile;
        const ok = file?.version === 3 && Array.isArray(file.clips) && file.clips.length
          && file.bind?.length === file.bones.length * 4
          && (file.rest === undefined || file.rest.length === file.bones.length * 4);
        return ok ? file : null;
      })
      // A model without a motion file stays "none"; a failed download is tried again.
      .catch(() => { fileCache.delete(path); return null; });
    fileCache.set(path, p);
  }
  return p;
}

/**
 * A model's own motion file (models/motion/<Model>.json), else the shared
 * models/motion/creature-humanoid.json (or a pack's older humanoid.json) when it
 * can be retargeted (TASK-3254). With neither, the model keeps the old
 * animation path.
 */
async function loadMotionFor(modelPath: string): Promise<{ file: CreatureMotionFile; retargeted: boolean } | null> {
  const own = motionPathFor(modelPath);
  const ownFile = own ? await loadMotionFile(own) : null;
  if (ownFile) return { file: ownFile, retargeted: false };
  for (const shared of sharedMotionPathsFor(modelPath)) {
    const sharedFile = await loadMotionFile(shared);
    if (sharedFile?.rest) return { file: sharedFile, retargeted: true };
  }
  return null;
}

/** Starts fetching the motion while the model itself is still loading, so the
 *  hidden model isn't left waiting for it. Repeat calls share one request. */
export function preloadMotion(modelPath: string): void {
  if (motionPathFor(modelPath)) void loadMotionFor(modelPath);
}

/** Longest a model stays hidden waiting for its motion file: 20 checks, about
 *  5 s. A missing file is known at once; this is for a stalled one. Counted in
 *  checks because a heavy model blocks the page for seconds while it loads, and
 *  that time must not use up the wait. */
const MOTION_CHECK_MS = 250;
const MOTION_CHECKS = 20;

/** Loads the motion that drives this model's body, if any (see loadMotionFor).
 *  `settled` turns true once it drives the body, there is none, or it is slow:
 *  until then the model stands in its arms-out bind pose. */
export function useCreatureMotion(vrm: VRM | undefined, modelPath: string): {
  motionRef: React.MutableRefObject<CreatureMotion | null>;
  ready: boolean;
  settled: boolean;
} {
  const ref = useRef<CreatureMotion | null>(null);
  const [ready, setReady] = useState(false);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!vrm || !motionPathFor(modelPath)) {
      queueMicrotask(() => setSettled(true));
      return undefined;
    }
    let waited = 0;
    const wait = (checksLeft: number) => {
      waited = window.setTimeout(() => (checksLeft > 1 ? wait(checksLeft - 1) : setSettled(true)), MOTION_CHECK_MS);
    };
    wait(MOTION_CHECKS);
    const controller = new AbortController();
    let cancelled = false;
    let created: CreatureMotion | null = null;
    // One selector per model (TASK-3590): its recent history survives a reload,
    // stored tuning applies to every choice, and each decision is logged.
    const log = new MotionDecisionLog(modelPath);
    const selector = new MotionSelector({ history: loadHistory(modelPath) });
    selector.onDecision = (d) => {
      log.add(d);
      saveHistory(modelPath, selector.recent);
    };
    const tuning = loadClipTuning(modelPath, controller.signal);
    // TASK-3655: the person's edited clips play instead of the originals.
    void loadClipOverrides(modelPath, controller.signal);
    loadMotionFor(modelPath).then(async (motion) => {
      if (cancelled) return;
      if (!motion) { clearTimeout(waited); setSettled(true); return; }
      for (const row of await tuning) selector.setTuning(row.clipId, row);
      if (cancelled) return;
      created = new CreatureMotion(vrm, motion.file, { retargeted: motion.retargeted, selector });
      ref.current = created;
      setActiveMotion({ modelPath, motion: created });
      setReady(true);
      clearTimeout(waited);
      setSettled(true);
      const origin = vrm.humanoid.getNormalizedBoneNode("hips")?.position.clone();
      void loadPrivateIdles(modelPath, controller.signal).then(pack => {
        if (cancelled || !created || !pack || !origin) return;
        try {
          created.privateIdles = new PrivateIdles(vrm, pack, selector, origin);
        } catch { /* A different rig keeps its normal motion. */ }
      });
    });
    // TASK-3589: a vote or undo in any window retunes this model's clips live;
    // after a reconnect or wake, reload every clip's tuning.
    const onTuning = (e: Event) => {
      const change = parseClipTuningChanged((e as CustomEvent).detail);
      if (change && change.modelPath === modelPath) selector.setTuning(change.clipId, change);
    };
    window.addEventListener(AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT, onTuning);
    const offResync = onAppResync(() => {
      void loadClipOverrides(modelPath, controller.signal);
      void loadClipTuning(modelPath, controller.signal).then((rows) => {
        if (!cancelled) for (const row of rows) selector.setTuning(row.clipId, row);
      });
    });
    return () => {
      window.removeEventListener(AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT, onTuning);
      offResync();
      controller.abort();
      clearTimeout(waited);
      cancelled = true;
      log.flush();
      clearActiveMotion(created);
      created?.dispose();
      if (ref.current === created) ref.current = null;
      setReady(false);
      setSettled(false);
    };
  }, [vrm, modelPath]);
  return { motionRef: ref, ready, settled };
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
