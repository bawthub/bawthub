/**
 * TASK-1569: how a recall drill-down view reads its records and speakers.
 *
 * The server re-applies the current access policy on every read, so a view
 * may only ever show what it read itself. Every query key carries the view's
 * own nonce on top of the full identity (handle, bot, user, source): no two
 * views, and no two mounts of one view, share a cache entry. With gcTime 0,
 * no initial, seeded or placeholder data, an entry exists only while its view
 * is mounted, so whatever a view shows came from its own reads.
 *
 * React-free so the query layer is tested through the same observers the
 * hooks subscribe with.
 */

import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  EvidenceTransientError,
  evidenceKey,
  fetchEvidencePage,
  fetchEvidenceSummary,
  type EvidenceEntry,
  type EvidencePage,
  type EvidenceSummary,
} from "./recallEvidenceApi";

let views = 0;

/** A key part unique to one mounted view for this page's lifetime. */
export function newViewNonce(): string {
  views += 1;
  return `view-${views}`;
}

/**
 * Refetch on every mount, focus and reconnect; drop the moment the view
 * goes; never retry (a retry would hide a refusal behind a loading state).
 */
export const EVIDENCE_FRESHNESS = {
  staleTime: 0,
  gcTime: 0,
  retry: false,
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const;

export interface EvidenceViewIdentity {
  handle: string;
  botId: string;
  userId: string;
  /** This view's nonce (`newViewNonce`), stable for the view's life. */
  view: string;
}

export function evidenceListOptions({ handle, botId, userId, view, source }: EvidenceViewIdentity & { source: string }) {
  return infiniteQueryOptions({
    queryKey: ["recall-evidence", handle, source, botId, userId, view] as const,
    queryFn: ({ pageParam, signal }) => fetchEvidencePage({ handle, botId, userId, source, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: (last: EvidencePage) => {
      const next = last.offset + last.entries.length;
      return last.entries.length > 0 && next < last.total ? next : undefined;
    },
    enabled: !!handle && !!botId && !!userId,
    ...EVIDENCE_FRESHNESS,
  });
}

export function evidenceSummaryOptions({ handle, botId, userId, view }: EvidenceViewIdentity) {
  return queryOptions({
    queryKey: ["recall-evidence-summary", handle, botId, userId, view] as const,
    queryFn: ({ signal }) => fetchEvidenceSummary({ handle, botId, userId }, signal),
    enabled: !!handle && !!botId && !!userId,
    ...EVIDENCE_FRESHNESS,
  });
}

export type EvidenceListState =
  | { kind: "rows"; first: EvidencePage; rows: EvidenceEntry[] }
  | { kind: "failed" }
  | { kind: "changed" }
  | { kind: "empty" };

/**
 * What the record list may show, from this view's own query:
 * - any failure shows the error and none of the rows, except a transient
 *   (network, 5xx) "Show more" failure, which keeps the pages already read;
 * - a refusal (404 private or expired, 401/403, any other 4xx) on any page,
 *   or any failed reload, drops every row;
 * - pages whose counts differ were read under different policies, so the
 *   list starts over from the first page.
 */
export function evidenceListState(pages: EvidencePage[] | undefined, error: unknown, nextPageError: boolean): EvidenceListState {
  if (error != null && !(nextPageError && error instanceof EvidenceTransientError)) return { kind: "failed" };
  const first = pages?.[0];
  if (!first || !pages) return { kind: "empty" };
  const same = (page: EvidencePage) =>
    page.recorded === first.recorded && page.withheldNow === first.withheldNow && page.total === first.total;
  if (!pages.every(same)) return { kind: "changed" };
  return { kind: "rows", first, rows: pages.flatMap((page) => page.entries) };
}

/**
 * Speaker per cited record (`<source>:<id>`). A failed read, including a
 * failed reload of a summary shown before, has no speakers.
 */
export function citedSpeakers(summary: EvidenceSummary | undefined, failed: boolean): ReadonlyMap<string, string> {
  const speakers = new Map<string, string>();
  if (failed) return speakers;
  for (const entry of summary?.cited ?? []) {
    if (entry.speaker) speakers.set(evidenceKey(entry.source, entry.id), entry.speaker);
  }
  return speakers;
}
