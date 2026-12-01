/**
 * App-level Link component.
 *
 * Wraps react-router-dom's Link with the `href` prop API that the rest of
 * the codebase uses (originally from Next.js Link). Accepts both `href`
 * and `to` for flexibility.
 */

import { forwardRef } from "react";
import { Link as RouterLink, type LinkProps as RouterLinkProps } from "react-router-dom";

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
    return <RouterLink ref={ref} to={target} {...linkProps} />;
  },
);

Link.displayName = "Link";

export default Link;
