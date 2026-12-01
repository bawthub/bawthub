"use client";

/**
 * Review-before-send dialog for scoped commit requests. Shows the diffstat for
 * the scope (committable files grouped by repo, scratch files called out as
 * excluded) and the fully rendered prompt in an editable textarea. Nothing is
 * sent and no state is cleared until the user confirms.
 */
import { FileWarning, GitCommitHorizontal, Loader2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PopupShell } from "@/lib/ui";
import { splitCommittableFiles } from "./committable";
import { buildChangedFileGroups, displayPathForChangedFile, workspaceTag } from "./fileTree";
import type { ChangedFileEntry } from "./types";
import type { CommitPreviewState } from "./useCommitPreview";

function FileStat({ entry }: { entry: ChangedFileEntry }) {
  return (
    <li className="flex items-center gap-2 py-0.5 font-mono text-caption">
      <span className="min-w-0 flex-1 break-all text-white/75">
        {displayPathForChangedFile(entry)}
      </span>
      {workspaceTag(entry) && <span className="shrink-0 text-sky-300/75">{workspaceTag(entry)}</span>}
      {typeof entry.additions === "number" && (
        <span className="shrink-0 text-emerald-300/90">+{entry.additions}</span>
      )}
      {typeof entry.deletions === "number" && entry.deletions > 0 && (
        <span className="shrink-0 text-rose-300/90">−{entry.deletions}</span>
      )}
    </li>
  );
}

interface PreviewOptions {
  /** Optional delivery controls; chat already knows its recipient. */
  children?: ReactNode;
  /** Reviewed, read-only context appended verbatim to the edited message. */
  evidence?: string;
  error?: string | null;
  confirmDisabled?: boolean;
}

function DialogBody({
  state,
  onConfirm,
  onCancel,
  children,
  evidence,
  error,
  confirmDisabled,
}: PreviewOptions & {
  state: CommitPreviewState;
  onConfirm: (prompt: string) => void;
  onCancel: () => void;
}) {
  const [prompt, setPrompt] = useState(state.prompt);
  const sending = state.phase === "sending";
  const loading = state.phase === "loading";
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        if (!sending) onCancel();
      }
    };
    // Consume Escape before Repos' selection handler can clear the reviewed files.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel, sending]);

  const { committable, scratch } = useMemo(
    () => splitCommittableFiles(state.summary.files),
    [state.summary.files],
  );
  const groups = useMemo(() => buildChangedFileGroups(committable), [committable]);

  return (
    <PopupShell onClose={onCancel} closeDisabled={sending} label="Review commit request"
      overlayClassName="bg-black/60 backdrop-blur-sm"
      panelClassName="bg-slate-900"
      dataAttribute="commit-preview"
    >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-reading font-semibold text-white/90">
              <GitCommitHorizontal className="h-4 w-4 text-emerald-300/80" />
              Review commit request
            </h2>
            <p className="mt-1 text-body text-white/55">
              {committable.length} file{committable.length === 1 ? "" : "s"} across{" "}
              {groups.length} repo{groups.length === 1 ? "" : "s"} — this message
              {evidence ? " and the ownership evidence below are" : " is"} sent to the bot only when you confirm.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={sending}
            aria-label="Cancel"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-white/50 transition-colors hover:bg-white/10 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          <div className="flex flex-col gap-2">
            {groups.map((group) => (
              <section
                key={group.key}
                className="rounded-lg border border-white/10 bg-slate-950/40 px-3 py-2"
              >
                <div className="text-caption font-semibold uppercase tracking-[0.08em] text-white/70">
                  {group.label}
                </div>
                <ul className="mt-1">
                  {group.files.slice(0, 6).map((file, index) => (
                    <FileStat key={`${file.entry.repo_key}:${file.entry.path}:${index}`} entry={file.entry} />
                  ))}
                </ul>
                {group.files.length > 6 && (
                  <details>
                    <summary tabIndex={0} className="min-h-11 cursor-pointer py-3 text-caption text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
                      Show {group.files.length - 6} more files
                    </summary>
                    <ul>
                      {group.files.slice(6).map((file, index) => (
                        <FileStat key={`${file.entry.repo_key}:${file.entry.path}:${index}`} entry={file.entry} />
                      ))}
                    </ul>
                  </details>
                )}
              </section>
            ))}
            {scratch.length > 0 && (
              <section className="rounded-lg border border-amber-300/15 bg-amber-400/[0.04] px-3 py-2">
                <div className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-[0.08em] text-amber-200/70">
                  <FileWarning className="h-3 w-3" />
                  Excluded — can't be committed
                </div>
                <ul className="mt-1 opacity-60">
                  {scratch.map((entry) => (
                    <FileStat key={`${entry.repo_key}:${entry.path}`} entry={entry} />
                  ))}
                </ul>
              </section>
            )}
          </div>

          {children}

          {loading ? (
            <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-slate-950/40 px-3 py-6 text-body text-white/50">
              <Loader2 className="h-4 w-4 animate-spin" />
              Rendering commit message…
            </div>
          ) : (
            <label className="block space-y-1.5 text-body text-white/70">
              <span>Commit request message</span>
              <textarea
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                disabled={sending}
                spellCheck={false}
                rows={Math.min(18, Math.max(8, prompt.split("\n").length + 1))}
                className="w-full resize-y rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 font-mono text-reading leading-relaxed text-white/85 outline-none placeholder:text-white/25 focus:border-sky-400/50 disabled:opacity-50 sm:text-caption"
                aria-label="Commit request message"
              />
            </label>
          )}
          {evidence && (
            <details className="rounded-lg border border-white/10 bg-slate-950/40 px-3">
              <summary tabIndex={0} className="min-h-11 cursor-pointer py-3 text-body text-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
                Ownership evidence · included with request
              </summary>
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words pb-3 font-mono text-caption text-white/60">{evidence}</pre>
            </details>
          )}
          {error && <p role="alert" className="rounded-lg border border-rose-400/20 bg-rose-400/10 px-3 py-2 text-body text-rose-200">{error}</p>}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={sending}
            className="min-h-11 rounded-full border border-white/15 px-4 py-1.5 text-body text-white/70 transition-colors hover:bg-white/10 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(evidence ? `${prompt}\n\n${evidence}` : prompt)}
            disabled={sending || loading || confirmDisabled || !prompt.trim()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-emerald-300/25 bg-emerald-400/10 px-4 py-1.5 text-body font-semibold text-emerald-200 transition-colors hover:border-emerald-300/45 hover:bg-emerald-400/20 hover:text-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/70 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {sending
              ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Sending…</>
              : <><GitCommitHorizontal className="h-3.5 w-3.5" /> Send commit request</>}
          </button>
        </div>
    </PopupShell>
  );
}

export default function CommitPreviewDialog({
  state,
  onConfirm,
  onCancel,
  ...options
}: PreviewOptions & {
  state: CommitPreviewState | null;
  onConfirm: (prompt: string) => void;
  onCancel: () => void;
}) {
  if (state === null) return null;
  // Keyed on the upstream prompt: a refreshed template remounts the editable
  // value. PopupShell owns the body portal, focus and guarded dismissal.
  return <DialogBody key={state.prompt} state={state} onConfirm={onConfirm} onCancel={onCancel} {...options} />;
}
