"use client";

import Link from "@/lib/AppLink";
import { useRouter } from "@/lib/routing";
import { createElement, useMemo, useState } from "react";
import { Newspaper, RefreshCw, Search, Settings2 } from "lucide-react";
import { useSpotlight } from "../../spotlight/SpotlightContext";
import { resolveNavigationFavorites } from "@/lib/navigation/favorites";
import { useNavigationQuery } from "@/lib/navigation/client";
import { launcherColumns, resolveHomeRows } from "@/lib/navigation/home";
import { navigationIconFor } from "@/app/navigationIconRegistry";
import HomeAttention from "./HomeAttention";
import HomeNavTileCard from "./HomeNavTileCard";
import QuotaSummary from "./tools/_components/QuotaSummary";
import HomeBotBand from "./HomeBotBand";
import HomeTaskActivity from "./HomeTaskActivity";
import HomeComingUp from "./HomeComingUp";
import HomeLookAt from "./HomeLookAt";
import { useHomeWidgets } from "@/lib/homeWidgets";
import "./home-clock.css";

function BawtHubWordmark() {
  return (
    <div className="flex min-w-0 items-center gap-1 select-none sm:gap-3">
      <h1 className="truncate text-xl font-semibold sm:text-3xl">BawtHub</h1>
      <span className="hidden whitespace-nowrap border-l border-white/20 pl-3 text-caption font-semibold tracking-wide text-white/50 lg:inline">
        Your bots. <span className="text-white/35">Your space.</span>
      </span>
    </div>
  );
}

/** A header button: icon and label, icon alone on a phone. */
const HEADER_BUTTON = "inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 text-body font-medium text-white/75 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 sm:w-auto sm:px-3";

export default function HomeClient({
  devHost,
}: {
  devHost: string | null;
}) {
  const router = useRouter();
  const { open: openSpotlight } = useSpotlight();
  const [tapped, setTapped] = useState<string | null>(null);
  const navigation = useNavigationQuery();
  const widgets = useHomeWidgets();
  const homeRows = resolveHomeRows(navigation.data);
  const favorites = useMemo(
    () => resolveNavigationFavorites(navigation.data.favorites, navigation.data),
    [navigation.data],
  );

  const handleClick = (e: React.MouseEvent, href: string) => {
    // Preserve native open-in-new-tab/window behavior.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (tapped) return;
    setTapped(href);
    setTimeout(() => router.push(href), 240);
  };

  return (
    <div className="text-white">
      <main className="home-shell relative mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-3 pb-8 pt-4 sm:gap-6 sm:px-5 sm:pt-7">
        <header className="flex min-w-0 items-center justify-between gap-2 border-b border-white/10 pb-4 sm:flex-wrap sm:gap-3">
          <BawtHubWordmark />
          <div className="flex min-w-0 max-w-full shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => router.refresh()}
              aria-label="Refresh app"
              title="Refresh app"
              className={HEADER_BUTTON}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={openSpotlight}
              aria-label="Open Spotlight search"
              className={HEADER_BUTTON}
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Search</span>
            </button>
            <Link
              href="/start"
              title="Daily report and this install"
              aria-label="Daily report and this install"
              className={HEADER_BUTTON}
            >
              <Newspaper className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Daily report</span>
            </Link>
            {navigation.data.canAdmin && (
              <Link
                href="/settings/navigation"
                title="Customize home menu"
                aria-label="Customize home menu"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white/75 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300"
              >
                <Settings2 className="h-5 w-5" aria-hidden="true" />
              </Link>
            )}
            {devHost && (
              <span title={`Dev · ${devHost}`} aria-label={`Dev · ${devHost}`} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-emerald-400/25 max-[359px]:hidden bg-emerald-500/10 text-caption text-emerald-200/90 backdrop-blur-sm sm:h-auto sm:w-auto sm:gap-2 sm:px-2.5 sm:py-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
                <span className="hidden font-semibold uppercase tracking-[0.18em] text-emerald-300 sm:inline">Dev</span>
                <code className="hidden rounded bg-black/25 px-1 text-emerald-100 sm:inline">{devHost}</code>
                <span className="hidden text-emerald-200/60 xl:inline">live HMR</span>
              </span>
            )}
          </div>
        </header>

        <div className="home-content-grid">
          <div className="home-content-grid__top">
            <div className="home-content-grid__agents flex min-w-0 flex-col gap-5 empty:hidden sm:gap-6">
              {widgets.isOn("bots") ? <HomeBotBand /> : null}
              {/* Pending approvals and questions stay above the launcher. */}
              {widgets.isOn("needsYou") ? <HomeAttention /> : null}
            </div>
            {widgets.isOn("lookAt") ? <HomeLookAt /> : null}
          </div>
          <nav aria-label="Main menu" className="home-content-grid__tiles min-w-0">
            <div className="space-y-4">
              {favorites.length > 0 ? (
                <div aria-label="Favorites" className="flex min-w-0 flex-wrap gap-2">
                  {favorites.map((favorite) => (
                    <Link
                      key={favorite.id}
                      href={favorite.href}
                      prefetch={false}
                      onClick={(event) => handleClick(event, favorite.href)}
                      className="group inline-flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.045] px-3 text-body font-medium text-white/70 transition hover:border-cyan-200/20 hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 active:scale-[0.98]"
                    >
                      {createElement(navigationIconFor(favorite.icon), {
                        className: "h-4 w-4 shrink-0 text-cyan-200/70 transition group-hover:text-cyan-100",
                      })}
                      <span className="max-w-40 truncate">{favorite.label}</span>
                    </Link>
                  ))}
                </div>
              ) : null}
              {homeRows.map((row) => (
                <div
                  key={row.id}
                  className="home-launcher"
                  data-columns={launcherColumns(row.columns, row.resolvedItems)}
                  data-tile-size={row.tileSize}
                >
                  {row.resolvedItems.map((tile) => (
                    <HomeNavTileCard
                      key={tile.id}
                      mode="navigate"
                      tile={tile}
                      compact={row.tileSize === "compact"}
                      isActive={tapped === tile.href}
                      isDimmed={tapped !== null && tapped !== tile.href}
                      onNavigate={handleClick}
                    />
                  ))}
                </div>
              ))}
            </div>
          </nav>
          {widgets.isOn("taskActivity") ? <HomeTaskActivity /> : null}
          <div className="home-content-grid__side">
            {widgets.isOn("comingUp") ? <HomeComingUp /> : null}
            {widgets.isOn("quotas") ? (
              <aside aria-label="Subscription quotas" className="home-content-grid__quotas min-w-0">
                <QuotaSummary />
              </aside>
            ) : null}
          </div>
        </div>
      </main>
    </div>
  );
}
