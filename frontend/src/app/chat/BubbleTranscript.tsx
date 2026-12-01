"use client";

/**
 * BubbleTranscript — lightweight, self-contained chat transcript (TASK-426).
 *
 * The "quick reply" bubble list, extracted from FloatingBotList's QuickBotChat
 * so every surface that wants a compact conversation view (avatar sidebar,
 * quick-reply popup, future embeds) shares ONE implementation instead of
 * re-deriving transcript state and re-styling bubbles.
 *
 * Deliberately NOT the full chat MessageList: no virtualizer, no tool-activity
 * rows, no pagination / deep-linking. Just user/assistant bubbles merged from
 * three sources, newest-last, auto-scrolled:
 *   1. recent history (GET /api/chat/history)
 *   2. the persistent chat store (useChatStore)
 *   3. in-flight streams (useChatStream)
 *
 * Self-contained: give it a bot slug, the signed-in user, and a palette; it
 * fetches history, merges live streams, commits finished streams back to the
 * store, and auto-scrolls. Input/compose is the caller's concern (the avatar
 * uses the shared StandaloneComposer below it).
 */

import React, {
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
} from "react";
import { bubbleStyle, type BotColorPalette } from "@/lib/botColorUtils";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { useChatStore, type Message } from "./useChatStore";
import { useChatStream } from "./stream/ChatStreamContext";
import { streamGateRefusal, upsertGateNotice } from "./stream/gateNotice";
import { normalizeHistoryPayload } from "./history/normalize";

const EMPTY_MESSAGES: Message[] = [];
const EMPTY_PARTIALS: Record<string, string> = {};
const POPUP_ASSISTANT_BUBBLE_DARKEN = 0.36;

function messageTimeMs(message: Message): number {
  const ts = message.timestamp;
  if (typeof ts === "number") return ts > 10_000_000_000 ? ts : ts * 1000;
  if (typeof ts === "string") {
    const parsed = new Date(ts).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Darken the palette-tinted assistant bubble so text stays legible on the
 *  translucent popup/sidebar backgrounds. */
function darkenAssistantBubbleStyle(style: CSSProperties): CSSProperties {
  const overlay = `linear-gradient(rgba(0,0,0,${POPUP_ASSISTANT_BUBBLE_DARKEN}), rgba(0,0,0,${POPUP_ASSISTANT_BUBBLE_DARKEN}))`;
  if (typeof style.background === "string") {
    return { ...style, background: `${overlay}, ${style.background}` };
  }
  if (typeof style.backgroundColor === "string") {
    const { backgroundColor, ...rest } = style;
    return { ...rest, background: `${overlay}, ${backgroundColor}` };
  }
  return style;
}

export interface BubbleTranscriptProps {
  botSlug: string;
  selectedUser: string | null;
  palette: BotColorPalette;
  /** Cap on rendered messages (newest kept). Default 30. */
  maxMessages?: number;
  /** Extra classes for the scroll container. */
  className?: string;
  /** Rendered when there are no messages and no error. */
  emptyState?: React.ReactNode;
}

export default function BubbleTranscript({
  botSlug,
  selectedUser,
  palette,
  maxMessages = 30,
  className,
  emptyState,
}: BubbleTranscriptProps): React.ReactElement {
  const chatStream = useChatStream();
  const [historyMessages, setHistoryMessages] = React.useState<Message[]>([]);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const committedStreamIdsRef = useRef<Set<string>>(new Set());
  const messages = useChatStore((s) => s.bots[botSlug]?.messages ?? EMPTY_MESSAGES);
  // Live agent-turn content arrives over the unified SSE stream into
  // partialResponseByUserMsgId (NOT the ChatStreamContext HTTP stream) — the
  // same channel the main chat's InFlightBubble reads via useInFlightTurn.
  // Without this the transcript only updates once a turn commits (TASK-426).
  const partials = useChatStore(
    (s) => s.bots[botSlug]?.partialResponseByUserMsgId ?? EMPTY_PARTIALS,
  );

  const botStreams = useMemo(
    () => Object.values(chatStream.streams).filter((stream) => stream.botId === botSlug),
    [chatStream.streams, botSlug],
  );
  const latestStream = useMemo(
    () => [...botStreams].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null,
    [botStreams],
  );

  const assistantBubbleStyle = useMemo(
    () => darkenAssistantBubbleStyle(bubbleStyle(palette, false)),
    [palette],
  );

  const { transcriptMessages, liveMessageIds } = useMemo(() => {
    const map = new Map<string, Message>();
    // Assistant messages whose content is still growing (HTTP stream or SSE
    // partial). Their html-card fences stay provisional until completion.
    const live = new Set<string>();
    const put = (message: Message) => {
      if ((message.role !== "user" && message.role !== "assistant") || !message.content.trim()) return;
      const key = message.id || `${message.role}:${message.timestamp ?? ""}:${message.content}`;
      map.set(key, message);
    };

    for (const message of historyMessages) put(message);
    for (const message of messages) put(message);
    const streamUserMsgIds = new Set<string>();
    for (const stream of botStreams) {
      streamUserMsgIds.add(stream.userMessageId);
      put(stream.userMessage);
      // Live content: prefer the HTTP-stream content, fall back to the
      // SSE-delivered partial (how agent bots stream).
      const partial = partials[stream.userMessageId];
      const liveContent = stream.content.trim()
        ? stream.content
        : partial ?? "";
      if (liveContent.trim()) {
        put({
          id: stream.assistantMessage.id,
          role: "assistant",
          content: liveContent,
          timestamp: stream.assistantMessage.timestamp,
        });
        if (stream.status === "streaming" || partial !== undefined) live.add(stream.assistantMessage.id);
      } else if (stream.status === "streaming") {
        put({
          id: `${stream.assistantMessage.id}:pending`,
          role: "assistant",
          content: "Thinking",
          timestamp: new Date(stream.startedAt).toISOString(),
        });
      }
    }
    // Partial responses for in-flight turns with no local context stream
    // (started elsewhere / resumed) — anchor just after their user message.
    for (const [umId, content] of Object.entries(partials)) {
      if (!content.trim() || streamUserMsgIds.has(umId)) continue;
      const userMsg = map.get(umId);
      const baseMs = userMsg ? messageTimeMs(userMsg) : 0;
      put({
        id: `${umId}:partial`,
        role: "assistant",
        content,
        timestamp: new Date(baseMs + 1).toISOString(),
      });
      live.add(`${umId}:partial`);
    }
    return {
      transcriptMessages: Array.from(map.values())
        .sort((a, b) => messageTimeMs(a) - messageTimeMs(b))
        .slice(-maxMessages),
      liveMessageIds: live,
    };
  }, [botStreams, historyMessages, messages, partials, maxMessages]);

  // Fetch recent history for this bot (scoped to the user, falling back to
  // unscoped) so the transcript isn't empty on first open.
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => setHistoryMessages([]));

    const fetchRecentMessages = async (includeUser: boolean) => {
      const params = new URLSearchParams({ botId: botSlug, limit: "20" });
      if (includeUser && selectedUser) params.set("user_id", selectedUser);
      const response = await fetch(`/api/chat/history?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) return [];
      return normalizeHistoryPayload(await response.json()).messages;
    };

    void (async () => {
      try {
        const scoped = await fetchRecentMessages(true);
        if (controller.signal.aborted) return;
        if (scoped.length > 0) {
          setHistoryMessages(scoped);
          return;
        }
        if (!selectedUser) return;
        const unscoped = await fetchRecentMessages(false);
        if (!controller.signal.aborted) setHistoryMessages(unscoped);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    })();

    return () => controller.abort();
  }, [botSlug, selectedUser]);

  // Auto-scroll to the newest bubble as content grows. Keyed on the tail
  // bubble's length too so it tracks live streaming (message count is stable
  // while a single bubble's content grows).
  const tailContentLength =
    transcriptMessages[transcriptMessages.length - 1]?.content.length ?? 0;
  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [transcriptMessages.length, tailContentLength]);

  // Commit finished streams into the store so the transcript survives after the
  // stream entry is cleared. Idempotent (keyed by message id).
  useEffect(() => {
    for (const stream of botStreams) {
      if (stream.status === "streaming") continue;
      if (committedStreamIdsRef.current.has(stream.assistantMessageId)) continue;
      committedStreamIdsRef.current.add(stream.assistantMessageId);

      const refusal = streamGateRefusal(stream);
      if (refusal) {
        upsertGateNotice(botSlug, stream.userMessageId, refusal);
        continue;
      }
      if (stream.status === "error" && stream.error) {
        useChatStore.getState().upsertMessage(botSlug, {
          id: `error-${stream.userMessageId}`,
          role: "assistant",
          content: `Error: ${stream.error}`,
          timestamp: new Date().toISOString(),
        });
        continue;
      }

      if (stream.content.trim()) {
        const userMs = new Date(stream.userMessage.timestamp).getTime();
        const timestamp = Number.isFinite(userMs)
          ? new Date(userMs + 1).toISOString()
          : stream.assistantMessage.timestamp;
        useChatStore.getState().upsertMessage(botSlug, {
          id: stream.assistantMessage.id,
          role: "assistant",
          content: stream.content,
          timestamp,
        });
      }
    }
  }, [botSlug, botStreams]);

  // A freeze refusal shows only as the plain gate notice, never as a raw error.
  const streamError = latestStream?.status === "error" && !streamGateRefusal(latestStream) ? latestStream.error : null;
  const isEmpty = transcriptMessages.length === 0 && !streamError;

  if (isEmpty && emptyState) {
    return (
      <div ref={transcriptRef} className={className}>
        {emptyState}
      </div>
    );
  }

  return (
    <div
      ref={transcriptRef}
      className={`flex flex-col gap-2.5 overflow-y-auto scrollbar-none ${className ?? ""}`}
    >
      {transcriptMessages.map((message) => {
        const isUser = message.role === "user";
        return (
          <div
            key={message.id || `${message.role}:${message.timestamp ?? ""}:${message.content}`}
            className={`flex ${isUser ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`max-w-[90%] break-words rounded-lg px-3.5 py-2.5 ${
                isUser
                  ? "whitespace-pre-wrap border border-cyan-200/22 bg-cyan-500/[0.18] text-cyan-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_8px_18px_rgba(2,6,23,0.16)]"
                  : "text-white"
              }`}
              style={isUser ? undefined : assistantBubbleStyle}
            >
              {isUser ? (
                message.content
              ) : (
                <RichMarkdown content={message.content} htmlCards="inline" streaming={Boolean(message.id && liveMessageIds.has(message.id))} className="text-body leading-6" />
              )}
            </div>
          </div>
        );
      })}
      {streamError && (
        <div className="flex justify-start">
          <div className="max-w-[90%] whitespace-pre-wrap rounded-lg border border-rose-300/20 bg-rose-400/12 px-3.5 py-2.5 text-rose-100">
            {streamError}
          </div>
        </div>
      )}
    </div>
  );
}
