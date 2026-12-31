"use client";

import { useMemo, type ReactNode } from "react";
import { useNavigationQuery } from "@/lib/navigation/client";
import { activeMainSection, findMainMenuItem, resolveMainMenu } from "@/lib/navigation/main";
import { pageGroupEntriesFor } from "@/lib/navigation/pageGroups";
import { usePathname } from "@/lib/routing";
import SecondaryNav from "./SecondaryNav";
import SectionTabStrip from "./SectionTabStrip";
import type { ResolvedMainMenuEntry } from "@/lib/navigation/types";

const NO_ENTRIES: ResolvedMainMenuEntry[] = [];

/**
 * The section bar for one main-menu destination (Tools, Tasks, Studio): its
 * child pages as text tabs under the app nav, overflowing into More. Settings'
 * pages come in groups, so its tabs are the groups, each a drop-down. When the
 * page has views or controls, they join the tabs' row when everything fits,
 * else take the page header row beneath it (TASK-2168, TASK-3777).
 */
export default function MainMenuSubNav({
  destinationKey,
  views,
  controls,
  controlsLabel,
}: {
  destinationKey: string;
  views?: ReactNode;
  controls?: ReactNode;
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
  const groups = useMemo(() => (section ? pageGroupEntriesFor(section) : null), [section]);

  return (
    <SecondaryNav
      left={<SectionTabStrip entries={groups ?? section?.children ?? NO_ENTRIES} dropdowns={groups !== null} />}
      views={views}
      right={controls}
      rightLabel={controlsLabel}
    />
  );
}
