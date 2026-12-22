import { useState } from "react";
import { Bot, GitCommitHorizontal, Loader2 } from "lucide-react";
import DispatchNoteDialog from "@/app/_components/DispatchNoteDialog";
import { buildDecisionPrompt, buildDecisionRequest, type DecisionAction } from "./buildDecisionPrompt";
import WorkspaceCommitDialog from "./WorkspaceCommitDialog";
import { buildWorkspaceDelivery } from "./buildWorkspaceDelivery";
import type { WorkspaceFile, WorkspaceFileAttribution, WorkspaceGroup } from "../workspace/types";

export default function DecisionActionButton({
  action,
  group,
  fingerprint,
  files,
  attributionByKey,
  targetBotId,
  userId,
  taskId,
  compact = false,
}: {
  action: DecisionAction;
  group: WorkspaceGroup;
  fingerprint: string;
  files: WorkspaceFile[];
  attributionByKey: Record<string, WorkspaceFileAttribution>;
  targetBotId: string | null;
  userId: string;
  taskId?: string | null;
  /** Short visible label for sticky group headers; retain the full accessible name. */
  compact?: boolean;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogInput, setDialogInput] = useState(() => ({ action, group, fingerprint, files, attributionByKey, targetBotId, userId, taskId }));
  const [error, setError] = useState<string | null>(null);
  const [sentBotId, setSentBotId] = useState<string | null>(null);
  const label = action === "commit-bot" ? "Request commit of bot changes"
    : action === "commit-turn" ? "Request commit of this turn"
    : action === "commit-task" ? "Request commit of this task"
      : action === "commit-safe" ? "Request commit of safe changes"
        : action === "find-owner" ? "Find owner"
          : "Review & resolve";
  const statusLabel = state === "sent" ? `Request sent to ${sentBotId}` : state === "error" ? "Retry send" : label;
  const compactLabel = state === "sent" ? "Request sent" : state === "error" ? "Retry"
    : action === "commit-safe" ? "Request safe commit" : action.startsWith("commit-") ? "Request commit"
      : action === "find-owner" ? "Find owner" : "Review";

  async function send(note: string, botOverride?: string, resetContext?: boolean) {
    // A provenance refresh must never turn an open investigation into a commit.
    const { action, group, fingerprint, files, attributionByKey, targetBotId, userId, taskId } = dialogInput;
    const recipient = botOverride || targetBotId;
    if (!recipient || state === "sending") return;
    setState("sending");
    setError(null);
    try {
      const response = await fetch("/api/chat/proxy/v1/inter-bot-deliveries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildWorkspaceDelivery({
          userId,
          targetBotId: recipient,
          message: await buildDecisionPrompt({ action, group, fingerprint, files, attributionByKey }),
          additionalMessage: note,
          resetContext,
          taskId,
          idempotencyKey: `repos:${fingerprint}:${group.id}:${action}:${resetContext ? "reset" : "continue"}`,
          metadata: {
            source: "repos-workspace",
            group_id: group.id,
            action,
            suggested_bot_id: targetBotId,
          },
        })),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || "Delivery failed");
      }
      setSentBotId(recipient);
      setState("sent");
      setDialogOpen(false);
    } catch (err) {
      setState("error");
      setError(err instanceof Error ? err.message : "Send failed");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setDialogInput({ action, group, fingerprint, files, attributionByKey, targetBotId, userId, taskId });
          setDialogOpen(true);
        }}
        disabled={(!targetBotId && action.startsWith("commit-")) || !userId.trim() || state === "sending" || state === "sent"}
        title={!userId.trim() ? "Select a user first" : !targetBotId && action.startsWith("commit-") ? "No originating bot is available" : label}
        aria-label={compact ? `${statusLabel} · ${group.title}` : undefined}
        className={`relative flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 text-caption font-semibold text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${compact ? "min-h-11 min-w-11" : "min-h-9 border border-white/[0.08] bg-white/[0.04]"}`}
      >
        {state === "sending" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : action.startsWith("commit-") ? <GitCommitHorizontal className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
        {compact ? compactLabel : statusLabel}
      </button>

      {dialogOpen && (dialogInput.action.startsWith("commit-") ? (
        <WorkspaceCommitDialog
          request={buildDecisionRequest(dialogInput)}
          files={dialogInput.files}
          delivery={{
            userId: dialogInput.userId, targetBotId: dialogInput.targetBotId ?? "", taskId: dialogInput.taskId,
            metadata: { source: "repos-workspace", group_id: dialogInput.group.id, action: dialogInput.action, suggested_bot_id: dialogInput.targetBotId },
          }}
          onSent={(recipient) => {
            setSentBotId(recipient);
            setState("sent");
            setDialogOpen(false);
          }}
          onCancel={() => setDialogOpen(false)}
        />
      ) : (
        <DispatchNoteDialog
          mode="request"
          subject={dialogInput.action === "find-owner" ? "Find owner" : "Review & resolve"}
          dispatching={state === "sending"}
          defaultBotId={dialogInput.targetBotId}
          showBotPicker
          error={error}
          onConfirm={(note, botOverride, resetContext) => {
            void send(note, botOverride, resetContext);
          }}
          onCancel={() => {
            if (state !== "sending") setDialogOpen(false);
          }}
        />
      ))}
    </>
  );
}
