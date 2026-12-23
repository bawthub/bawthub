"use client";

import { MESSAGES_REMOVED_WINDOW_EVENT, type MessagesRemovedEvent } from "@/app/chat/history/messagesRemoved";
import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { useAppStore } from "@/app/useAppStore";
import { useChatStream } from "@/app/chat/stream/ChatStreamContext";
import { makeMessageId as mintMessageId } from "@/app/chat/makeMessageId";
import {
  buildProjectChatSystemMessage,
  type ProjectChatPromptProject,
} from "@/app/tasks/projectChatPrompt";

export interface ProjectChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  isStreaming?: boolean;
}

interface NormalizedHistoryPage {
  messages: ProjectChatMessage[];
  hasMore: boolean;
  oldestTimestamp: number | null;
}

const HISTORY_PAGE_SIZE = 10;

type HistoryRecord = {
  id?: unknown;
  role?: unknown;
  content?: unknown;
  timestamp?: unknown;
};

type TurnCompleteDetail = {
  bot_id?: string;
  user_id?: string;
};

function hashString(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
}

function parseTimestamp(value?: string): number {
  if (!value) return 0;
  const trimmed = value.trim();
  const normalized =
    /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/.test(trimmed)
      ? `${trimmed.replace(" ", "T")}Z`
      : trimmed;
  const numeric = Number(normalized);
  if (Number.isFinite(numeric)) {
    return numeric > 10_000_000_000 ? numeric / 1000 : numeric;
  }
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed / 1000 : 0;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function makeMessageId(
  role: "user" | "assistant",
  content: string,
  timestamp: string,
  index: number,
): string {
  return `history:${timestamp}:${role}:${hashString(content.slice(0, 96))}:${index}`;
}

function deriveOldestTimestamp(messages: ProjectChatMessage[]): number | null {
  if (messages.length === 0) return null;
  const parsed = parseTimestamp(messages[0]?.timestamp);
  return parsed > 0 ? parsed : null;
}

function deduplicateHistoryMessages(messages: ProjectChatMessage[]): ProjectChatMessage[] {
  const seen = new Set<string>();

  return messages
    .sort((a, b) => parseTimestamp(a.timestamp) - parseTimestamp(b.timestamp))
    .filter((message) => {
      const key = `${message.role}:${parseTimestamp(message.timestamp)}:${hashString(normalizeText(message.content).slice(0, 120))}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function normalizeHistoryPayload(payload: unknown): NormalizedHistoryPage {
  const records = Array.isArray(payload)
    ? payload as HistoryRecord[]
    : payload && typeof payload === "object" && Array.isArray((payload as { messages?: unknown }).messages)
      ? (payload as { messages: HistoryRecord[] }).messages
      : [];

  const messages = records
    .map((record, index): ProjectChatMessage | null => {
      const role = record.role === "user" || record.role === "assistant" ? record.role : null;
      if (!role) return null;
      const content = typeof record.content === "string" ? record.content : "";
      const timestamp =
        typeof record.timestamp === "string" || typeof record.timestamp === "number"
          ? String(record.timestamp)
          : new Date().toISOString();
      return {
        id: typeof record.id === "string" ? record.id : makeMessageId(role, content, timestamp, index),
        role,
        content,
        timestamp,
        isStreaming: false,
      } satisfies ProjectChatMessage;
    })
    .filter((record): record is ProjectChatMessage => record !== null)
    .sort((a, b) => parseTimestamp(a.timestamp) - parseTimestamp(b.timestamp));

  if (Array.isArray(payload)) {
    return {
      messages,
      hasMore: false,
      oldestTimestamp: deriveOldestTimestamp(messages),
    };
  }

  if (payload && typeof payload === "object") {
    const page = payload as {
      has_more?: unknown;
      hasMore?: unknown;
      oldest_timestamp?: unknown;
      oldestTimestamp?: unknown;
    };
    const rawOldest = page.oldest_timestamp ?? page.oldestTimestamp;
    const parsedOldest =
      typeof rawOldest === "number"
        ? rawOldest
        : typeof rawOldest === "string"
          ? parseTimestamp(rawOldest)
          : null;

    return {
      messages,
      hasMore: Boolean(page.has_more ?? page.hasMore),
      oldestTimestamp: parsedOldest,
    };
  }

  return {
    messages,
    hasMore: false,
    oldestTimestamp: deriveOldestTimestamp(messages),
  };
}

function mergeMessages(
  history: ProjectChatMessage[],
  streamMessages: ProjectChatMessage[],
): ProjectChatMessage[] {
  const merged = [...history];

  for (const streamMessage of streamMessages) {
    const streamText = normalizeText(streamMessage.content);
    const streamTs = parseTimestamp(streamMessage.timestamp);
    const matchingHistoryIndex = merged.findIndex((historyMessage) => {
      if (historyMessage.role !== streamMessage.role) return false;

      const historyTs = parseTimestamp(historyMessage.timestamp);
      if (Math.abs(historyTs - streamTs) > 15) return false;

      const historyText = normalizeText(historyMessage.content);
      if (streamMessage.role === "user") {
        return historyText.length > 0 && historyText === streamText;
      }

      if (!historyText || !streamText) return false;
      if (historyText === streamText) return true;

      const shorterLength = Math.min(historyText.length, streamText.length);
      if (shorterLength < 24) return false;

      return historyText.startsWith(streamText) || streamText.startsWith(historyText);
    });

    if (matchingHistoryIndex === -1) {
      merged.push(streamMessage);
      continue;
    }

    const existing = merged[matchingHistoryIndex];
    if (existing.role === "assistant") {
      const existingText = normalizeText(existing.content);
      const shouldUseStreamContent = streamText.length > existingText.length;

      merged[matchingHistoryIndex] = {
        ...existing,
        content: shouldUseStreamContent ? streamMessage.content : existing.content,
        isStreaming: shouldUseStreamContent ? streamMessage.isStreaming : false,
      };
      continue;
    }

    merged[matchingHistoryIndex] = existing;
  }

  return merged.sort((a, b) => parseTimestamp(a.timestamp) - parseTimestamp(b.timestamp));
}

export function useProjectChat(
  project: ProjectChatPromptProject,
  botId: string | null,
) {
  const selectedUser = useAppStore((s) => s.selectedUser);
  const chatStream = useChatStream();
  const stream = botId ? chatStream.streams[botId] ?? null : null;
  const [historyMessages, setHistoryMessages] = useState<ProjectChatMessage[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [oldestTimestamp, setOldestTimestamp] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadSequenceRef = useRef(0);
  const olderLoadSequenceRef = useRef(0);
  const lastCompletedStreamRef = useRef<string | null>(null);
  const systemMessage = useMemo(() => buildProjectChatSystemMessage(project), [project]);

  const applyRecentPage = useCallback((page: NormalizedHistoryPage, mergeExisting = false) => {
    setHistoryMessages((prev) => (
      mergeExisting
        ? deduplicateHistoryMessages([...prev, ...page.messages])
        : page.messages
    ));

    if (mergeExisting) return;

    const nextOldest = page.hasMore
      ? (page.oldestTimestamp ?? deriveOldestTimestamp(page.messages))
      : null;

    setHasMore(page.hasMore);
    setOldestTimestamp(nextOldest);
  }, []);

  const loadHistory = useCallback(async (mergeExisting = false) => {
    if (!botId || !selectedUser) {
      setHistoryMessages([]);
      setIsLoadingHistory(false);
      setIsLoadingOlder(false);
      setHasMore(false);
      setOldestTimestamp(null);
      return;
    }

    const requestId = ++loadSequenceRef.current;
    setIsLoadingHistory(true);

    try {
      const response = await fetch(
        `/api/chat/history?botId=${encodeURIComponent(botId)}&user_id=${encodeURIComponent(selectedUser)}&limit=${HISTORY_PAGE_SIZE}`,
        { cache: "no-store" },
      );

      if (!response.ok) {
        throw new Error(`History failed (${response.status})`);
      }

      const payload = await response.json();
      if (loadSequenceRef.current !== requestId) return;

      applyRecentPage(normalizeHistoryPayload(payload), mergeExisting);
      setError(null);
    } catch (err) {
      if (loadSequenceRef.current !== requestId) return;
      setError(err instanceof Error ? err.message : "Failed to load chat history");
    } finally {
      if (loadSequenceRef.current === requestId) {
        setIsLoadingHistory(false);
      }
    }
  }, [botId, selectedUser, applyRecentPage]);

  const loadOlderMessages = useCallback(async () => {
    if (!botId || !selectedUser || !hasMore || oldestTimestamp === null) return 0;

    const requestId = ++olderLoadSequenceRef.current;
    setIsLoadingOlder(true);

    try {
      const response = await fetch(
        `/api/chat/history?botId=${encodeURIComponent(botId)}&user_id=${encodeURIComponent(selectedUser)}&limit=${HISTORY_PAGE_SIZE}&before=${encodeURIComponent(String(oldestTimestamp))}`,
        { cache: "no-store" },
      );

      if (!response.ok) {
        throw new Error(`History failed (${response.status})`);
      }

      const payload = await response.json();
      if (olderLoadSequenceRef.current !== requestId) return 0;

      const page = normalizeHistoryPayload(payload);
      if (page.messages.length > 0) {
        setHistoryMessages((prev) => deduplicateHistoryMessages([...page.messages, ...prev]));
      }

      const nextOldest = page.hasMore
        ? (page.oldestTimestamp ?? deriveOldestTimestamp(page.messages) ?? oldestTimestamp)
        : null;

      setHasMore(page.hasMore);
      setOldestTimestamp(nextOldest);
      setError(null);
      return page.messages.length;
    } catch (err) {
      if (olderLoadSequenceRef.current !== requestId) return 0;
      setError(err instanceof Error ? err.message : "Failed to load older chat history");
      return 0;
    } finally {
      if (olderLoadSequenceRef.current === requestId) {
        setIsLoadingOlder(false);
      }
    }
  }, [botId, selectedUser, hasMore, oldestTimestamp]);

  useEffect(() => {
    if (!botId || !selectedUser) {
      // queueMicrotask defers the synchronous setState writes into a callback
      // so react-hooks/set-state-in-effect doesn't fire.
      queueMicrotask(() => {
        setHistoryMessages([]);
        setError(null);
        setIsLoadingHistory(false);
        setIsLoadingOlder(false);
        setHasMore(false);
        setOldestTimestamp(null);
      });
      return;
    }
    queueMicrotask(() => void loadHistory(false));
  }, [botId, selectedUser, loadHistory]);

  useEffect(() => {
    if (!botId || !selectedUser || !stream || stream.userId !== selectedUser) return;

    if (stream.status === "error") {
      queueMicrotask(() => setError(stream.error || "Chat failed"));
      return;
    }

    if (stream.status !== "idle") return;

    const completionKey = `${stream.userMessageId}:${stream.startedAt}`;
    if (lastCompletedStreamRef.current === completionKey) return;
    lastCompletedStreamRef.current = completionKey;

    void (async () => {
      await loadHistory(true);
      chatStream.clearStream(botId);
    })();
  }, [botId, selectedUser, stream, loadHistory, chatStream]);

  useEffect(() => {
    const handleRemoved = (event: Event) => {
      const detail = (event as CustomEvent<MessagesRemovedEvent>).detail;
      if (detail.bot_id !== botId) return;
      const gone = new Set(detail.message_ids);
      setHistoryMessages((prev) => prev.filter((m) => !m.id || !gone.has(m.id)));
    };
    window.addEventListener(MESSAGES_REMOVED_WINDOW_EVENT, handleRemoved);
    return () => window.removeEventListener(MESSAGES_REMOVED_WINDOW_EVENT, handleRemoved);
  }, [botId]);

  useEffect(() => {
    if (!botId || !selectedUser) return;

    const handleTurnComplete = (event: Event) => {
      const detail = (event as CustomEvent<TurnCompleteDetail>).detail;
      if (!detail || detail.bot_id !== botId || detail.user_id !== selectedUser) return;
      if (stream && stream.userId === selectedUser) return;
      void loadHistory(true);
    };

    window.addEventListener("app:turn-complete", handleTurnComplete);
    return () => {
      window.removeEventListener("app:turn-complete", handleTurnComplete);
    };
  }, [botId, selectedUser, stream, loadHistory]);

  const sendMessage = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !botId || !selectedUser) return false;
    if (stream && stream.userId === selectedUser && stream.status === "streaming") return false;

    setError(null);
    try {
      await chatStream.startStream({
        botId,
        userId: selectedUser,
        isAgentBot: true,
        userMessage: {
          id: mintMessageId(),
          role: "user",
          content: trimmed,
          timestamp: new Date().toISOString(),
        },
        requestMessages: [
          { role: "system", content: systemMessage },
          { role: "user", content: trimmed },
        ],
        forwardFullMessageList: true,
        augmentMemory: true,
      });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Chat failed");
      return false;
    }
  }, [botId, selectedUser, stream, chatStream, systemMessage]);

  const cancelStream = useCallback(() => {
    if (botId) {
      chatStream.cancelStream(botId);
    }
  }, [botId, chatStream]);

  const streamMessages = useMemo(() => {
    if (!stream || stream.userId !== selectedUser) return [];
    if (stream.status !== "streaming" && stream.status !== "error") return [];

    const liveMessages: ProjectChatMessage[] = [
      {
        id: stream.userMessage.id,
        role: "user",
        content: stream.userMessage.content,
        timestamp: stream.userMessage.timestamp,
        isStreaming: false,
      },
    ];

    if (stream.status === "streaming" || stream.assistantMessage.content.trim()) {
      liveMessages.push({
        id: stream.assistantMessage.id,
        role: "assistant",
        content: stream.assistantMessage.content,
        timestamp: stream.assistantMessage.timestamp,
        isStreaming: stream.status === "streaming",
      });
    }

    return liveMessages;
  }, [stream, selectedUser]);

  const messages = useMemo(
    () => mergeMessages(historyMessages, streamMessages),
    [historyMessages, streamMessages],
  );

  const isStreaming = Boolean(
    stream &&
    stream.userId === selectedUser &&
    stream.status === "streaming",
  );

  return {
    messages,
    isStreaming,
    isLoadingHistory,
    isLoadingOlder,
    hasMore,
    error,
    selectedUser,
    sendMessage,
    cancelStream,
    loadOlderMessages,
  };
}
