import type { Dispatch, RefObject, SetStateAction } from "react";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { PROMPT_SNIPPETS } from "../_lib/prompts";
import type { BotEditorForm, PromptSnippet } from "../_lib/types";
import { PopupShell } from "@/lib/ui";

export function PromptFullscreenModal({
  form,
  setForm,
  promptPreview,
  setPromptPreview,
  setPromptFullscreen,
  onInsertSnippet,
  onSave,
  hasChanges,
  saving,
  promptRef,
}: {
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  promptPreview: boolean;
  setPromptPreview: Dispatch<SetStateAction<boolean>>;
  setPromptFullscreen: Dispatch<SetStateAction<boolean>>;
  onInsertSnippet: (snippet: PromptSnippet) => void;
  onSave: () => void;
  hasChanges: boolean;
  saving: boolean;
  promptRef: RefObject<HTMLTextAreaElement | null>;
}) {
  return (
    <PopupShell onClose={() => setPromptFullscreen(false)} label="System Prompt" zClassName="z-50"
      overlayClassName="bg-slate-950/95 backdrop-blur-sm"
      panelClassName="bg-slate-950/95 sm:rounded-none sm:border-0" presentation="fullscreen"
      dataAttribute="prompt-fullscreen"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-3 sm:px-5">
        <div className="flex items-center gap-3">
          <p className="text-body font-semibold text-white/80">System Prompt</p>
          {form.name && <span className="text-caption text-white/40">{form.name}</span>}
          <span className="text-caption text-white/35 tabular-nums">{form.system_prompt.length} chars</span>
          <div className="flex items-center rounded-md border border-white/10 overflow-hidden">
            <button
              type="button"
              onClick={() => setPromptPreview(false)}
              className={`px-2 py-0.5 text-caption transition ${!promptPreview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => setPromptPreview(true)}
              className={`px-2 py-0.5 text-caption transition ${promptPreview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
            >
              Preview
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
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
            </>
          )}
          <button
            type="button"
            onClick={onSave}
            disabled={!hasChanges || saving}
            className="px-3 py-1 rounded text-caption bg-cyan-500/20 border border-cyan-400/30 text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-40"
          >
            {saving ? "Saving..." : "Save"}
          </button>
          <button
            type="button"
            onClick={() => setPromptFullscreen(false)}
            className="px-3 py-1 rounded text-caption bg-white/10 border border-white/15 text-white/70 hover:bg-white/20"
          >
            Close
          </button>
        </div>
      </div>
      {promptPreview ? (
        <div className="flex-1 w-full px-6 py-4 overflow-y-auto">
          <CoreMarkdown content={form.system_prompt} className="markdown-body chat-markdown text-body leading-relaxed text-cyan-50" />
        </div>
      ) : (
        <textarea
          ref={promptRef}
          value={form.system_prompt}
          onChange={(event) => setForm({ ...form, system_prompt: event.target.value })}
          className="flex-1 w-full px-6 py-4 bg-transparent text-body leading-relaxed text-cyan-50 placeholder:text-white/30 focus:outline-none resize-none"
          autoFocus
        />
      )}
    </PopupShell>
  );
}
