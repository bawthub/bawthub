/**
 * TASK-661: fetch persisted before/after bytes for one file a turn changed.
 *
 * Deliberately NOT the live repos diff endpoint (/api/repos/:id/diff) — that
 * one authorizes against the CURRENT dirty worktree and would 404 or show the
 * wrong bytes for a historical turn. This hits the turn-scoped endpoint that
 * serves the bytes frozen at turn time, so a diff stays correct after the
 * worktree changes again.
 */
import type { FileDiffContent } from "../../diffs/types";
import type {
  ConversationChangedFilesResult,
  ConversationChangedFilesSummary,
} from "./types";

/** Query key for immutable turn snapshot bytes (shared by single-file and document viewers). */
export function turnFileDiffQueryKey(turnId: string | null, repoKey: string | null, path: string | null) {
  return ["turn-file-diff", turnId, repoKey, path] as const;
}

export async function fetchTurnFileDiff(
  turnId: string,
  repoKey: string,
  path: string,
  signal?: AbortSignal,
): Promise<FileDiffContent> {
  const params = new URLSearchParams({ repo_key: repoKey, path });
  const res = await fetch(
    `/api/chat/proxy/v1/turn-changed-files/${encodeURIComponent(turnId)}/content?${params.toString()}`,
    { cache: "no-store", signal },
  );
  const payload = (await res.json().catch(() => ({}))) as FileDiffContent & { detail?: string };
  if (!res.ok) {
    throw new Error(payload.detail ?? `Request failed (${res.status})`);
  }
  return payload;
}

type UncommittedResponse = {
  session_id?: string | null;
  summary?: ConversationChangedFilesSummary;
  other_summary?: ConversationChangedFilesSummary;
  as_of?: number;
  detail?: string;
};

export function conversationChangedFilesQueryKey(
  botId: string,
  userId: string,
  sessionId: string | null,
) {
  return ["conversation-changed-files", botId, userId, sessionId ?? "active"] as const;
}

export async function fetchConversationChangedFiles(
  botId: string,
  userId: string,
  sessionId: string | null,
  anchorTurnId: string | null,
): Promise<ConversationChangedFilesResult> {
  const params = new URLSearchParams({ bot_id: botId, user_id: userId });
  if (sessionId) params.set("session_id", sessionId);
  if (anchorTurnId) params.set("anchor_turn_id", anchorTurnId);
  const response = await fetch(
    `/api/chat/proxy/v1/turn-changed-files/uncommitted?${params.toString()}`,
    { cache: "no-store" },
  );
  const payload = await response.json().catch(() => ({})) as UncommittedResponse;
  if (!response.ok || !payload.summary) {
    throw new Error(payload.detail ?? `Request failed (${response.status})`);
  }
  return {
    sessionId: payload.session_id ?? null,
    summary: payload.summary,
    otherSummary: payload.other_summary ?? {
      turn_id: anchorTurnId ?? "",
      turn_ids: [],
      files: [],
      total_files: 0,
      total_additions: 0,
      total_deletions: 0,
    },
    ...(typeof payload.as_of === "number" ? { asOf: payload.as_of } : {}),
  };
}

export async function markConversationChangedFilesCommitted(args: {
  botId: string;
  userId: string;
  sessionId: string | null;
  turnIds: string[];
}): Promise<void> {
  const response = await fetch("/api/chat/proxy/v1/turn-changed-files/commit-requested", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({
      bot_id: args.botId,
      user_id: args.userId,
      session_id: args.sessionId,
      turn_ids: args.turnIds,
    }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { detail?: string };
    throw new Error(payload.detail ?? `Request failed (${response.status})`);
  }
}

export async function setChangedFilesIgnored(args: {
  botId: string;
  userId: string;
  sessionId: string;
  files: import("./types").ChangedFileEntry[];
  ignored: boolean;
}): Promise<void> {
  const response = await fetch("/api/chat/proxy/v1/turn-changed-files/decision", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      bot_id: args.botId, user_id: args.userId, session_id: args.sessionId,
      ignored: args.ignored,
      files: args.files.map(({ turn_id, repo_key, path, snapshot_version }) => ({
        turn_id, repo_key, path, snapshot_version,
      })),
    }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { detail?: string };
    throw new Error(typeof payload.detail === "string" ? payload.detail : `Request failed (${response.status})`);
  }
}
