"use client";

import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { PopupShell } from "@/lib/ui";
import { agentsApi } from "@/app/tasks/api";

export const COLOR_PRESETS = [
  "#3b82f6", "#8b5cf6", "#06b6d4", "#10b981",
  "#f59e0b", "#ef4444", "#ec4899", "#6366f1",
];

const fieldClass = "w-full rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-body text-white placeholder:text-white/30 focus:border-blue-400/40 focus:outline-none";

/** New-project editor on the shared popup shell: full screen on phones, centered card on desktop. */
export default function ProjectCreateDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [contextPrompt, setContextPrompt] = useState("");
  const [color, setColor] = useState("#3b82f6");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await agentsApi.createProject({
        name: name.trim(),
        description: description.trim() || undefined,
        contextPrompt: contextPrompt.trim() || undefined,
        color,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create project");
    } finally {
      setSaving(false);
    }
  };

  return (
    <PopupShell
      onClose={onClose}
      closeDisabled={saving}
      labelledBy="project-create-title"
      zClassName="z-50"
      overlayClassName="bg-black/60 backdrop-blur-sm"
      dataAttribute="project-create"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-5 py-4">
        <h2 id="project-create-title" className="text-reading font-semibold text-white">New Project</h2>
        <button type="button" onClick={onClose} disabled={saving} aria-label="Close" title="Close (Esc)" className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 text-white/50 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/60 disabled:opacity-40 sm:h-8 sm:w-8">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4">
        {error && <div className="rounded-xl border border-red-400/30 bg-red-400/10 px-3 py-2 text-caption text-red-300">{error}</div>}
        <div>
          <label htmlFor="project-create-name" className="mb-1.5 block text-caption font-medium text-white/60">Name</label>
          <input id="project-create-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. bawthub, llm-bawt, infrastructure" className={fieldClass} autoFocus />
        </div>
        <div>
          <label htmlFor="project-create-description" className="mb-1.5 block text-caption font-medium text-white/60">Description</label>
          <input id="project-create-description" type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Brief project description" className={fieldClass} />
        </div>
        <div>
          <p className="mb-1.5 block text-caption font-medium text-white/60">Color</p>
          <div className="flex flex-wrap items-center gap-2">
            {COLOR_PRESETS.map((c) => (
              <button key={c} type="button" onClick={() => setColor(c)} aria-label={`Color ${c}`} aria-pressed={color === c} className={`h-7 w-7 rounded-full border-2 transition ${color === c ? "scale-110 border-white" : "border-transparent hover:scale-105"}`} style={{ backgroundColor: c }} />
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="project-create-context" className="mb-1.5 block text-caption font-medium text-white/60">Context Prompt</label>
          <textarea id="project-create-context" value={contextPrompt} onChange={(e) => setContextPrompt(e.target.value)} placeholder="Describe the project for agents — stack, conventions, key files..." className="min-h-[100px] w-full resize-y rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2.5 font-mono text-caption text-white placeholder:text-white/25 focus:border-blue-400/40 focus:outline-none" />
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
        <button type="button" onClick={onClose} disabled={saving} className="rounded-xl border border-white/15 px-4 py-2 text-caption font-medium text-white/60 transition hover:bg-white/5 hover:text-white disabled:opacity-40">Cancel</button>
        <button type="button" onClick={handleSave} disabled={!name.trim() || saving} className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-4 py-2 text-caption font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-40">
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Create Project
        </button>
      </div>
    </PopupShell>
  );
}
