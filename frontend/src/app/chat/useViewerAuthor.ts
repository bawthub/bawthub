"use client";

import { useQuery } from "@tanstack/react-query";

/** Mirrors llm-bawt entity_presentation.DEFAULT_USER_COLOR. */
export const DEFAULT_USER_COLOR = "#012f7b";
import { normalizeMessageAuthor, type MessageAuthor } from "./messageAuthor";

export const viewerAuthorQueryKey = (id: string) =>
  ["identity-presentation", "user", id.trim().toLowerCase()] as const;

async function fetchUserPresentation(entityId: string): Promise<unknown> {
  const response = await fetch(
    `/api/chat/proxy/v1/profiles/user/${encodeURIComponent(entityId)}`,
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Viewer presentation lookup failed (${response.status})`);
  const raw: unknown = await response.json();
  const author = normalizeMessageAuthor(raw);
  if (author.entityType !== "user" || author.entityId !== entityId || !author.presentationResolved) {
    throw new Error("Invalid viewer presentation");
  }
  if (typeof raw === "object" && raw !== null && !(raw as { color?: string }).color?.trim()) {
    // Match EntityPresentationResolver's default for an existing, uncolored
    // user so the optimistic row and its eventual history envelope agree:
    // every uncolored person gets one dark blue (TASK-3018, TASK-3526).
    return { ...raw, color: DEFAULT_USER_COLOR };
  }
  return raw;
}

/** A missing profile (404) is settled; an unfulfilled or failed lookup is not. */
export function useViewerAuthorState(entityId: string | null | undefined) {
  const key = viewerAuthorQueryKey(entityId ?? "");
  const { data, errorUpdateCount, refetch } = useQuery({
    queryKey: key,
    queryFn: () => fetchUserPresentation(key[2]),
    enabled: key[2].length > 0,
    staleTime: 300_000,
    gcTime: 900_000,
    select: (raw: unknown) => raw ? normalizeMessageAuthor(raw) : null,
  });
  const viewerPending = !!key[2] && data === undefined;
  return { viewerAuthor: data ?? null, viewerPending, viewerFailed: viewerPending && errorUpdateCount > 0, retryViewer: refetch };
}

export function useViewerAuthor(entityId: string | null | undefined): MessageAuthor | null {
  return useViewerAuthorState(entityId).viewerAuthor;
}
