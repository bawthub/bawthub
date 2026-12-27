"use client";

import { useState, useCallback, useRef, useMemo, useEffect } from "react";
import { X, Loader2, ImagePlus } from "lucide-react";
import { agentsApi, type AgentProject } from "@/app/tasks/api";
import { Button, PopupShell, Select, Textarea, Notice } from "@/lib/ui";
import { mayDiscard } from "@/lib/ui/confirmAction";
import type { SelectOption } from "@/lib/ui";
import { useImageAttachments } from "@/app/chat/useImageAttachments";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import ImagePreviewStrip from "@/app/chat/ImagePreviewStrip";
import { isAgentBot, useBots } from "@/lib/useBots";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";

/** "Nobody yet": the task waits in Queued until someone assigns a bot. */
const UNASSIGNED = "";

export default function TaskCreateDialog({
  projects,
  defaultProjectId,
  onClose,
}: {
  projects: AgentProject[];
  defaultProjectId?: string;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [priority, setPriority] = useState<"MEDIUM" | "URGENT" | "HIGH" | "LOW" | "NONE">("MEDIUM");
  type Priority = typeof priority;
  const projectOptions = useMemo<SelectOption[]>(
    () => [{ value: "", label: "None" }, ...projects.map((p) => ({ value: p.id, label: p.name }))],
    [projects],
  );
  const priorityOptions: SelectOption<Priority>[] = [
    { value: "URGENT", label: "Urgent" },
    { value: "HIGH", label: "High" },
    { value: "MEDIUM", label: "Medium" },
    { value: "LOW", label: "Low" },
    { value: "NONE", label: "None" },
  ];
  // TASK-3054: who works on it. Defaults to the coordinator (else the first
  // agent bot); creating with a bot hands the task to it straight away.
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const botOrder = useBotOrder();
  const agents = useMemo(() => sortBySavedOrder(bots, botOrder).filter(isAgentBot), [bots, botOrder]);
  // The field holds until the lookup settles, so the default never changes
  // under the user; if the lookup fails it defaults to Nobody yet.
  const [lookup, setLookup] = useState<{ bot: string | null; coordinators: string[]; failed: boolean } | null>(null);
  const [pickedBot, setPickedBot] = useState<string | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    agentsApi.defaultTaskBot(ctl.signal).then(
      (r) => setLookup({ bot: r.bot, coordinators: r.coordinators ?? [], failed: !!r.failed }),
      () => { if (!ctl.signal.aborted) setLookup({ bot: null, coordinators: [], failed: true }); },
    );
    return () => ctl.abort();
  }, []);
  const settled = lookup !== null;
  const coordinators = lookup?.coordinators ?? [];
  const defaultBot = !lookup || lookup.failed
    ? UNASSIGNED
    : agents.find((b) => b.slug === lookup.bot)?.slug ?? agents[0]?.slug ?? UNASSIGNED;
  const botId = pickedBot ?? defaultBot;
  const botName = (slug: string) => {
    const bot = agents.find((b) => b.slug === slug);
    return bot?.name || slug;
  };
  const botOptions = useMemo<SelectOption[]>(
    () => [
      ...agents.map((b) => ({ value: b.slug, label: `${b.name || b.slug}${coordinators.includes(b.slug) ? " (coordinator)" : ""}`, icon: botIcon(b.slug) })),
      { value: UNASSIGNED, label: "Nobody yet" },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- coordinators derives from lookup
    [agents, lookup, botIcon],
  );
  const botHint = !settled && pickedBot === null
    ? "Checking who's free…"
    : botId
      ? `${botName(botId)} picks it up next: right away if free, otherwise after its current task.`
      : agents.length
        ? "It waits in Queued until you assign a bot to it."
        : "No agent bots yet, so it waits in Queued until one is added and assigned.";
  const waitingForDefault = !settled && pickedBot === null;

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Task-create dialog owns its own attachment slot; not bot-scoped.
  const imageAttach = useImageAttachments("__agents:task-create");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // The pictures live in a store that outlasts this dialog, and one still being
  // read when it closed lands there afterwards. A new task starts without them.
  const { clearImages } = imageAttach;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only on opening
  useEffect(() => clearImages(), []);

  const handleSave = useCallback(async () => {
    if (!title.trim() || saving) return;

    setSaving(true);
    setError(null);

    try {
      let imageUrls: string[] | undefined;
      if (imageAttach.hasImages) {
        const results = await imageAttach.uploadAll({ projectId: projectId || undefined });
        imageUrls = results.map((r) => r.url);
      }

      await agentsApi.createTask({
        title: title.trim(),
        description: description.trim() || undefined,
        imageUrls,
        priority,
        projectId: projectId || undefined,
        agentBotId: botId || undefined,
      });

      imageAttach.clearImages();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create task");
    } finally {
      setSaving(false);
    }
  }, [title, description, priority, projectId, botId, saving, imageAttach, onClose]);

  const close = async () => {
    const dirty = !!title.trim() || !!description.trim() || imageAttach.hasImages;
    if (!(await mayDiscard(dirty, { title: "Discard this task?", description: "What you've written and attached will be lost." }))) return;
    imageAttach.clearImages();
    onClose();
  };

  return (
    <PopupShell onClose={close} closeDisabled={saving} label="New Task"
      overlayClassName="bg-black/60 backdrop-blur-sm"
      panelClassName="bg-slate-950/95 sm:rounded-3xl" dataAttribute="task-create">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <h2 className="text-reading font-semibold text-white">New Task</h2>
          <button
            type="button"
            onClick={close}
            disabled={saving}
            aria-label="Close new task"
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 text-white/50 hover:text-white hover:bg-white/10 transition disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:max-h-[70vh]">
          {error && (
            <Notice tone="error" size="sm">
              {error}
            </Notice>
          )}

          <div>
            <label className="block text-caption font-medium text-white/60 mb-1.5">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Refactor task dispatch flow"
              className="w-full rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-body text-white placeholder:text-white/30 focus:border-blue-400/40 focus:outline-none"
              autoFocus
            />
          </div>

          <div
            onDragEnter={imageAttach.handleDragEnter}
            onDragLeave={imageAttach.handleDragLeave}
            onDragOver={imageAttach.handleDragOver}
            onDrop={imageAttach.handleDrop}
            className="relative"
          >
            <label className="block text-caption font-medium text-white/60 mb-1.5">Description (optional)</label>
            <Textarea
              autoGrow
              minRows={4}
              maxRows={12}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onPaste={imageAttach.handlePaste}
              placeholder="Add context, constraints, links, or acceptance criteria..."
              className="tools-emphasis-panel !rounded-xl !border-white/15 !bg-white/[0.04] !px-3 !py-2.5 placeholder:!text-white/30 focus:!border-blue-400/40 focus:!ring-1 focus:!ring-blue-400/20"
            />

            {imageAttach.isDragging && (
              <div className="absolute inset-0 rounded-xl border-2 border-dashed border-blue-400/50 bg-blue-400/10 flex items-center justify-center pointer-events-none">
                <p className="text-body text-blue-300 font-medium">Drop images here</p>
              </div>
            )}

            {imageAttach.hasImages && (
              <div className="mt-2 rounded-xl border border-white/10 bg-white/[0.03]">
                <ImagePreviewStrip
                  images={imageAttach.images}
                  onRemove={imageAttach.removeImage}
                  onAddFiles={imageAttach.addFiles}
                />
              </div>
            )}

            <div className="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 text-caption text-white/40 hover:text-white/70 transition"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                Attach image
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/gif,image/webp"
                className="hidden"
                onChange={imageAttach.handleFileSelect}
              />
            </div>
          </div>

          <div>
            <label className="block text-caption font-medium text-white/60 mb-1.5">Who works on it</label>
            {agents.length > 0 && (
              <Select value={botId} onChange={setPickedBot} options={botOptions} disabled={waitingForDefault} />
            )}
            <p data-testid="task-create-bot-hint" className="mt-1.5 text-caption text-white/45">{botHint}</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-caption font-medium text-white/60 mb-1.5">Project</label>
              <Select
                value={projectId}
                onChange={setProjectId}
                options={projectOptions}
              />
            </div>
            <div>
              <label className="block text-caption font-medium text-white/60 mb-1.5">Priority</label>
              <Select<Priority>
                value={priority}
                onChange={setPriority}
                options={priorityOptions}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
          <Button type="button" onClick={close} disabled={saving} className="min-h-11">
            Cancel
          </Button>
          <Button type="button" variant="primary" onClick={handleSave} disabled={!title.trim() || saving || waitingForDefault} className="min-h-11">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {botId ? "Create and start" : "Create task"}
          </Button>
        </div>
    </PopupShell>
  );
}
