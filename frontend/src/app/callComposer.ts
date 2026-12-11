/**
 * TASK-2990: in a call, what the caller says lives in the call bot's
 * composer, the same box typing and dictation use, with one owner at a time
 * (see the bawthub skill's voice-input reference).
 *
 * - Words still being heard sit in one composing region of the draft,
 *   replaced in place. The region is found by its offset and exact text; if
 *   the caller changed it, the region ends there and their edit wins.
 * - With review on, the finished utterance is committed into the draft once
 *   and the server's own review is cancelled, so the server never sends it.
 *   The composer's countdown sends the draft through the call; Edit stops the
 *   countdown, and later utterances keep committing into the same draft.
 * - With review off, the server sends each utterance itself; the region only
 *   previews it and is removed when the server takes it.
 */
import { joinWord } from "./dictation/dictationText";
import { getChatDraft, useChatUiStore } from "./chat/useChatUiStore";
import { useVoiceCallControls } from "./voiceCallControls";

interface Region {
  bot: string;
  start: number;
  /** Exactly what this module last wrote at `start`. */
  piece: string;
}

/** Words of the current utterance the caller already took (sent, cleared or edited). */
let taken = 0;
let lastHeard = "";
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean);

interface Review {
  bot: string;
  timer: ReturnType<typeof setTimeout> | null;
  /** The draft before this review's first utterance, and the draft as we last left it. */
  base: string;
  written: string;
}

let region: Region | null = null;
let review: Review | null = null;
/** After Edit: utterances keep going into the draft without a countdown. */
let held = false;

const setDraft = (bot: string, text: string) => useChatUiStore.getState().setDraft(bot, text);

/** Puts the utterance's untaken words of [heard] in the composing region; returns the new draft. */
function writeRegion(bot: string, heard: string): string {
  let draft = getChatDraft(bot);
  if (region && (region.bot !== bot || draft.slice(region.start, region.start + region.piece.length) !== region.piece)) {
    // The caller sent, cleared or edited our words: they're theirs now.
    region = null;
    taken = words(lastHeard).length;
  }
  lastHeard = heard;
  const text = words(heard).slice(taken).join(" ");
  const start = region?.start ?? draft.length;
  const oldLen = region?.piece.length ?? 0;
  const piece = text ? joinWord(draft.slice(0, start).slice(-1), text) : "";
  draft = draft.slice(0, start) + piece + draft.slice(start + oldLen);
  region = piece ? { bot, start, piece } : null;
  if (piece || oldLen) setDraft(bot, draft);
  return draft;
}

/** Live words of the current utterance ("" when it ends or is dropped). */
export function callComposerLive(bot: string | null, live: string) {
  if (!bot) {
    region = null;
    return;
  }
  writeRegion(bot, live.trim());
  if (!live.trim()) endUtterance();
}

function endUtterance() {
  taken = 0;
  lastHeard = "";
}

/**
 * The server finished an utterance and is holding it for review. Commit it
 * into the draft and start (or keep) the composer's countdown; the caller
 * then tells the server to drop its copy.
 */
export function callComposerFinal(bot: string, text: string, seconds: number) {
  const before = region ? null : getChatDraft(bot);
  const draft = writeRegion(bot, text.trim());
  region = null; // Committed: the draft owns these words now.
  endUtterance();
  if (held) return;
  if (!review || review.bot !== bot) review = { bot, timer: null, base: before ?? draftWithout(draft, text), written: draft };
  review.written = draft;
  if (review.timer) clearTimeout(review.timer);
  const deadline = Date.now() + seconds * 1000;
  useVoiceCallControls.getState().setPendingSubmit({ text: draft, seconds, deadline });
  review.timer = setTimeout(() => void callComposerSend(), seconds * 1000);
}

function draftWithout(draft: string, text: string): string {
  const t = text.trim();
  return draft.endsWith(t) ? draft.slice(0, draft.length - t.length).trimEnd() : draft;
}

function endReview() {
  if (review?.timer) clearTimeout(review.timer);
  review = null;
  useVoiceCallControls.getState().setPendingSubmit(null);
}

/** Send now (or the countdown ran out): the draft goes through the call. */
export function callComposerSend(): boolean {
  const bot = review?.bot ?? useVoiceCallControls.getState().controls?.callBot;
  endReview();
  held = false;
  if (!bot) return false;
  // Words still being heard stay in the composer; they aren't finished yet.
  const draft = getChatDraft(bot);
  const live = region && region.bot === bot && draft.slice(region.start, region.start + region.piece.length) === region.piece ? region : null;
  const text = (live ? draft.slice(0, live.start) + draft.slice(live.start + live.piece.length) : draft).trim();
  const controls = useVoiceCallControls.getState().controls;
  if (!text || !controls?.sendText(text)) return false;
  setDraft(bot, live ? live.piece.trim() : "");
  if (live) region = { bot, start: 0, piece: live.piece.trim() };
  return true;
}

/** Edit: stop the countdown; later utterances join the same draft until it is sent or cleared. */
export function callComposerEdit() {
  endReview();
  held = true;
}

/** Cancel: drop this review's words, unless the caller already changed the draft. */
export function callComposerCancel() {
  const r = review;
  endReview();
  if (r && getChatDraft(r.bot) === r.written) setDraft(r.bot, r.base);
}

/** The draft was sent or emptied by the caller: a held review is over. */
export function callComposerDraftChanged(bot: string, draft: string) {
  if (draft.trim() || useVoiceCallControls.getState().controls?.callBot !== bot) return;
  held = false;
  if (review?.bot === bot) endReview();
}

export function resetCallComposer() {
  if (review?.timer) clearTimeout(review.timer);
  region = null;
  review = null;
  held = false;
  endUtterance();
}

/** Mirror the live call transcript into the composer; returns the unsubscribe. */
export function startCallComposer(): () => void {
  const offLive = useVoiceCallControls.subscribe((s, prev) => {
    const bot = s.controls?.callBot ?? null;
    const prevBot = prev.controls?.callBot ?? null;
    if (bot !== prevBot && !bot) {
      // The call ended: leave words where they are, as the caller's draft.
      resetCallComposer();
      return;
    }
    if (s.liveUserText !== prev.liveUserText) callComposerLive(bot, s.liveUserText);
  });
  const offDraft = useChatUiStore.subscribe((s) => {
    const bot = useVoiceCallControls.getState().controls?.callBot;
    if (bot) callComposerDraftChanged(bot, s.byBot[bot]?.draft ?? "");
  });
  return () => {
    offLive();
    offDraft();
    resetCallComposer();
  };
}
