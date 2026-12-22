/**
 * App-level Link component.
 *
 * Wraps react-router-dom's Link with the `href` prop API that the rest of
 * the codebase uses (originally from Next.js Link). Accepts both `href`
 * and `to` for flexibility.
 */

import { forwardRef } from "react";
import { Link as RouterLink, type LinkProps as RouterLinkProps } from "react-router-dom";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { isOrdinaryTaskLinkActivation, taskRefFromLink } from "./taskLink";

export interface LinkProps extends Omit<RouterLinkProps, "to" | "prefetch"> {
  href?: string;
  to?: string;
  prefetch?: boolean | string; // ignored — SPA doesn't prefetch
  scroll?: boolean;            // ignored
}

const Link = forwardRef<HTMLAnchorElement, LinkProps>(
  ({ href, to, ...rest }, ref) => {
    const { prefetch, scroll, ...linkProps } = rest;
    void prefetch;
    void scroll;
    const target = to || href || "#";
    const { onClick } = linkProps;
    // A link to a task opens the shared popup in place instead of navigating.
    return <RouterLink ref={ref} to={target} {...linkProps} onClick={(event) => {
      onClick?.(event);
      const taskRef = taskRefFromLink(target);
      if (!taskRef || !isOrdinaryTaskLinkActivation(event)) return;
      event.preventDefault();
      useTaskModalStore.getState().openTask(taskRef);
    }} />;
  },
);

Link.displayName = "Link";

export default Link;
