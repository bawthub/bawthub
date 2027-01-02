import { useMemo } from "react";
import { useVoiceCallControls } from "../../voiceCallControls";
import { canonicalMessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { isAppNarrator } from "./narratorLine";
import { placeNarration } from "./placeNarration";

/** The transcript with Narrator's words placed, the line being said included.
 *  `afterCaller` are the lines that answer words that aren't in the chat. */
export function useNarration(bot: string, viewer: string, { all, rows, inFlight, hasMoreNewer }: {
  /** Every loaded message, the ones inside replies included. */
  all: readonly Message[];
  rows: Message[];
  inFlight: ReadonlySet<string>;
  hasMoreNewer: boolean;
}) {
  const { inChat, afterCaller } = useLiveNarration(bot, all);
  const live = hasMoreNewer ? NO_LINES : inChat;
  const placed = useMemo(() => placeNarration(rows, { loaded: all, inFlight, viewer, live }), [rows, all, inFlight, viewer, live]);
  // Narrator lights its own words in its bubble, so no reply's are lit.
  const narrating = useVoiceCallControls((s) => !!s.voiceLine && !s.voiceLine.over);
  return { ...placed, narrating, afterCaller: hasMoreNewer ? [...inChat, ...afterCaller].slice(-1) : afterCaller };
}

const NO_LINES: Message[] = [];

/** What Narrator said and the chat doesn't have yet, oldest first: the lines that
 *  go in the chat, and those that answer words of the caller's that aren't in it
 *  yet. */
export function useLiveNarration(bot: string, messages: readonly Message[]): { inChat: Message[]; afterCaller: Message[] } {
  // A window that only watches the call gets a new copy with every word, so these
  // compare by value. The words being said change with each one, and are left out.
  const lines = useVoiceCallControls((s) => JSON.stringify([...s.saidLines, ...(s.voiceLine?.text ? [{ ...s.voiceLine, text: "" }] : [])]
    .filter((line) => line.bot === bot)
    .map(({ id, tells, at, text, answers }): WaitingLine => ({ id, tells, at, text, unsent: s.heardItems.some(({ item }) => answers.includes(item)) }))));
  return useMemo(() => {
    const waiting = (JSON.parse(lines) as WaitingLine[]).filter((line) => !messages.some(({ id }) => id === line.id));
    if (!waiting.length) return NOTHING;
    const shown = (unsent: boolean) => waiting.filter((line) => line.unsent === unsent).map(({ id, tells, at, text }): Message => ({
      id, role: "assistant", content: text, timestamp: at, interruptContentOffset: Infinity,
      ...(tells ? { tellsMessageId: tells } : {}),
      ...(isAppNarrator(id) ? { author: canonicalMessageAuthor("system", "narrator") } : {}),
    }));
    return { inChat: shown(false), afterCaller: shown(true) };
  }, [messages, lines]);
}

interface WaitingLine { id: string; tells?: string; at: number; text: string; unsent: boolean }

const NOTHING = { inChat: NO_LINES, afterCaller: NO_LINES };
