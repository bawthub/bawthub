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
import { joinWord } from "./dictation/dictationText";
import { getChatDraft, useChatUiStore } from "./chat/useChatUiStore";
import { create } from "zustand";
import { useVoiceCallControls } from "./voiceCallControls";

/** The bot whose composer owns the caller's words after Edit, or null. */
let held: string | null = null;
/** The same, for the call bar to show that speech is going into a draft. */
export const useCallComposerHeld = create<{ bot: string | null }>(() => ({ bot: null }));
function setHeld(bot: string | null) {
  held = bot;
  if (useCallComposerHeld.getState().bot !== bot) useCallComposerHeld.setState({ bot });
}

const setDraft = (bot: string, text: string) => useChatUiStore.getState().setDraft(bot, text);

function appendToDraft(bot: string, text: string) {
  const t = text.trim();
  if (!t) return;
  const draft = getChatDraft(bot);
  setDraft(bot, draft + joinWord(draft.slice(-1), t));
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
  if (held !== bot) return false;
  appendToDraft(bot, text);
  return true;
}

/** Edit: stop the countdown and move the reviewed words into the bot's composer. */
export function callComposerEdit(): string | null {
  const state = useVoiceCallControls.getState();
  const controls = state.controls;
  const pending = state.pendingSubmit;
  const bot = controls?.callBot;
  if (!controls || !bot || !pending || !controls.cancelPending()) return null;
  appendToDraft(bot, pending.text);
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
    if (held) callComposerDraftChanged(held, s.byBot[held]?.draft ?? "");
  });
  return () => {
    offCall();
    offDraft();
    resetCallComposer();
  };
}

/** Send the held draft through the call (from the bar, on any page). */
export function callComposerSendDraft(): boolean {
  const bot = held;
  const controls = useVoiceCallControls.getState().controls;
  const text = bot ? getChatDraft(bot).trim() : "";
  if (!bot || !text || !controls?.sendText(text)) return false;
  setDraft(bot, "");
  return true;
}

/** Clear the held draft: speech goes back to review. */
export function callComposerClearDraft() {
  if (held) setDraft(held, "");
}

/**
 * TASK-3074: the caller hung up while an utterance was in review. The socket
 * closes before the countdown can send it, so the words would be lost; keep
 * them as a draft in the call bot's composer instead (the server is told to
 * drop its copy, so nothing is sent twice).
 */
export function callComposerKeepOnHangUp(): string | null {
  const state = useVoiceCallControls.getState();
  const pending = state.pendingSubmit;
  const bot = state.controls?.callBot;
  if (!bot || !pending?.text.trim()) return null;
  state.controls?.cancelPending();
  state.setPendingSubmit(null);
  appendToDraft(bot, pending.text);
  return bot;
}
