import { useRef } from "react";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { PopupShell } from "@/lib/ui";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { insertSnippet, PROMPT_SNIPPETS } from "./promptSnippets";

/** The system prompt in the whole window. A saved bot can also be saved from here. */
export function PromptFullscreenModal({ name, text, onText, preview: previewing, onPreview, onClose, save }: {
  name: string;
  text: string;
  /** Left out for someone who may only read it. */
  onText?: (text: string) => void;
  preview: boolean;
  onPreview: (preview: boolean) => void;
  onClose: () => void;
  save?: { onSave: () => void; hasChanges: boolean; saving: boolean };
}) {
  useBackClosesViewer();
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const preview = previewing || !onText;
  return (
    <PopupShell onClose={onClose} label="System Prompt"
      overlayClassName="bg-slate-950/95 backdrop-blur-sm"
      panelClassName="bg-slate-950/95 sm:rounded-none sm:border-0" presentation="fullscreen"
      dataAttribute="prompt-fullscreen"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-3 sm:px-5">
        <div className="flex min-w-0 max-w-full items-center gap-3">
          <p className="shrink-0 text-body font-semibold text-white/80">System Prompt</p>
          {name && <span title={name} className="min-w-0 truncate text-caption text-white/40">{name}</span>}
          <span className="shrink-0 text-caption text-white/35 tabular-nums">{text.length} chars</span>
          {onText && <div className="flex shrink-0 items-center rounded-md border border-white/10 overflow-hidden">
            <button
              type="button"
              onClick={() => onPreview(false)}
              className={`px-2 py-0.5 text-caption transition ${!preview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => onPreview(true)}
              className={`px-2 py-0.5 text-caption transition ${preview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
            >
              Preview
            </button>
          </div>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onText && !preview && (
            <>
              {PROMPT_SNIPPETS.map((snippet) => (
                <button
                  key={snippet.id}
                  type="button"
                  onClick={() => insertSnippet(boxRef.current, text, snippet, onText)}
                  className="selection-highlight-soft px-1.5 py-0.5 rounded text-caption border hover:bg-cyan-500/25"
                >
                  +{snippet.label.split(" ")[0]}
                </button>
              ))}
            </>
          )}
          {save && <button
            type="button"
            onClick={save.onSave}
            disabled={!save.hasChanges || save.saving}
            className="px-3 py-1 rounded text-caption bg-cyan-500/20 border border-cyan-400/30 text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-40"
          >
            {save.saving ? "Saving..." : "Save"}
          </button>}
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 rounded text-caption bg-white/10 border border-white/15 text-white/70 hover:bg-white/20"
          >
            Close
          </button>
        </div>
      </div>
      {preview ? (
        <div className="flex-1 w-full px-6 py-4 overflow-y-auto">
          <CoreMarkdown content={text} className="markdown-body chat-markdown text-body leading-relaxed text-cyan-50" />
        </div>
      ) : (
        <textarea
          ref={boxRef}
          value={text}
          onChange={(event) => onText?.(event.target.value)}
          className="flex-1 w-full px-6 py-4 bg-transparent text-body leading-relaxed text-cyan-50 placeholder:text-white/30 focus:outline-none resize-none"
          autoFocus
        />
      )}
    </PopupShell>
  );
}
