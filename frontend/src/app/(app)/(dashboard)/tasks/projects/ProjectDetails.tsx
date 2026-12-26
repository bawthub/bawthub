import { useState } from "react";
import { X, ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import ProjectDetailsDrawer from "./ProjectDetailsDrawer";
import { type ProjectWithTasks } from "./projectsView";
import ContextPromptEditor from "../_components/ContextPromptEditor";
import BotSelector from "../_components/BotSelector";
import ProjectChat from "../_components/ProjectChat";
import ProjectPlanButton from "../_components/ProjectPlanButton";
import { useBotBySlug } from "@/lib/useBots";
import { useBotColors } from "@/lib/bots/useBotColors";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { type AgentProject } from "@/app/tasks/api";
import { ProjectOverview } from "./ProjectOverview";

function ProjectBotSection({
  project,
  projectBot,
  projectBotPalette,
  onBotChange,
}: {
  project: AgentProject;
  projectBot: ReturnType<typeof useBotBySlug>["bot"];
  projectBotPalette: ReturnType<typeof getPalette> | null;
  onBotChange: (slug: string | null) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 text-caption font-medium text-white/60 hover:text-white/80 transition mb-2"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Project Bot
        {!open && projectBot && (
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-medium ml-1"
            style={
              projectBotPalette
                ? {
                    background: `linear-gradient(135deg, ${projectBotPalette.avatarFrom}20, ${projectBotPalette.avatarTo}16)`,
                    border: `1px solid ${projectBotPalette.avatarFrom}35`,
                    color: projectBotPalette.textColor,
                  }
                : { background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", color: "rgba(255,255,255,0.7)" }
            }
          >
            <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="xs" />
            {projectBot.name}
          </span>
        )}
        {!open && !projectBot && (
          <span className="text-caption text-white/25 ml-1">none</span>
        )}
      </button>
      {open && (
        <div className="space-y-2">
          {projectBot && (
            <button
              type="button"
              onClick={() => onBotChange(null)}
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption font-medium transition hover:scale-[1.01]"
              style={
                projectBotPalette
                  ? {
                      background: `linear-gradient(135deg, ${projectBotPalette.avatarFrom}20, ${projectBotPalette.avatarTo}16)`,
                      border: `1px solid ${projectBotPalette.avatarFrom}45`,
                      color: projectBotPalette.textColor,
                    }
                  : { background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", color: "rgba(255,255,255,0.78)" }
              }
              title={`Unassign ${projectBot.name}`}
            >
              <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="xs" />
              <span>Assigned: {projectBot.name}</span>
              <X className="h-3 w-3 opacity-70" />
            </button>
          )}
          <BotSelector
            selectedSlug={project.agentBotId ?? ""}
            onSelect={(slug) => { onBotChange(slug || null); setOpen(false); }}
          />
        </div>
      )}
    </div>
  );
}

/** Everything about one project besides its tasks, in the side drawer: overview, bot, plan, chat, context and delete. */
export function ProjectDetails({ project, totalSuffix, saving, onPatch, onDelete, onUpdated, onClose }: {
  project: ProjectWithTasks;
  totalSuffix: string;
  saving: boolean;
  onPatch: (data: Record<string, unknown>) => void;
  onDelete: () => Promise<void>;
  onUpdated: () => void;
  onClose: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const colorMap = useBotColors();
  const { bot: projectBot } = useBotBySlug(project.agentBotId);
  const projectBotPalette = projectBot ? getPalette(colorMap, projectBot.color) : null;
  const handleProjectBotChange = (slug: string | null) => onPatch({ agentBotId: slug });
  const handleDelete = async () => {
    await onDelete();
    setConfirmDelete(false);
  };

  return (
    <ProjectDetailsDrawer title={project.name} subtitle={project.description} onClose={onClose}>
          <ProjectOverview project={project} totalSuffix={totalSuffix} onPatch={onPatch} />

          <section className="rounded-2xl border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2">
              {projectBot ? (
                <>
                  <BotAvatar avatar={projectBot.avatar} palette={projectBotPalette} size="sm" />
                  <div className="min-w-0">
                    <p className="text-caption font-semibold uppercase tracking-[0.18em] text-white/35">Assigned Bot</p>
                    <p className="truncate text-body text-white/78">{projectBot.name}</p>
                  </div>
                </>
              ) : (
                <div>
                  <p className="text-caption font-semibold uppercase tracking-[0.18em] text-white/35">Assigned Bot</p>
                  <p className="text-body text-white/45">No project bot assigned yet.</p>
                </div>
              )}
            </div>
            <div className="mt-4">
              <ProjectBotSection project={project} projectBot={projectBot} projectBotPalette={projectBotPalette} onBotChange={handleProjectBotChange} />
            </div>
            <div className="mt-4 border-t border-white/8 pt-4">
              <p className="text-caption font-semibold uppercase tracking-[0.18em] text-white/35">Project Plan</p>
              <div className="mt-3">
                <ProjectPlanButton project={project} />
              </div>
            </div>
            <div className="mt-4 border-t border-white/8 pt-4">
              {!confirmDelete ? (
                <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1 rounded-lg border border-white/8 px-2.5 py-1.5 text-caption text-white/30 transition hover:border-red-400/25 hover:bg-red-500/10 hover:text-red-400">
                  <Trash2 className="h-3 w-3" /> Delete project
                </button>
              ) : (
                <div className="space-y-2">
                  <p className="text-caption text-red-300">Delete project and unlink tasks?</p>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={handleDelete} disabled={saving} className="rounded-lg border border-red-400/30 bg-red-500/15 px-2 py-1 text-caption font-semibold text-red-300 hover:bg-red-500/25 transition disabled:opacity-40">Yes</button>
                    <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-lg border border-white/10 px-2 py-1 text-caption text-white/50 hover:text-white hover:bg-white/5 transition">No</button>
                  </div>
                </div>
              )}
            </div>
          </section>

          {project.agentBotId && (
            <section className="space-y-2 rounded-2xl border border-white/10 bg-black/20 p-4">
              <div>
                <h3 className="text-body font-semibold text-white/75">Project Chat</h3>
                <p className="mt-1 text-caption text-white/38">Shared conversation with the assigned bot for the selected user.</p>
              </div>
              <ProjectChat project={project} />
            </section>
          )}

          <section className="rounded-2xl border border-white/10 bg-black/20 p-4">
            <ContextPromptEditor projectId={project.id} value={project.contextPrompt} onUpdated={onUpdated} />
          </section>
    </ProjectDetailsDrawer>
  );
}
