"use client";

import { useState, useCallback } from "react";
import { GitBranch, Loader2, Check } from "lucide-react";
import { useAppStore } from "@/lib/useAppStore";
import DispatchNoteDialog from "@/app/_components/DispatchNoteDialog";

export type PlanDispatch = (input: { botId: string; userId: string; note?: string; clearContext: boolean }) => Promise<void>;

interface PlanDispatchButtonProps {
  /** Bot slug to dispatch to */
  botId: string | null;
  /** Send the plan request; reject with the reason when it wasn't sent. */
  dispatch: PlanDispatch;
  /** Called when dispatching state changes — lets parent disable sibling buttons */
  onDispatchingChange?: (dispatching: boolean) => void;
  /** Task short ID for the note dialog title */
  taskShortId?: string;
  label?: string;
  disabled?: boolean;
}

export default function PlanDispatchButton({
  botId,
  dispatch,
  onDispatchingChange,
  taskShortId,
  label = "Plan",
  disabled,
}: PlanDispatchButtonProps) {
  const selectedUser = useAppStore((s) => s.selectedUser);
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
      await dispatch({ botId: effectiveBotId, userId: dispatchUser, note, clearContext: !!clearContext });
      setSent(true);
      setTimeout(() => setSent(false), 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Dispatch failed");
    } finally {
      setDispatching(false);
      onDispatchingChange?.(false);
    }
  }, [botId, dispatching, sent, selectedUser, dispatch, onDispatchingChange]);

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
