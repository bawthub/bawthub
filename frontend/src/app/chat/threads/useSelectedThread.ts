"use client";

/**
 * useSelectedThread — read the selected thread (session) id from the URL.
 *
 * Mirrors useSelectedBot: `/chat/[bot]/[thread]` is the ONLY source of truth
 * for thread selection (TASK-254 / M2a). No thread segment → `null` →
 * continuous mode, which is the default and behaves exactly like the
 * pre-threads chat.
 *
 * The segment must be id-shaped (UUID, or a `legacy-*` catch-all id from the
 * TASK-284 backfill) so the static `/chat/[bot]/threads` index route and any
 * future static sibling can never be misread as a thread id. React Router
 * ranks static segments above dynamic ones, so `threads` never reaches the
 * `:thread` param in the first place — the shape guard is defense in depth
 * for typo'd/hand-edited URLs.
 */

import { useContext, useMemo } from "react";
import { PaneRouteContext } from "@/lib/paneRoute";
import { useParams } from "@/lib/routing";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEGACY_RE = /^legacy-[a-z0-9][a-z0-9-]{0,28}$/;

/** True when the string is a plausible session id (UUID or legacy-<bot>). */
export function isThreadIdShaped(value: string): boolean {
  return UUID_RE.test(value) || LEGACY_RE.test(value);
}

/**
 * Selected thread id for the current route, or null (continuous mode).
 * Safe on non-thread routes (no `:thread` param → null). Inside a side pane it
 * is that pane's own conversation, never the address's (usePaneRoute).
 */
export function useSelectedThread(): string | null {
  const params = useParams<{ thread?: string | string[] }>();
  const pane = useContext(PaneRouteContext);
  const routeThread = useMemo(() => {
    const raw = Array.isArray(params?.thread) ? params.thread[0] : params?.thread;
    if (!raw) return null;
    // React Router already decodes params; decoding again throws on a literal %.
    const decoded = raw.trim();
    return isThreadIdShaped(decoded) ? decoded : null;
  }, [params]);
  return pane ? pane.thread : routeThread;
}
