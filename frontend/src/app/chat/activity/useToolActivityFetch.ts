/**
 * Tool-activity fetching — pulls persisted tool-call records from
 * `/api/chat/tool-calls` and maps them onto history messages, plus the
 * rate-limited live catch-up used while an agent turn is active.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 4).
 */
import { useCallback, useRef, useState, type RefObject } from "react";
import { mapToolEventsByHistoryMessages, type ToolActivityCall, type ToolCallEvent } from "./agentActivity";
import { ingestLlmResponsesFromEvents } from "./llmResponses";
import { ingestWorkersFromEvents } from "./workerHistory";
import { useChatStore, type Message } from "../useChatStore";
import { toolHostIds } from "../assistantFollowUps";
import { getCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { liveTurnMessages } from "../turns/liveTurns";
import { chatTrace } from "../chatDebug";

export interface UseToolActivityFetchArgs {
  selectedBot: string;
  selectedUser: string;
  /** Agent bots merge (SSE is the live source); non-agent bots replace the fetched messages' activity. */
  isAgentBotRef: RefObject<boolean>;
}

export interface ToolActivityFetchApi {
  fetchToolActivity: (
    historyMessages: Message[],
    includeUserFilter?: boolean,
    incremental?: boolean,
    extraMessageIds?: string[],
    /** Checked after the await; stale responses must not touch the store. */
    isCurrent?: () => boolean,
  ) => Promise<void>;
  /** Rate-limited reconcile from persisted records (SSE durability net). */
  catchUpLiveToolActivity: (reason: string, minGapMs?: number) => Promise<void>;
  isLoadingActivity: boolean;
  activityError: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The prompts to ask tool cards for: the loaded ones, and those a loaded reply
 * answers from an older page. Keep pending bot-wide turns out of a selected
 * thread; continuous view can hydrate their canonical bucket before their
 * message enters the current page. */
export function toolActivityMessageRefs(historyMessages: Message[], extraMessageIds: string[], selectedThread: boolean) {
  const loadedIds = new Set(historyMessages.map((message) => message.id));
  const replyIds = new Set(historyMessages.filter((message) => message.role !== "user").map((message) => message.id));
  const prompts = [...toolHostIds(historyMessages)].filter((id) => UUID_RE.test(id) && !replyIds.has(id));
  const pending = selectedThread ? [] : extraMessageIds.filter((id) => UUID_RE.test(id));
  const queryIds = Array.from(new Set([...prompts, ...pending]));
  return {
    queryIds,
    references: [...historyMessages, ...queryIds.filter((id) => !loadedIds.has(id)).map((id) => ({ id, role: "user" }))],
  };
}

/** Replace the activity of the messages just asked about. A background refresh
 * asks only for the latest page, so older messages still in the chat keep theirs
 * (TASK-4810). */
function replaceActivityOf(botId: string, asked: { id?: string }[], activity: Record<string, ToolActivityCall[]>) {
  const store = useChatStore.getState();
  const { messages, activityByMessageId } = store.getBotState(botId);
  const askedIds = new Set(asked.map((message) => message.id));
  const kept: Record<string, ToolActivityCall[]> = {};
  for (const id of toolHostIds(messages)) {
    if (!askedIds.has(id) && activityByMessageId[id]) kept[id] = activityByMessageId[id];
  }
  store.setActivity(botId, { ...kept, ...activity });
}

export function useToolActivityFetch({
  selectedBot,
  selectedUser,
  isAgentBotRef,
}: UseToolActivityFetchArgs): ToolActivityFetchApi {
  const [isLoadingActivity, setIsLoadingActivity] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const lastToolCatchupAtRef = useRef(0);

  const fetchToolActivity = useCallback(async (
    historyMessages: Message[],
    includeUserFilter = true,
    incremental = false,
    extraMessageIds: string[] = [],
    isCurrent: () => boolean = () => true,
  ) => {
    if (!selectedBot || (historyMessages.length === 0 && extraMessageIds.length === 0)) {
      if (!incremental) replaceActivityOf(selectedBot, [], {});
      setActivityError(null);
      return;
    }

    // Only real backend IDs are queryable; synthetic turn-log rows are display
    // anchors. Pending refs are bot-wide, so selected threads cannot fetch
    // foreign pending IDs. Continuous view may hydrate an unloaded trigger.
    const { queryIds: realUserMessageIds, references } = toolActivityMessageRefs(
      historyMessages, extraMessageIds, !!getCurrentDisplayedThread(selectedBot));

    if (!incremental) setIsLoadingActivity(true);
    setActivityError(null);
    try {
      const params = new URLSearchParams();
      params.set("botId", selectedBot);
      params.set("limit", "200");
      if (includeUserFilter && selectedUser) params.set("user_id", selectedUser);

      if (realUserMessageIds.length > 0) {
        // Real history: ask backend for exactly those message events.
        for (const id of realUserMessageIds) params.append("message_ids", id);
      } else {
        // Turn-log fallback: backend after/before filter is unreliable for this path.
        // Use since_hours and let the turn_id prefix mapper attach events client-side.
        // Backend caps since_hours at 168 (7 days).
        params.set("since_hours", "168");
      }

      const response = await fetch(`/api/chat/tool-calls?${params.toString()}`);
      if (!response.ok) {
        throw new Error("Failed to load tool activity");
      }
      const data = (await response.json()) as { events?: ToolCallEvent[] };
      if (!isCurrent()) return;
      // TASK-2110: response records hydrate before cards so dividers render once.
      ingestLlmResponsesFromEvents(data.events || []);
      // TASK-2169: persisted worker lifecycle hydrates the same store as live events.
      ingestWorkersFromEvents(selectedBot, data.events || []);
      const newActivity = mapToolEventsByHistoryMessages(data.events || [], references);
      if (incremental) {
        useChatStore.getState().mergeActivity(selectedBot, newActivity);
      } else {
        // For agent bots, merge rather than replace: live SSE activity for
        // the in-flight turn may not be persisted yet, and a full replace
        // would wipe it out.
        if (isAgentBotRef.current) {
          useChatStore.getState().mergeActivity(selectedBot, newActivity);
        } else {
          replaceActivityOf(selectedBot, references, newActivity);
        }
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error("Failed to fetch tool activity:", error);
      if (!incremental) {
        // A failed background refresh is not evidence that tools disappeared.
        // Keep the reader's existing cards; explicit scope loads clear their own state.
        setActivityError("Tool activity unavailable");
      }
    } finally {
      if (!incremental) setIsLoadingActivity(false);
    }
  }, [selectedBot, selectedUser, isAgentBotRef]);

  const catchUpLiveToolActivity = useCallback(async (reason: string, minGapMs = 0) => {
    if (!selectedBot) return;
    const now = Date.now();
    if (minGapMs > 0 && now - lastToolCatchupAtRef.current < minGapMs) return;
    lastToolCatchupAtRef.current = now;

    const botState = useChatStore.getState().getBotState(selectedBot);
    const currentMessages = botState.messages;
    const pendingMessageIds = Array.from(new Set(
      liveTurnMessages(selectedBot, getCurrentDisplayedThread(selectedBot)).values(),
    ));
    if (currentMessages.length === 0 && pendingMessageIds.length === 0) return;

    chatTrace("[ChatUI] Tool activity catch-up:", reason, "bot:", selectedBot);
    await fetchToolActivity(currentMessages, botState.historyUsesUserFilter, true, pendingMessageIds);
  }, [fetchToolActivity, selectedBot]);

  return { fetchToolActivity, catchUpLiveToolActivity, isLoadingActivity, activityError };
}
