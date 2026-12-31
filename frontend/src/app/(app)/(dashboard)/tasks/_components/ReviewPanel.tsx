"use client";

import { useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, RotateCcw, Copy, Check, Loader2, Eye, ImagePlus } from "lucide-react";
import { Textarea } from "@/lib/ui";
import { useAppStore } from "@/lib/useAppStore";
import { isAgentBot, useBots } from "@/lib/useBots";
import { BotSelect } from "@/lib/bots/BotSelect";
import { agentsApi, type AgentTask } from "@/app/tasks/api";
import { isTaskEditPending, useTaskMutation } from "@/app/tasks/taskEdits";
import { readPendingReviewFeedback, savePendingReviewFeedback, clearPendingReviewFeedback, matchesPendingReviewFeedback, reviewImagesMissingAfterReload, type PendingReviewFeedback } from "@/app/tasks/reviewFeedbackDraft";
import { descriptionReviewRevision } from "@/app/tasks/reviewRevision";
import { admitChatCommand } from "@/app/tasks/admitChatCommand";
import { useImageAttachments } from "@/app/chat/useImageAttachments";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import ImagePreviewStrip from "@/app/chat/ImagePreviewStrip";
import { randomUuid } from "@/lib/randomUuid";
import { copyToClipboard } from "@/lib/clipboard";
import { useKeepTextWhenDeleted } from "@/lib/unsavedText";

interface ReviewPanelProps {
  task: AgentTask;
  /** Called once an approval or a change request went through. */
  onDone?: () => void;
  /** Called after a successful approve — used by the modal to close itself. */
  onApproved?: () => void;
  /** Compact treatment for an existing card footer; behavior stays identical. */
  variant?: "panel" | "inline";
}

export default function ReviewPanel({
  task,
  onDone,
  onApproved,
  variant = "panel",
}: ReviewPanelProps) {
  const [comment, setComment] = useState(() => readPendingReviewFeedback(task.id)?.draft ?? "");
  useKeepTextWhenDeleted(comment);
  const [hasPendingFeedback, setHasPendingFeedback] = useState(() => !!readPendingReviewFeedback(task.id));
  const [pendingReviewRecorded, setPendingReviewRecorded] = useState(() => !!readPendingReviewFeedback(task.id)?.reviewRecorded);
  const [approving, setApproving] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [resetBotContext, setResetBotContext] = useState(false);
  // For unassigned (manual-review) tasks: the bot the reviewer picks inline to
  // send feedback to. Ignored when the task already has an assigned bot.
  const [pickedBot, setPickedBot] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  // Keep the same review record on retry if task patching or dispatch fails.
  // The key changes only when the reviewer actually changes the comment.
  const pendingFeedback = useRef<PendingReviewFeedback | null>(readPendingReviewFeedback(task.id));
  const pendingApproval = useRef<{ body: string; key: string; targetRevision?: string } | null>(null);
  const selectedUser = useAppStore((s) => s.selectedUser);
  const { bots } = useBots();
  const botIcon = useBotIcon();
  // Agent bots only (the shared isAgentBot rule) — the eligible feedback targets.
  const agentBots = bots.filter(isAgentBot);
  // The bot feedback will be dispatched to: the card's bot, or the inline pick.
  const effectiveBotId = task.agentBotId || pickedBot;
  const { mutateAsync: editTask } = useTaskMutation();
  // Reviewer comment + attachments live in a slot keyed by the task being
  // reviewed so two review dialogs (rare, but possible) don't share state.
  const imageAttach = useImageAttachments(`__agents:review:${task.id}`);
  const restoredFeedback = useRef(reviewImagesMissingAfterReload(
    readPendingReviewFeedback(task.id), imageAttach.images.map((image) => image.id),
  ));

  const handleApprove = useCallback(async () => {
    setApproving(true);
    setError(null);
    setReviewNotice(null);
    try {
      const availability = await agentsApi.getTaskReviewAvailability();
      if (availability.canWrite) {
        const body = comment.trim() || "Approved without comment.";
        const pending = pendingApproval.current?.body === body
          ? pendingApproval.current
          : { body, key: randomUuid(), targetRevision: await descriptionReviewRevision(task.description) };
        pendingApproval.current = pending;
        await agentsApi.appendTaskReview(task.id, {
          stage: "IMPLEMENTATION",
          verdict: "APPROVE",
          body,
          targetRevision: pending.targetRevision,
          idempotencyKey: pending.key,
        });
        await queryClient.invalidateQueries({ queryKey: ["task-reviews", task.id] });
      } else {
        setReviewNotice("No verified reviewer identity here; approval continues without a saved review.");
      }
      await editTask({ id: task.id, status: "COMPLETED" });
      pendingApproval.current = null;
      setComment("");
      onDone?.();
      onApproved?.();
      setResetBotContext(false);

      if (resetBotContext && task.agentBotId) {
        void (async () => {
          try {
            const activityResponse = await fetch(
              `/api/tasks/activity?taskId=${encodeURIComponent(task.id)}&type=task.dispatched&limit=1`,
              { cache: "no-store" },
            );
            const activityPayload: { activities?: Array<{ meta?: { userId?: unknown } }> } | null = activityResponse.ok
              ? await activityResponse.json()
              : null;
            const rawDispatchedUserId = activityPayload?.activities?.[0]?.meta?.userId;
            const dispatchedUserId = typeof rawDispatchedUserId === "string"
              ? rawDispatchedUserId.trim()
              : "";
            const userId = dispatchedUserId || selectedUser?.trim() || "";
            if (!userId) return;

            await admitChatCommand({ botId: task.agentBotId!, userId, content: "/new" });
          } catch {
            // Best-effort only — ignore reset failures.
          }
        })();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve");
    } finally {
      setApproving(false);
    }
  }, [task.id, task.agentBotId, task.description, comment, onDone, onApproved, resetBotContext, selectedUser, queryClient, editTask]);

  const handleRequestChanges = useCallback(async () => {
    if (!comment.trim()) {
      setError("Write a review comment before requesting changes.");
      return;
    }

    if (!effectiveBotId) {
      setError("Pick a bot to send feedback to.");
      return;
    }

    if (!selectedUser) {
      setError("Select a user first.");
      return;
    }

    setRequesting(true);
    setError(null);
    setReviewNotice(null);

    try {
      const draft = comment.trim();
      const imageIds = imageAttach.images.map((image) => image.id);
      let pending = matchesPendingReviewFeedback(pendingFeedback.current, draft, imageIds, restoredFeedback.current)
        ? pendingFeedback.current : null;
      if (!pending) {
        const results = imageAttach.hasImages ? await imageAttach.uploadAll({ taskId: task.id }) : [];
        const attachedUrls = results.map((r) => r.url);
        let text = draft;
        if (attachedUrls.length) {
          text += "\n\n## Attached Screenshots\n";
          text += attachedUrls.map((url, i) => `- Screenshot ${i + 1}: ${url}`).join("\n");
        }
        pending = { draft, text, urls: attachedUrls, imageIds, stage: "IMPLEMENTATION",
          targetRevision: await descriptionReviewRevision(task.description), key: randomUuid() };
        pendingFeedback.current = pending;
        restoredFeedback.current = false;
        savePendingReviewFeedback(task.id, pending);
        setHasPendingFeedback(true);
        setPendingReviewRecorded(false);
      }
      const { text: reviewText, urls: attachedUrls } = pending;

      // Re-read the task at click time. The popup can stay open while another
      // task surface changes its assignee, so its rendered task prop may lag the
      // database even though the picker already shows the new bot elsewhere.
      // A bot just picked here may still be saving, so then the card's own wins.
      const reassigning = isTaskEditPending(queryClient, task.id);
      const currentTask = await agentsApi.getTask(task.id);
      const dispatchBotId = (reassigning ? task : currentTask).agentBotId || pickedBot;
      if (!dispatchBotId) {
        throw new Error("This task no longer has an assigned bot. Pick a bot and try again.");
      }

      // Existing task actions never depend on an identity dev's anonymous proxy
      // cannot attest.
      const availability = await agentsApi.getTaskReviewAvailability();
      if (availability.canWrite) {
        // Persist before clearing the executor summary or starting another turn.
        await agentsApi.appendTaskReview(task.id, {
          stage: pending.stage,
          verdict: "REQUEST_CHANGES",
          body: reviewText,
          targetRevision: pending.targetRevision,
          idempotencyKey: pending.key,
        });
        pending.reviewRecorded = true;
        savePendingReviewFeedback(task.id, pending);
        setPendingReviewRecorded(true);
        await queryClient.invalidateQueries({ queryKey: ["task-reviews", task.id] });
      } else if (!pending.reviewRecorded) {
        setReviewNotice("No verified reviewer identity here; feedback sends without a saved review.");
      }

      // Add attached URLs to the task's images without replacing the list
      // (TASK-1543), before the bot reads the card.
      if (attachedUrls.length) await editTask({ id: task.id, imageUrlsAdd: attachedUrls });

      // Names the exact recipient: a stale popup may have just learned that
      // another surface changed the assignee, or the reviewer picked one here.
      await agentsApi.dispatchTask(task.id, {
        botId: dispatchBotId, userId: selectedUser, mode: "review", note: reviewText, freshContext: resetBotContext,
      });

      pendingFeedback.current = null;
      clearPendingReviewFeedback(task.id);
      setHasPendingFeedback(false);
      setPendingReviewRecorded(false);
      setComment("");
      imageAttach.clearImages();
      setResetBotContext(false);
      onDone?.();
    } catch (err) {
      // The server failed the card if the bot couldn't be reached; the draft stays for a retry.
      setError(err instanceof Error ? err.message : "Dispatch failed");
    } finally {
      setRequesting(false);
    }
  }, [task, effectiveBotId, pickedBot, comment, imageAttach, selectedUser, resetBotContext, onDone, queryClient, editTask]);

  const handleCopyPrompt = useCallback(async () => {
    if (!comment.trim()) {
      setError("Write a review comment first.");
      return;
    }
    try {
      let attachedUrls: string[] = [];
      if (imageAttach.hasImages) {
        const results = await imageAttach.uploadAll({ taskId: task.id });
        attachedUrls = results.map((r) => r.url);
      }

      let reviewText = comment.trim();
      if (attachedUrls.length > 0) {
        reviewText += "\n\n## Attached Screenshots\n";
        reviewText += attachedUrls.map((url, i) => `- Screenshot ${i + 1}: ${url}`).join("\n");
      }

      const { prompt } = await agentsApi.getDispatchPrompt(task.id, { mode: "review", note: reviewText });
      if (!(await copyToClipboard(prompt))) throw new Error("copy refused");
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      imageAttach.clearImages();
    } catch {
      setError("Failed to copy prompt");
    }
  }, [task, comment, imageAttach]);

  const anyLoading = approving || requesting;
  const inline = variant === "inline";

  return (
    <div data-task-jump={inline ? undefined : "Review"} className={inline ? "w-full" : "rounded-xl border border-amber-400/20 bg-amber-500/5 overflow-hidden"}>
      {!inline && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-amber-400/10">
          <Eye className="h-3 w-3 text-amber-400" />
          <span className="text-caption font-semibold text-amber-300 uppercase tracking-wider">
            Review
          </span>
          {task.agentBotId ? (
            <span className="inline-flex items-center gap-1 ml-auto rounded-full border border-cyan-400/20 bg-cyan-500/10 px-2 py-0.5">
              {botIcon(task.agentBotId)}
              <span className="text-caption font-medium text-cyan-300">{task.agentBotId}</span>
            </span>
          ) : (
            <span className="text-caption text-white/40 ml-1">
              No bot assigned — manual review
            </span>
          )}
        </div>
      )}

      <div className={inline ? "space-y-2.5" : "px-3 py-3 space-y-3"}>
        <div
          onDragEnter={imageAttach.handleDragEnter}
          onDragLeave={imageAttach.handleDragLeave}
          onDragOver={imageAttach.handleDragOver}
          onDrop={imageAttach.handleDrop}
          className="relative"
        >
          <Textarea
            autoGrow
            minRows={inline ? 2 : 3}
            maxRows={10}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onPaste={imageAttach.handlePaste}
            placeholder="Review comments (required for requesting changes)… Paste screenshots with Cmd+V"
            aria-label="Review comments"
            className="!rounded-lg !border-white/10 !bg-black/20 !text-body !text-white/85 placeholder:!text-white/30 focus:!border-amber-400/40"
          />
          {imageAttach.isDragging && (
            <div className="absolute inset-0 rounded-lg border-2 border-dashed border-blue-400/50 bg-blue-400/10 flex items-center justify-center">
              <span className="text-caption text-blue-300">Drop image here</span>
            </div>
          )}
        </div>

        {/* Shared image preview strip with lightbox */}
        <ImagePreviewStrip
          images={imageAttach.images}
          onRemove={(id) => {
            // A deliberate removal on a remounted form is not page-reload
            // image-store loss. Do not resend screenshots the reviewer removed.
            restoredFeedback.current = false;
            imageAttach.removeImage(id);
          }}
          onAddFiles={(files) => {
            restoredFeedback.current = false;
            imageAttach.addFiles(files);
          }}
        />



        {task.status === "FAILED" && hasPendingFeedback && (
          <p role="status" className="text-caption text-amber-200">{pendingReviewRecorded
            ? "Review saved, but feedback dispatch failed. Retry to send the same review without a duplicate."
            : "Feedback dispatch failed. Retry keeps the same text and screenshot links."}</p>
        )}
        {reviewNotice && <p role="status" className="text-caption text-amber-200">{reviewNotice}</p>}
        {error && (
          <p role="alert" className="text-caption text-red-300">{error}</p>
        )}

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <button
            type="button"
            onClick={() => void handleApprove()}
            disabled={anyLoading}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-3 py-2 text-label font-semibold text-emerald-200 transition-all hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/60 disabled:cursor-not-allowed disabled:opacity-30 sm:text-caption"
          >
            {approving ? (
              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Approving...</>
            ) : (
              <><CheckCircle2 className="h-3.5 w-3.5" /> Approve</>
            )}
          </button>

          {task.agentBotId ? (
            <button
              type="button"
              onClick={() => void handleRequestChanges()}
              disabled={anyLoading || !comment.trim()}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-label font-semibold text-amber-200 transition-all hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/60 disabled:cursor-not-allowed disabled:opacity-30 sm:text-caption"
            >
              {requesting ? (
                <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Dispatching...</>
              ) : (
                <><RotateCcw className="h-3.5 w-3.5" /> Request Changes</>
              )}
            </button>
          ) : (
            <>
              {/* Unassigned task: pick a bot, then send feedback to it with
                  full task context (assigns the bot to the task on send). */}
              <BotSelect
                bots={agentBots}
                value={pickedBot}
                onChange={setPickedBot}
                placeholder="Select bot…"
                disabled={anyLoading || agentBots.length === 0}
                ariaLabel="Send feedback to this bot"
              />
              <button
                type="button"
                onClick={() => void handleRequestChanges()}
                disabled={anyLoading || !comment.trim() || !pickedBot}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-label font-semibold text-amber-200 transition-all hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/60 disabled:cursor-not-allowed disabled:opacity-30 sm:text-caption"
              >
                {requesting ? (
                  <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Sending...</>
                ) : (
                  <><RotateCcw className="h-3.5 w-3.5" /> Send Feedback</>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleCopyPrompt()}
                disabled={anyLoading || !comment.trim()}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-2 text-caption font-medium text-white/60 transition-all hover:bg-white/[0.08] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-not-allowed disabled:opacity-30 sm:text-caption"
                title="Copy the review prompt to run manually instead"
              >
                {copied ? (
                  <><Check className="h-3.5 w-3.5" /> Copied!</>
                ) : (
                  <><Copy className="h-3.5 w-3.5" /> Copy Prompt</>
                )}
              </button>
            </>
          )}

          {/* Attach button */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={anyLoading}
            className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-2 text-caption text-white/55 transition hover:bg-white/[0.08] hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:opacity-30 sm:text-caption"
            title="Attach screenshot"
            aria-label="Attach screenshot"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            <span>{imageAttach.hasImages ? `${imageAttach.images.length} attached` : "Attach"}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/gif,image/webp"
            className="hidden"
            onChange={imageAttach.handleFileSelect}
          />

          {task.agentBotId && (
            <label
              onClick={(e) => e.stopPropagation()}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-400/20 bg-cyan-500/5 px-2.5 py-2 transition hover:bg-cyan-500/10 focus-within:ring-2 focus-within:ring-cyan-300/50"
            >
              <input
                type="checkbox"
                checked={resetBotContext}
                onChange={(e) => setResetBotContext(e.target.checked)}
                className="h-4 w-4 cursor-pointer rounded border-cyan-400/30 bg-cyan-500/10 checked:bg-cyan-500/30"
              />
              <span className="whitespace-nowrap text-caption text-cyan-200">Reset context</span>
            </label>
          )}

          {!task.agentBotId && (
            <span className="text-caption text-white/50 italic">
              {pickedBot ? "Sends your feedback with task context and assigns this bot" : "Pick a bot to send feedback, or copy the prompt for local use"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
