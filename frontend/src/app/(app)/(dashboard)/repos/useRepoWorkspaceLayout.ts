"use client";

import { useEffect, useRef, useState } from "react";

export type RepoWorkspaceLayout = "mobile" | "workspace";

export const REPO_WORKSPACE_MIN_PX = 800;

export function getRepoWorkspaceLayout(width: number): RepoWorkspaceLayout {
  return width >= REPO_WORKSPACE_MIN_PX ? "workspace" : "mobile";
}

export function useRepoWorkspaceLayout() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let frame = 0;
    let measuredWidth = Math.round(container.getBoundingClientRect().width);
    setWidth(measuredWidth);

    const measure = () => {
      const nextWidth = Math.round(container.getBoundingClientRect().width);
      if (nextWidth === measuredWidth) return;
      measuredWidth = nextWidth;

      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        setWidth((currentWidth) => currentWidth === nextWidth ? currentWidth : nextWidth);
      });
    };

    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  return {
    containerRef,
    width,
    layout: getRepoWorkspaceLayout(width),
  };
}
