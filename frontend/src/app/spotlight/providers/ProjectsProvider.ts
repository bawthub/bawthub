"use client";

/**
 * Projects provider — Spotlight search over agent projects.
 *
 * The projects route (`/api/tasks/projects`) returns the full set with no
 * server-side query filter, so this provider fetches once (via the shared
 * `agentsApi.listProjects`) and filters client-side by name/description.
 * The project set is small (tens, not thousands), so an in-memory contains
 * filter is correct and cheap — no backend change needed.
 *
 * Ranking: name matches outrank description-only matches; within a tier,
 * more recently updated wins. `totalCount` is the full match count so the
 * dropdown can show "N of M" even though only `limit` rows render.
 *
 * Deep-link target: `/tasks/projects?project=<id>`. The projects page honours
 * the `?project=` anchor — expanding the matching project and stripping the
 * param afterward (mirrors the existing `?task=` deep-link on that page).
 */

import { FolderKanban } from "lucide-react";
import { agentsApi, type AgentProject } from "@/app/tasks/api";
import type {
  SearchOptions,
  SearchProvider,
  SearchProviderResult,
  SearchResult,
} from "../SearchProvider";
import { quoteSafe } from "../refUtils";

const SNIPPET_MAX = 120;

function snippet(text: string | null | undefined): string {
  if (!text) return "";
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length <= SNIPPET_MAX ? trimmed : trimmed.slice(0, SNIPPET_MAX) + "…";
}

/** 0 = name match (best), 1 = description-only match, 2 = no match (filtered out). */
function matchTier(project: AgentProject, q: string): number {
  if (project.name.toLowerCase().includes(q)) return 0;
  if ((project.description ?? "").toLowerCase().includes(q)) return 1;
  return 2;
}

function toResult(project: AgentProject): SearchResult {
  const taskCount = project._count?.tasks ?? 0;
  return {
    id: project.id,
    title: project.name,
    subtitle: snippet(project.description) || `${taskCount} task${taskCount === 1 ? "" : "s"}`,
    badge: `${taskCount} task${taskCount === 1 ? "" : "s"}`,
    badgeColor: project.color,
    href: `/tasks/projects?project=${encodeURIComponent(project.id)}`,
    timestamp: project.updatedAt,
    // Paste-to-bot ref: project name inline (the gist) plus the matching
    // tool call for full detail (contextPrompt, tasks, config).
    copyRef: `Project "${quoteSafe(project.name)}" — projects_get("${project.id}")`,
  };
}

export const ProjectsProvider: SearchProvider = {
  id: "projects",
  label: "Projects",
  icon: FolderKanban,

  async search(query: string, opts: SearchOptions): Promise<SearchProviderResult> {
    const q = query.trim().toLowerCase();
    if (!q) return { results: [], totalCount: 0 };

    // `detail: true` is what attaches `_count.tasks`. One fetch, abortable.
    const projects = await agentsApi.listProjects({ detail: true, signal: opts.signal });
    if (!Array.isArray(projects)) {
      throw new Error("Projects search returned an invalid payload");
    }

    const ranked = projects
      .map((p) => ({ p, tier: matchTier(p, q) }))
      .filter((x) => x.tier < 2)
      .sort((a, b) =>
        a.tier !== b.tier
          ? a.tier - b.tier
          : new Date(b.p.updatedAt).getTime() - new Date(a.p.updatedAt).getTime(),
      );

    return {
      results: ranked.slice(0, opts.limit).map((x) => toResult(x.p)),
      totalCount: ranked.length,
    };
  },
};
