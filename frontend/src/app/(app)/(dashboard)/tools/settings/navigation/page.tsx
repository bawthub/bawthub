"use client";

import { NAVIGATION_SETTINGS_SECTIONS } from "@/lib/navigation/catalog";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { ViewTabPanel } from "@/lib/ui/ViewTabs";
import { SaveBarScope } from "@/lib/ui/SaveBar";
import { useSearchParams } from "react-router-dom";
import ImpactNotice from "../_components/ImpactNotice";
import SectionHeader from "../_components/SectionHeader";
import FavoritesManager from "./FavoritesManager";
import HomeNavigationEditor from "./HomeNavigationEditor";
import MenuNavigationEditor from "./MenuNavigationEditor";
import NavigationHistoryControls from "./NavigationHistoryControls";
import ShortcutNavigationEditor from "./ShortcutNavigationEditor";

const NAVIGATION_VIEWS = NAVIGATION_SETTINGS_SECTIONS.map((section) => section.id);
const NAVIGATION_VIEW_ID = "navigation-view";
type NavigationView = (typeof NAVIGATION_SETTINGS_SECTIONS)[number]["id"];
/** Favorites and shortcuts are per-user lists, not versioned admin menus. */
const UNVERSIONED_VIEWS: ReadonlySet<NavigationView> = new Set(["favorites", "shortcuts"]);

function isNavigationView(value: string | null): value is NavigationView {
  return (NAVIGATION_VIEWS as readonly string[]).includes(value ?? "");
}

export default function NavigationSettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedView = searchParams.get("view");
  const view: NavigationView = isNavigationView(requestedView) ? requestedView : "home";

  const setView = (next: NavigationView) => {
    const params = new URLSearchParams(searchParams);
    if (next === "home") params.delete("view");
    else params.set("view", next);
    setSearchParams(params, { replace: true });
  };

  // The surfaces are this page's views, in the page header row (TASK-2168).
  useToolsPageControls("/settings/navigation", {
    choices: [{
      label: "Navigation surface", view: true, panelIdBase: NAVIGATION_VIEW_ID, value: view,
      options: NAVIGATION_SETTINGS_SECTIONS.map((section) => ({ value: section.id, label: section.label, description: section.description })),
      onChange: (next) => { if (isNavigationView(next)) setView(next); },
    }],
  });

  return (
    <SaveBarScope>
    <div className="pb-4">
      <SectionHeader
        title="Navigation"
        description="Control the Home launcher, favorites, top bar, submenus, and Settings sections from one workspace."
      />

      {UNVERSIONED_VIEWS.has(view) ? null : (
        <NavigationHistoryControls
          key={view}
          menuKey={view === "menu" ? "main" : "home"}
        />
      )}

      <ViewTabPanel idBase={NAVIGATION_VIEW_ID} value={view}>
      <div hidden={view !== "home"}>
        <HomeNavigationEditor embedded />
      </div>
      <div hidden={view !== "favorites"}>
        <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4 sm:max-w-4xl sm:p-5">
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <h2 className="text-reading font-semibold text-[var(--text-primary)]">Favorites</h2>
              <p className="mt-1 text-caption text-[var(--text-secondary)]">
                Pin up to 10 pages. They show as chips on Home and in the top bar.
              </p>
            </div>
            <ImpactNotice tone="info">Active immediately. Refresh other tabs to see changes.</ImpactNotice>
          </div>
          <FavoritesManager />
        </section>
      </div>
      <div hidden={view !== "menu"}>
        <MenuNavigationEditor />
      </div>
      <div hidden={view !== "shortcuts"}>
        <ShortcutNavigationEditor />
      </div>
      </ViewTabPanel>
    </div>
    </SaveBarScope>
  );
}
