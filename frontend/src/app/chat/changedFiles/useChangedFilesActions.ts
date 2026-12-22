"use client";

import { useState } from "react";
import { splitCommittableFiles } from "./committable";
import { fileCount } from "./dockRepos";
import { actionableSummary, collapseSnapshots, summarize } from "./reconciliation";
import type { ChangedFilesSummary, CommitChangedFiles } from "./types";
import { useChangedFileDecisions } from "./useChangedFileDecisions";
import type { useChangedFilesDock } from "./useChangedFilesDock";

type ScopeAction = { label: string; detail: string; run: () => Promise<void> };

/**
 * What can be done with a conversation's changed files. Commit all takes every
 * pending file, Commit turn the latest reply's; both open the commit review
 * first (scratch-only scopes are dismissed instead, as nothing can be committed).
 * Live files are read-only until the reply saves them, and nothing is committed
 * while a reply is running.
 */
export function useChangedFilesActions({ dock, sessionId, onCommit, replying, onCommitted }: {
  dock: ReturnType<typeof useChangedFilesDock>;
  sessionId: string | null;
  onCommit?: CommitChangedFiles;
  replying: boolean;
  /** A commit request was confirmed and sent. */
  onCommitted: () => void;
}) {
  const { conversation, latestTurn, live } = dock;
  const session = conversation.resolvedSessionId ?? sessionId;
  const aggregate = conversation.summary ?? null;
  const decisions = useChangedFileDecisions(aggregate, session);
  const [sending, setSending] = useState(false);

  const commitScope = (summary: ChangedFilesSummary, labels: { commit: string; dismiss: string }, detail: string): ScopeAction => {
    const dismissOnly = !splitCommittableFiles(summary.files).committable.length;
    return {
      label: dismissOnly ? labels.dismiss : labels.commit,
      detail,
      run: async () => {
        if (!onCommit) return;
        setSending(true);
        try {
          await onCommit(summary, session, { dismissOnly });
          if (!dismissOnly) onCommitted();
        } catch {
          // Cancelled review or failed send, both already shown: stay on the diff.
        } finally {
          setSending(false);
        }
      },
    };
  };

  const canCommit = !!onCommit && !replying && !live;
  const canIgnore = decisions.available && !live;
  const latest = latestTurn && actionableSummary(latestTurn);
  const others = conversation.otherSummary;
  const earlier = others && actionableSummary(summarize(others, collapseSnapshots(others.history_files ?? others.files)));

  return {
    sending,
    decisions,
    canIgnore,
    ignored: canIgnore ? collapseSnapshots(aggregate?.history_files ?? []).filter((file) => file.ignored) : [],
    commitAll: canCommit && aggregate?.total_files
      ? commitScope(aggregate, { commit: "Commit all", dismiss: "Dismiss all" }, fileCount(aggregate.total_files)) : null,
    commitTurn: canCommit && latest?.total_files
      ? commitScope(latest, { commit: latestTurn?.commit_requested ? "Retry commit turn" : "Commit turn", dismiss: "Dismiss turn" },
        `Latest reply · ${fileCount(latest.total_files)}`) : null,
    ignoreScopes: canIgnore ? [
      { key: "ignore-latest", scope: "Latest reply", files: latest?.files ?? [] },
      { key: "ignore-earlier", scope: "Earlier changes", files: earlier?.files ?? [] },
    ].filter(({ files }) => files.length > 0) : [],
  };
}
