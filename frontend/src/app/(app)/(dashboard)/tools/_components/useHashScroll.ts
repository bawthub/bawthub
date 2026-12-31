import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

/** Goes on a section `useHashScroll` scrolls to, so it lands below the top bar rather than under it. */
export const BELOW_NAV = "scroll-mt-[calc(var(--app-nav-height,56px)+var(--ops-strip-offset,0px)+0.5rem)]";

/** A link to `#id` scrolls to the section with this ref, also from the same page. `ready`: once its content is there. */
export function useHashScroll(id: string | undefined, ready = true) {
  const section = useRef<HTMLElement>(null);
  const { hash, key } = useLocation();
  useEffect(() => {
    if (ready && id && hash === `#${id}`) section.current?.scrollIntoView({ block: "start" });
  }, [ready, id, hash, key]);
  return section;
}
