"use client";

/**
 * TASK-914 dev-only fixture for the continuous diff document. Registered only
 * when `import.meta.env.DEV`. Renders the REAL ConversationChangedFilesCard
 * with synthetic snapshot rows; file bodies come from the real snapshot
 * endpoint, so browser tests route-mock
 * `/api/chat/proxy/v1/turn-changed-files/fx-*` to control latency and count
 * concurrency (unmocked, every section shows its file-local error state), and
 * `/api/repos/fx-{hub,llm}/files/*` for the Directory tab.
 *
 * Query: ?files=100 (default) — includes one >4k-changed-line file, duplicate
 * paths across repos and turns, rename, binary, no-content, ignored and scratch.
 */
import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import ConversationChangedFilesCard from "@/app/chat/changedFiles/ConversationChangedFilesCard";
import type {
  ChangedFileEntry,
  ChangedFilesSummary,
  ConversationChangedFilesSummary,
} from "@/app/chat/changedFiles/types";

const DIRS = ["frontend/src/app/chat", "frontend/src/app/diffs", "server/routes", "src/llm_bawt/service/a-rather-long-directory-name-to-test-wrapping/nested"];

function row(index: number, overrides: Partial<ChangedFileEntry> = {}): ChangedFileEntry {
  const repo = index % 3 === 0 ? { repo_key: "fx-llm", repo_label: "llm-bawt" } : { repo_key: "fx-hub", repo_label: "bawthub" };
  const size = 100 + ((index * 37) % 120);
  return {
    turn_id: index < 12 ? "fx-turn-current" : `fx-turn-${index % 5}`,
    ...repo,
    path: `${DIRS[index % DIRS.length]}/module_${String(index).padStart(3, "0")}.ts`,
    change_kind: "modified",
    additions: Math.ceil(size * 0.6),
    deletions: Math.floor(size * 0.4),
    binary: false,
    truncated: false,
    has_content: true,
    in_repo: true,
    snapshot_version: `fx-${index}`,
    created_at: new Date(Date.UTC(2026, 8, 25, 10, index % 60)).toISOString(),
    commit_state: "pending",
    ...overrides,
  };
}

export function buildFixtureFiles(count: number): ChangedFileEntry[] {
  const files: ChangedFileEntry[] = [];
  for (let index = 0; index < count; index += 1) files.push(row(index));
  const set = (index: number, overrides: Partial<ChangedFileEntry>) => {
    if (index < files.length) files[index] = { ...files[index], ...overrides };
  };
  set(1, { path: "frontend/src/app/chat/ChatUI.tsx" });
  set(2, { path: "frontend/src/app/chat/ChatUI.tsx", repo_key: "fx-llm", repo_label: "llm-bawt" });
  set(3, { turn_id: "fx-turn-current", path: "frontend/src/app/diffs/huge-generated-table.ts", additions: 4200, deletions: 300 });
  set(4, { change_kind: "renamed", old_path: "frontend/src/app/diffs/OldName.tsx", path: "frontend/src/app/diffs/NewName.tsx" });
  set(5, { binary: true, has_content: false, additions: null, deletions: null, path: "frontend/public/logo.png", change_kind: "added" });
  set(6, { has_content: false, path: "frontend/src/app/chat/gone.ts", change_kind: "deleted" });
  set(7, { in_repo: false, repo_key: "", repo_label: null, path: "/tmp/scratch-notes.md", change_kind: "added" });
  set(8, { truncated: true, path: "frontend/src/app/diffs/very-large-fixture.json" });
  set(20, { path: "frontend/src/app/chat/ChatUI.tsx", turn_id: "fx-turn-0", created_at: "2026-09-25T09:00:00Z" });
  set(21, { path: "frontend/src/app/chat/ChatUI.tsx", turn_id: "fx-turn-1", created_at: "2026-09-25T09:30:00Z" });
  set(30, { ignored: true, path: "frontend/src/app/chat/ignored-change.ts" });
  set(31, { additions: null, deletions: null, path: "server/routes/unknown-counts.ts" });
  return files.map((file) => file.in_repo ? { ...file, commit_evidence: { repo_id: file.repo_key, repo_path: file.path } } : file);
}

function summarize(turnId: string, files: ChangedFileEntry[]): ConversationChangedFilesSummary {
  return {
    turn_id: turnId,
    turn_ids: [...new Set(files.map((file) => file.turn_id))],
    files,
    history_files: files,
    total_files: files.length,
    total_additions: files.reduce((n, file) => n + (file.additions ?? 0), 0),
    total_deletions: files.reduce((n, file) => n + (file.deletions ?? 0), 0),
  };
}

export default function DiffFixturePage() {
  const [params] = useSearchParams();
  const count = Math.max(10, Math.min(400, Number(params.get("files")) || 100));
  const { current, other, aggregate } = useMemo(() => {
    const files = buildFixtureFiles(count);
    const currentFiles = files.filter((file) => file.turn_id === "fx-turn-current");
    const otherFiles = files.filter((file) => file.turn_id !== "fx-turn-current");
    return {
      current: summarize("fx-turn-current", currentFiles) as ChangedFilesSummary,
      other: summarize("fx-turn-current", otherFiles),
      aggregate: summarize("fx-turn-current", files),
    };
  }, [count]);

  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-4 p-3">
      <h1 className="text-body font-semibold text-white/80">Continuous diff fixture · {count} files (dev only)</h1>
      <ConversationChangedFilesCard
        currentTurn={current}
        aggregate={aggregate}
        otherTurns={other}
        loadingAggregate={false}
        sessionId="fx-session"
        onCommit={async () => { throw new Error("Fixture: commits are disabled"); }}
      />
      <div className="h-[120dvh] rounded-lg border border-dashed border-white/10 p-3 text-caption text-white/40">
        Spacer — verifies the page scroll position is restored after closing the viewer.
      </div>
    </div>
  );
}
