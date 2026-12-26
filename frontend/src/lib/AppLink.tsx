/**
 * App-level Link component.
 *
 * Wraps react-router-dom's Link with the `href` prop API that the rest of
 * the codebase uses (originally from Next.js Link). Accepts both `href`
 * and `to` for flexibility.
 */

import { forwardRef } from "react";
import { Link as RouterLink, type LinkProps as RouterLinkProps } from "react-router-dom";
import { openArtifactPopup } from "@/lib/openArtifactPopup";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { artifactIdFromLink } from "./playgroundPath";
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
    // A link to a task or a Playground item opens its popup in place instead of navigating.
    return <RouterLink ref={ref} to={target} {...linkProps} onClick={(event) => {
      onClick?.(event);
      if (!isOrdinaryTaskLinkActivation(event)) return;
      const artifactId = artifactIdFromLink(target);
      if (artifactId && openArtifactPopup(artifactId, event.currentTarget)) event.preventDefault();
      const taskRef = artifactId ? null : taskRefFromLink(target);
      if (!taskRef) return;
      event.preventDefault();
      useTaskModalStore.getState().openTask(taskRef);
    }} />;
  },
);

Link.displayName = "Link";

export default Link;
