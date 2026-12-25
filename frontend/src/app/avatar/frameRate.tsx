import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import type { VRM } from "@pixiv/three-vrm";
import { Gauge } from "lucide-react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";

/** Draws a second; "full" is every refresh of the screen. */
export type FrameRate = "full" | "60" | "30";

/** A finger is the main pointer: phones and tablets, not touch laptops. */
const isTouchDevice = (): boolean =>
  typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

/**
 * The first choice is the default. Phones and tablets start at 30 (TASK-3904:
 * every draw costs battery, and 60 looked the same side by side) and have no
 * "full", which on a 120 Hz phone would cost twice as much again.
 */
export const frameRateChoices = (touch: boolean): readonly FrameRate[] =>
  touch ? ["30", "60"] : ["full", "60", "30"];

/** The saved choice, or this device's default when there is none it offers. */
export function resolveFrameRate(saved: unknown, touch: boolean): FrameRate {
  const choices = frameRateChoices(touch);
  return choices.find((c) => c === saved) ?? choices[0];
}

/** TASK-4008: kept in this browser, so each device has its own. */
const useFrameRateStore = create<{ choice: FrameRate | null; setChoice: (choice: FrameRate) => void }>()(
  persist(
    (set) => ({ choice: null, setChoice: (choice) => set({ choice }) }),
    { name: DEVICE_STORE_KEYS.avatarFrameRate, version: 1 },
  ),
);

export const useFrameRate = (): FrameRate =>
  resolveFrameRate(useFrameRateStore((s) => s.choice), isTouchDevice());

/** The Studio's row for it, under Other. */
export function FrameRateRow() {
  const value = useFrameRate();
  const setChoice = useFrameRateStore((s) => s.setChoice);
  const items = frameRateChoices(isTouchDevice()).map((key) => ({
    key,
    label: key === "full" ? "Full" : key,
    title: key === "full" ? "As fast as this screen refreshes" : `${key} frames a second`,
  }));
  return (
    <div className="flex items-center gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-1.5 min-h-12">
      <Gauge className="h-4 w-4 shrink-0 text-white/50" />
      <span className="flex-1 min-w-0">
        <span className="block text-caption text-white/85">Frames a second</span>
        <span className="block text-caption text-white/50">On this device only</span>
      </span>
      {/* 44px each, so neighbouring touch areas don't overlap. */}
      <div className="shrink-0 [&_[role=radio]]:min-w-11">
        <SegmentedControl label="Frames a second" items={items} value={value} onChange={setChoice} size="sm" />
      </div>
    </div>
  );
}

/**
 * Says, for each screen refresh, whether to draw. Keeps to its own schedule
 * rather than counting refreshes, so 60, 90 and 120 Hz screens all average
 * `fps`. Refresh times wobble by a millisecond or so; the slack stops a
 * slightly early one from being skipped.
 */
export function framePacer(fps: number): (now: number) => boolean {
  const interval = 1000 / fps, slack = 3;
  let due = -Infinity;
  return (now) => {
    if (now < due - slack) return false;
    // More than a frame behind (first call, hidden page): start afresh.
    due = now - due > interval ? now + interval : due + interval;
    return true;
  };
}

/**
 * Put inside a Canvas with frameloop="demand". Stops with the page hidden.
 * Draws with advance(), in the same refresh: invalidate() only draws on the
 * next one, which would halve the rate of a phone refreshing at 30 Hz (iOS Low
 * Power Mode).
 */
export function FrameRateTicker({ fps }: { fps: number }) {
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    const draw = framePacer(fps);
    let id = requestAnimationFrame(function tick(now) {
      id = requestAnimationFrame(tick);
      if (draw(now)) advance(now);
    });
    return () => cancelAnimationFrame(id);
  }, [fps, advance]);
  return null;
}

/**
 * vrm.update() for any frame rate. three-vrm's spring bones (ears, hair, tails)
 * lose speed per call, not per second, so fewer calls make them floppier. A
 * longer frame is split into steps of about 1/60 s; at 60 Hz and up this is a
 * plain vrm.update().
 */
export function updateVrm(vrm: Pick<VRM, "update" | "springBoneManager" | "materials">, delta: number): void {
  const steps = Math.min(4, Math.max(1, Math.round(delta * 60)));
  const step = delta / steps;
  vrm.update(step);
  if (steps === 1) return;
  for (let i = 1; i < steps; i++) vrm.springBoneManager?.update(step);
  // vrm.update() also advances moving textures; give them the rest of the time.
  for (const m of vrm.materials ?? []) (m as { update?: (dt: number) => void }).update?.(delta - step);
}
