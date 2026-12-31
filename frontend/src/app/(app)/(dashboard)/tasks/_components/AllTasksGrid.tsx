"use client";

/** The All Tasks page: every task the filters match, as a table on wide
 * screens and a list on phones, which never download the table's code. */

import { useEffect, useMemo } from "react";
import nextDynamic from "@/lib/lazyImport";
import { useBots } from "@/lib/useBots";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { useLabelFilter } from "@/app/tasks/TaskLabels";
import { Notice } from "@/lib/ui/Notice";
import AllTasksMobileList from "./AllTasksMobileList";
import RetryButton from "./RetryButton";
import { useTaskTextMatches, useTasksGrid } from "./useTasksGrid";
import { filterAllTasks, projectOptionsFor, statusAndTimeRows, useAllTasksView } from "../all/allTasksView";

const AllTasksTable = nextDynamic(() => import("./AllTasksTable"), {
  loading: () => <div className="px-4 py-10 text-center text-body text-white/40">Loading grid…</div>,
});

/** The `task-grid` breakpoint (globals.css): the table from here up, the list below. */
const TABLE_QUERY = "(min-width: 1360px)";

export default function AllTasksGrid() {
  const { bots } = useBots();
  const colorMap = useBotColors();
  const openTask = useTaskModalStore((s) => s.openTask);
  // Filters live in the section bar (all/AllTasksControls.tsx, TASK-1382);
  // this component only shows the rows they match.
  const stored = useAllTasksView((s) => s.filters);
  const { label } = useLabelFilter();
  const filters = useMemo(() => ({ ...stored, label }), [stored, label]);
  const anchor = useAllTasksView((s) => s.anchor);
  const resetAnchor = useAllTasksView((s) => s.resetAnchor);

  const { data, isLoading, isError, isFetching, refetch } = useTasksGrid();
  const textMatches = useTaskTextMatches(filters.query).matches;
  const rows = useMemo(
    () => filterAllTasks(data?.tasks ?? [], filters, anchor, textMatches),
    [data, filters, anchor, textMatches],
  );

  // A fresh visit measures "Updated within" from now.
  useEffect(() => { resetAnchor(); }, [resetAnchor]);

  // A picked project that no longer has tasks under the current status and
  // time resets to "all", so the page never sits empty on a stale filter.
  const setFilter = useAllTasksView((s) => s.setFilter);
  const pickedProject = filters.project;
  const projectGone = useMemo(() => {
    if (pickedProject === "all" || pickedProject === "none" || !data) return false;
    return !projectOptionsFor(statusAndTimeRows(data.tasks, filters, anchor)).some((o) => o.value === pickedProject);
  }, [data, filters, anchor, pickedProject]);
  useEffect(() => {
    if (projectGone) setFilter("project", "all");
  }, [projectGone, setFilter]);

  const table = useMediaQuery(TABLE_QUERY);
  if (isError) {
    return (
      <Notice tone="error" title="Couldn’t load tasks" action={<RetryButton onRetry={() => void refetch()} retrying={isFetching} />}>
        The task service did not return the All Tasks list.
      </Notice>
    );
  }
  return table
    ? <AllTasksTable rows={rows} bots={bots} colorMap={colorMap} onOpenTask={openTask} />
    : <AllTasksMobileList rows={rows} bots={bots} colorMap={colorMap} loading={isLoading} onOpenTask={openTask} />;
}
