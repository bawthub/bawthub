import type { AnchorHTMLAttributes } from "react";
import { Link, useInRouterContext } from "react-router-dom";

/** Restore the exact viewed lens; null is continuous, never an inferred session.
 *  ``messageId`` opens the lens scrolled to that message (TASK-259). */
export function sessionBackHref(botId: string, sessionId: string | null, messageId?: string | null): string {
  const path = `/chat/${encodeURIComponent(botId)}${sessionId ? `/${encodeURIComponent(sessionId)}` : ""}`;
  return messageId ? `${path}?message=${encodeURIComponent(messageId)}` : path;
}

export function SessionBackLink({ botId, sessionId, messageId, ...props }: {
  botId: string;
  sessionId: string | null;
  messageId?: string | null;
} & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const inRouter = useInRouterContext();
  const href = sessionBackHref(botId, sessionId, messageId);
  return inRouter ? <Link {...props} to={href} /> : <a {...props} href={href} />;
}
