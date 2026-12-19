"use client";

/**
 * TaskDetailView — the single, shared rendering of a task's full content.
 *
 * This is the "task view" extracted out of the card (TaskRow's expanded body)
 * so the card AND the task modal render identical content from one source.
 *
 * It is self-contained: it owns its optimistic-patch logic, dependency editing,
 * description paste-upload, live agent-response streaming, dispatch and delete —
 * everything the detail needs — so it can be dropped into a modal with no host
 * state.
 *
 *   variant="modal"     → renders a badge header (status/focus/priority/project/bot)
 *                          since the modal has no card chrome around it.
 *   variant="embedded"  → no badge header (the card already shows it); used
 *                          inside TaskRow's expanded area.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import { Check, ChevronDown, Copy, Link, Loader2, RotateCcw, Trash2 } from "lucide-react";
import {
  agentsApi,
  type AgentProject,
  type AgentTask,
  type TaskListResponse,
  type TaskStatus,
} from "@/app/tasks/api";
import { applyTaskImageEdit, settleOptimistic, taskImageEditPatch, type TaskImageEdit } from "@/app/tasks/taskImageEdit";
import { applyImageLabelsEdit, readImageLabels } from "@/lib/taskImageLabels";
import { Select } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";
import { useBotBySlug, useBots } from "@/lib/useBots";
import { asBotSlug } from "@/lib/botSlug";
import { useBotColors } from "@/app/chat/useBotColors";
import { BotAvatar } from "@/app/chat/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useChatStream } from "@/app/chat/stream/ChatStreamContext";
import { useAppStore } from "@/app/useAppStore";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import TaskStatusIcon, { taskStatusLabel } from "./TaskStatusIcon";
import { STATUS_BADGE_STYLES, PICKABLE_STATUSES } from "@/app/tasks/taskStatus";
import { TaskTag } from "@/app/tasks/TaskTag";
import { BlockedReason, WaitingReason, useBlockedStatusChange, type StatusChange } from "./BlockedReasonDialog";
import { invalidateBlockedTaskCount } from "@/app/tasks/useBlockedTaskCount";
import { notify } from "@/app/notifications";
import { notifyRequestFailure, unreportedFailureCount } from "@/app/notifications/notifyRequestFailure";
import { timeAgo } from "@/lib/timeAgo";
import { CheckLinksBlock } from "./CheckLinks";
import PriorityBadge from "./PriorityBadge";
import TaskArchiveChip from "./TaskArchiveChip";
import TaskFocusChip from "./TaskFocusChip";
import ProjectBadge from "./ProjectBadge";
import InlineEdit from "./InlineEdit";
import BotDispatchPanel from "./BotDispatchPanel";
import { dispatchStartsCollapsed } from "./taskDispatchVisibility";
import { taskHistoryStartsCollapsed } from "./taskHistoryVisibility";
import TaskHistoryDisclosure from "./TaskHistoryDisclosure";
import ReviewPanel from "./ReviewPanel";
import TaskReviewHistory from "./TaskReviewHistory";
import TaskRetroSection from "./TaskRetroSection";
import TaskChangeHistory from "./TaskChangeHistory";
import TaskStepsSection from "./TaskStepsSection";
import TaskDependenciesSection from "./TaskDependenciesSection";
import TaskSpecArtifacts from "./TaskSpecArtifacts";
import { agentResponseView } from "./agentResponseView";
import TaskAttachments from "./TaskAttachments";
import TaskConversationSection from "./TaskConversationSection";
import TaskChangedFilesSection from "./TaskChangedFilesSection";
import { CoreMarkdown, RichMarkdown } from "@/lib/MarkdownRenderer";
import { uploadImage } from "@/lib/uploads";
import HighlightMatch from "./HighlightMatch";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { useTaskCopyActions } from "./useTaskCopyActions";
import "./taskModalTypography.css";

const STATUS_OPTIONS: SelectOption<TaskStatus>[] = PICKABLE_STATUSES.map((s) => ({
  value: s,
  label: taskStatusLabel(s),
  icon: <TaskStatusIcon status={s} size={14} />,
}));

const SECTION_LABEL = "text-caption font-semibold uppercase tracking-[0.14em] text-white/55";
/** Header icon actions: a 32px box with a 44px hit area (touch-hit). */
const HEADER_ICON_BUTTON = "touch-hit inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/50 transition hover:bg-white/5 hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70";
/** Footer actions: full 44px height. */
const FOOTER_BUTTON = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-caption transition focus-visible:outline-none focus-visible:ring-2";

export interface TaskDetailViewProps {
  task: AgentTask;
  editable?: boolean;
  onUpdated?: () => void;
  searchQuery?: string;
  actions?: React.ReactNode;
  variant?: "modal" | "embedded";
}

export default function TaskDetailView({
  task,
  editable = false,
  onUpdated,
  searchQuery,
  actions,
  variant = "embedded",
}: TaskDetailViewProps) {
  const [optimistic, setOptimistic] = useState<Partial<AgentTask>>({});
  const t = useMemo<AgentTask>(() => ({ ...task, ...optimistic } as AgentTask), [task, optimistic]);
  const [isPatching, setIsPatching] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [uploadingFromDescription, setUploadingFromDescription] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Keyed by task id so opening "Run again" never carries over to another task.
  const [runAgainTaskId, setRunAgainTaskId] = useState<string | null>(null);
  const finishedTask = dispatchStartsCollapsed(t);
  const closedTask = taskHistoryStartsCollapsed(t);
  const dispatchOpen = !finishedTask || runAgainTaskId === task.id;
  const dispatchPanelId = useId();
  const lastHandledStreamRef = useRef<string | null>(null);

  const queryClient = useQueryClient();
  const { bots } = useBots();
  const colorMap = useBotColors();
  const { bot: assignedBot } = useBotBySlug(t.agentBotId);
  const assignedPalette = assignedBot ? getPalette(colorMap, assignedBot.color) : null;
  const chatStream = useChatStream();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const navigateToBot = useNavigateToBot();
  const openTaskModal = useTaskModalStore((s) => s.openTask);
  const closeTaskModal = useTaskModalStore((s) => s.closeTask);
  const { copied, linkCopied, handleCopy, handleCopyLink } = useTaskCopyActions(t);


  const activeTaskStream = useMemo(() => {
    if (!t.agentBotId || !selectedUser) return null;
    const stream = chatStream.streams[t.agentBotId] ?? null;
    if (!stream || stream.userId !== selectedUser) return null;
    // Bind by the explicit task association carried on the stream (EPIC
    // TASK-217 / P3) instead of parsing a synthetic `local-task-user-*` id.
    if (stream.taskId !== task.id) return null;
    return stream;
  }, [chatStream.streams, t.agentBotId, selectedUser, task.id]);
  const liveResponse = activeTaskStream?.assistantMessage.content ?? "";
  const responseView = agentResponseView(activeTaskStream, t.response);

  // `shown` is the optimistic view when the request body isn't itself task
  // fields (image add/remove edits). Returns the server's task, or null.
  const lastPatchErrorRef = useRef<string | null>(null);
  const patchTask = useCallback(async (data: Record<string, unknown>, shown: Record<string, unknown> = data): Promise<AgentTask | null> => {
    let saved: AgentTask | null = null;
    lastPatchErrorRef.current = null;
    setOptimistic((prev) => ({ ...prev, ...shown }));
    setIsPatching(true);
    void queryClient.cancelQueries({ queryKey: ["agent-projects-detail"] });
    void queryClient.cancelQueries({ queryKey: ["agent-tasks-unassigned"] });
    queryClient.setQueryData<AgentProject[]>(["agent-projects-detail"], (old) =>
      old?.map((p) => ({ ...p, tasks: (p.tasks ?? []).map((x) => (x.id === task.id ? ({ ...x, ...shown } as AgentTask) : x)) })),
    );
    queryClient.setQueryData<TaskListResponse>(["agent-tasks-unassigned"], (old) =>
      old ? { ...old, tasks: old.tasks.map((x) => (x.id === task.id ? ({ ...x, ...shown } as AgentTask) : x)) } : old,
    );
    try {
      saved = await agentsApi.updateTask(task.id, data as Parameters<typeof agentsApi.updateTask>[1]);
      if ("status" in data) invalidateBlockedTaskCount(queryClient);
    } catch (err) {
      console.error("Failed to update task:", err);
      lastPatchErrorRef.current = err instanceof Error ? err.message : "The task service rejected the change.";
      // Roll back only this patch's fields; other in-flight edits keep theirs.
      setOptimistic((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(shown)) delete next[key as keyof typeof next];
        return next;
      });
      // Status changes report their rejection through useBlockedStatusChange.
      if (!("status" in data)) notifyRequestFailure(err, "The task service rejected the change.", { source: "Tasks" });
    } finally {
      setIsPatching(false);
    }
    onUpdated?.();
    return saved;
  }, [task.id, onUpdated, queryClient]);

  // TASK-1543: name only the images added/removed; the server applies the
  // edit to its current list, so an image added elsewhere meanwhile survives.
  const latestTaskRef = useRef(task);
  useEffect(() => { latestTaskRef.current = task; }, [task]);
  // The task object current when the last image edit saved; any newer one supersedes its override.
  const imageSavedAtRef = useRef<AgentTask | null>(null);
  const editImages = useCallback(async (edit: TaskImageEdit) => {
    const body = taskImageEditPatch(edit);
    if (!body.imageUrlsAdd && !body.imageUrlsRemove && !body.imageLabelsSet && !body.replaceResults) return true;
    if (body.imageUrlsAdd) imageSavedAtRef.current = null;
    // Uploads keep their optimistic thumbnail. Explicit edits and removal wait for
    // the server so a rejected edit doesn't move or hide its own attachment.
    const nextUrls = body.imageUrlsAdd ? applyTaskImageEdit(t.imageUrls ?? [], edit) : null;
    const nextLabels = nextUrls ? applyImageLabelsEdit(readImageLabels(t.imageLabels), nextUrls,
      body.imageLabelsSet ? { set: body.imageLabelsSet, replaceResults: body.replaceResults === true } : undefined) : null;
    const saved = await patchTask(body as Record<string, unknown>, nextUrls ? {
      imageUrls: nextUrls,
      ...(nextLabels?.labels && { imageLabels: nextLabels.labels }),
    } : {});
    if (saved && Array.isArray(saved.imageUrls)) {
      // Show the server's merged list (it may include others' additions) until the next task load.
      imageSavedAtRef.current = latestTaskRef.current;
      setOptimistic((prev) => ({ ...prev, imageUrls: saved.imageUrls, imageLabels: saved.imageLabels }));
    }
    return saved !== null;
  }, [patchTask, t.imageUrls, t.imageLabels]);

  // Drop optimistic overrides once the server task catches up.
  useEffect(() => {
    const next = settleOptimistic(task, optimistic, imageSavedAtRef.current);
    if (next === null) return;
    if (!("imageUrls" in next)) imageSavedAtRef.current = null;
    queueMicrotask(() => setOptimistic(next));
  }, [task, optimistic]);

  // Refresh when a live agent turn settles.
  useEffect(() => {
    if (!activeTaskStream || !onUpdated) return;
    if (activeTaskStream.status !== "idle" && activeTaskStream.status !== "error") return;
    const key = `${activeTaskStream.userMessageId}:${activeTaskStream.status}`;
    if (lastHandledStreamRef.current === key) return;
    lastHandledStreamRef.current = key;
    onUpdated();
  }, [activeTaskStream, onUpdated]);

  // Errors propagate so the dependencies section can show the server's reason
  // (a cycle, a missing task) next to the control that caused it.
  const saveDependencies = useCallback(async (dependsOnIds: string[]) => {
    await agentsApi.updateTask(task.id, { dependsOnIds });
    onUpdated?.();
  }, [task.id, onUpdated]);

  const handleDelete = useCallback(async () => {
    try {
      await agentsApi.deleteTask(task.id);
      onUpdated?.();
    } catch (err) {
      console.error("Failed to delete task:", err);
      notifyRequestFailure(err, "Couldn't delete the task", { source: "Tasks" });
    } finally {
      setConfirmDelete(false);
    }
  }, [task.id, onUpdated]);

  const handleGoToChat = useCallback(() => {
    if (!t.agentBotId) return;
    const validated = asBotSlug(t.agentBotId, bots);
    // No explicit closeTaskModal(): closing steps history back past the
    // popup's entry, which undoes this push. Navigating to a URL without
    // ?taskModal closes the popup on its own (GlobalTaskModal).
    if (validated) navigateToBot(validated, { surface: "chat" });
  }, [t.agentBotId, navigateToBot, bots]);

  const handleDescriptionPaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!editable) return;
    const imageFiles = Array.from(e.clipboardData.items)
      .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
    if (imageFiles.length === 0) return;
    e.preventDefault();
    setUploadingFromDescription(true);
    void (async () => {
      try {
        const results = await Promise.allSettled(imageFiles.map(async (file) => {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          return uploadImage(dataUrl, file.name, { taskId: task.id });
        }));
        // Attach the images that did upload, then report the ones that didn't.
        const urls = results.flatMap((r) => (r.status === "fulfilled" ? [r.value.url] : []));
        if (urls.length > 0) await editImages({ add: urls });
        if (results.some((r) => r.status === "rejected")) console.error("Failed to paste image into task description:", results);
        const failed = unreportedFailureCount(results);
        if (failed > 0) {
          notify.error(failed === 1 ? "Couldn't upload a pasted image" : `Couldn't upload ${failed} pasted images`, { source: "Tasks" });
        }
      } catch (err) {
        console.error("Failed to paste image into task description:", err);
        notifyRequestFailure(err, "Couldn't attach the pasted images", { source: "Tasks" });
      } finally {
        setUploadingFromDescription(false);
      }
    })();
  }, [editable, task.id, editImages]);

  const descLong = (t.description?.length ?? 0) > 600;
  // Close the modal only once the server accepted the status; a rejection
  // stays open and is surfaced by useBlockedStatusChange.
  const applyStatus = useCallback(async (change: StatusChange): Promise<string | null> => {
    const saved = await patchTask(change);
    if (!saved) return lastPatchErrorRef.current ?? "The task service rejected the change.";
    if (variant === "modal") closeTaskModal();
    return null;
  }, [patchTask, variant, closeTaskModal]);
  const statusChange = useBlockedStatusChange(t.shortId, applyStatus);
  const hasImages = (t.imageUrls?.length ?? 0) > 0;
  const attachments = (
    <TaskAttachments taskId={task.id} imageUrls={t.imageUrls ?? []} imageLabels={readImageLabels(t.imageLabels)} editable={editable} onEdit={editImages} />
  );

  return (
    <div className={`space-y-4 sm:space-y-5 ${variant === "modal" ? "task-detail-modal" : ""}`}>
      {/* ── Modal header: badges (card supplies its own, so skip when embedded) ── */}
      {variant === "modal" && (
        // pr-12 keeps the wrapped badges clear of TaskModal's close button and its
        // 44px hit area. Controls stay thin and take a 44px hit area from
        // touch-hit; gap-y-3 keeps a wrapped row's hit areas off the next row's chips.
        <div className="flex flex-wrap items-center gap-x-2 gap-y-3 pr-12 text-caption text-white/50">
          {/* Identity first, then status (TaskTag convention). */}
          <TaskTag shortId={t.shortId} />
          {editable ? (
            <Select<TaskStatus>
              value={t.status}
              onChange={(s) => {
                if (s !== t.status) statusChange.change(s);
              }}
              options={STATUS_OPTIONS}
              size="sm"
              className="shrink-0"
              triggerClassName="touch-hit rounded-full focus-visible:ring-2 focus-visible:ring-sky-300/70"
              menuZIndex={1100}
              renderTrigger={({ open }) => (
                <span
                  title="Change status"
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition hover:brightness-125 ${STATUS_BADGE_STYLES[t.status]}`}
                >
                  <TaskStatusIcon status={t.status} size={12} />
                  {taskStatusLabel(t.status)}
                  <ChevronDown className={`h-2.5 w-2.5 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
                </span>
              )}
            />
          ) : (
            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 font-medium ${STATUS_BADGE_STYLES[t.status]}`}>
              {taskStatusLabel(t.status)}
            </span>
          )}
          <TaskFocusChip task={t} editable={editable} />
          <TaskArchiveChip task={t} editable={editable} />
          <PriorityBadge priority={t.priority} />
          {t.project && (variant === "modal" ? (
            <RouterLink
              to={`/tasks/projects?project=${encodeURIComponent(t.project.id)}`}
              aria-label={`Open project ${t.project.name}`}
              className="touch-hit rounded-full transition hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
            >
              <ProjectBadge name={t.project.name} color={t.project.color} />
            </RouterLink>
          ) : <ProjectBadge name={t.project.name} color={t.project.color} />)}
          {assignedBot && (
            <button
              type="button"
              onClick={handleGoToChat}
              aria-label={`Open chat with ${assignedBot.name}`}
              title={`Assigned: ${assignedBot.name} — open chat`}
              className="touch-hit inline-flex items-center gap-2 rounded-full py-0.5 pl-0.5 pr-2 text-body font-medium text-white/85 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
            >
              <BotAvatar avatar={assignedBot.avatar} palette={assignedPalette} size="md" />
              <span>{assignedBot.name}</span>
            </button>
          )}
          <span className="text-white/50">{timeAgo(task.updatedAt)}</span>
          {isPatching && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />}
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyLink}
              className={HEADER_ICON_BUTTON}
              title="Copy quicklink"
              aria-label="Copy quicklink"
            >
              {linkCopied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Link className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className={HEADER_ICON_BUTTON}
              title="Copy agent prompt"
              aria-label="Copy agent prompt"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      )}

      {statusChange.dialog}
      <BlockedReason status={t.status} reason={t.blockedReason} className="text-body" />
      <WaitingReason status={t.status} waitingOn={t.waitingOn} reason={t.waitingReason} since={t.waitingSince} className="text-body" />

      {/* ── Title ── */}
      {editable ? (
        <InlineEdit
          value={t.title}
          placeholder="Task title"
          onSave={(val) => patchTask({ title: val })}
          className="text-title font-semibold text-white/95 leading-snug"
        />
      ) : (
        <h3 className="text-title font-semibold text-white/95 leading-snug">
          <HighlightMatch text={t.title} query={searchQuery} />
        </h3>
      )}

      {/* ── Where to look (TASK-1422): the pages to open and what to check, first ── */}
      {!closedTask && <CheckLinksBlock raw={t.checkLinks}>
        {hasImages ? attachments : null}
      </CheckLinksBlock>}

      {/* ── Outcome (TASK-1010): plain-language behavior change, above the spec ── */}
      {(editable || t.outcome) && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <span className={SECTION_LABEL}>What changed</span>
          </div>
          <div className="rounded-2xl border border-white/8 bg-white/[0.04] px-3.5 py-3">
            {editable ? (
              <InlineEdit
                value={t.outcome ?? ""}
                placeholder="In plain words, what behaves differently once this ships..."
                onSave={(val) => patchTask({ outcome: val.trim() || null })}
                multiline
                className="text-label text-white/90 leading-relaxed"
                renderDisplay={(val) => (
                  <RichMarkdown content={val} className="markdown-body chat-markdown chat-compact break-words text-label text-white/90 leading-relaxed [&_p]:whitespace-pre-wrap [&_li]:whitespace-pre-wrap" />
                )}
              />
            ) : (
              <p className="whitespace-pre-wrap text-label text-white/90 leading-relaxed">
                <HighlightMatch text={t.outcome ?? ""} query={searchQuery} />
              </p>
            )}
          </div>
        </section>
      )}

      {closedTask && (
        <>
          <TaskConversationSection taskRef={t.shortId} assignedBotId={t.agentBotId} onOpenAssignedChat={handleGoToChat} closedTask />
          <CheckLinksBlock raw={t.checkLinks}>
            {hasImages ? attachments : null}
          </CheckLinksBlock>
        </>
      )}

      {/* ── Description ── */}
      {(editable || t.description) && (
        <TaskHistoryDisclosure key={`description:${t.id}:${closedTask}`} label="Description" enabled={closedTask}>
        <section>
          <div className="mb-2 flex items-center justify-between">
            <span className={SECTION_LABEL}>Description</span>
            {descLong && (
              <button type="button" onClick={() => setDescExpanded((v) => !v)} aria-expanded={descExpanded} className="touch-hit rounded-md px-2 py-1 text-caption font-medium text-white/55 transition hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70">
                {descExpanded ? "Collapse" : "Expand"}
              </button>
            )}
          </div>
          <div className="rounded-2xl border border-white/8 bg-white/[0.02] px-3.5 py-3">
            {editable ? (
              <InlineEdit
                value={t.description ?? ""}
                placeholder="Add a description..."
                onSave={(val) => patchTask({ description: val || null })}
                onPaste={handleDescriptionPaste}
                multiline
                className="text-label text-white/80 leading-relaxed"
                renderDisplay={(val) => (
                  <div className={`relative ${!descExpanded && val.length > 600 ? "max-h-72 overflow-hidden" : ""}`}>
                    <CoreMarkdown content={val} className="markdown-body chat-markdown chat-compact text-label text-white/80 leading-relaxed" />
                    {!descExpanded && val.length > 600 && (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setDescExpanded(true); }}
                        className="absolute inset-x-0 bottom-0 flex h-16 cursor-pointer items-end justify-center gap-1 bg-gradient-to-t from-slate-950/95 via-slate-950/55 to-transparent pb-1.5 text-caption font-medium text-white/60 transition hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
                        title="Show full description"
                      >
                        Show more
                      </button>
                    )}
                  </div>
                )}
              />
            ) : (
              <div className={`relative ${!descExpanded && descLong ? "max-h-72 overflow-hidden" : ""}`}>
                <CoreMarkdown content={t.description ?? ""} className="markdown-body chat-markdown chat-compact text-label text-white/80 leading-relaxed" />
                {!descExpanded && descLong && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setDescExpanded(true); }}
                    className="absolute inset-x-0 bottom-0 flex h-16 cursor-pointer items-end justify-center gap-1 bg-gradient-to-t from-slate-950/95 via-slate-950/55 to-transparent pb-1.5 text-caption font-medium text-white/60 transition hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
                    title="Show full description"
                  >
                    Show more
                  </button>
                )}
              </div>
            )}
          </div>
          {uploadingFromDescription && (
            <span className="mt-2 inline-flex items-center gap-1 text-caption text-blue-300">
              <Loader2 className="h-3 w-3 animate-spin" /> Attaching pasted image...
            </span>
          )}
        </section>
        </TaskHistoryDisclosure>
      )}

      {/* ── Design spec (TASK-3558): Playground artifacts the work follows ── */}
      <TaskSpecArtifacts raw={t.specArtifacts} />

      {/* ── Steps ── */}
      <TaskStepsSection key={`steps:${t.id}:${closedTask}`} steps={t.steps ?? []} closedTask={closedTask} />

      {/* ── Dependencies, both directions (F3) ── */}
      <TaskDependenciesSection
        taskId={t.id}
        dependsOn={t.dependsOn ?? []}
        dependedOnBy={t.dependedOnBy ?? []}
        editable={editable}
        onOpen={openTaskModal}
        onSave={saveDependencies}
      />

      {/* Keep the empty upload affordance available without duplicating the gallery. */}
      {!hasImages && attachments}

      {/* ── Review panel ── */}
      {editable && (t.status === "REVIEW" || t.status === "FAILED") && (
        <ReviewPanel
          task={t}
          botIdOverride={Object.prototype.hasOwnProperty.call(optimistic, "agentBotId") ? optimistic.agentBotId : undefined}
          onUpdated={() => onUpdated?.()}
          onApproved={variant === "modal" ? closeTaskModal : undefined}
        />
      )}

      <TaskReviewHistory key={`reviews:${t.id}:${closedTask}`} taskId={task.id} description={t.description} editable={editable} closedTask={closedTask} />
      <TaskRetroSection taskRef={task.shortId} />
      <TaskChangeHistory key={`changes:${t.id}`} taskId={task.id} />

      {/* A completed delivery is not a completed task; leave the task status untouched. */}
      {t.status === "IN_PROGRESS" && t.dispatchDelivery && (
        <div role="status" className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-label leading-relaxed text-white/80 break-words">
          {t.dispatchDelivery.status === "queued" ? "Dispatch queued; waiting for the bot to start." :
            t.dispatchDelivery.status === "delivered" ? "Bot turn completed. Task outcome is not confirmed; check the conversation." :
            `Dispatch ${t.dispatchDelivery.status}. Task outcome is not confirmed.${t.dispatchDelivery.reason ? ` Reason: ${t.dispatchDelivery.reason}` : ""}`}
        </div>
      )}

      {/* ── Agent Response (hidden when there is nothing to show, F2) ── */}
      {responseView && (
        <TaskHistoryDisclosure key={`response:${t.id}:${closedTask}`} label="Agent response" enabled={closedTask && responseView === "saved"}>
        <section>
          <div className="mb-2">
            <span className={SECTION_LABEL}>Agent Response</span>
          </div>
          {responseView === "error" ? (
            <div className="rounded-2xl border border-red-400/20 bg-red-500/10 px-3.5 py-3">
              <pre className="text-label text-red-200 leading-relaxed whitespace-pre-wrap font-mono">{activeTaskStream?.error}</pre>
            </div>
          ) : responseView === "live" && activeTaskStream ? (
            <div className="rounded-2xl border border-blue-400/15 bg-blue-500/5 px-3.5 py-3">
              <RichMarkdown content={liveResponse || "Agent is working..."} className="markdown-body chat-markdown chat-compact text-label text-white/85 leading-relaxed" />
              {activeTaskStream.status === "streaming" && (
                <span className="mt-2 inline-flex items-center gap-1 text-caption text-blue-300"><Loader2 className="h-3 w-3 animate-spin" /> Live turn update</span>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-emerald-400/15 bg-emerald-500/5 px-3.5 py-3">
              <RichMarkdown content={t.response ?? ""} htmlCards="compact" className="markdown-body chat-markdown chat-compact text-label text-white/80 leading-relaxed" />
            </div>
          )}
        </section>
        </TaskHistoryDisclosure>
      )}

      {/* ── Conversations & changed files (TASK-704) ────────────────────
           Composed only — all fetch/mutation/state logic lives in the section
           components so this file stays a pure orchestrator. */}
      {!closedTask && <TaskConversationSection taskRef={t.shortId} assignedBotId={t.agentBotId} onOpenAssignedChat={handleGoToChat} />}
      <TaskChangedFilesSection taskRef={t.shortId} />

      {/* ── Bot dispatch ── (finished tasks: behind "Run again") */}
      {editable && finishedTask && (
        <button
          type="button"
          aria-expanded={dispatchOpen}
          aria-controls={dispatchPanelId}
          onClick={() => setRunAgainTaskId(dispatchOpen ? null : task.id)}
          className={`${FOOTER_BUTTON} border-white/10 text-white/60 hover:bg-white/5 hover:text-white/90 focus-visible:ring-sky-300/70`}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Run again
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${dispatchOpen ? "rotate-180" : ""}`} aria-hidden />
        </button>
      )}
      {editable && (
        // Stays mounted while collapsed so aria-controls always resolves.
        <div id={dispatchPanelId} hidden={!dispatchOpen}>
          {dispatchOpen && (
            <BotDispatchPanel
              task={t}
              taskId={task.id}
              taskStatus={t.status}
              currentBotId={t.agentBotId}
              onBotSelected={(agentBotId) => setOptimistic((prev) => ({ ...prev, agentBotId }))}
              onDispatched={() => onUpdated?.()}
            />
          )}
        </div>
      )}

      {/* ── Actions ── */}
      {(editable || actions) && (
        <div className="flex items-center gap-2 border-t border-white/8 pt-3">
          {actions}
          {editable && (
            <>
              <div className="flex-1" />
              {!confirmDelete ? (
                <button type="button" onClick={() => setConfirmDelete(true)} className={`${FOOTER_BUTTON} border-white/8 text-white/50 hover:border-red-400/25 hover:bg-red-500/10 hover:text-red-300 focus-visible:ring-red-300/60`}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete
                </button>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <span className="text-caption text-red-300">Delete?</span>
                  <button type="button" onClick={handleDelete} className={`${FOOTER_BUTTON} border-red-400/30 bg-red-500/15 font-semibold text-red-300 hover:bg-red-500/25 focus-visible:ring-red-300/60`}>Yes</button>
                  <button type="button" onClick={() => setConfirmDelete(false)} className={`${FOOTER_BUTTON} border-white/10 text-white/60 hover:bg-white/5 hover:text-white focus-visible:ring-white/40`}>No</button>
                </span>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
