/**
 * TASK-4094: words a call has heard and not sent. When only the send keyword
 * sends, a message can build up for minutes, so it must outlive the page: the
 * window running the call saves it as it grows. What a reload or a closed window
 * leaves behind goes in the bot's message box once: at the next page load, or
 * in another window of this browser that was showing the call.
 */
import { appendToDraft } from "./chat/appendToDraft";
import { notify } from "@/lib/notifications/notify";
import { takeEndKeyword } from "./spokenKeyword";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { useVoiceCallControls } from "./voiceCallControls";

/** Both the saved words and the lock its window holds while it runs a call. */
const KEY = DEVICE_PREF_KEYS.callUnsentWords;
/** Words can wait for an upload in "waiting_llm" (TASK-4209); the live line clears when they go out. */
const UNSENT_PHASES = new Set(["listening", "captured", "review", "waiting_llm"]);

type CallState = ReturnType<typeof useVoiceCallControls.getState>;

/** Everything heard since the last message, in a call whose phase is `phase`. */
export function wordsNotSent(s: Pick<CallState, "pendingSubmit" | "liveUserText">, phase: string): string {
  return s.pendingSubmit?.text.trim() || (UNSENT_PHASES.has(phase) ? s.liveUserText.trim() : "");
}

/** The caller's words this window must keep: they wait for the send keyword, the connection (TASK-4199) or an upload (TASK-4209). */
const keepsLiveWords = (s: CallState, c: CallState["controls"]) =>
  s.sendOnKeyword || !!c?.reconnecting || c?.conversationPhase === "waiting_llm";

/** What the caller said that no message carries yet; "" when nothing waits. */
export function unsentCallWords(s: CallState): string {
  if (s.pendingSubmit?.text.trim()) return s.pendingSubmit.text.trim();
  if (!keepsLiveWords(s, s.controls)) return "";
  const words = wordsNotSent(s, s.controls?.conversationPhase ?? "");
  return s.sendOnKeyword ? takeEndKeyword(words, s.sendKeyword).text : words;
}

/** Save them while this window runs a call. Returns the stop. */
export function keepUnsentCallWords(): () => void {
  let saved = "";
  let release: (() => void) | undefined;
  let stopped = false;
  // Another tab opening now must not take the words of a live call.
  void globalThis.navigator?.locks?.request(KEY, () => (stopped ? undefined : new Promise<void>((done) => { release = done; })));
  const save = (s: CallState) => {
    // A private conversation is never saved.
    const bot = s.callThread || !keepsLiveWords(s, s.localControls) ? null : s.localControls?.callBot;
    const text = bot ? unsentCallWords(s) : "";
    if (text === saved) return;
    saved = text;
    writeDevicePreference(KEY, text ? JSON.stringify({ bot, text }) : null);
  };
  const off = useVoiceCallControls.subscribe(save);
  save(useVoiceCallControls.getState());
  return () => {
    stopped = true;
    off();
    release?.();
  };
}

function takeSavedWords(): void {
  const raw = readDevicePreference(KEY);
  if (!raw) return;
  writeDevicePreference(KEY, null);
  try {
    const { bot, text } = JSON.parse(raw) as { bot?: unknown; text?: unknown };
    if (typeof bot !== "string" || typeof text !== "string" || !text) return;
    appendToDraft(bot, text);
    notify.info("Your call ended before your last words were sent. They're in the message box.", { source: "voice" });
  } catch { /* not something this file wrote */ }
}

/** Put the words of a call whose window is gone in that bot's message box. */
export function recoverUnsentCallWords(): void {
  const locks = globalThis.navigator?.locks;
  if (!locks) return takeSavedWords();
  void locks.request(KEY, { ifAvailable: true }, (lock) => { if (lock) takeSavedWords(); });
}

// Once every module it calls has loaded.
if (typeof window !== "undefined") setTimeout(recoverUnsentCallWords);
