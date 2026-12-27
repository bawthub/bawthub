import type { MouseEvent } from "react";
import { inPinnedChat } from "@/lib/openArtifactPopup";
import { isOrdinaryTaskLinkActivation } from "@/lib/taskLink";

/** What the server answers itself, and sign-in and setup screens, which take the whole window. */
const NOT_A_PAGE = /^\/(?:api|v1|health|site-preview|login|setup|desktop-sign-in|oauth)(?:\/|$)|\.[a-z0-9]{1,5}$/i;

/**
 * The app page a plain press on a reply's link should open beside the pinned
 * chat (TASK-4368). Null leaves the press to the link itself: another site, a
 * file, a new-tab press, a link that already opened in place, or another pane.
 */
export function pinnedChatPageLink(event: MouseEvent): string | null {
  if (!isOrdinaryTaskLinkActivation(event.nativeEvent)) return null;
  const pressed = event.target as Element;
  const link = pressed.closest<HTMLAnchorElement>("a.md-link[target=_blank]");
  if (!link || link.getAttribute("href")?.startsWith("#") || !inPinnedChat(link)) return null;
  if (link.origin !== window.location.origin || NOT_A_PAGE.test(link.pathname)) return null;
  return link.pathname + link.search + link.hash;
}
