/**
 * Tells the voice server which bot the user is chatting with here, so the
 * desktop avatar moves to it (TASK-3504). It goes over the call windows
 * connection because that one is always open: a chat's voice connection exists
 * only for a bot whose replies are read aloud (TASK-3949).
 */
import { useEffect } from "react";

/** Only fresh input counts, so a tab in the background never moves the avatar. */
const FRESH_MS = 15_000;
/** The same bot is repeated at most this often. */
const REPEAT_MS = 5_000;

/** Chats on this page; the last one was opened or written to last. */
let chats: { bot: string }[] = [];
let inputAt = 0;
let said = { bot: "", at: 0 };
let send: ((bot: string) => void) | null = null;

function tell(): void {
  const now = Date.now();
  const bot = chats.at(-1)?.bot;
  if (!send || !bot || now - inputAt > FRESH_MS) return;
  if (bot === said.bot && now - said.at < REPEAT_MS) return;
  said = { bot, at: now };
  send(bot);
}

/** A chat with `bot` is on this page. Returns its close. */
export function chatOpened(bot: string): () => void {
  const mine = { bot };
  chats.push(mine);
  tell();
  return () => { chats = chats.filter((chat) => chat !== mine); };
}

export function useBotInUse(bot: string): void {
  useEffect(() => (bot ? chatOpened(bot) : undefined), [bot]);
}

/** A message to `bot` is being sent from this page. */
export function noteBotMessaged(bot: string): void {
  inputAt = Date.now();
  chats = [...chats.filter((chat) => chat.bot !== bot), ...chats.filter((chat) => chat.bot === bot)];
  tell();
}

/** The user touched or typed on this page. */
export function noteInput(): void {
  inputAt = Date.now();
  tell();
}

/** Report through `to` until the returned stop is called. */
export function reportBotInUse(to: (bot: string) => void): () => void {
  send = to;
  window.addEventListener("pointerdown", noteInput, { passive: true, capture: true });
  window.addEventListener("keydown", noteInput, { capture: true });
  return () => {
    if (send === to) send = null;
    window.removeEventListener("pointerdown", noteInput, { capture: true });
    window.removeEventListener("keydown", noteInput, { capture: true });
  };
}
