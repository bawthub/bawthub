import { useMemo } from "react";
import { useVoiceCallControls } from "../../voiceCallControls";
import { canonicalMessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { isAppNarrator } from "./narratorLine";
import { placeNarration } from "./placeNarration";

/** The transcript with Narrator's words placed, the line being said included.
 *  `afterCaller` is that line while it answers words that aren't in the chat. */
export function useNarration(bot: string, viewer: string, { all, rows, inFlight, hasMoreNewer }: {
  /** Every loaded message, the ones inside replies included. */
  all: readonly Message[];
  rows: Message[];
  inFlight: ReadonlySet<string>;
  hasMoreNewer: boolean;
}) {
  const { line, afterCaller } = useLiveNarration(bot, all);
  const live = afterCaller || hasMoreNewer ? null : line;
  const placed = useMemo(() => placeNarration(rows, { loaded: all, inFlight, viewer, live }), [rows, all, inFlight, viewer, live]);
  // Narrator lights its own words in its bubble, so no reply's are lit.
  const narrating = useVoiceCallControls((s) => !!s.voiceLine && !s.voiceLine.over);
  return { ...placed, narrating, afterCaller: live ? null : line };
}

/** The line Narrator is saying, until the chat has it, and whether it answers
 *  words of the caller's that aren't in the chat yet. Its own words are left
 *  out: only the bubble follows those. */
export function useLiveNarration(bot: string, messages: readonly Message[]): { line: Message | null; afterCaller: boolean } {
  const id = useVoiceCallControls((s) => (s.voiceLine?.bot === bot && s.voiceLine.text ? s.voiceLine.id : null));
  const tells = useVoiceCallControls((s) => s.voiceLine?.tells);
  const at = useVoiceCallControls((s) => s.voiceLine?.at);
  const afterCaller = useVoiceCallControls((s) => s.heardItems.some(({ item }) => s.voiceLine?.answers.includes(item)));
  const saved = !!id && messages.some((message) => message.id === id);
  return useMemo(() => ({
    line: id && !saved ? { id, role: "assistant" as const, content: "", timestamp: at, ...(tells ? { tellsMessageId: tells } : {}),
      ...(isAppNarrator(id) ? { author: canonicalMessageAuthor("system", "narrator") } : {}) } : null,
    afterCaller,
  }), [id, saved, at, tells, afterCaller]);
}
