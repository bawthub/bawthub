"use client";

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAppResync } from "@/app/chat/stream/appResync";
import { openLiveStream, type LiveStream } from "@/lib/liveStream";
import { mergeWorkFrame, savedAgain, type RepoWork } from "./work/repoWorkState";
import type { RepoFileEntry, RepoWorkFrame } from "./workspace/types";

export type { RepoFileEntry };

export type RepoSummary = {
  branch?: string;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  changed?: number;
  lastCommit?: { sha: string; subject: string; committedAt: string } | null;
  error?: string;
};

export type TrackedRepoWithSummary = {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  /** "worktree": a discovered linked worktree of `parentId`, read-only (TASK-1837). */
  kind?: "repo" | "worktree";
  parentId?: string;
  /** Owner and task from the branch/path convention; display data only. */
  owner?: string | null;
  task?: string | null;
  summary: RepoSummary;
};

export type RepoStatusResponse = {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: RepoFileEntry[];
};

export type RepoDiffResponse = {
  oldText: string;
  newText: string;
  binary: boolean;
  truncated: boolean;
  unchanged?: boolean;
};

export type RepoBrowseResponse = {
  path: string;
  parentPath: string | null;
  isGitRepo: boolean;
  entries: Array<{ name: string; path: string; isGitRepo: boolean }>;
};

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, { cache: "no-store", ...init });
  const payload = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(payload.error ?? `Request failed (${res.status})`);
  }
  return payload;
}

export const REPO_WORK_QUERY_KEY = ["repos", "work"] as const;
export const WORKSPACE_EVENTS_URL = "/api/repos/workspace/events";
const STREAM_QUERY_KEY = ["repos-stream"] as const;
const PROGRESS_QUERY_KEY = ["repos-progress"] as const;

export function repoDiffQueryKey(repoId: string | null, file: string | null, staged: boolean) {
  return ["repos", repoId, "diff", file, staged] as const;
}

export type WorkspaceScanProgress = {
  id: string;
  kind: "list" | "status" | "provenance";
  phase: string;
  label: string;
  done: number;
  total: number;
  startedAt: string;
};

export type WorkspaceProgressResponse = { now: string; scans: WorkspaceScanProgress[] };

/** "lost": the stream dropped; what is shown is the last thing it said. */
export type StreamState = "connecting" | "live" | "lost";

/**
 * Everything the Repos page shows (TASK-3722), pushed on one stream while the
 * tab is visible: the first frame is complete, later ones carry only what moved.
 */
export function useRepoWork(userId: string) {
  const qc = useQueryClient();
  const reopen = useRef<() => void>(() => {});
  // A stream the browser gave up on (a server restart) opens again with the app's own.
  useAppResync(() => reopen.current());
  useEffect(() => {
    if (typeof EventSource === "undefined" || !userId) return;
    let source: LiveStream | null = null;
    const state = (next: StreamState) => qc.setQueryData([...STREAM_QUERY_KEY, userId], next);
    const open = () => {
      if (source || document.visibilityState !== "visible") return;
      state("connecting");
      source = openLiveStream(`${WORKSPACE_EVENTS_URL}?${new URLSearchParams({ user: userId })}`);
      source.addEventListener("work", (event) => {
        const frame = parseFrame<RepoWorkFrame>(event);
        if (!frame) return;
        const key = [...REPO_WORK_QUERY_KEY, userId];
        const before = qc.getQueryData<RepoWork>(key);
        const next = mergeWorkFrame(before, frame);
        qc.setQueryData(key, next);
        state("live");
        // An open diff reloads when its own file was saved again, and only then.
        for (const file of savedAgain(before, frame.trees)) {
          void qc.invalidateQueries({ queryKey: repoDiffQueryKey(file.repoId, file.path, file.staged), exact: true });
        }
      });
      source.addEventListener("progress", (event) => {
        const data = parseFrame<WorkspaceProgressResponse>(event);
        if (data && Array.isArray(data.scans)) qc.setQueryData(PROGRESS_QUERY_KEY, data);
      });
      // The browser reconnects by itself; the next frame clears this.
      source.addEventListener("error", () => {
        state("lost");
        if (source?.readyState === EventSource.CLOSED) close();
      });
    };
    const close = () => {
      source?.close();
      source = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") open();
      else close();
    };
    reopen.current = open;
    open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      reopen.current = () => {};
      close();
    };
  }, [qc, userId]);
  const work = useQuery<RepoWork>({
    queryKey: [...REPO_WORK_QUERY_KEY, userId], enabled: false, staleTime: Infinity,
    queryFn: async () => mergeWorkFrame(undefined, await requestJson<RepoWorkFrame>(`/api/repos/work?${new URLSearchParams({ user: userId })}`)),
  });
  const stream = useQuery<StreamState>({
    queryKey: [...STREAM_QUERY_KEY, userId], enabled: false, staleTime: Infinity, queryFn: () => "connecting",
  });
  return { work: work.data, receivedAt: work.dataUpdatedAt, stream: stream.data ?? "connecting" };
}

function parseFrame<T>(event: Event): T | null {
  try {
    return JSON.parse((event as MessageEvent<string>).data) as T;
  } catch {
    return null;
  }
}

/** What a full read is doing, from `progress` frames on the same stream. */
export function useWorkspaceProgress() {
  return useQuery<WorkspaceProgressResponse>({
    queryKey: PROGRESS_QUERY_KEY, enabled: false, staleTime: Infinity,
    queryFn: () => ({ now: new Date().toISOString(), scans: [] }),
  });
}

/** Reads every repository again now. Resolves when that read has finished. */
export function refreshRepoWork() {
  return requestJson<{ ok: boolean }>("/api/repos/work/refresh", { method: "POST" });
}

/** A repository was added or removed: the stream brings the new list. */
function listChanged<T>(result: T): T {
  void refreshRepoWork().catch(() => { /* the server's own periodic read picks it up */ });
  return result;
}

/** Live Git diff for one workspace file (current bytes, not a saved snapshot). */
export function fetchRepoDiff(repoId: string, file: string, staged: boolean, signal?: AbortSignal) {
  return requestJson<RepoDiffResponse>(
    `/api/repos/${repoId}/diff?file=${encodeURIComponent(file)}&staged=${staged ? 1 : 0}`,
    { signal },
  );
}

export function useRepoDiff(
  repoId: string | null,
  file: string | null,
  staged: boolean,
) {
  return useQuery({
    queryKey: repoDiffQueryKey(repoId, file, staged),
    queryFn: ({ signal }) => fetchRepoDiff(repoId!, file ?? "", staged, signal),
    // The Repos stream reloads it when the file is saved again.
    enabled: repoId != null && file != null,
  });
}

export function useRepoBrowse(path: string, enabled: boolean) {
  return useQuery({
    queryKey: ["repos", "browse", path],
    queryFn: () => requestJson<RepoBrowseResponse>(`/api/repos/browse?path=${encodeURIComponent(path)}`),
    enabled,
  });
}

export async function addRepo(name: string, path: string) {
  return listChanged(await requestJson<{ repo: { id: string } }>("/api/repos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, path }),
  }));
}

export async function cloneRepo(input: { url: string; name?: string; branch?: string }) {
  return listChanged(await requestJson<{ repo: { id: string; name: string; path: string } }>("/api/repos/clone", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function removeRepo(id: string) {
  return listChanged(await requestJson<{ ok: boolean }>(`/api/repos/${id}`, {
    method: "DELETE",
  }));
}
