import React from "react";
import { fitDockRepos, type DockFit, type DockRepo } from "./dockRepos";

/**
 * Lays the repositories out from their real text widths (TASK-5030). The name
 * and counts are measured where they are drawn, on one line or two, so a change
 * of counts is settled before it is painted.
 */
export function useRepoFit(repos: DockRepo[]) {
  const [track, setTrack] = React.useState<HTMLElement | null>(null);
  const [fit, setFit] = React.useState<DockFit | null>(null);
  React.useLayoutEffect(() => {
    if (!track) return;
    const measure = () => {
      if (!track.clientWidth) return;
      const texts = [...track.querySelectorAll<HTMLElement>("[data-repo-text]")].map((text) => {
        const [name, counts] = text.children as unknown as HTMLElement[];
        // Both are rounded to whole pixels; one more keeps the name from being cut.
        return name.scrollWidth + counts.offsetWidth + 1;
      });
      const full = track.parentElement?.querySelector("[data-changed-files-full]");
      const fullStacked = !!full && getComputedStyle(full).flexDirection === "column";
      setFit((last) => {
        const next = fitDockRepos(repos, track.clientWidth, { texts, fullStacked, wasStacked: last?.layout === "stacked" });
        return last?.count === next.count && last.layout === next.layout ? last : next;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
    // `fit`: repositories that just came back into view still need measuring.
  }, [track, repos, fit]);
  return { trackRef: setTrack, fit: fit ?? { count: repos.length, layout: "stacked" as const } };
}
