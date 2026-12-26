/**
 * TASK-3657: records the viewer's model every frame (see motionRecorder) and
 * saves the last 10 s as a feedback item bots can fetch.
 */
import { readJson } from "@/lib/apiClient";
import { useEffect } from "react";
import { useFrame } from "@react-three/fiber";
import type { VRM } from "@pixiv/three-vrm";
import { frameDrivers, motionRecorder, RECORD_SECONDS, type MotionRecordingDump } from "./motionRecorder";
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { getActiveMotion } from "./clipReview/activeMotion";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { BUILD_ID } from "@/lib/buildId";

declare global {
  interface Window {
    /** The last 10 s of motion, decoded (for Playwright and the console). */
    __MOTION_RECORDING__?: () => MotionRecordingDump;
    /** Save the last 10 s as a feedback item; resolves to its id. */
    __SAVE_MOTION_RECORDING__?: (note?: string) => Promise<string>;
  }
}

/** Record `vrm` every frame. Call after every other frame hook on the model. */
export function useMotionRecorder(vrm: VRM, modelPath: string): void {
  useEffect(() => {
    motionRecorder.attach(vrm, modelPath);
    return () => motionRecorder.detach(modelPath);
  }, [vrm, modelPath]);
  useFrame(() => motionRecorder.capture(frameDrivers));
  useSaveMotionHotkey();
}

function surface(): Record<string, unknown> {
  return {
    kind: DESKTOP_AVATAR ? "desktop-overlay" : "browser",
    build: BUILD_ID,
    page: window.location.pathname + window.location.search,
    userAgent: navigator.userAgent,
    viewport: [window.innerWidth, window.innerHeight],
    devicePixelRatio: window.devicePixelRatio,
  };
}

export function currentMotionRecording(): MotionRecordingDump {
  return motionRecorder.dump(surface());
}

/** Upload the last 10 s and file it as a feedback item. Resolves to the item id. */
export async function saveMotionRecording(note = ""): Promise<string> {
  const recording = currentMotionRecording();
  if (!recording.frames) throw new Error("Nothing recorded yet: the avatar isn't moving.");
  const now = getActiveMotion()?.motion.nowPlaying() ?? null;
  const res = await fetch("/api/feedback/motion-recordings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      text: note.trim() || `Motion recording, last ${RECORD_SECONDS} s${now ? ` (${now.label})` : ""}`,
      page: window.location.pathname,
      clip: now ? { clipId: now.clipId, label: now.label, slot: now.slot } : null,
      recording,
    }),
  });
  const body = await readJson<{ item?: { id: string } }>(res, "Saving the recording failed");
  if (!body.item) throw new Error("Saving the recording failed");
  return body.item.id;
}

/** Keyboard shortcut for "Save last 10 s". */
export const SAVE_MOTION_HOTKEY = "Alt+Shift+S";

/** "Save last 10 s" from a button or the hotkey: saves and says how it went. */
export function saveMotionRecordingFromUi(): void {
  const busy = notify.info(`Saving the last ${RECORD_SECONDS} s of motion…`);
  saveMotionRecording().then(
    (id) => { notify.dismiss(busy); notify.success(`Saved the last ${RECORD_SECONDS} s of motion as feedback ${id}. Give a bot that id.`); },
    (err) => { notify.dismiss(busy); notifyRequestFailure(err, "Saving the recording failed"); },
  );
}

/** Alt+Shift+S saves the last 10 s while the avatar is on screen. */
export function useSaveMotionHotkey(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyS") {
        e.preventDefault();
        saveMotionRecordingFromUi();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

if (typeof window !== "undefined") {
  window.__MOTION_RECORDING__ = currentMotionRecording;
  window.__SAVE_MOTION_RECORDING__ = saveMotionRecording;
}
