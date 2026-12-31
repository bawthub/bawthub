import { useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { ChevronDown, ChevronRight, Maximize2 } from "lucide-react";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { PROMPT_SNIPPETS, type PromptSnippet } from "@/app/botForm/promptSnippets";
import { PromptWriterRow } from "@/app/botForm/PromptWriterRow";
import { useGrowingTextarea } from "@/app/botForm/useGrowingTextarea";
import { type SavedPrompt, usePromptWriter } from "@/app/botForm/usePromptWriter";
import { ADMIN_ONLY_INSTRUCTIONS } from "@/lib/useIsAdmin";
import type { BotEditorForm, PromptRevision } from "../_lib/types";

const chip = "min-h-8 px-2 py-0.5 rounded text-caption bg-white/10 border border-white/15 text-white/70 hover:bg-white/15 hover:text-white/85";
/** The box fits its text: at least ~4 lines, at most most of the screen, then it scrolls. */
const PROMPT_MIN_PX = 112;
const promptMaxPx = () => Math.max(PROMPT_MIN_PX, Math.round((typeof window === "undefined" ? 800 : window.innerHeight) * 0.7));

function InsertMenu({ onInsert, disabled }: { onInsert: (snippet: PromptSnippet) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  useOverlayEscape(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((v) => !v)}
        className="selection-highlight-soft inline-flex min-h-8 items-center gap-1 px-2 py-0.5 rounded text-caption border hover:bg-cyan-500/25 disabled:opacity-50">
        + Insert <ChevronDown className="h-3.5 w-3.5" />
      </button>
      {open && (
        <div role="menu" aria-label="Insert snippet" className="absolute right-0 top-full z-30 mt-1 w-48 rounded-xl border border-white/10 bg-slate-950/95 p-1 shadow-xl backdrop-blur">
          {PROMPT_SNIPPETS.map((snippet) => (
            <button key={snippet.id} type="button" role="menuitem"
              onClick={() => { setOpen(false); onInsert(snippet); }}
              className="flex min-h-11 w-full items-center rounded-lg px-3 py-2 text-left text-body text-white/85 hover:bg-white/10">
              {snippet.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function SystemPromptSection({
  slug,
  form,
  setForm,
  saved,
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
  footer,
  readOnly = false,
}: {
  /** The server keeps the prompt from this person: the card says so instead. */
  readOnly?: boolean;
  slug: string;
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  /** The prompt as the bot has it now, and how often the form was put back to it. */
  saved: SavedPrompt | null;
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
  /** Extra one-line rows inside the prompt card, e.g. prompt overrides. */
  footer?: ReactNode;
}) {
  const asText = readOnly || promptPreview;
  const writer = usePromptWriter({
    text: form.system_prompt, name: form.name, bot: slug, saved,
    onText: (system_prompt) => setForm((prev) => prev && { ...prev, system_prompt }),
  });
  const busy = !!writer.busy;
  useGrowingTextarea(promptRef, form.system_prompt, { min: PROMPT_MIN_PX, max: promptMaxPx, shown: !asText });

  return (
    <div className="flex flex-col gap-2">
      <div className="rounded-lg border border-white/10 bg-black/20 p-3 flex flex-col min-h-0">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-caption uppercase tracking-[0.14em] text-white/35">System Prompt</p>
            {!readOnly && <div className="flex items-center rounded-md border border-white/10 overflow-hidden">
              <button
                type="button"
                onClick={() => setPromptPreview(false)}
                className={`min-h-8 px-2 py-0.5 text-caption transition ${!promptPreview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => setPromptPreview(true)}
                className={`min-h-8 px-2 py-0.5 text-caption transition ${promptPreview ? "bg-white/15 text-white/80" : "bg-transparent text-white/40 hover:text-white/60"}`}
              >
                Preview
              </button>
            </div>}
          </div>
          {!readOnly && <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-white/35 tabular-nums">{form.system_prompt.length} chars</span>
            {!asText && <InsertMenu onInsert={onInsertSnippet} disabled={busy} />}
            {!asText && <button
              type="button"
              onClick={() => form && onSaveRevision("Manual snapshot", form.system_prompt)}
              className={chip}
            >
              Snapshot
            </button>}
            <button
              type="button"
              onClick={() => setPromptFullscreen(true)}
              disabled={busy}
              className={`${chip} inline-flex items-center disabled:opacity-50`}
              title="Expand fullscreen"
              aria-label="Expand fullscreen"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>}
        </div>
        {asText ? (
          <div className="w-full min-h-28 max-h-[70vh] px-3 py-3 rounded-lg bg-black/50 border border-white/10 overflow-y-auto">
            {readOnly ? <p className="text-body text-white/60">{ADMIN_ONLY_INSTRUCTIONS}</p> : form.system_prompt.trim()
              ? <CoreMarkdown content={form.system_prompt} className="markdown-body chat-markdown text-label leading-relaxed text-cyan-50" />
              : <p className="text-body text-white/60">No system prompt yet.</p>}
          </div>
        ) : (
          <textarea
            ref={promptRef}
            aria-label="System prompt"
            value={form.system_prompt}
            readOnly={busy}
            aria-busy={busy || undefined}
            onChange={(event) => setForm({ ...form, system_prompt: event.target.value })}
            className="w-full min-h-28 px-3 py-3 rounded-lg bg-black/50 border border-cyan-400/30 text-label leading-relaxed text-cyan-50 placeholder:text-white/30 focus:outline-none focus:border-cyan-300/60 resize-none read-only:opacity-60"
          />
        )}

        {!readOnly && <div className="mt-2"><PromptWriterRow existing writer={writer} blank={!form.system_prompt.trim()} /></div>}

        {!readOnly && <div className="mt-2 border-t border-white/10 pt-1">
          <button
            type="button"
            onClick={() => setRevisionsOpen((prev) => !prev)}
            aria-expanded={revisionsOpen}
            className="flex min-h-11 w-full items-center justify-between gap-2 rounded px-1 text-left text-caption text-white/55 hover:text-white/75"
          >
            <span>Revisions {revisions.length}</span>
            {revisionsOpen ? <ChevronDown className="h-4 w-4 text-white/35" /> : <ChevronRight className="h-4 w-4 text-white/35" />}
          </button>
          {revisionsOpen && (
            <div className="max-h-[200px] overflow-y-auto rounded-lg border border-white/10">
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
                      className={chip}
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => setRevisions((prev) => prev.filter((item) => item.id !== revision.id))}
                      className="min-h-8 px-2 py-0.5 rounded text-caption bg-red-500/15 border border-red-400/30 text-red-200 hover:bg-red-500/25"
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
        {footer}
      </div>
    </div>
  );
}
