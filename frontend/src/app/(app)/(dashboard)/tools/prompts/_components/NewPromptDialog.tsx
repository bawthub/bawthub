"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { toolsApi, type PromptListResponse } from "@/app/tools/api";
import { readDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { Notice } from "@/lib/ui/Notice";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { DEFAULT_UPDATED_BY, getErrorMessage, inputClass, newPromptKeyError } from "../_lib/promptEditor";
import { Btn } from "./PromptControls";
import PromptModal from "./PromptModal";

/** Name a new global prompt; its editor opens once it exists. */
export default function NewPromptDialog({ prompts, onCreated, onClose }: {
  prompts: PromptListResponse["prompts"] | undefined;
  onCreated: (key: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [newKey, setNewKey] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Created from this dialog; leaving the page with something typed asks first.
  useSaveSection({ dirty: Boolean(newKey.trim() || newTitle.trim()), discard: onClose });

  async function create() {
    if (loading) return;
    const key = newKey.trim();
    const title = newTitle.trim() || key;
    const keyError = newPromptKeyError(key, prompts);
    if (keyError) { setProblem(keyError); return; }
    setLoading(true);
    setProblem(null);
    try {
      await toolsApi.savePrompt(key, {
        body: `# ${title}\n\nEdit this prompt body.`, title, scope_type: "global", scope_id: null,
        metadata: {}, updated_by: readDevicePreference(DEVICE_PREF_KEYS.promptsUpdatedBy)?.trim() || DEFAULT_UPDATED_BY,
        change_note: "Created from UI",
      }, "PUT");
    } catch (error) {
      setProblem(getErrorMessage(error, "Failed to create prompt."));
      setLoading(false);
      return;
    }
    await onCreated(key);
  }
  const createOnEnter = (event: { key: string }) => { if (event.key === "Enter") void create(); };

  return <PromptModal title="Create prompt" description="Add a new prompt to the registry." onClose={() => { if (!loading) onClose(); }}>
    <div className="mx-auto grid max-w-xl gap-4">
      {problem ? <Notice tone="error" onDismiss={() => setProblem(null)}>{problem}</Notice> : null}
      <label className="grid gap-1.5 text-body text-white/55">Prompt key
        <input value={newKey} onChange={(event) => setNewKey(event.target.value.replace(/\s+/g, "-").toLowerCase())} readOnly={loading}
          placeholder="e.g. agents.review-summary" className={inputClass} autoFocus onKeyDown={createOnEnter} />
      </label>
      <label className="grid gap-1.5 text-body text-white/55">Title
        <input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} readOnly={loading}
          placeholder="Optional friendly name" className={inputClass} onKeyDown={createOnEnter} />
      </label>
      <div className="grid grid-cols-2 gap-2 pt-2">
        <Btn onClick={onClose} disabled={loading}>Cancel</Btn>
        <Btn onClick={() => void create()} busy={loading} tone="accent"><Plus className="h-4 w-4" /> Create</Btn>
      </div>
    </div>
  </PromptModal>;
}
