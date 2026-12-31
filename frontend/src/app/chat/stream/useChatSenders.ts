"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { notify } from "@/lib/notifications/notify";
import {
  conversationChangedFilesQueryKey,
  markConversationChangedFilesCommitted,
} from "../changedFiles/api";
import type { ChangedFilesSummary } from "../changedFiles/types";
import { useQueryClient } from "@tanstack/react-query";
import { useChatStore } from "../useChatStore";
import { useMirrorRef } from "../useMirrorRef";
import type { UseSendMessageArgs } from "./useSendMessage";
import { useSendMessage } from "./useSendMessage";
import { useResumeTurn } from "../turns/useResumeTurn";
import { useLatestCallback } from "../useLatestCallback";
import { registerQueuedEditSender } from "../queuedEdit";
import { useSideChats } from "../sideChat/sideChatStore";
import { composerSubmitMode, resolveSteerCaps } from "./steerCaps";

const EMPTY_TURN_IDS: string[] = [];

interface UseChatSendersArgs extends Omit<
  UseSendMessageArgs,
  "sessionId" | "steerTurnId" | "canSteer" | "steerFallbackCaps" | "onNewConversation"
> {
  sessionId: string | null;
  agentBackend?: string | null;
  /** The bot's `/v1/bots` steer caps hint; absent on older llm-bawt. */
  steerCapabilities?: unknown;
  /** TASK-3888: the side chat's own session, attachments and draft. */
  side: Pick<UseSendMessageArgs, "sessionId" | "imageAttach" | "setInputValue">;
}

const ignoreLoading = () => {};

export function useChatSenders({
  sessionId,
  agentBackend,
  steerCapabilities,
  side,
  ...common
}: UseChatSendersArgs) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  // A side pane changes conversation without the address changing.
  const sentFromLocation = `${pathname}?${searchParams.toString()}#${sessionId ?? ""}`;
  const latestLocationRef = useMirrorRef(sentFromLocation);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const onNewConversation = () => {
    // A queued /new can start after this pane has unmounted. Its captured
    // location would still match, but it no longer owns the current route.
    if (!mountedRef.current || !sessionId || latestLocationRef.current !== sentFromLocation) return;
    const params = new URLSearchParams(searchParams);
    params.delete("message");
    const query = params.toString();
    router.push(`/chat/${encodeURIComponent(common.selectedBot)}${query ? `?${query}` : ""}`);
  };
  const botTurnIds = useChatStore(
    (state) => state.activeTurnsByBot[common.selectedBot] ?? EMPTY_TURN_IDS,
  );
  // Main only ever steers Main.
  const sideTurns = useSideChats((state) => state.sideTurns);
  const activeTurnIds = botTurnIds.filter((id) => !sideTurns[id]);
  // TASK-1243: the bot's caps hint picks the label only. Every agent send
  // looks up the active run and its own caps decide (the profile can change
  // mid-run); the hint applies only to a run that reports no caps.
  const hintCaps = resolveSteerCaps(steerCapabilities, agentBackend);
  const submitMode = composerSubmitMode({
    isAgentBot: common.isAgentBot, canSteer: hintCaps.has("next"), activeTurnCount: activeTurnIds.length,
  });
  const steerTurnId = submitMode === "steer" ? activeTurnIds[0] : null;

  const send = useSendMessage({
    ...common,
    onNewConversation,
    sessionId,
    steerTurnId,
    canSteer: true,
    steerFallbackCaps: hintCaps,
  });
  const sendContinuous = useSendMessage({
    ...common,
    onNewConversation,
    sessionId: null,
    steerTurnId: null,
    canSteer: false,
  });
  const sendSide = useSendMessage({
    ...common,
    ...side,
    lane: "side",
    canSteer: false,
    setIsLoading: ignoreLoading,
  });
  // Stable identities: the composer and live-turn overlays are memoized and
  // must not re-render on every streamed token just because these close over
  // stream state (TASK-1339).
  const resumeTurn = useLatestCallback(useResumeTurn(common));
  const stableSend = useLatestCallback(send);
  const stableSendContinuous = useLatestCallback(sendContinuous);
  const stableSendSide = useLatestCallback(sendSide);
  // TASK-4093: an edited queued message goes out as this chat's own send would.
  useEffect(() => registerQueuedEditSender(common.selectedBot, stableSend), [common.selectedBot, stableSend]);
  /** Advance the durable commit boundary and refresh the aggregate. */
  const acknowledgeChangedFiles = useCallback(async (
    summary: ChangedFilesSummary,
    resolvedSessionId: string | null = sessionId,
  ) => {
    const turnIds = summary.turn_ids?.length
      ? summary.turn_ids
      : summary.turn_id
        ? [summary.turn_id]
        : [];
    try {
      await markConversationChangedFilesCommitted({
        botId: common.selectedBot,
        userId: common.selectedUser,
        sessionId: resolvedSessionId,
        turnIds,
      });
      await queryClient.invalidateQueries({
        queryKey: conversationChangedFilesQueryKey(
          common.selectedBot,
          common.selectedUser,
          null,
        ).slice(0, 3),
      });
    } catch (error: unknown) {
      console.error("[ChatUI] Changed-files acknowledgement failed", error);
      notify.error("The uncommitted aggregate couldn't be cleared.", {
        dedupeKey: "scoped-commit-ack-error",
      });
      throw error;
    }
  }, [common.selectedBot, common.selectedUser, queryClient, sessionId]);

  /** Send an already-reviewed commit prompt, then acknowledge the scope. */
  const executeCommitChangedFiles = useCallback(async (
    summary: ChangedFilesSummary,
    resolvedSessionId: string | null,
    prompt: string,
  ) => {
    try {
      await stableSend(prompt);
    } catch (error: unknown) {
      console.error("[ChatUI] Failed to send scoped commit request", error);
      notify.error("Couldn't send the Commit request. Nothing was cleared.", {
        dedupeKey: "scoped-commit-prompt-error",
      });
      throw error;
    }
    await acknowledgeChangedFiles(summary, resolvedSessionId ?? sessionId);
  }, [acknowledgeChangedFiles, sessionId, stableSend]);

  return {
    send: stableSend,
    sendContinuous: stableSendContinuous,
    sendSide: stableSendSide,
    executeCommitChangedFiles,
    acknowledgeChangedFiles,
    submitMode,
    resumeTurn,
  };
}
