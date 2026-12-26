/**
 * TASK-3897: the "Bot messages" switch, per device: whether bot-to-bot pills
 * show over the top bar. While an avatar or a full-screen page is up it reads off
 * by itself; switching it by hand then lasts until that closes. The saved choice
 * is only written with neither up, so it always comes back afterwards.
 */
import { useEffect, useSyncExternalStore } from "react";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const listeners = new Set<() => void>();
let quiet = 0;
/** The choice made by hand while something keeps them quiet, or null. */
let byHand: boolean | null = null;

function change(apply: () => void): void {
  const before = botMessagesOn();
  apply();
  if (botMessagesOn() !== before) for (const fn of listeners) fn();
}

export function botMessagesOn(): boolean {
  if (quiet > 0) return byHand ?? false;
  return readDevicePreference(DEVICE_PREF_KEYS.botMessages) !== "off";
}

export function setBotMessages(on: boolean): void {
  change(() => {
    if (quiet > 0) byHand = on;
    else writeDevicePreference(DEVICE_PREF_KEYS.botMessages, on ? null : "off");
  });
}

/** Something that wants the screen to itself came up; call the result when it leaves. */
export function quietBotMessages(): () => void {
  change(() => { quiet++; });
  let gone = false;
  return () => {
    if (gone) return;
    gone = true;
    change(() => { if (--quiet === 0) byHand = null; });
  };
}

export function useQuietBotMessages(quietly: boolean): void {
  useEffect(() => (quietly ? quietBotMessages() : undefined), [quietly]);
}

export function subscribeBotMessages(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useBotMessages(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribeBotMessages, botMessagesOn, () => true);
  return [on, setBotMessages];
}
