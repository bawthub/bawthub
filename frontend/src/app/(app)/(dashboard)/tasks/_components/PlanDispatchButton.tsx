"use client";

import { useState, useCallback } from "react";
import { GitBranch, Loader2, Check } from "lucide-react";
import { useChatStream } from "@/app/chat/stream/ChatStreamContext";
import { dispatchTaskMessage } from "@/app/tasks/dispatchTaskMessage";
import { buildDispatchRequestContent } from "@/app/tasks/taskDispatchPrompt";
import { admitChatCommand } from "@/app/tasks/admitChatCommand";
import { useBots } from "@/lib/useBots";
import { makeMessageId } from "@/app/chat/makeMessageId";
import { resolvedAuthorOr } from "@/app/chat/messageAuthor";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { useAppStore } from "@/app/useAppStore";
import { getClientOrigin } from "@/lib/agentOrigin";
import DispatchNoteDialog from "@/app/_components/DispatchNoteDialog";

interface PlanDispatchButtonProps {
  /** Bot slug to dispatch to */
  botId: string | null;
  /**
   * Called on click with the resolved origin, optional note, and optional bot override slug.
   * Return the system prompt and user-visible message.
   * May be async (e.g. to fetch project context or update task status before dispatch).
   */
  buildMessages: (origin: string, note?: string, botOverride?: string) =>
    | { systemPrompt: string; visibleMessage: string }
    | Promise<{ systemPrompt: string; visibleMessage: string }>;
  /** Called after the stream starts successfully */
  onDispatched?: () => void;
  /** Called on error so the caller can do cleanup (e.g. mark task as failed) */
  onError?: (error: string) => void;
  /** Called when dispatching state changes — lets parent disable sibling buttons */
  onDispatchingChange?: (dispatching: boolean) => void;
  /** Task short ID for the note dialog title */
  taskShortId?: string;
  label?: string;
  disabled?: boolean;
}

export default function PlanDispatchButton({
  botId,
  buildMessages,
  onDispatched,
  onError,
  onDispatchingChange,
  taskShortId,
  label = "Plan",
  disabled,
}: PlanDispatchButtonProps) {
  const chatStream = useChatStream();
  const { bots } = useBots();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(selectedUser);
  const [dispatching, setDispatching] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNoteDialog, setShowNoteDialog] = useState(false);

  const handleClick = useCallback(async (note?: string, botOverride?: string, clearContext?: boolean) => {
    const effectiveBotId = botOverride || botId;
    const dispatchUser = selectedUser?.trim();
    if (dispatching || sent || !dispatchUser) return;
    if (!effectiveBotId) {
      setError("Select an agent to plan with.");
      return;
    }

    setDispatching(true);
    onDispatchingChange?.(true);
    setError(null);

    try {
      // Reset bot context before dispatch if requested. Wait only for the
      // reset's admission: it is queued ahead of the dispatch, and a busy bot
      // can take minutes to finish it. Best-effort — a failure doesn't block.
      if (clearContext && effectiveBotId) {
        await admitChatCommand({ botId: effectiveBotId, userId: dispatchUser, content: "/new" });
      }

      const origin = getClientOrigin();

      const { systemPrompt, visibleMessage } = await buildMessages(origin, note, botOverride);

      console.info("[agents.dispatch] plan", { dispatchSource: "agents.plan", userId: dispatchUser, botId: effectiveBotId, botOverride: !!botOverride, clearContext: !!clearContext });

      const localUserMessageId = makeMessageId();
      const localTimestamp = new Date().toISOString();
      const userAuthor = resolvedAuthorOr("user", dispatchUser, viewerAuthor);

      await dispatchTaskMessage(chatStream, bots, {
        botId: effectiveBotId,
        userId: dispatchUser,
        isAgentBot: true,
        userMessage: {
          id: localUserMessageId,
          role: "user",
          content: visibleMessage,
          author: userAuthor,
          timestamp: localTimestamp,
        },
        requestMessages: [
          { role: "user", content: buildDispatchRequestContent(systemPrompt, note) },
        ],
        forwardFullMessageList: true,
        augmentMemory: false,
        extractMemory: false,
      });

      setSent(true);
      setTimeout(() => setSent(false), 4000);
      onDispatched?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Dispatch failed";
      setError(message);
      onError?.(message);
    } finally {
      setDispatching(false);
      onDispatchingChange?.(false);
    }
  }, [botId, dispatching, sent, selectedUser, viewerAuthor, chatStream, bots, buildMessages, onDispatched, onError, onDispatchingChange]);

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          if (e.shiftKey) {
            void handleClick("");
          } else {
            setShowNoteDialog(true);
          }
        }}
        disabled={!selectedUser || dispatching || sent || disabled}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-violet-400/35 bg-violet-500/15 px-3 text-caption font-semibold text-violet-200 transition-all hover:bg-violet-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300/60 disabled:opacity-30 disabled:cursor-not-allowed"
        title={!selectedUser ? "Select a user first" : "Shift+click to dispatch without note"}
      >
        {dispatching ? (
          <>
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Sending plan...
          </>
        ) : sent ? (
          <>
            <Check className="h-3.5 w-3.5 text-emerald-400" />
            Sent
          </>
        ) : (
          <>
            <GitBranch className="h-3.5 w-3.5" />
            {label}
          </>
        )}
      </button>
      {error && (
        <span className="text-caption text-red-400 truncate">{error}</span>
      )}
      {showNoteDialog && (
        <DispatchNoteDialog
          mode="plan"
          taskShortId={taskShortId ?? ""}
          dispatching={dispatching}
          defaultBotId={botId}
          onConfirm={(note, botOverride, clearContext) => {
            setShowNoteDialog(false);
            void handleClick(note, botOverride, clearContext);
          }}
          onCancel={() => setShowNoteDialog(false)}
        />
      )}
    </>
  );
}
