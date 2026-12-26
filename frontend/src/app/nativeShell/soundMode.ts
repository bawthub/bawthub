/**
 * TASK-2966: the phone's sound mode in the app (normal, vibrate, silent) and
 * whether earbuds, a car or a headset are connected. Call chimes follow it:
 * sounds normally or into a headset, vibrations on vibrate, nothing on silent.
 * (Read-aloud on silent is refused by the app's playback lock itself.)
 * In a browser or an older app nothing is known and chimes stay sounds.
 */
import { hasCapability, onShellEvent, shellCall, type ShellInfo } from "@/lib/nativeShell";

export type Ringer = "normal" | "vibrate" | "silent";

export interface SoundModeState {
  ringer: Ringer;
  privateOutput: boolean;
}

let state: SoundModeState | null = null;

function accept(d: unknown): void {
  const v = d as Partial<SoundModeState> | null;
  if (v?.ringer !== "normal" && v?.ringer !== "vibrate" && v?.ringer !== "silent") return;
  state = { ringer: v.ringer, privateOutput: Boolean(v.privateOutput) };
}

/** Starts following the app's sound mode; returns the cleanup. */
export function watchSoundMode(info: ShellInfo | null): () => void {
  if (!hasCapability(info, "soundMode")) return () => {};
  const off = onShellEvent("soundMode", accept);
  void shellCall("soundMode").then(accept).catch(() => {});
  return () => {
    off();
    state = null;
  };
}

export type ChimeOutput = "sound" | "haptic" | "none";

/** How a call chime plays right now. */
export function chimeOutput(s: SoundModeState | null = state): ChimeOutput {
  if (!s || s.privateOutput || s.ringer === "normal") return "sound";
  return s.ringer === "vibrate" ? "haptic" : "none";
}

/** Test hook. */
export function setSoundModeForTests(s: SoundModeState | null): void {
  state = s;
}
