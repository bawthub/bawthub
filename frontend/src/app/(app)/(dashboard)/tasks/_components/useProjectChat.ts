"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeHistoryPayload } from "@/app/chat/history/normalize";
import { makeMessageId } from "@/app/chat/makeMessageId";
import { resolvedAuthorOr } from "@/app/chat/messageAuthor";
import type { Message } from "@/app/chat/messageTypes";
import { useChatStreamActions } from "@/app/chat/stream/chatStreamActions";
import type { StartStreamParams } from "@/app/chat/stream/streamTypes";
import { usePublishDisplayedThread } from "@/app/chat/threads/currentDisplayedThread";
import { isFailedTurnStatus } from "@/app/chat/turns/failedTurnBots";
import { deduplicateMessages, sortMessages, useChatStore } from "@/app/chat/useChatStore";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import {
  buildProjectChatSystemMessage,
  type ProjectChatPromptProject,
} from "@/app/tasks/projectChatPrompt";
import { onAppEvent } from "@/lib/appEvents";
import { onAppResync } from "@/lib/appResync";
import { toEpochSeconds } from "@/lib/dates";
import { turnErrorText } from "@/lib/turnErrorText";
import { useAppStore } from "@/lib/useAppStore";
import { isAgentBot, useBotBySlug } from "@/lib/useBots";

type DeliveryOutcome = Parameters<NonNullable<StartStreamParams["onDelivery"]>>[0];

const PAGE_SIZE = 10;
const NO_MESSAGES: Message[] = [];

const secondsOf = (message: Message | undefined) =>
  message?.timestamp ? toEpochSeconds(message.timestamp) : null;

/** The loaded pages plus what the app stream has put in the chat store since.
 *  Store rows older than the first loaded page wait for their own page, so the
 *  list never has a hole in it. */
export function projectChatMessages(loaded: Message[], live: Message[], hasMore: boolean): Message[] {
  const oldest = hasMore ? secondsOf(loaded[0]) : null;
  const recent = oldest === null ? live : live.filter((message) => (secondsOf(message) ?? oldest) >= oldest);
  return sortMessages(deduplicateMessages([...recent, ...loaded]))
    .filter((message) => message.role === "user" || message.role === "assistant");
}

/**
 * A bot's shared chat, inside a project. Pages come from history when the
 * panel opens, on scroll-back and on a resync; every new message comes from the
 * chat store, which the app stream feeds.
 */
export function useProjectChat(project: ProjectChatPromptProject, botId: string | null) {
  const selectedUser = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(selectedUser);
  const { bot } = useBotBySlug(botId);
  const { startStream, clearStream } = useChatStreamActions();
  const live = useChatStore((s) => (botId ? s.bots[botId]?.messages : undefined)) ?? NO_MESSAGES;
  // This panel is a pane on the bot's continuous chat: without the claim, the
  // store skips its messages while another pane shows one of its threads.
  usePublishDisplayedThread(botId, null);

  const [loaded, setLoaded] = useState<Message[]>(NO_MESSAGES);
  const [hasMore, setHasMore] = useState(false);
  const [oldestTimestamp, setOldestTimestamp] = useState<number | null>(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped whenever the list is replaced, so a slower earlier read is dropped.
  const generation = useRef(0);
  const loadedRef = useRef(loaded);
  useEffect(() => { loadedRef.current = loaded; }, [loaded]);
  const systemMessage = useMemo(() => buildProjectChatSystemMessage(project), [project]);

  const fetchPage = useCallback(async (before?: number) => {
    const query = new URLSearchParams({
      botId: botId ?? "", user_id: selectedUser ?? "", limit: String(PAGE_SIZE),
      ...(before === undefined ? {} : { before: String(before) }),
    });
    const response = await fetch(`/api/chat/history?${query}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`History failed (${response.status})`);
    return normalizeHistoryPayload(await response.json());
  }, [botId, selectedUser]);

  const loadRecent = useCallback(async () => {
    const request = ++generation.current;
    setIsLoadingOlder(false);
    setIsLoadingHistory(true);
    try {
      const page = await fetchPage();
      if (generation.current !== request) return;
      // Pages already scrolled back to stay, unless messages were missed between them.
      const known = new Set(loadedRef.current.map((message) => message.id));
      if (page.messages.some((message) => known.has(message.id))) {
        setLoaded((prev) => deduplicateMessages([...prev, ...page.messages]));
      } else {
        setLoaded(page.messages);
        setHasMore(page.hasMore);
        setOldestTimestamp(page.oldestTimestamp ?? secondsOf(page.messages[0]));
      }
      setError(null);
    } catch (err) {
      if (generation.current === request) setError(err instanceof Error ? err.message : "Failed to load chat history");
    } finally {
      if (generation.current === request) setIsLoadingHistory(false);
    }
  }, [fetchPage]);

  useEffect(() => {
    // Deferred so the state writes live in a callback, not the effect body.
    queueMicrotask(() => {
      generation.current += 1;
      setLoaded(NO_MESSAGES);
      setHasMore(false);
      setOldestTimestamp(null);
      setIsLoadingHistory(false);
      setIsLoadingOlder(false);
      setError(null);
      if (botId && selectedUser) void loadRecent();
    });
    if (!botId || !selectedUser) return;
    return onAppResync(() => void loadRecent());
  }, [botId, selectedUser, loadRecent]);

  const loadOlderMessages = useCallback(async () => {
    if (!botId || !selectedUser || !hasMore || oldestTimestamp === null) return 0;
    const request = generation.current;
    setIsLoadingOlder(true);
    try {
      const page = await fetchPage(oldestTimestamp);
      if (generation.current !== request) return 0;
      setLoaded((prev) => [...page.messages, ...prev]);
      setHasMore(page.hasMore);
      setOldestTimestamp(page.oldestTimestamp ?? secondsOf(page.messages[0]) ?? oldestTimestamp);
      setError(null);
      return page.messages.length;
    } catch (err) {
      if (generation.current === request) setError(err instanceof Error ? err.message : "Failed to load older chat history");
      return 0;
    } finally {
      if (generation.current === request) setIsLoadingOlder(false);
    }
  }, [botId, selectedUser, hasMore, oldestTimestamp, fetchPage]);

  useEffect(() => {
    const offRemoved = onAppEvent("app:messages-removed", (detail) => {
      if (detail.bot_id !== botId) return;
      const gone = new Set(detail.message_ids);
      setLoaded((prev) => prev.filter((message) => !message.id || !gone.has(message.id)));
    });
    const offTurnComplete = onAppEvent("app:turn-complete", (detail) => {
      if (detail.bot_id !== botId || detail.user_id !== selectedUser || !isFailedTurnStatus(detail.status)) return;
      setError(turnErrorText(detail.error_text) || "The bot's turn failed");
    });
    return () => { offRemoved(); offTurnComplete(); };
  }, [botId, selectedUser]);

  /** True once the message was admitted or queued; false leaves the draft. */
  const sendMessage = useCallback(async (text: string) => {
    const content = text.trim();
    if (!content || !botId || !bot || !selectedUser) return false;
    const id = makeMessageId();
    const userMessage = {
      id, role: "user" as const, content,
      author: resolvedAuthorOr("user", selectedUser, viewerAuthor),
      timestamp: new Date().toISOString(),
    };
    setError(null);
    setIsSending(true);
    useChatStore.getState().upsertMessage(botId, userMessage);
    const outcome = await new Promise<DeliveryOutcome>((resolve) => {
      startStream({
        botId,
        userId: selectedUser,
        isAgentBot: isAgentBot(bot),
        userMessage,
        requestMessages: [{ role: "system", content: systemMessage }, { role: "user", content }],
        forwardFullMessageList: true,
        augmentMemory: true,
        onDelivery: resolve,
      }).catch((err: unknown) => resolve({ ok: false, error: err instanceof Error ? err.message : "Chat failed" }));
    });
    setIsSending(false);
    if (outcome.ok) return true;
    clearStream(isAgentBot(bot) ? id : botId);
    useChatStore.getState().removeMessage(botId, id);
    setError(outcome.error);
    return false;
  }, [botId, bot, selectedUser, viewerAuthor, startStream, clearStream, systemMessage]);

  const messages = useMemo(() => projectChatMessages(loaded, live, hasMore), [loaded, live, hasMore]);

  return {
    messages, isSending, isLoadingHistory, isLoadingOlder, hasMore, error, selectedUser,
    sendMessage, loadOlderMessages,
  };
}
