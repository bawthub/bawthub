"use client";

/**
 * Task popup "Changed files" (TASK-704, TASK-1599): container.
 *
 * Wires the pure `TaskChangedFilesView` to the task's commits, its linked-turn
 * context, and the shared diff surfaces. Commit rows open the continuous diff
 * document over the task's commits; uncommitted turn edits render through the
 * shared `ChangedFilesRow` (immutable turn snapshots, never the live tree).
 */

import { useMemo, useState } from "react";
import ChangedFilesRow from "@/app/chat/changedFiles/ChangedFilesRow";
import DiffDocumentModal from "@/app/diffs/DiffDocumentModal";
import { snapshotDiffEntries, snapshotEntryId } from "@/app/chat/changedFiles/diffDocument";
import { useTaskConversationContext } from "@/app/tasks/taskContext/useTaskConversationContext";
import { useForeignCommits, useTaskCommits } from "@/app/tasks/taskCommits/api";
import { classifyTaskTurnFiles } from "@/app/tasks/taskCommits/scope";
import { commitDiffEntries, commitEntryId, singleCommitEntry } from "@/app/tasks/taskCommits/entries";
import type { DiffDocumentEntry } from "@/app/diffs/document";
import { TaskChangedFilesView, type UncommittedRenderer } from "./TaskChangedFilesView";

const renderUncommitted: UncommittedRenderer = (summary) => (
  <ChangedFilesRow summary={summary} variant="inline" scopeLabel="Uncommitted changes" />
);

type OpenDocument = { title: string; entries: DiffDocumentEntry[]; initialId: string };

export default function TaskChangedFilesSection({ taskRef }: { taskRef: string }) {
  const context = useTaskConversationContext(taskRef);
  const commits = useTaskCommits(taskRef);
  const scope = useMemo(
    () => classifyTaskTurnFiles(context.data, commits.data?.repos ?? []),
    [context.data, commits.data],
  );
  const foreign = useForeignCommits(taskRef, scope.foreignKeys);
  const [open, setOpen] = useState<OpenDocument | null>(null);

  const error = (commits.error ?? context.error) as Error | null;
  return (
    <>
      <TaskChangedFilesView
        taskRef={taskRef}
        commits={commits.data}
        scope={scope}
        foreign={foreign.data}
        isLoading={Boolean(taskRef) && (commits.isPending || context.isPending)}
        error={error}
        failures={context.data?.partial ? context.data.failures : []}
        renderUncommitted={renderUncommitted}
        onRetry={() => { void context.refetch(); void commits.refetch(); }}
        retrying={context.isRefetching || commits.isRefetching}
        onOpenCommit={(repo, file, commit) => {
          const entries = commitDiffEntries(taskRef, commits.data?.repos ?? []);
          if (commit) {
            setOpen({
              title: `${taskRef} · one commit`,
              entries: [singleCommitEntry(taskRef, repo, file, commit)],
              initialId: commitEntryId(taskRef, repo.repoId, file.path, commit),
            });
          } else {
            setOpen({ title: `${taskRef} commits`, entries, initialId: commitEntryId(taskRef, repo.repoId, file.path) });
          }
        }}
        onOpenAlsoEdited={(item) => {
          const files = scope.alsoEdited.map((also) => also.file);
          setOpen({
            title: "Also edited in these turns",
            entries: snapshotDiffEntries([{ key: "also", label: "Also edited", files }]),
            initialId: snapshotEntryId(item.file),
          });
        }}
      />
      {open && (
        <DiffDocumentModal
          repoFilter
          entries={open.entries}
          title={open.title}
          initialId={open.initialId}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
