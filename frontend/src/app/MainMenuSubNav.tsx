"use client";

import { useMemo, type ReactNode } from "react";
import { useNavigationQuery } from "@/lib/navigation/client";
import { activeMainSection, findMainMenuItem, resolveMainMenu } from "@/lib/navigation/main";
import { usePathname } from "@/lib/routing";
import SecondaryNav from "./SecondaryNav";
import SectionTabStrip from "./SectionTabStrip";
import type { ResolvedMainMenuEntry } from "@/lib/navigation/types";

const NO_ENTRIES: ResolvedMainMenuEntry[] = [];

/**
 * The section bar for one main-menu destination (Tools, Tasks, Studio): its
 * child pages as text tabs under the app nav, overflowing into More. When the
 * page has views or controls, they get the page header row beneath it
 * (TASK-2168).
 *
 * `controlSteps` is how many fold steps the controls offer (they read the
 * current step with useSectionBarFold).
 */
export default function MainMenuSubNav({
  destinationKey,
  views,
  controls,
  controlSteps = 0,
  controlsLabel,
}: {
  destinationKey: string;
  views?: ReactNode;
  controls?: ReactNode;
  controlSteps?: number;
  controlsLabel?: string;
}) {
  const navigation = useNavigationQuery();
  const pathname = usePathname();
  // URL-owned: the bar shows the section that owns this page's URL
  // (/bots/prompts → Bots), else the section whose rows hold it.
  // `destinationKey` is the last fallback.
  const section = useMemo(() => {
    const menu = resolveMainMenu(navigation.data);
    return activeMainSection(pathname, menu) ?? findMainMenuItem(menu, destinationKey);
  }, [navigation.data, pathname, destinationKey]);
  const entries = section?.children ?? NO_ENTRIES;

  return (
    <SecondaryNav
      left={<SectionTabStrip entries={entries} />}
      views={views}
      right={controls}
      rightLabel={controlsLabel}
      foldSteps={controls ? controlSteps : 0}
    />
  );
}
