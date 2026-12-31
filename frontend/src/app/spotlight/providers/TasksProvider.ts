"use client";

/**
 * Tasks provider — Spotlight search over the agent task system.
 *
 * Reuses the shared typed client `agentsApi.listTasks({ q })` (which proxies
 * `/api/tasks/tasks?q=…`) rather than re-implementing the fetch/URL/error
 * handling — the route already does case-insensitive FTS across title,
 * description, and shortId, and returns an unbounded `total` for the
 * "showing N of M" disclosure. Soft-deleted tasks are excluded server-side.
 *
 * Selecting a result opens the shared task modal IN PLACE via
 * useTaskModalStore (mounted app-wide as <GlobalTaskModal>), so the user
 * never leaves the page they're on. The `href`
 * (`/tasks/projects?task=<shortId>`) is kept as the shareable deep-link
 * fallback — that page honours the `?task=` anchor (resolve shortId →
 * expand project → open modal → strip param). The `url` field the API
 * attaches (`/tasks/tasks/<shortId>`) is a working quicklink route too,
 * but it navigates away from the page, so it is not used here.
 *
 * Facets: the route does a single substring match mode (no fts/trgm split),
 * so no match-mode picker is declared. It DOES honor the shared time ranges
 * — `opts.since` is forwarded as a lower bound on `updatedAt`, the same
 * field rendered as the result's relative time — so the 24h/7d/30d/All chips
 * actually filter this section instead of being silently ignored.
 */

import { ListTodo } from "lucide-react";
import { agentsApi, type AgentTask } from "@/app/tasks/api";
import { parseLabelQuery } from "@/lib/taskLabels";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import type {
  SearchOptions,
  SearchProvider,
  SearchProviderResult,
  SearchResult,
} from "../SearchProvider";
import { TIME_RANGES } from "../facets";
import { quoteSafe } from "../refUtils";

const SNIPPET_MAX = 120;

function snippet(text: string | null | undefined): string {
  if (!text) return "";
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length <= SNIPPET_MAX ? trimmed : trimmed.slice(0, SNIPPET_MAX) + "…";
}

/**
 * One Spotlight row for a task. The ID and status render as a TaskTag and a
 * status badge (`task`), so the subtitle is only the detail: the
 * plain-language `outcome` (TASK-1010), else the description.
 */
export function toTaskSearchResult(t: AgentTask): SearchResult {
  const detail = snippet(t.outcome) || snippet(t.description);
  return {
    id: t.id,
    title: t.title,
    // id and focusRank drive the row's one-click Focus (TASK-1401).
    task: { shortId: t.shortId, status: t.status, id: t.id, focusRank: t.focusRank ?? null, ...(t.labels?.length ? { labels: t.labels } : {}) },
    ...(detail ? { subtitle: detail } : {}),
    // Color-coded project group; status already has its own badge.
    ...(t.project?.name ? { badge: t.project.name, badgeColor: t.project.color } : {}),
    href: `/tasks/projects?task=${encodeURIComponent(t.shortId)}`,
    // Open the shared task modal in place — don't leave the current page.
    // `href` stays as the shareable deep-link fallback.
    onSelect: () => useTaskModalStore.getState().openTask(t.id),
    timestamp: t.updatedAt,
    // Paste-to-bot ref: shortId + title inline (the gist) plus the
    // matching tool call for full detail (description, steps, deps).
    copyRef: `${t.shortId} "${quoteSafe(t.title)}" — tasks_get("${t.shortId}")`,
  };
}

/**
 * Server order for Spotlight's Order setting (TASK-1592). Best matches (the
 * default) asks the route to rank; the other orders load the newest matches
 * and Spotlight reorders what loaded, as for the other providers.
 */
export function tasksSort(sortBy: string | undefined): "relevance" | "updated" {
  return !sortBy || sortBy === "relevance" ? "relevance" : "updated";
}

export const TasksProvider: SearchProvider = {
  id: "tasks",
  label: "Tasks",
  icon: ListTodo,
  timeRanges: TIME_RANGES,

  async search(query: string, opts: SearchOptions): Promise<SearchProviderResult> {
    const trimmed = query.trim();
    // A bare `label:` is still being typed; it matches nothing yet.
    const { labels, text } = parseLabelQuery(trimmed);
    if (!labels.length && !text) return { results: [], totalCount: 0 };

    // Forward the active time window. `opts.since` is absolute Unix seconds
    // (or undefined for "All time"); the route lower-bounds `updatedAt` by it.
    const payload = await agentsApi.listTasks(
      { q: trimmed, limit: opts.limit, sort: tasksSort(opts.sortBy), since: opts.since },
      { signal: opts.signal },
    );
    if (!Array.isArray(payload?.tasks)) {
      throw new Error("Tasks search returned an invalid payload");
    }

    const results: SearchResult[] = payload.tasks.map(toTaskSearchResult);

    return {
      results,
      totalCount: typeof payload.total === "number" ? payload.total : results.length,
    };
  },
};
