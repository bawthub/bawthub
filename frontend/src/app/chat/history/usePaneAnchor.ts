"use client";

import { useCallback, useContext, useState } from "react";
import { PaneRouteContext } from "@/lib/paneRoute";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { useSelectedThread } from "../threads/useSelectedThread";

export function isUrlChatPane(pathname: string, botId: string, routeBot: string): boolean {
  return botId === routeBot && (pathname === "/chat" || pathname.startsWith("/chat/"));
}

/** Route/thread ownership and anchors are one navigation concern, not pane-body logic. */
export function useChatPaneNavigation({ botId, routeBot, userId }: { botId: string; routeBot: string; userId: string }) {
  const pathname = usePathname();
  const thread = useSelectedThread();
  const inSidePane = useContext(PaneRouteContext) !== null;
  const isUrlPane = isUrlChatPane(pathname, botId, routeBot);
  const selectedThread = isUrlPane || inSidePane ? thread : null;
  const anchor = usePaneAnchor({
    scope: JSON.stringify([userId, botId, selectedThread]), ownsUrl: isUrlPane,
  });
  return { isUrlPane, selectedThread, ...anchor };
}

/** Change only the anchor; retain the route's thread and unrelated query state. */
export function messageAnchorUrl(pathname: string, search: URLSearchParams, messageId: string | null): string {
  const params = new URLSearchParams(search);
  params.delete("part");
  if (messageId) params.set("message", messageId);
  else params.delete("message");
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * Both pane modes feed the existing around-anchor loader/scroll controller.
 * A pinned pane never writes the routed pane's URL. Its anchor is ephemeral
 * and scope-qualified, not a second persisted history or message store.
 */
export function usePaneAnchor({ scope, ownsUrl }: { scope: string; ownsUrl: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [local, setLocal] = useState<{ scope: string; messageId: string | null } | null>(null);
  // A slug-keyed pane can change roles without remounting. URL ownership
  // ends its previous local navigation, even when the scope stays identical.
  if (ownsUrl && local !== null) setLocal(null);
  const urlAnchor = search.get("message")?.trim() || null;
  const anchorMessageId = ownsUrl ? urlAnchor : local?.scope === scope ? local.messageId : null;
  /** The element of that message to land on, when the link names one. */
  const anchorPart = ownsUrl && urlAnchor ? search.get("part") : null;
  const navigateToMessage = useCallback((messageId: string | null) => {
    if (ownsUrl) router.push(messageAnchorUrl(pathname, search, messageId));
    else setLocal({ scope, messageId });
  }, [ownsUrl, router, pathname, search, scope]);
  const clearAnchor = useCallback(() => navigateToMessage(null), [navigateToMessage]);
  return { anchorMessageId, anchorPart, navigateToMessage, clearAnchor };
}
