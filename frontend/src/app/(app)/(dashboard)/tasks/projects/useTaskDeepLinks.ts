import { useState, useCallback, useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { useProjectsView, type ProjectTask, type ProjectWithTasks } from "./projectsView";

/** Links to one task (`?task=`, a card id or TASK-N) or one project (`?project=`): opens the project
 *  that holds it, points the list at the task, and drops the parameter once it has been shown. */
export function useTaskDeepLinks({ projects, unassignedTasks, setExpandedProject }: {
  projects: ProjectWithTasks[];
  unassignedTasks: ProjectTask[];
  setExpandedProject: (id: string | null) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const clearSearch = useProjectsView((s) => s.clearQuery);
  const statusPicks = useProjectsView((s) => s.statusPicks);

  const searchParamsString = searchParams.toString();
  const deepLinkedTaskParam = searchParams.get("task")?.trim() || null;
  const isShortIdParam = deepLinkedTaskParam ? /^TASK-\d+$/i.test(deepLinkedTaskParam) : false;
  // For UUID params we can set state immediately; shortIds need resolution from loaded data
  const [targetTaskId, setTargetTaskId] = useState<string | null>(isShortIdParam ? null : deepLinkedTaskParam);
  // Keeps the deep-linked task visible even after highlight animation clears targetTaskId.
  // Cleared when user manually changes the status filter or navigates away.
  const [exemptTaskId, setExemptTaskId] = useState<string | null>(isShortIdParam ? null : deepLinkedTaskParam);
  // Track the raw param for shortId resolution
  const [pendingShortId, setPendingShortId] = useState<string | null>(isShortIdParam ? deepLinkedTaskParam!.toUpperCase() : null);
  // Picking a status in the bar ends a deep link's exemption, as it did when
  // the switch was on the page. queueMicrotask: react-hooks/set-state-in-effect.
  useEffect(() => {
    if (statusPicks > 0) queueMicrotask(() => setExemptTaskId(null));
  }, [statusPicks]);

  // When URL param changes, update local state. queueMicrotask defers the
  // setState calls into a callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!deepLinkedTaskParam) {
      queueMicrotask(() => {
        setTargetTaskId(null);
        setPendingShortId(null);
      });
      return;
    }
    const isShort = /^TASK-\d+$/i.test(deepLinkedTaskParam);
    queueMicrotask(() => {
      if (isShort) {
        setPendingShortId(deepLinkedTaskParam.toUpperCase());
        clearSearch();
      } else {
        setTargetTaskId(deepLinkedTaskParam);
        setExemptTaskId(deepLinkedTaskParam);
        setPendingShortId(null);
        clearSearch();
      }
    });
  }, [deepLinkedTaskParam, clearSearch]);

  // Resolve pendingShortId → UUID once project/task data is loaded. The
  // setState calls run in a microtask callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!pendingShortId) return;
    const allTasks = [
      ...projects.flatMap((p) => p.tasks),
      ...unassignedTasks,
    ];
    const match = allTasks.find((t) => t.shortId === pendingShortId);
    if (match) {
      queueMicrotask(() => {
        setTargetTaskId(match.id);
        setExemptTaskId(match.id);
        setPendingShortId(null);
      });
    }
  }, [pendingShortId, projects, unassignedTasks]);

  // Deep-link: auto-expand the project containing the target task once data
  // loads. queueMicrotask defers setState into a callback (satisfies
  // react-hooks/set-state-in-effect).
  useEffect(() => {
    const lookupId = targetTaskId || pendingShortId;
    if (!lookupId || projects.length === 0) return;
    const ownerProject = projects.find((p) =>
      p.tasks.some((t) => t.id === lookupId || t.shortId === lookupId),
    );
    if (ownerProject) {
      queueMicrotask(() => setExpandedProject(ownerProject.id));
    }
  }, [targetTaskId, pendingShortId, projects, setExpandedProject]);

  // Deep-link: ?project=<id> — expand the matching project once data loads,
  // then strip the param so reloads/back behave. Mirrors the ?task= flow above.
  // Used by Spotlight's Projects provider (href = /tasks/projects?project=<id>).
  const deepLinkedProjectParam = searchParams.get("project")?.trim() || null;
  useEffect(() => {
    if (!deepLinkedProjectParam || projects.length === 0) return;
    const match = projects.find((p) => p.id === deepLinkedProjectParam);
    if (!match) return;
    queueMicrotask(() => setExpandedProject(match.id));
    const nextParams = new URLSearchParams(searchParamsString);
    nextParams.delete("project");
    const nextHref = nextParams.toString() ? `${pathname}?${nextParams.toString()}` : pathname;
    router.replace(nextHref, { scroll: false });
  }, [deepLinkedProjectParam, projects, setExpandedProject, searchParamsString, pathname, router]);

  // Called by TaskRow after scroll + highlight completes — clear the URL param
  // AND drop the filter exemption so future status changes can move the task
  // out of view normally. Without this, deep-linking to a task would pin it
  // visible under any filter forever, hiding the effect of status changes.
  const handleTargetReached = useCallback(() => {
    setTargetTaskId(null);
    setExemptTaskId(null);
    const nextParams = new URLSearchParams(searchParamsString);
    nextParams.delete("task");
    const nextHref = nextParams.toString() ? `${pathname}?${nextParams.toString()}` : pathname;
    router.replace(nextHref, { scroll: false });
  }, [pathname, router, searchParamsString]);

  return { targetTaskId, exemptTaskId, handleTargetReached };
}
