/**
 * A building's preview site (TASK-2131): what the house's preview serves and
 * a tappable way into it. Houses link to their own origin; the mansion links
 * to the shared dev site. Every value comes from the campus feed (pool config
 * and the house's own report), never derived here.
 */
import { TaskTag } from "@/app/tasks/TaskTag";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { TONE_TEXT, hostLabel, previewLinkable, previewOpenUrl, previewTone, type PlacePreview } from "./campusPreview";

export function PreviewCard({ p, compact = false }: { p: PlacePreview; compact?: boolean }) {
  const openTask = useTaskModalStore((s) => s.openTask);
  const tone = previewTone(p);
  // The same sanitised URL a building click opens, never the raw feed value.
  const href = previewOpenUrl(p);
  const serving = p.preview && p.preview !== "unknown" ? p.preview : null;
  return (
    <div className="campus-preview" data-tone={tone}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="campus-preview-dot" data-tone={tone} aria-hidden />
        <span className="text-caption font-semibold text-white/85">{p.shared ? "Shared dev site" : TONE_TEXT[tone]}</span>
        {serving?.task && (
          <button type="button" onClick={() => openTask(serving.task!)} aria-label={`Open ${serving.task}`}
            className="rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]">
            <TaskTag shortId={serving.task} />
          </button>
        )}
      </div>
      {p.shared ? (
        <p className="mt-1 text-caption text-white/55">The site everyone in the mansion shares.</p>
      ) : serving ? (
        <p className="mt-1 break-all text-caption text-white/65">
          Serving <span className="text-white/85">{serving.repo ?? "checkout"}</span>
          {" · "}<span className="font-mono text-white/85">{serving.branch ?? "detached"}</span>
          {serving.commit && <span className="font-mono text-white/50"> @{serving.commit}</span>}
          {!compact && <span className="block text-white/40">{serving.checkout}</span>}
        </p>
      ) : tone === "idle" ? (
        <p className="mt-1 text-caption text-white/50">Idle. The house starts a preview for whoever moves in.</p>
      ) : null}
      {p.host && !previewLinkable(p) ? (
        // TASK-2135: only a live preview is a link; otherwise say why not.
        <span className="campus-preview-open" data-disabled="true" aria-disabled="true"
          aria-label={`Preview ${hostLabel(p.host)} is not live: ${TONE_TEXT[tone]}`}>
          <span>{tone === "starting" ? "Preview starting…" : "Preview not running"}</span>
          <span className="truncate font-normal text-white/55">{hostLabel(p.host)}</span>
        </span>
      ) : p.host ? (
        <a href={href ?? undefined} target="_blank" rel="noopener noreferrer" className="campus-preview-open"
          aria-label={`Open ${p.shared ? "the shared dev site" : "preview"} ${hostLabel(p.host)} in a new tab`}>
          <span>{p.shared ? "Open dev site" : "Open preview"} ↗</span>
          <span className="truncate font-normal text-white/55">{hostLabel(p.host)}</span>
        </a>
      ) : (
        <p className="mt-2 text-caption text-white/45">No preview address configured for this house.</p>
      )}
    </div>
  );
}
