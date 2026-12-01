/** App pages that can sit beside a pinned chat (WorkspaceSplitLayout). */
const DASHBOARD_ROUTES = ["/bots", "/users", "/ops", "/settings", "/chat/history", "/voice/voices", "/avatar/animations", "/avatar/bones", "/studio/media", "/tasks", "/studio", "/relay", "/repos"];

export function supportsWorkspaceSplit(pathname: string): boolean {
  if (pathname === "/") return true;
  return DASHBOARD_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

/** The bot whose chat route this is (`/chat/<slug>`), or null. */
export function chatRouteBot(pathname: string): string | null {
  const match = /^\/chat\/([^/?#]+)/.exec(pathname);
  if (!match || supportsWorkspaceSplit(pathname)) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
