/**
 * App-level routing utilities.
 *
 * Wraps react-router-dom hooks to provide a consistent API across the app.
 * These are NOT compat shims — they're the permanent routing layer.
 */

import { useContext, useMemo } from "react";
import {
  useNavigate,
  useLocation,
  useSearchParams as useRRSearchParams,
  useParams as useRRParams,
} from "react-router-dom";
import { PaneRouteContext } from "./paneRoute";

/** App router — wraps useNavigate with push/replace/back/refresh. Inside a side
 *  chat pane, that bot's own conversations open in the pane instead. */
export function useRouter() {
  const navigate = useNavigate();
  const openInPane = useContext(PaneRouteContext)?.open;
  // Stable identity so effects that depend on the router don't re-run (and
  // tear down in-flight state) on every render.
  return useMemo(() => ({
    push: (url: string, options?: Record<string, unknown>) => { void options; if (!openInPane?.(url)) navigate(url); },
    replace: (url: string, options?: Record<string, unknown>) => { void options; if (!openInPane?.(url)) navigate(url, { replace: true }); },
    back: () => navigate(-1),
    forward: () => navigate(1),
    refresh: () => window.location.reload(),
    prefetch: (url: string) => {
      void url; // no-op in SPA
    },
  }), [navigate, openInPane]);
}

/** Current pathname — wraps useLocation().pathname. */
export function usePathname(): string {
  return useLocation().pathname;
}

/** Search params — returns the URLSearchParams object directly (not the tuple). */
export function useSearchParams(): URLSearchParams {
  const [params] = useRRSearchParams();
  return params;
}

/** Route params — typed to accept both Next.js and React Router param shapes. */
export function useParams<
  T extends Record<string, string | string[] | undefined> = Record<string, string | undefined>,
>(): T {
  return useRRParams() as unknown as T;
}
