"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { usePathname } from "@/lib/routing";
import { X, Loader2, ImagePlus, GitBranch, Target } from "lucide-react";
import { notify } from "@/app/notifications";
import { agentsApi, type AgentProject, type TaskPriority } from "../tasks/api";
import { Select, Textarea } from "@/lib/ui";
import { PopupShell } from "@/lib/ui/PopupShell";
import type { SelectOption } from "@/lib/ui";
import { uploadImage } from "../../lib/uploads";
import { useChatStreamActions } from "../chat/stream/ChatStreamContext";
import { dispatchTaskMessage } from "../tasks/dispatchTaskMessage";
import { resolvedAuthorOr } from "../chat/messageAuthor";
import { useViewerAuthor } from "../chat/useViewerAuthor";
import type { DeliveryOutcome, DeliverySettler } from "../chat/stream/deliveryOutcome";
import { makeMessageId } from "../chat/makeMessageId";
import { useAppStore } from "../useAppStore";
import { useBots } from "../../lib/useBots";
import { getClientOrigin } from "../../lib/agentOrigin";
import {
  buildSpecPrompt,
  buildTaskPlanningChatMessage,
  buildDispatchRequestContent,
  fetchProjectContext,
} from "../tasks/taskDispatchPrompt";
import { useAppActionStore } from "../appActions/appActionStore";


const PAGE_LABELS: Record<string, string> = {
  "/": "Home",
  "/chat": "Chat",
  "/bots": "Bots",
  "/bots/memory": "Bots > Memory",
  "/ops": "Ops",
  "/ops/services": "Ops > Services",
  "/ops/approvals": "Ops > Approvals",
  "/settings": "Settings",
  "/settings/models": "Settings > Models",
  "/voice/voices": "Voice > Voices",
  "/tasks": "Tasks",
  "/docker": "Docker",
  "/avatar": "Avatar",
};

function getPageLabel(pathname: string): string {
  if (PAGE_LABELS[pathname]) return PAGE_LABELS[pathname];
  const first = pathname.split("/").filter(Boolean)[0];
  if (!first) return "Home";
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/**
 * Maps page pathname prefixes to project names.
 * Used to auto-select a project when submitting feedback from a page.
 * The first matching prefix wins (more specific prefixes should come first).
 */
const PAGE_PROJECT_MAP: Array<{ prefix: string; projectName: string }> = [
  { prefix: "/tasks", projectName: "Agent Task System" },
  { prefix: "/chat", projectName: "Chat System" },
  { prefix: "/avatar", projectName: "BawtHub Voice Chat" },
  { prefix: "/ops/services", projectName: "Infrastructure" },
  { prefix: "/docker", projectName: "Infrastructure" },
  { prefix: "/unraid", projectName: "Infrastructure" },
  { prefix: "/bots", projectName: "Sitewide Page template" },
  { prefix: "/ops", projectName: "Sitewide Page template" },
  { prefix: "/settings", projectName: "Sitewide Page template" },
];

function findProjectForPage(pathname: string, projects: AgentProject[]): string {
  for (const mapping of PAGE_PROJECT_MAP) {
    if (pathname === mapping.prefix || pathname.startsWith(mapping.prefix + "/")) {
      const match = projects.find(
        (p) => p.name.toLowerCase() === mapping.projectName.toLowerCase()
      );
      if (match) return match.id;
    }
  }
  return "";
}

/**
 * Quick feedback dialog, opened by the "feedback" app action (TASK-1447) from
 * the bot bar, a keyboard shortcut or a slash command. `AppActionHost` mounts
 * the one instance and keeps it mounted, so an unsent draft survives a close.
 */
export default function FeedbackDialog() {
  const pathname = usePathname() || "/";
  const pageLabel = useMemo(() => getPageLabel(pathname), [pathname]);

  const run = useAppActionStore((s) => s.feedback);
  const closeFeedback = useAppActionStore((s) => s.closeFeedback);
  const open = run !== null;
  const [title, setTitle] = useState("");
  // A run with text (e.g. "/feedback the save button is gone") becomes the
  // title, once per run. Diffed during render, like the pathname reset below.
  const [appliedRun, setAppliedRun] = useState<number | null>(null);
  if (run && run.openId !== appliedRun) {
    setAppliedRun(run.openId);
    if (run.prefill) setTitle(run.prefill);
  }
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("MEDIUM");
  const [projectId, setProjectId] = useState("");
  const [autoProjectApplied, setAutoProjectApplied] = useState(false);
  const [projects, setProjects] = useState<AgentProject[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const priorityOptions: SelectOption<TaskPriority>[] = [
    { value: "URGENT", label: "Urgent" },
    { value: "HIGH", label: "High" },
    { value: "MEDIUM", label: "Medium" },
    { value: "LOW", label: "Low" },
    { value: "NONE", label: "None" },
  ];
  const projectOptions = useMemo<SelectOption[]>(
    () => [{ value: "", label: "None" }, ...projects.map((p) => ({ value: p.id, label: p.name }))],
    [projects],
  );

  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const pendingUploads = useRef(0);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [refineWithBot, setRefineWithBot] = useState(false);
  // TASK-1413: feedback is usually what the user wants next, so it joins the focus list by default.
  const [focusTask, setFocusTask] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitLock = useRef(false);

  const chatStream = useChatStreamActions(); // actions only: no per-token re-render (TASK-1339)
  const selectedUser = useAppStore((s) => s.selectedUser);
  const viewerAuthor = useViewerAuthor(selectedUser);
  const { bots } = useBots();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const list = await agentsApi.listProjects();
      setProjects(list);
      return list;
    } catch {
      setProjects([]);
      return [];
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  // Load projects and auto-assign when opening. useEffectEvent captures the
  // closure variables so we can keep the effect's dep array minimal (just
  // `open`) without tripping react-hooks/exhaustive-deps.
  const runOpenInit = useEffectEvent(() => {
    const init = async () => {
      let projectList = projects;
      if (projectList.length === 0 && !loadingProjects) {
        projectList = await loadProjects();
      }
      // Auto-assign project based on current page (only if user hasn't manually picked one)
      if (!autoProjectApplied && projectList.length > 0) {
        const autoId = findProjectForPage(pathname, projectList);
        if (autoId) {
          setProjectId(autoId);
        }
        setAutoProjectApplied(true);
      }
    };
    void init();
    // Focus title input when modal opens (skip on touch devices — iOS won't
    // show keyboard from a setTimeout, and auto-focus pushes the dialog off screen)
    if (!window.matchMedia('(pointer: coarse)').matches) {
      setTimeout(() => titleInputRef.current?.focus(), 50);
    }
  });
  useEffect(() => {
    if (!open) return;
    runOpenInit();
  }, [open]);

  // Re-run the page's auto-project pick when the page changes, unless the user
  // chose a project themselves. Diff during render so we don't fire
  // react-hooks/set-state-in-effect.
  const [projectPickedManually, setProjectPickedManually] = useState(false);
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    if (!projectPickedManually) setAutoProjectApplied(false);
  }
  const pickProject = useCallback((id: string) => {
    setProjectId(id);
    setProjectPickedManually(true);
  }, []);

  const uploadFiles = useCallback(async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;

    // Count outstanding batches so an earlier batch finishing can't reopen submit.
    pendingUploads.current += 1;
    setUploading(true);
    setUploadError(null);

    const uploaded: string[] = [];
    const failures: string[] = [];

    for (const file of imageFiles) {
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const result = await uploadImage(dataUrl, file.name, { projectId: projectId || undefined });
        uploaded.push(result.url);
      } catch {
        failures.push(file.name);
      }
    }

    if (uploaded.length > 0) {
      setImageUrls((prev) => [...prev, ...uploaded]);
    }
    if (failures.length > 0) {
      setUploadError(`Failed to upload: ${failures.join(", ")}`);
    }

    pendingUploads.current -= 1;
    if (pendingUploads.current === 0) setUploading(false);
  }, [projectId]);

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData.items);
    const imageFiles = items
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((f): f is File => f !== null);

    if (imageFiles.length > 0) {
      e.preventDefault();
      void uploadFiles(imageFiles);
    }
  }, [uploadFiles]);

  const handleSubmit = useCallback(async () => {
    // Every submit path (button, Cmd/Ctrl+Enter, title Enter) waits for
    // in-flight screenshot uploads, or they'd land on the next draft.
    if (!title.trim() || submitLock.current || uploading) return;

    submitLock.current = true;
    setSubmitting(true);
    setError(null);

    try {
      const pageTag = `[Page: ${pathname}]`;
      const composedDescription = [description.trim(), pageTag].filter(Boolean).join("\n\n");

      const createdTask = await agentsApi.createTask({
        title: title.trim(),
        description: composedDescription || undefined,
        priority,
        projectId: projectId || undefined,
        imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
      });

      // Focus is its own write (task create takes no focus). If it fails the
      // task still exists, so say so instead of reporting a plain success.
      let focusFailed = false;
      if (focusTask && createdTask?.id) {
        try {
          await agentsApi.updateTask(createdTask.id, { focus: { on: true } });
        } catch (err) {
          console.warn("[feedback] Failed to focus the new task:", err);
          focusFailed = true;
        }
      }

      let message = "Feedback task created";
      let warning = focusFailed;
      if (refineWithBot) {
        try {
          const dispatchUser = selectedUser?.trim();
          const pmBotId = projects.find((p) => p.id === projectId)?.agentBotId;
          if (!dispatchUser) throw new Error("Select a user before sending for refinement.");
          if (!pmBotId) throw new Error("The project has no refinement bot.");
          const origin = getClientOrigin();
          const projectContext = await fetchProjectContext(projectId);
          // Build first: a prompt that cannot load must not move the task to PLANNING.
          const systemPrompt = await buildSpecPrompt(createdTask, origin, projectContext);
          await agentsApi.updateTask(createdTask.id, {
            status: "PLANNING" as const,
            agentBotId: pmBotId,
            response: null,
          });
          const visibleMessage = buildTaskPlanningChatMessage(createdTask);
          // Headers alone aren't delivery. The shared path settles busy sends
          // as queued; idle streams settle from their ACK/admission/body reader.
          let onDelivery!: DeliverySettler;
          const delivered = new Promise<DeliveryOutcome>((resolve) => { onDelivery = resolve; });
          await dispatchTaskMessage(chatStream, bots, {
            botId: pmBotId,
            userId: dispatchUser,
            taskId: createdTask.id,
            isAgentBot: true,
            userMessage: {
              id: makeMessageId(),
              role: "user",
              content: visibleMessage,
              author: resolvedAuthorOr("user", dispatchUser, viewerAuthor),
              timestamp: new Date().toISOString(),
            },
            requestMessages: [{ role: "user", content: buildDispatchRequestContent(systemPrompt) }],
            forwardFullMessageList: true,
            augmentMemory: false,
            extractMemory: false,
            onDelivery,
          });
          const outcome = await delivered;
          if (!outcome.ok) throw new Error(outcome.error);
          message = outcome.kind === "queued"
            ? "Task created; refinement queued"
            : "Task created; refinement delivery confirmed";
        } catch (err) {
          // The task and its screenshots already exist. Never invite a second
          // create/send when delivery is failed or ambiguous.
          warning = true;
          message = `Task created; refinement delivery not confirmed: ${err instanceof Error ? err.message : "Dispatch failed"}. Check the existing task before retrying.`;
        }
      }
      if (focusFailed) message += "; couldn't add it to the focus list";
      else if (focusTask) message += "; focused";
      // One aggregate submission result; dispatch lifecycle handlers retain
      // ownership of their own events. The shared host owns expiry and Events.
      const taskRef = createdTask.shortId || createdTask.id;
      notify(message, {
        tone: warning ? "warning" : "success",
        source: "Feedback",
        dedupeKey: `feedback-task:${createdTask.id}`,
        action: { label: `Open ${taskRef}`, href: `/tasks/${encodeURIComponent(taskRef)}` },
      });
      closeFeedback();
      setTitle("");
      setDescription("");
      setPriority("MEDIUM");
      setProjectId("");
      setAutoProjectApplied(false);
      setProjectPickedManually(false);
      setRefineWithBot(false);
      setFocusTask(true);
      setImageUrls([]);
      setUploadError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create task");
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }, [title, description, pathname, priority, projectId, imageUrls, refineWithBot, focusTask, projects, selectedUser, viewerAuthor, chatStream, bots, closeFeedback, uploading]);

  // Keyboard submit: Cmd/Ctrl+Enter from anywhere in the form, or Enter in title field
  const handleFormKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void handleSubmit();
    }
  }, [handleSubmit]);

  const handleTitleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  }, [handleSubmit]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === projectId),
    [projects, projectId]
  );

  return (
    <>
      {open && (
        <PopupShell label="Quick feedback" onClose={() => { if (!submitLock.current) closeFeedback(); }}
          closeDisabled={submitting} presentation="sheet" keyboardViewport onKeyDown={handleFormKeyDown}
          overlayClassName="bg-black/50 backdrop-blur-sm animate-fade-in"
          panelClassName="!border-[var(--border-default)] !bg-[var(--surface-solid)] animate-scale-in">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[var(--border-default)] px-5 py-4">
              <div>
                <p className="text-body font-semibold text-[var(--text-primary)]">Quick feedback</p>
                <p className="text-caption text-[var(--text-tertiary)] mt-0.5">Create a task from this page</p>
              </div>
              <button
                type="button"
                disabled={submitting}
                aria-label="Close quick feedback"
                onClick={() => { if (!submitLock.current) closeFeedback(); }}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] hover:text-white hover:bg-[var(--surface-2)] transition touch-target"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="px-5 py-4 space-y-4 overflow-y-auto flex-1 min-h-0">
              {/* Page context badge */}
              <div className="flex items-center gap-2 flex-wrap">
                <div className="rounded-lg border border-violet-400/25 bg-violet-500/10 px-3 py-2">
                  <p className="text-caption text-violet-200 font-medium">{pageLabel}</p>
                  <p className="text-caption text-violet-200/60 font-mono">{pathname}</p>
                </div>
                {selectedProject && (
                  <div
                    className="rounded-lg border px-3 py-2"
                    style={{
                      borderColor: `${selectedProject.color}35`,
                      backgroundColor: `${selectedProject.color}12`,
                    }}
                  >
                    <p className="text-caption font-medium" style={{ color: `${selectedProject.color}cc` }}>Project</p>
                    <p className="text-caption" style={{ color: `${selectedProject.color}99` }}>{selectedProject.name}</p>
                  </div>
                )}
              </div>

              {error && <div className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-caption text-red-300">{error}</div>}
              {uploadError && <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-caption text-amber-200">{uploadError}</div>}

              {/* Title */}
              <div>
                <label className="block text-caption font-medium text-[var(--text-tertiary)] mb-1.5">Title</label>
                <input
                  ref={titleInputRef}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={handleTitleKeyDown}
                  placeholder="Short feedback/task title"
                  className="w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-0)] px-3 py-2.5 text-body text-white placeholder:text-[var(--text-muted)] focus:border-[var(--focus-border)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
                />
              </div>

              {/* Description */}
              <div>
                <label className="block text-caption font-medium text-[var(--text-tertiary)] mb-1.5">Description (optional)</label>
                <Textarea
                  autoGrow
                  minRows={3}
                  maxRows={8}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  onPaste={handlePaste}
                  placeholder="What happened? What should be different?"
                  className="!rounded-lg"
                />
                <div className="mt-1.5 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 text-caption text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] transition"
                  >
                    <ImagePlus className="h-3.5 w-3.5" /> Attach image
                  </button>
                  {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-300" />}
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/gif,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      if (files.length > 0) void uploadFiles(files);
                      e.target.value = "";
                    }}
                  />
                </div>
                {imageUrls.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {imageUrls.map((url, idx) => (
                      <div key={`${url}-${idx}`} className="relative group">
                        <img src={url} alt={`upload-${idx + 1}`} className="h-14 w-14 rounded-md object-cover border border-[var(--border-emphasis)]" />
                        <button
                          type="button"
                          onClick={() => setImageUrls((prev) => prev.filter((_, i) => i !== idx))}
                          className="absolute -top-1 -right-1 h-4 w-4 rounded-full bg-red-500/85 text-white opacity-0 group-hover:opacity-100 transition"
                        >
                          <X className="h-2.5 w-2.5 mx-auto" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Priority + Project */}
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-3">
                <div>
                  <label className="block text-caption font-medium text-[var(--text-tertiary)] mb-1.5">Priority</label>
                  <Select<TaskPriority>
                    value={priority}
                    onChange={setPriority}
                    options={priorityOptions}
                  />
                </div>

                <div>
                  <label className="block text-caption font-medium text-[var(--text-tertiary)] mb-1.5">Project</label>
                  <Select
                    value={projectId}
                    onChange={pickProject}
                    options={projectOptions}
                  />
                  {loadingProjects && <p className="text-caption text-[var(--text-muted)] mt-1">Loading…</p>}
                </div>
              </div>

              {/* TASK-1413: focus the new task (on by default) */}
              <label className="flex min-h-11 w-fit items-center gap-2 rounded-lg border border-amber-400/20 bg-amber-500/5 px-3 py-2 cursor-pointer hover:bg-amber-500/10 transition">
                <input
                  type="checkbox"
                  checked={focusTask}
                  onChange={(e) => setFocusTask(e.target.checked)}
                  className="w-3.5 h-3.5 cursor-pointer accent-amber-400"
                />
                <Target className="h-3.5 w-3.5 text-amber-300" />
                <span className="text-caption text-amber-100">Focus</span>
                <span className="text-caption text-[var(--text-muted)]">Add to the focus list</span>
              </label>

              {/* Refine with bot toggle */}
              {selectedProject?.agentBotId && (() => {
                const pmBot = bots.find((b) => b.slug === selectedProject.agentBotId);
                const pmLabel = pmBot?.name ?? selectedProject.agentBotId;
                return (
                  <label className="inline-flex items-center gap-2 rounded-lg border border-violet-400/20 bg-violet-500/5 px-3 py-2 cursor-pointer hover:bg-violet-500/10 transition">
                    <input
                      type="checkbox"
                      checked={refineWithBot}
                      onChange={(e) => setRefineWithBot(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-violet-400/30 bg-violet-500/10 checked:bg-violet-500/30 cursor-pointer"
                    />
                    <GitBranch className="h-3.5 w-3.5 text-violet-300" />
                    <span className="text-caption text-violet-200">Send to <span className="font-semibold">{pmLabel}</span> for refinement</span>
                  </label>
                );
              })()}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between border-t border-[var(--border-default)] px-5 py-3">
              <span className="text-caption text-[var(--text-muted)]">
                <kbd className="rounded border border-white/10 bg-white/5 px-1 py-0.5 font-mono text-caption">⌘</kbd>
                <kbd className="ml-0.5 rounded border border-white/10 bg-white/5 px-1 py-0.5 font-mono text-caption">↵</kbd>
                <span className="ml-1">to submit</span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => { if (!submitLock.current) closeFeedback(); }}
                  className="rounded-lg border border-[var(--border-default)] px-3 py-2 text-caption font-medium text-[var(--text-tertiary)] hover:text-white hover:bg-[var(--surface-2)] transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={!title.trim() || submitting || uploading}
                  className="inline-flex items-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-4 py-2 text-caption font-semibold text-emerald-200 hover:bg-emerald-500/25 transition disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Submit
                </button>
              </div>
            </div>
        </PopupShell>
      )}
    </>
  );
}
