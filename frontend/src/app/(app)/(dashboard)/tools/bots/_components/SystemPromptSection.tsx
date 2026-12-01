import { useId, type Dispatch, type RefObject, type SetStateAction } from "react";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { PROMPT_SNIPPETS } from "../_lib/prompts";
import type { BotEditorForm, PromptRevision, PromptSnippet } from "../_lib/types";

export function SystemPromptSection({
  form,
  setForm,
  promptPreview,
  setPromptPreview,
  setPromptFullscreen,
  promptRef,
  onInsertSnippet,
  onSaveRevision,
  revisions,
  setRevisions,
  revisionsOpen,
  setRevisionsOpen,
  draftMode = false,
}: {
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  promptPreview: boolean;
  setPromptPreview: Dispatch<SetStateAction<boolean>>;
  setPromptFullscreen: Dispatch<SetStateAction<boolean>>;
  promptRef: RefObject<HTMLTextAreaElement | null>;
  onInsertSnippet: (snippet: PromptSnippet) => void;
  onSaveRevision: (label: string, prompt: string) => void;
  revisions: PromptRevision[];
  setRevisions: Dispatch<SetStateAction<PromptRevision[]>>;
  revisionsOpen: boolean;
  setRevisionsOpen: Dispatch<SetStateAction<boolean>>;
  draftMode?: boolean;
}) {
  const descriptionId = useId();
  return (
    <div className="flex flex-col gap-2">
      {draftMode && <div className="rounded-lg border border-white/10 bg-black/20 p-3">
        <label htmlFor={descriptionId} className="mb-2 block text-label font-medium text-white/80">
          Description
        </label>
        <textarea
          id={descriptionId}
          aria-describedby={`${descriptionId}-hint`}
          value={form.description}
          onChange={(event) => setForm((prev) => prev ? { ...prev, description: event.target.value } : prev)}
          placeholder="Aster is a hard worker. She enjoys UI work and one-on-one feedback."
          rows={3}
          className="selection-focus-yellow w-full min-w-0 resize-y rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base leading-relaxed text-white placeholder:text-white/40 focus:outline-none"
        />
        <p id={`${descriptionId}-hint`} className="mt-1 text-caption leading-relaxed text-white/60">
          A short introduction, including pronouns. Aim for 2–3 sentences; shared in the family roster.
        </p>
      </div>}
      <div className="rounded-lg border border-white/10 bg-black/20 p-3 flex flex-col flex-1 min-h-0">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-caption uppercase tracking-[0.14em] text-white/35">System Prompt</p>
            <div className="flex items-center rounded-md border border-white/10 overflow-hidden">
              <button
                type="button"
                onClick={() => setPromptPreview(false)}
                className={`px-1.5 py-0.5 text-caption transition ${!promptPreview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => setPromptPreview(true)}
                className={`px-1.5 py-0.5 text-caption transition ${promptPreview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
              >
                Preview
              </button>
            </div>
            <button
              type="button"
              onClick={() => setPromptFullscreen(true)}
              className="px-1.5 py-0.5 rounded text-caption bg-white/10 border border-white/15 text-white/50 hover:text-white/80 hover:bg-white/15"
              title="Expand fullscreen"
            >
              Expand
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-white/35 tabular-nums">{form.system_prompt.length} chars</span>
            {!promptPreview && (
              <>
                {PROMPT_SNIPPETS.map((snippet) => (
                  <button
                    key={snippet.id}
                    type="button"
                    onClick={() => onInsertSnippet(snippet)}
                    className="selection-highlight-soft px-1.5 py-0.5 rounded text-caption border hover:bg-cyan-500/25"
                  >
                    +{snippet.label.split(" ")[0]}
                  </button>
                ))}
                {!draftMode && <button
                  type="button"
                  onClick={() => form && onSaveRevision("Manual snapshot", form.system_prompt)}
                  className="px-1.5 py-0.5 rounded text-caption bg-white/10 border border-white/15 text-white/70 hover:bg-white/15"
                >
                  Snapshot
                </button>}
              </>
            )}
          </div>
        </div>
        {promptPreview ? (
          <div className="flex-1 w-full min-h-[300px] xl:min-h-[420px] px-3 py-3 rounded-lg bg-black/50 border border-white/10 overflow-y-auto">
            <CoreMarkdown content={form.system_prompt} className="markdown-body chat-markdown text-label leading-relaxed text-cyan-50" />
          </div>
        ) : (
          <textarea
            ref={promptRef}
            value={form.system_prompt}
            onChange={(event) => setForm({ ...form, system_prompt: event.target.value })}
            className="flex-1 w-full min-h-[300px] xl:min-h-[420px] px-3 py-3 rounded-lg bg-black/50 border border-cyan-400/30 text-label leading-relaxed text-cyan-50 placeholder:text-white/30 focus:outline-none focus:border-cyan-300/60 resize-y"
          />
        )}
      </div>

      {/* Revisions belong to persisted bots, not an unsaved draft. */}
      {!draftMode && <div className="rounded-lg border border-white/10 bg-black/20 overflow-hidden">
        <button
          type="button"
          onClick={() => setRevisionsOpen((prev) => !prev)}
          className="w-full px-3 py-2 text-left text-caption text-white/55 hover:text-white/70 flex items-center justify-between"
        >
          <span>Prompt Revisions ({revisions.length})</span>
          <span className="text-white/30">{revisionsOpen ? "▲" : "▼"}</span>
        </button>
        {revisionsOpen && (
          <div className="border-t border-white/10 max-h-[200px] overflow-y-auto">
            {revisions.map((revision) => (
              <div key={revision.id} className="px-3 py-1.5 border-b border-white/5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-caption text-white/75 truncate">{revision.label}</p>
                  <p className="text-caption text-white/40">{new Date(revision.timestamp).toLocaleString()}</p>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setForm((prev) => (prev ? { ...prev, system_prompt: revision.prompt } : prev))}
                    className="px-1.5 py-0.5 rounded text-caption bg-white/10 border border-white/15 text-white/70 hover:bg-white/15"
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => setRevisions((prev) => prev.filter((item) => item.id !== revision.id))}
                    className="px-1.5 py-0.5 rounded text-caption bg-red-500/15 border border-red-400/30 text-red-200 hover:bg-red-500/25"
                  >
                    Del
                  </button>
                </div>
              </div>
            ))}
            {revisions.length === 0 && <div className="px-3 py-2 text-caption text-white/40">No snapshots yet.</div>}
          </div>
        )}
      </div>}
    </div>
  );
}
