import { useState, useRef } from "react";
import { Plus, Loader2, CornerDownLeft } from "lucide-react";
import { agentsApi } from "@/app/tasks/api";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";

export function QuickAddTask({
  projectId,
}: {
  projectId?: string;
}) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async () => {
    const title = value.trim();
    if (!title || saving) return;
    setSaving(true);
    try {
      await agentsApi.createTask({ title, projectId, priority: "MEDIUM" });
      setValue("");
      inputRef.current?.focus();
    } catch (err) {
      console.error("Failed to create task:", err);
      notifyRequestFailure(err, "Couldn't create the task", { source: "Tasks" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(); }}
        placeholder="Quick add task..."
        className="flex-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-caption text-white placeholder:text-white/25 focus:border-blue-400/30 focus:outline-none"
      />
      <button
        type="button"
        onClick={handleSubmit}
        disabled={!value.trim() || saving}
        className="inline-flex items-center gap-1 rounded-lg border border-blue-400/25 bg-blue-500/10 px-2 py-1 text-caption font-medium text-blue-300 hover:bg-blue-500/20 transition disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3 w-3" />}
        Add
      </button>
      {!saving && value.trim() ? (
        <kbd className="inline-flex items-center text-caption text-white/30 shrink-0" title="Press Enter">
          <CornerDownLeft className="h-3 w-3" />
        </kbd>
      ) : null}
    </div>
  );
}
