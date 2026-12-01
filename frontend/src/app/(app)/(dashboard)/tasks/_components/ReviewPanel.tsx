"use client";

import { useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, RotateCcw, Copy, Check, Loader2, Eye, ImagePlus, Bot } from "lucide-react";
import { Textarea } from "@/lib/ui";
import { useChatStream } from "@/app/chat/stream/ChatStreamContext";
import { dispatchTaskMessage } from "@/app/tasks/dispatchTaskMessage";
import { makeMessageId } from "@/app/chat/makeMessageId";
import { resolvedAuthorOr } from "@/app/chat/messageAuthor";
import { useViewerAuthor } from "@/app/chat/useViewerAuthor";
import { useAppStore } from "@/app/useAppStore";
import { isAgentBot, useBots } from "@/lib/useBots";
import { BotSelect } from "@/app/chat/BotSelect";
import { agentsApi, type AgentTask } from "@/app/tasks/api";
import { taskImageEditPatch } from "@/app/tasks/taskImageEdit";
import { readPendingReviewFeedback, savePendingReviewFeedback, clearPendingReviewFeedback, matchesPendingReviewFeedback, reviewImagesMissingAfterReload, type PendingReviewFeedback } from "@/app/tasks/reviewFeedbackDraft";
import { descriptionReviewRevision } from "@/app/tasks/reviewRevision";
import {
  buildReviewDispatchPrompt,
  buildTaskChatMessage,
  buildDispatchRequestContent,
  fetchProjectContext,
} from "@/app/tasks/taskDispatchPrompt";
import { getClientOrigin } from "@/lib/agentOrigin";
import { useImageAttachments } from "@/app/chat/useImageAttachments";
import ImagePreviewStrip from "@/app/chat/ImagePreviewStrip";
import { randomUuid } from "@/lib/randomUuid";

interface ReviewPanelProps {
  task: AgentTask;
  onUpdated: () => void;
  /** Locally selected bot that may still be persisting to the task API. */
  botIdOverride?: string | null;
  /** Called after a successful approve — used by the modal to close itself. */
  onApproved?: () => void;
  /** Compact treatment for an existing card footer; behavior stays identical. */
  variant?: "panel" | "inline";
}

export default function ReviewPanel({
  task,
  onUpdated,
  botIdOverride,
  onApproved,
  variant = "panel",
}: ReviewPanelProps) {
  const [comment, setComment] = useState(() => readPendingReviewFeedback(task.id)?.draft ?? "");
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
  const chatStream = useChatStream();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(selectedUser);
  const { bots } = useBots();
  // Agent bots only (the shared isAgentBot rule) — the eligible feedback targets.
  const agentBots = bots.filter(isAgentBot);
  // The bot feedback will be dispatched to: an in-flight local reassignment,
  // the persisted assignee, or the inline pick for an unassigned task. Treat
  // explicit null as "unassigned" rather than falling through to the old prop.
  const effectiveBotId = botIdOverride !== undefined
    ? botIdOverride || pickedBot
    : task.agentBotId || pickedBot;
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
        setReviewNotice(availability.ready
          ? "No verified reviewer identity here; approval continues without a saved review."
          : "Review history awaits schema setup; approval continues without a saved review.");
      }
      await agentsApi.updateTask(task.id, { status: "COMPLETED" });
      pendingApproval.current = null;
      setComment("");
      onUpdated();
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

            await fetch("/api/chat/proxy/v1/chat/completions", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                messages: [{ role: "user", content: "/new" }],
                bot_id: task.agentBotId,
                user: userId,
                stream: false,
                augment_memory: false,
                extract_memory: false,
                include_summaries: false,
              }),
            });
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
  }, [task.id, task.agentBotId, task.description, comment, onUpdated, onApproved, resetBotContext, selectedUser, queryClient]);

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

    let taskMovedToInProgress = false;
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

      const origin = getClientOrigin();
      const projectContext = await fetchProjectContext(task.project?.id);

      // Re-read the task at click time. The popup can stay open while another
      // task surface changes its assignee, so its rendered task prop may lag the
      // database even though the picker already shows the new bot elsewhere.
      const currentTask = await agentsApi.getTask(task.id);
      const dispatchBotId = botIdOverride !== undefined
        ? botIdOverride || pickedBot
        : currentTask.agentBotId || pickedBot;
      if (!dispatchBotId) {
        throw new Error("This task no longer has an assigned bot. Pick a bot and try again.");
      }

      const systemPrompt = await buildReviewDispatchPrompt(currentTask, reviewText, origin, projectContext);
      const visibleMessage = buildTaskChatMessage(currentTask, reviewText);

      const localUserMessageId = makeMessageId();
      const localTimestamp = new Date().toISOString();
      const userAuthor = resolvedAuthorOr("user", selectedUser, viewerAuthor);

      // Add attached URLs to the task's images without replacing the list (TASK-1543).
      const imageEdit = taskImageEditPatch({ add: attachedUrls });

      // Do not make existing task actions depend on a table/client that has not
      // been installed, or on an identity dev's anonymous proxy cannot attest.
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
        onUpdated();
      } else if (!pending.reviewRecorded) {
        setReviewNotice(availability.ready
          ? "No verified reviewer identity here; feedback sends without a saved review."
          : "Review history awaits schema setup; feedback sends without a saved review.");
      }

      await agentsApi.updateTask(task.id, {
        status: "IN_PROGRESS",
        response: null,
        // Stamp the exact recipient used below. Besides assigning an inline pick,
        // this keeps task state and dispatch routing atomic when a stale popup
        // discovers that another surface changed the assignee.
        agentBotId: dispatchBotId,
        ...imageEdit,
      });
      taskMovedToInProgress = true;

      onUpdated();

      await dispatchTaskMessage(chatStream, bots, {
        botId: dispatchBotId,
        userId: selectedUser,
        taskId: task.id,
        isAgentBot: true,
        userMessage: {
          id: localUserMessageId,
          role: "user",
          content: visibleMessage,
          author: userAuthor,
          timestamp: localTimestamp,
        },
        requestMessages: [
          { role: "user", content: buildDispatchRequestContent(systemPrompt) },
        ],
        forwardFullMessageList: true,
        augmentMemory: false,
        extractMemory: false,
      });

      pendingFeedback.current = null;
      clearPendingReviewFeedback(task.id);
      setHasPendingFeedback(false);
      setPendingReviewRecorded(false);
      setComment("");
      imageAttach.clearImages();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Dispatch failed";
      setError(message);
      if (taskMovedToInProgress) {
        try {
          await agentsApi.updateTask(task.id, { status: "FAILED" });
          onUpdated();
        } catch {
          // Ignore follow-up failures
        }
      }
    } finally {
      setRequesting(false);
    }
  }, [task, effectiveBotId, botIdOverride, pickedBot, comment, imageAttach, selectedUser, viewerAuthor, chatStream, bots, onUpdated, queryClient]);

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

      const origin = getClientOrigin();
      const projectContext = await fetchProjectContext(task.project?.id);

      let reviewText = comment.trim();
      if (attachedUrls.length > 0) {
        reviewText += "\n\n## Attached Screenshots\n";
        reviewText += attachedUrls.map((url, i) => `- Screenshot ${i + 1}: ${url}`).join("\n");
      }

      const prompt = await buildReviewDispatchPrompt(task, reviewText, origin, projectContext);
      await navigator.clipboard.writeText(prompt);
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
    <div className={inline ? "w-full" : "rounded-xl border border-amber-400/20 bg-amber-500/5 overflow-hidden"}>
      {!inline && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-amber-400/10">
          <Eye className="h-3 w-3 text-amber-400" />
          <span className="text-caption font-semibold text-amber-300 uppercase tracking-wider">
            Review
          </span>
          {task.agentBotId ? (
            <span className="inline-flex items-center gap-1 ml-auto rounded-full border border-cyan-400/20 bg-cyan-500/10 px-2 py-0.5">
              <Bot className="h-3 w-3 text-cyan-400" />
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
                zClassName="z-[1100]"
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
