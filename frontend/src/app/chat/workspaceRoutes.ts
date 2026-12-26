/** App pages that can sit beside a pinned chat (WorkspaceSplitLayout). */
const DASHBOARD_ROUTES = ["/bots", "/users", "/ops", "/settings", "/chat/history", "/voice/voices", "/avatar","/studio/media", "/tasks", "/studio", "/relay", "/repos", "/start"];

export function supportsWorkspaceSplit(pathname: string): boolean {
  if (pathname === "/") return true;
  return DASHBOARD_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

/** Routes whose content is the chat itself (ChatLayout), not a page about chats. */
export function isChatSurface(pathname: string): boolean {
  return (pathname === "/chat" || pathname.startsWith("/chat/")) && !supportsWorkspaceSplit(pathname);
}
