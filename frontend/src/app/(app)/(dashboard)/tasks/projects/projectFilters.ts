import { type ProjectTask, type ProjectWithTasks, type StatusFilter } from "./projectsView";
import { CLOSED_STATUSES, OPEN_STATUSES } from "@/app/tasks/taskStatus";
import { hasLabel } from "@/lib/taskLabels";

/** Which projects and tasks the page's status filter and search box show. */
export function taskMatchesQuery(task: ProjectTask, query: string): boolean {
  const q = query.toLowerCase();
  return (
    task.textMatch ||
    task.title.toLowerCase().includes(q) ||
    task.shortId.toLowerCase().includes(q) ||
    task.description?.toLowerCase().includes(q) ||
    task.outcome?.toLowerCase().includes(q) ||
    task.labels.some((label) => label.includes(q)) ||
    task.status.toLowerCase().includes(q)
  );
}

/** Only the tasks with every one of `labels`; a project left with none goes too. */
export function withLabels(projects: ProjectWithTasks[], labels: readonly string[]): ProjectWithTasks[] {
  if (labels.length === 0) return projects;
  return projects
    .map((project) => ({ ...project, tasks: tasksWithLabels(project.tasks, labels) }))
    .filter((project) => project.tasks.length > 0);
}

export function tasksWithLabels(tasks: ProjectTask[], labels: readonly string[]): ProjectTask[] {
  return labels.length === 0 ? tasks : tasks.filter((task) => labels.every((label) => hasLabel(task, label)));
}

export function filterTasksByStatus(tasks: ProjectTask[], filter: StatusFilter, exemptTaskId?: string | null): ProjectTask[] {
  if (filter === "all") return tasks;
  const allowed = filter === "open" ? OPEN_STATUSES : CLOSED_STATUSES;
  return tasks.filter((task) => task.id === exemptTaskId || allowed.has(task.status));
}

/** Derive whether a project is visible under a status filter based on its tasks. */
export function projectMatchesStatusFilter(project: ProjectWithTasks, filter: StatusFilter, exemptTaskId?: string | null): boolean {
  if (filter === "all") return true;
  const allTasks = project.tasks;
  // If any task in this project is the exempt (deep-linked) task, always show the project
  if (exemptTaskId && allTasks.some((t) => t.id === exemptTaskId)) return true;
  if (allTasks.length === 0) return filter === "open"; // new project → show under "open"
  const hasOpen = allTasks.some((t) => OPEN_STATUSES.has(t.status));
  return filter === "open" ? hasOpen : !hasOpen;
}

export function filterProjects(projects: ProjectWithTasks[], query: string): ProjectWithTasks[] {
  if (!query.trim()) return projects;
  const q = query.toLowerCase();

  const filtered = projects
    .map((project) => {
      const projectMatches =
        project.name.toLowerCase().includes(q) ||
        project.description?.toLowerCase().includes(q);

      if (projectMatches) return project;

      const matchingTasks = project.tasks.filter((task) => taskMatchesQuery(task, query));
      if (matchingTasks.length > 0) {
        return { ...project, tasks: matchingTasks };
      }

      return null;
    })
    .filter((proj): proj is ProjectWithTasks => proj !== null);

  // Re-sort by the most recently updated *visible* task so search results
  // reflect activity within the matching task set, not just project-level updatedAt.
  filtered.sort((a, b) => {
    const aLatest = Math.max(
      new Date(a.updatedAt).getTime(),
      ...a.tasks.map((t) => new Date(t.updatedAt).getTime()),
    );
    const bLatest = Math.max(
      new Date(b.updatedAt).getTime(),
      ...b.tasks.map((t) => new Date(t.updatedAt).getTime()),
    );
    return bLatest - aLatest;
  });

  return filtered;
}

export function filterTasks(tasks: ProjectTask[], query: string): ProjectTask[] {
  if (!query.trim()) return tasks;
  return tasks.filter((task) => taskMatchesQuery(task, query));
}
