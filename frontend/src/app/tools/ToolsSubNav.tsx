"use client";

import MainMenuSubNav from "../MainMenuSubNav";
import { findNavigationDestination } from "@/lib/navigation/catalog";
import { usePathname } from "@/lib/routing";
import ToolsToolbar, { hasToolsControls, ToolsViews, toolsPageToolbar } from "./ToolsToolbar";
import { useToolsControls } from "./toolsPageControls";

/** The section bar for the page's catalog section (bots, ops, settings, …). */
export function sectionKeyForPath(pathname: string): string {
  return findNavigationDestination(pathname)?.key.split(".")[0] ?? "ops";
}

export default function ToolsSubNav() {
  const pathname = usePathname();
  const toolbar = toolsPageToolbar(pathname);
  // A page with views but no controls (Playground) gets no empty toolbar.
  const showControls = useToolsControls((s) => {
    const page = s.pages[pathname]?.controls;
    return hasToolsControls(page) || hasToolsControls(s.pages[page?.detailControlsKey ?? ""]?.controls);
  });
  // …and a page with neither (an integration without views) gets no empty header row.
  const showViews = useToolsControls((s) => Boolean(s.pages[pathname]?.controls.choices?.some((c) => c.view)));
  const controls = toolbar && showControls;
  return <MainMenuSubNav destinationKey={sectionKeyForPath(pathname)}
    views={toolbar && showViews ? <ToolsViews key={pathname} pathname={pathname} /> : undefined}
    controls={controls ? <ToolsToolbar key={pathname} pathname={pathname} /> : undefined}
    controlsLabel={toolbar?.label} controlSteps={toolbar?.foldSteps} />;
}
