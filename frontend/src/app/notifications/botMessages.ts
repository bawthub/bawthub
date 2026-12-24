/**
 * TASK-3897: the "Bot messages" switch, per device: whether bot-to-bot pills
 * show over the top bar. While an avatar is on screen it reads off by itself;
 * switching it by hand then lasts until the avatar closes. The saved choice is
 * only written with no avatar up, so it always comes back afterwards.
 */
import { useEffect, useSyncExternalStore } from "react";

export const BOT_MESSAGES_KEY = "bawthub-bot-messages";
const listeners = new Set<() => void>();
let avatars = 0;
/** The choice made by hand while an avatar is up, or null. */
let withAvatar: boolean | null = null;

function storage(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

function change(apply: () => void): void {
  const before = botMessagesOn();
  apply();
  if (botMessagesOn() !== before) for (const fn of listeners) fn();
}

export function botMessagesOn(): boolean {
  if (avatars > 0) return withAvatar ?? false;
  return storage()?.getItem(BOT_MESSAGES_KEY) !== "off";
}

export function setBotMessages(on: boolean): void {
  change(() => {
    if (avatars > 0) withAvatar = on;
    else if (on) storage()?.removeItem(BOT_MESSAGES_KEY);
    else storage()?.setItem(BOT_MESSAGES_KEY, "off");
  });
}

/** An avatar came on screen; call the result when it leaves. */
export function avatarShown(): () => void {
  change(() => { avatars++; });
  let gone = false;
  return () => {
    if (gone) return;
    gone = true;
    change(() => { if (--avatars === 0) withAvatar = null; });
  };
}

export function useAvatarShown(visible: boolean): void {
  useEffect(() => (visible ? avatarShown() : undefined), [visible]);
}

export function subscribeBotMessages(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useBotMessages(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribeBotMessages, botMessagesOn, () => true);
  return [on, setBotMessages];
}
