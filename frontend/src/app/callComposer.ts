/**
 * TASK-2990: what the caller says in a call, and the hand-off to the composer.
 *
 * Live words and the review countdown show on the call bar itself, on any
 * page; the server holds each finished utterance for review and sends it when
 * the countdown runs out. Edit is the one hand-off: it stops the countdown and
 * puts the words in the call bot's composer (the caller opens that chat). From
 * then on, each finished utterance joins the same draft instead of being sent
 * on its own, until the caller sends or clears the draft, or the call ends.
 * Exactly one owner at a time: the server before Edit, the composer after.
 */
import { callBox } from "./callBox";
import { appendToDraft } from "./chat/appendToDraft";
import { queuedEditHears, queuedEditHearsDropped } from "./chat/queuedEdit";
import { getChatDraft, useChatUiStore } from "./chat/useChatUiStore";
import { create } from "zustand";
import { unsentCallWords } from "./callUnsentWords";
import { takeEndKeyword } from "./spokenKeyword";
import { useVoiceCallControls } from "./voiceCallControls";

/** The bot whose composer owns the caller's words after Edit, or null. */
let held: string | null = null;
/** The same, for the call bar to show that speech is going into a draft. */
export const useCallComposerHeld = create<{ bot: string | null }>(() => ({ bot: null }));
function setHeld(bot: string | null) {
  held = bot;
  if (useCallComposerHeld.getState().bot !== bot) useCallComposerHeld.setState({ bot });
}

/** True while the composer owns the caller's words for [bot]. */
export function callComposerHolds(bot: string | null | undefined): boolean {
  return !!bot && held === bot;
}

/**
 * The server finished an utterance and is holding it for review. After Edit
 * it joins the draft and the caller drops the server's copy (returns true);
 * otherwise the bar shows the server's review as usual (returns false).
 */
export function callComposerFinal(bot: string, text: string): boolean {
  if (queuedEditHears(bot, text)) return true; // TASK-4093: an open queued message takes them
  if (held !== bot) return false;
  const { sendOnKeyword, sendKeyword } = useVoiceCallControls.getState();
  // TASK-4094: the keyword sends the draft too, once the caller of this has
  // dropped the server's copy of the utterance.
  const said = sendOnKeyword ? takeEndKeyword(text, sendKeyword) : { text, matched: false };
  appendToDraft(callBox(bot), said.text);
  if (said.matched) queueMicrotask(() => void callComposerSendDraft());
  return true;
}

/** The voice cleanup threw words away as noise; a lone keyword still counts. */
export function callComposerHearsDropped(bot: string, text: string): boolean {
  if (queuedEditHearsDropped(bot, text)) return true;
  const { sendOnKeyword, sendKeyword } = useVoiceCallControls.getState();
  return sendOnKeyword && held === bot && takeEndKeyword(text, sendKeyword).matched && callComposerFinal(bot, text);
}

/** Edit: stop the countdown and move the reviewed words into the bot's composer. */
export function callComposerEdit(): string | null {
  const state = useVoiceCallControls.getState();
  const controls = state.controls;
  const pending = state.pendingSubmit;
  const bot = controls?.callBot;
  if (!controls || !bot || !pending || !controls.cancelPending()) return null;
  appendToDraft(callBox(bot), pending.text);
  setHeld(bot);
  return bot;
}

/** The draft was sent or emptied: the next utterance goes back to review. */
export function callComposerDraftChanged(bot: string, draft: string) {
  if (held === bot && !draft.trim()) setHeld(null);
}

export function resetCallComposer() {
  setHeld(null);
}

/** Ends the hand-off when the call ends or the draft empties; returns the unsubscribe. */
export function startCallComposer(): () => void {
  const offCall = useVoiceCallControls.subscribe((s, prev) => {
    if ((s.controls?.callBot ?? null) !== (prev.controls?.callBot ?? null)) resetCallComposer();
  });
  const offDraft = useChatUiStore.subscribe((s) => {
    if (held) callComposerDraftChanged(held, s.byBot[callBox(held)]?.draft ?? "");
  });
  return () => {
    offCall();
    offDraft();
    resetCallComposer();
  };
}

/** Send the held draft through the call. */
function callComposerSendDraft(): boolean {
  const bot = held;
  const controls = useVoiceCallControls.getState().controls;
  const box = bot ? callBox(bot) : "";
  const text = getChatDraft(box).trim();
  if (!bot || !text || !controls?.sendText(text)) return false;
  useChatUiStore.getState().setDraft(box, "");
  return true;
}

/**
 * TASK-3074: the call ended while an utterance was in review, or still building
 * up to the send keyword (TASK-4094). The socket closes before anything can
 * send it, so the words would be lost; keep them as a draft in the call bot's
 * composer instead (the server is told to drop its copy, so nothing is sent twice).
 */
export function callComposerKeepOnHangUp(): string | null {
  const state = useVoiceCallControls.getState();
  const text = unsentCallWords(state);
  const bot = state.controls?.callBot;
  if (!bot || !text) return null;
  if (state.pendingSubmit) state.controls?.cancelPending();
  else state.controls?.startOver();
  state.setPendingSubmit(null);
  state.clearLiveUserText();
  callComposerTakeBack(bot, text);
  return bot;
}

/** Words that never went out: into the message box of the call's conversation, or `box` (TASK-4239). */
export function callComposerTakeBack(bot: string, text: string, box = callBox(bot)): void {
  if (!queuedEditHears(bot, text, { finish: false })) appendToDraft(box, text);
}
