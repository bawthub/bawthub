import { useEffect, useMemo, useRef, useState } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { onAppResync } from "@/lib/appResync";
import { useChatStream } from "../stream/ChatStreamContext";
import { useStreamingBotIds } from "../stream/useStreamingBotIds";
import { useFailedTurnBots } from "../turns/failedTurnBots";
import { useActiveBotStream } from "../useMessageStreamState";
import { useChatStore, type Message } from "../useChatStore";
import { normalizeHistoryPayload } from "../history/normalize";
import { isPrivateSession } from "../threads/privateSessions";
import { fetchTurnLogsOnceReachable } from "../stream/recoverDroppedAgentReply";
import { isPendingTurn, terminalTurnStatus } from "../turnLogs";
import { composeQuickTranscript, finishedReply, startedPrompt } from "./quickTranscript";

const EMPTY_MESSAGES: Message[] = [];

/** One bot's recent messages and running turn, as Quick reply shows them. */
export function useQuickReplyMessages(slug: string, selectedUser: string) {
  const { streams } = useChatStream();
  const [historyMessages, setHistoryMessages] = useState<Message[]>([]);
  const committedStreamIdsRef = useRef<Set<string>>(new Set());
  const messages = useChatStore((s) => s.bots[slug]?.messages ?? EMPTY_MESSAGES);
  // Same lifecycle sources as the bot rail (TASK-1742): local streams, refresh
  // hydration and SSE turn_start/turn_complete from any client. Agent sends
  // are usually queued, so the local stream ends at the queue receipt and the
  // turn itself only shows up here and in `live`.
  const busy = useStreamingBotIds().has(slug);
  const failed = useFailedTurnBots((s) => Boolean(s.failed[slug]));
  const live = useActiveBotStream(slug);
  // Rows of turns that start or end while this is open, straight from their
  // events: the chat store skips them when a pane shows another conversation.
  const [turnRows, setTurnRows] = useState<Message[]>([]);

  const botStreams = useMemo(
    () => Object.values(streams).filter((stream) => stream.botId === slug),
    [streams, slug],
  );
  const latestStream = useMemo(
    () => [...botStreams].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null,
    [botStreams],
  );
  // A send from this popup still in flight (admitting or streaming locally).
  const isStreaming = botStreams.some((stream) => stream.status === "streaming" || stream.status === "admitting");
  const running = busy || isStreaming;
  const liveContent = live.isStreaming ? live.content : "";

  useEffect(() => {
    const add = (row: Message | null, whole: boolean) => {
      if (!row) return;
      // A repeated event can lack the text; it never replaces the row it had.
      setTurnRows((rows) => rows.some((known) => known.id === row.id)
        ? whole ? rows.map((known) => (known.id === row.id ? row : known)) : rows
        : [...rows, row]);
    };
    const offStart = onAppEvent("app:turn-announced", (event) => {
      if (event.bot_id !== slug || isPrivateSession(event.session_id)) return;
      add(startedPrompt(event), true);
    });
    const offEnd = onAppEvent("app:turn-complete", (event) => {
      if (event.bot_id !== slug || isPrivateSession(event.session_id)) return;
      const bot = useChatStore.getState().getBotState(slug);
      const partial = bot.partialResponseByUserMsgId[bot.turnToMessageId[event.turn_id] ?? ""] ?? "";
      add(finishedReply(event, partial), Boolean(event.response_text?.trim()));
    });
    return () => { offStart(); offEnd(); };
  }, [slug]);

  const { transcriptMessages, liveMessageIds } = useMemo(
    () => composeQuickTranscript({ slug, historyMessages, messages, turnRows, botStreams, busy, liveContent }),
    [botStreams, historyMessages, messages, turnRows, busy, liveContent, slug],
  );

  // Read on open, and again only when the app stream lost events (app:resync).
  useEffect(() => {
    let controller = new AbortController();

    const fetchRecentMessages = async (includeUser: boolean, signal: AbortSignal) => {
      const params = new URLSearchParams({ botId: slug, limit: "20" });
      if (includeUser && selectedUser) params.set("user_id", selectedUser);
      const response = await fetch(`/api/chat/history?${params.toString()}`, {
        cache: "no-store",
        signal,
      });
      if (!response.ok) return [];
      return normalizeHistoryPayload(await response.json()).messages;
    };

    const load = async () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        let rows = await fetchRecentMessages(true, signal);
        if (!rows.length && selectedUser && !signal.aborted) rows = await fetchRecentMessages(false, signal);
        // A failed read keeps what is on screen.
        if (rows.length && !signal.aborted) setHistoryMessages(rows);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.warn("[quick reply] history read failed", { botId: slug, error: err });
      }
    };

    void load();
    const offResync = onAppResync(({ reason }) => { if (reason !== "connect") void load(); });
    return () => { offResync(); controller.abort(); };
  }, [slug, selectedUser]);

  useEffect(() => {
    for (const stream of botStreams) {
      // Still in flight: an agent send sits in "admitting" before it streams.
      if (stream.status === "streaming" || stream.status === "admitting") continue;
      if (committedStreamIdsRef.current.has(stream.assistantMessageId)) continue;
      committedStreamIdsRef.current.add(stream.assistantMessageId);

      if (stream.status === "error" && stream.error) {
        const params = new URLSearchParams({ bot_id: slug, limit: "10" });
        if (selectedUser) params.set("user_id", selectedUser);
        // The turn may have outlived its connection. Its own events, or the
        // history read on reconnect, then bring the reply.
        void fetchTurnLogsOnceReachable(params).then((turns) => {
          const turn = turns?.find((row) => row.trigger_message_id === stream.userMessageId);
          if (turn && (isPendingTurn(turn) || terminalTurnStatus(turn) === "completed")) return;
          useChatStore.getState().upsertMessage(slug, {
            id: `error-${stream.userMessageId}`,
            role: "assistant",
            content: `Error: ${stream.error}`,
            timestamp: new Date().toISOString(),
          });
        });
        continue;
      }

      if (stream.content.trim()) {
        const userMs = new Date(stream.userMessage.timestamp).getTime();
        const timestamp = Number.isFinite(userMs)
          ? new Date(userMs + 1).toISOString()
          : stream.assistantMessage.timestamp;
        useChatStore.getState().upsertMessage(slug, {
          id: stream.assistantMessage.id,
          role: "assistant",
          content: stream.content,
          timestamp,
        });
      }
    }
  }, [slug, selectedUser, botStreams]);

  return { transcriptMessages, liveMessageIds, latestStream, isStreaming, running, failed };
}
