/**
 * TASK-3044: per chat, the text of the call utterance whose live bubble is on
 * screen. Its canonical user message mounts in the live bubble's place, so it
 * skips its slide-in (nothing may move at the swap). The live bubble sets the
 * mark while it shows and clears it once it is gone, so the mark only ever
 * matches the message that replaces it in that same render.
 */
const marks = new Map<string, string>();
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function markCallLiveHandoff(bot: string, text: string): void {
  const t = norm(text);
  if (t) marks.set(bot, t);
  else marks.delete(bot);
}

export function clearCallLiveHandoff(bot: string): void {
  marks.delete(bot);
}

/** Read once, at the message's mount. */
export function isCallLiveHandoff(bot: string | null | undefined, content: string | null | undefined): boolean {
  const t = bot ? marks.get(bot) : undefined;
  return !!t && !!content && norm(content) === t;
}
