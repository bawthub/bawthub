"use client";

import { useEffect } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAppResync } from "@/app/chat/stream/appResync";
import type { WorkspaceProvenanceResponse, WorkspaceStatusResponse } from "./workspace/types";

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

export type RepoFileEntry = {
  path: string;
  origPath?: string;
  status: string;
  staged: boolean;
  submodule: boolean;
  added: number | null;
  deleted: number | null;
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

export const REPOS_LIST_QUERY_KEY = ["repos"] as const;
export const WORKSPACE_STATUS_QUERY_KEY = ["repos", "workspace", "status"] as const;

/** Full list; refetched when the workspace fingerprint changes, not on a timer. */
export function useRepos() {
  return useQuery({
    queryKey: REPOS_LIST_QUERY_KEY,
    queryFn: () =>
      requestJson<{ repos: TrackedRepoWithSummary[] }>("/api/repos"),
    staleTime: Infinity,
  });
}

/** Full status scan; refetched when the workspace fingerprint changes, not on a timer. */
export function useWorkspaceStatus() {
  return useQuery({
    queryKey: WORKSPACE_STATUS_QUERY_KEY,
    queryFn: () => requestJson<WorkspaceStatusResponse>("/api/repos/workspace/status"),
    staleTime: Infinity,
  });
}

export type WorkspaceFingerprintResponse = { fingerprint: string; trees: number; generatedAt: string };

export const WORKSPACE_EVENTS_URL = "/api/repos/workspace/events";
const FINGERPRINT_QUERY_KEY = ["repos-fingerprint"] as const;
const PROGRESS_QUERY_KEY = ["repos-progress"] as const;

/**
 * Cheap change detector in place of the full scans (TASK-2032). The server
 * pushes it on the workspace event stream while this page is visible
 * (TASK-2109: Git/file watcher, no browser poll). That stream's reopen and the
 * app's resync reconcile anything missed; there is no timer (TASK-1184).
 */
export function useWorkspaceFingerprint() {
  useWorkspaceEvents();
  const qc = useQueryClient();
  useAppResync(() => { void qc.invalidateQueries({ queryKey: FINGERPRINT_QUERY_KEY, exact: true }); });
  return useQuery({
    queryKey: FINGERPRINT_QUERY_KEY,
    queryFn: () => requestJson<WorkspaceFingerprintResponse>("/api/repos/workspace/fingerprint"),
  });
}

/** One EventSource while the tab is visible; frames land in the query cache. */
function useWorkspaceEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let source: EventSource | null = null;
    const open = () => {
      if (source || document.visibilityState !== "visible") return;
      source = new EventSource(WORKSPACE_EVENTS_URL);
      source.addEventListener("fingerprint", (event) => {
        const data = parseFrame<WorkspaceFingerprintResponse>(event);
        if (data?.fingerprint) qc.setQueryData(FINGERPRINT_QUERY_KEY, data);
      });
      source.addEventListener("progress", (event) => {
        const data = parseFrame<WorkspaceProgressResponse>(event);
        if (data && Array.isArray(data.scans)) qc.setQueryData(PROGRESS_QUERY_KEY, data);
      });
    };
    const close = () => {
      source?.close();
      source = null;
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return close();
      open();
      // Whatever moved while hidden.
      void qc.invalidateQueries({ queryKey: FINGERPRINT_QUERY_KEY, exact: true });
    };
    open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      close();
    };
  }, [qc]);
}

function parseFrame<T>(event: Event): T | null {
  try {
    return JSON.parse((event as MessageEvent<string>).data) as T;
  } catch {
    return null;
  }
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

/**
 * Server-side scan progress while the page waits on a scan: one read, then
 * `progress` frames on the workspace event stream (TASK-2109).
 */
export function useWorkspaceProgress(active: boolean) {
  return useQuery({
    queryKey: PROGRESS_QUERY_KEY,
    queryFn: () => requestJson<WorkspaceProgressResponse>("/api/repos/workspace/progress"),
    enabled: active,
    gcTime: 0,
  });
}

/** Status polls independently; an expensive provenance scan is a user-refreshable snapshot. */
export function workspaceProvenanceQueryOptions(enabled: boolean, fingerprint: string | undefined, userId: string) {
  return queryOptions({
    queryKey: ["repos", "workspace", "provenance", userId],
    queryFn: () => requestJson<WorkspaceProvenanceResponse>("/api/repos/workspace/provenance", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(userId ? { "X-Entity-Hint": userId } : {}),
      },
      body: "{}",
    }),
    enabled: enabled && Boolean(fingerprint) && Boolean(userId),
    staleTime: Infinity,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export function useWorkspaceProvenance(enabled: boolean, fingerprint: string | undefined, userId: string) {
  return useQuery(workspaceProvenanceQueryOptions(enabled, fingerprint, userId));
}

export function repoDiffQueryKey(repoId: string | null, file: string | null, staged: boolean) {
  return ["repos", repoId, "diff", file, staged] as const;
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
    // Refreshed by the workspace fingerprint (repos page), not a timer.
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
  return requestJson<{ repo: { id: string } }>("/api/repos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, path }),
  });
}

export async function cloneRepo(input: { url: string; name?: string; branch?: string }) {
  return requestJson<{ repo: { id: string; name: string; path: string } }>("/api/repos/clone", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function removeRepo(id: string) {
  return requestJson<{ ok: boolean }>(`/api/repos/${id}`, {
    method: "DELETE",
  });
}
