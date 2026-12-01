/**
 * TASK-705: URL is the source of truth for chat's task binding.
 *
 * An explicit `?task=TASK-N` belongs only to the pane displaying the URL's
 * bot/session, never a pinned or manual sibling. Opening history does not
 * opt into this binding. Clearing removes the query only from its owner.
 *
 * This is deliberately narrower than server-side `isTaskRef` (which also
 * accepts free-form slugs). The URL contract only ever carries TASK-N
 * references — anything else is ignored.
 */
import { useCallback, useMemo } from "react";
import { useSearchParams } from "@/lib/routing";
import { useLocation, useNavigate, useParams } from "react-router-dom";

const TASK_URL_PARAM = "task";
const TASK_N_RE = /^TASK-\d{1,10}$/i;

export interface TaskBinding {
  /** Uppercased TASK-N ref when the URL query resolves to a valid binding. */
  taskRef: string | null;
  /** Remove the `task` param from the URL, preserving pathname + other params. */
  clear: () => void;
}

export function isTaskBindingRef(value: unknown): value is string {
  return typeof value === "string" && TASK_N_RE.test(value.trim());
}

export function useTaskBindingParam({ botId, sessionId }: {
  botId: string | null | undefined;
  sessionId: string | null;
}): TaskBinding {
  const params = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const route = useParams<{ bot?: string; thread?: string }>();
  const ownsBinding = Boolean(botId && botId === route.bot?.trim()
    && sessionId === (route.thread?.trim() || null));

  const taskRef = useMemo<string | null>(() => {
    if (!ownsBinding) return null;
    const raw = params.get(TASK_URL_PARAM)?.trim() ?? "";
    return isTaskBindingRef(raw) ? raw.toUpperCase() : null;
  }, [params, ownsBinding]);

  const clear = useCallback(() => {
    if (!ownsBinding || !taskRef) return;
    // Build a fresh URLSearchParams from the current location so the drop is
    // atomic with whatever else is in the query at click time — the reference
    // from useSearchParams may lag by a render if navigation was in flight.
    const next = new URLSearchParams(location.search);
    if (!next.has(TASK_URL_PARAM)) return;
    next.delete(TASK_URL_PARAM);
    const suffix = next.toString();
    navigate(
      { pathname: location.pathname, search: suffix ? `?${suffix}` : "" },
      { replace: true },
    );
  }, [location.pathname, location.search, navigate, ownsBinding, taskRef]);

  return { taskRef, clear };
}

/**
 * Construct an explicitly task-bound deep-link. Browsing a task's conversation
 * must use the plain chat URL instead; durable membership is not send intent.
 */
export function withTaskBinding(url: string, taskRef: string): string {
  if (!isTaskBindingRef(taskRef)) return url;
  const trimmed = url.trim();
  const [pathAndQuery, hash] = trimmed.split("#");
  const separator = pathAndQuery.includes("?") ? "&" : "?";
  const suffix = `${separator}${TASK_URL_PARAM}=${encodeURIComponent(taskRef.toUpperCase())}`;
  return hash ? `${pathAndQuery}${suffix}#${hash}` : `${pathAndQuery}${suffix}`;
}
