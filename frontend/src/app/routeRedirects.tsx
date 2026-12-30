/**
 * Moved addresses. A route that only sends the visitor elsewhere is declared
 * with `redirect(to)`, so the same rule moves the browser and lets
 * `resolvePage` say where an address ends without opening it (TASK-4663).
 */
import { matchRoutes, Navigate, useLocation, useParams, type Params, type RouteObject } from "react-router-dom";
import NotFound from "@/app/not-found";

export interface RedirectSource {
  pathname: string;
  search: string;
  hash: string;
  params: Readonly<Params>;
}

/** The new in-app address, or null when the old one never led anywhere. */
export type RedirectTarget = (from: RedirectSource) => string | null;

const MAX_HOPS = 10;

function RedirectRoute({ to }: { to: RedirectTarget }) {
  const { pathname, search, hash } = useLocation();
  const params = useParams();
  const target = to({ pathname, search, hash, params });
  return target === null ? <NotFound /> : <Navigate to={target} replace />;
}

/** Route fields for an address that has moved: `{ path: "old", ...redirect(() => "/new") }`. */
export function redirect(to: RedirectTarget): Pick<RouteObject, "element" | "handle"> {
  return { element: <RedirectRoute to={to} />, handle: { redirectTo: to } };
}

/** The address `href` ends on once redirects are followed; null when the app has no such page. */
export function resolvePage(routes: RouteObject[], href: string): string | null {
  let current = href;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const { pathname, search, hash } = new URL(current, "https://site.invalid");
    const match = matchRoutes(routes, { pathname, search, hash })?.at(-1);
    if (!match || match.route.path === "*") return null;
    const redirectTo = (match.route.handle as { redirectTo?: RedirectTarget } | undefined)?.redirectTo;
    if (!redirectTo) return current;
    const next = redirectTo({ pathname, search, hash, params: match.params });
    if (next === null) return null;
    current = next;
  }
  return null;
}
