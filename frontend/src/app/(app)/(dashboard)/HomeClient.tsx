"use client";

import Link from "@/lib/AppLink";
import { useRouter, useSearchParams } from "@/lib/routing";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Newspaper, Pencil, RefreshCw, Search } from "lucide-react";
import { useSpotlight } from "../../spotlight/SpotlightContext";
import { launcherLayout, resolveHomeRows } from "@/lib/navigation/home";
import { BackupKeyReminder } from "@/app/backupKey/BackupKeyReminder";
import HomeAttention from "./HomeAttention";
import HomeNavTileCard from "./HomeNavTileCard";
import QuotaSummary from "./tools/_components/QuotaSummary";
import HomeBotBand from "./HomeBotBand";
import HomeTaskActivity from "./HomeTaskActivity";
import HomeComingUp from "./HomeComingUp";
import HomeLookAt from "./HomeLookAt";
import { useFirstHome } from "./useFirstHome";
import { useHomePages } from "./useHomePages";
import { useHomeWidgets, type HomeWidgetId } from "@/lib/homeWidgets";
import { usePreferences } from "@/lib/preferences";
import { HomeGrid } from "./HomeGrid";
import clsx from "clsx";
import { useContainerMinWidth } from "@/app/chat/useContainerMinWidth";
import "./home-clock.css";

/** The width with room for two columns: an 840px Home less its side padding. home-clock.css has the same number. */
const HOME_WIDE = 800;

function retryStaticImageOnce(event: React.SyntheticEvent<HTMLImageElement>) {
  const image = event.currentTarget;
  if (image.dataset.retryAttempted) return;
  image.dataset.retryAttempted = "true";
  const url = new URL(image.src);
  url.searchParams.set("retry", String(Date.now()));
  image.src = url.toString();
}

/** Short of room beside the header buttons, both pictures shrink together; on the narrowest phones the name stands alone. */
function BawtHubWordmark({ badge }: { badge: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-2 select-none sm:gap-3.5">
      <img src="/home-creature.webp" alt="" aria-hidden="true" width={294} height={256} onError={retryStaticImageOnce} className={clsx("h-auto w-[41px] min-w-0 sm:-my-2 sm:w-[73px]", badge ? "max-[439px]:hidden" : "max-[399px]:hidden")} />
      <img src="/home-wordmark.webp" alt="BawtHub" width={741} height={133} onError={retryStaticImageOnce} className="h-auto w-[111px] min-w-0 sm:w-[212px]" />
      <span className="hidden whitespace-nowrap border-l border-white/20 pl-3 text-caption font-semibold tracking-wide text-white/50 lg:inline">
        Your bots. <span className="text-white/35">Your space.</span>
      </span>
    </div>
  );
}

/** A header button: icon and label, icon alone on a phone. */
const HEADER_BUTTON = "inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-xl border btn-raised text-body font-medium transition-colors focus-visible:outline-2 focus-visible:outline-cyan-300 sm:w-auto sm:px-3";

export default function HomeClient({
  devHost,
}: {
  devHost: string | null;
}) {
  const router = useRouter();
  const { open: openSpotlight } = useSpotlight();
  const [tapped, setTapped] = useState<string | null>(null);
  const pages = useHomePages();
  const widgets = useHomeWidgets();
  const [shellRef, wide] = useContainerMinWidth<HTMLElement>(HOME_WIDE);
  // A saved layout is one flat grid; until then Home keeps its built-in columns.
  const { loading: preferencesLoading } = usePreferences();
  const editing = useSearchParams().get("edit") === "1" && !preferencesLoading;
  const custom = editing || widgets.layout !== null;
  // An empty section says so in one line where its place must hold.
  const idle = wide || custom;
  const editRef = useRef<HTMLAnchorElement>(null);
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current && !editing) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const [needsRead, setNeedsRead] = useState(false);
  const onNeedsRead = useCallback(() => setNeedsRead(true), []);
  const settling = useFirstHome(needsRead || !widgets.isOn("needsYou"));
  const homeRows = resolveHomeRows(pages.payload).filter((row) => row.resolvedItems.length > 0);

  const handleClick = (e: React.MouseEvent, href: string) => {
    // Preserve native open-in-new-tab/window behavior.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (tapped) return;
    setTapped(href);
    setTimeout(() => router.push(href), 240);
  };

  const content: Record<HomeWidgetId, ReactNode> = {
    bots: <div className="home-content-grid__agents min-w-0"><HomeBotBand /></div>,
    needsYou: <HomeAttention idle={idle} onReady={onNeedsRead} />,
    comingUp: <HomeComingUp idle={idle} />,
    lookAt: <HomeLookAt wide={wide} idle={idle} />,
    tiles: (
      <nav aria-label="Main menu" className="home-content-grid__tiles min-w-0">
        <div className="home-menu">
          {homeRows.map((row) => (
            <div
              key={row.id}
              className="home-launcher"
              {...launcherLayout(row.columns, row.resolvedItems)}
              data-tile-size={widgets.tileSize}
            >
              {row.resolvedItems.map((tile) => (
                <HomeNavTileCard
                  key={tile.id}
                  mode="navigate"
                  tile={tile}
                  isActive={tapped === tile.href}
                  isDimmed={tapped !== null && tapped !== tile.href}
                  onNavigate={handleClick}
                />
              ))}
            </div>
          ))}
          {homeRows.length ? null : (
            <p className="p-3 text-label text-slate-300">{editing && pages.payload.canAdmin ? "Choose a page above to add a tile." : "No app tiles"}</p>
          )}
        </div>
      </nav>
    ),
    taskActivity: <HomeTaskActivity />,
    quotas: (
      <aside aria-label="Subscription quotas" className="home-content-grid__quotas min-w-0">
        <QuotaSummary idle={custom} />
      </aside>
    ),
  };
  const shown = (id: HomeWidgetId) => widgets.isOn(id) ? content[id] : null;

  return (
    <div className="text-white">
      <main ref={shellRef} className={clsx("home-shell relative mx-auto flex w-full max-w-[1440px] flex-col px-3 sm:px-5",
        // Wide, everything fits a 900px window; the page frame's own bottom padding is margin enough.
        wide ? "-mb-2.5 gap-3 pt-3" : "gap-5 pb-8 pt-4 sm:gap-6 sm:pt-7")}>
        {editing ? null : <header className={clsx("flex min-w-0 items-center justify-between gap-2 border-b border-white/10 sm:flex-wrap sm:gap-3", wide ? "pb-2.5" : "pb-4")}>
          <BawtHubWordmark badge={devHost !== null} />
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
            <Link ref={editRef} href="/?edit=1" title="Edit Home" aria-label="Edit Home" className={clsx(HEADER_BUTTON, "w-auto btn-raised btn-lead px-2.5")}>
              <Pencil className="h-4 w-4" aria-hidden="true" /> Edit
            </Link>
            {devHost && (
              <span title={`Dev · ${devHost}`} aria-label={`Dev · ${devHost}`} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-emerald-400/25 max-[359px]:hidden bg-emerald-500/10 text-caption text-emerald-200/90 backdrop-blur-sm sm:h-auto sm:w-auto sm:gap-2 sm:px-2.5 sm:py-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
                <span className="hidden font-semibold uppercase tracking-[0.18em] text-emerald-300 sm:inline">Dev</span>
                <code className="hidden rounded bg-black/25 px-1 text-emerald-100 sm:inline">{devHost}</code>
                <span className="hidden text-emerald-200/60 xl:inline">live HMR</span>
              </span>
            )}
          </div>
        </header>}
        {editing ? null : <BackupKeyReminder />}

        {custom ? (
          <HomeGrid content={content} wide={wide} editing={editing} widgets={widgets} pages={pages} onDone={() => router.replace("/")} className={settling ? "invisible" : undefined} />
        ) : (
          <div className={clsx("home-content-grid", settling && "invisible")}>
            {shown("bots")}
            {content.tiles}
            {/* Wide, these are Home's two columns; narrower, one list in the order home-clock.css gives. */}
            <div className="home-content-grid__columns">
              <div className="home-content-grid__main">
                {shown("lookAt")}
                {shown("taskActivity")}
              </div>
              <div className="home-content-grid__side">
                {shown("needsYou")}
                {shown("comingUp")}
                {shown("quotas")}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
