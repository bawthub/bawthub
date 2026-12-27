import { useState } from "react";
import { Pencil } from "lucide-react";
import { type ProjectWithTasks } from "./projectsView";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { EditConflictNotice } from "@/lib/EditConflictNotice";
import { useEditDraft } from "@/lib/useEditDraft";
import { countByStatus, STATUS_META } from "@/app/tasks/taskStatus";
import { ProjectCopyButtons } from "./ProjectCopyButtons";

/** The project's description, edited in place, with its copy buttons and task counts. */
export function ProjectOverview({ project, totalSuffix, onPatch }: {
  project: ProjectWithTasks;
  /** " (12 total)" while the status filter hides some of its tasks. */
  totalSuffix: string;
  onPatch: (data: Record<string, unknown>) => void;
}) {
  const [descExpanded, setDescExpanded] = useState(false);
  const descEdit = useEditDraft(project.description ?? "", (text) => onPatch({ description: text || null }), { multiline: true });
  const visibleTaskCount = project.tasks.length;
  const statusCounts = countByStatus(project.tasks);

  return (
    <section
      className="rounded-[1.35rem] border border-white/10 bg-black/20 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="text-caption font-semibold uppercase tracking-[0.22em] text-white/45">
          Overview
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <ProjectCopyButtons project={project} className="inline-flex rounded-xl border border-white/12 bg-black/20 p-2 text-white/45 transition hover:border-white/20 hover:bg-white/[0.06] hover:text-white/80" />
        </div>
      </div>

      <div className="mt-2">
        {descEdit.editing ? (
          <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
            <textarea
              autoFocus
              {...descEdit.field}
              placeholder="Project description (supports markdown)..."
              className="w-full rounded-xl border border-blue-400/40 bg-white/[0.06] px-3 py-2 text-caption text-white font-mono min-h-[120px] resize-y focus:outline-none"
            />
            <EditConflictNotice conflict={descEdit.conflict} />
          </div>
        ) : (
          <div
            role="button"
            tabIndex={0}
            onClick={(e) => { e.stopPropagation(); descEdit.start(); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); descEdit.start(); } }}
            className="relative w-full text-left rounded-xl border border-white/8 bg-black/20 px-3 py-2 hover:border-white/20 hover:bg-white/[0.03] transition cursor-text group/desc"
            title="Click to edit"
          >
            {project.description ? (
              <div className={!descExpanded ? "line-clamp-4" : ""}>
                <CoreMarkdown content={project.description} className="markdown-body chat-markdown chat-compact text-caption text-white/70 leading-relaxed" />
              </div>
            ) : (
              <span className="text-caption text-white/30 italic">Add a description...</span>
            )}
            <span className="absolute top-2 right-2 opacity-0 group-hover/desc:opacity-100 inline-flex items-center gap-1 rounded-lg border border-white/15 bg-slate-900/90 px-2 py-1 text-caption text-white/60 transition pointer-events-none">
              <Pencil className="h-3 w-3" /> Edit
            </span>
          </div>
        )}
        {!descEdit.editing && (project.description?.length ?? 0) > 120 && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setDescExpanded((v) => !v); }}
            className="mt-1 text-caption text-white/35 hover:text-white/60 transition"
          >
            {descExpanded ? "Show less" : "Show more"}
          </button>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-caption text-white/55">
        <span className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1">
          Tasks {visibleTaskCount}
          {totalSuffix}
        </span>
        {statusCounts.map(({ status, count }) => (
          <span key={status} className={`rounded-full border px-2.5 py-1 ${STATUS_META[status].badge}`}>
            {STATUS_META[status].label} {count}
          </span>
        ))}
      </div>
    </section>
  );
}
