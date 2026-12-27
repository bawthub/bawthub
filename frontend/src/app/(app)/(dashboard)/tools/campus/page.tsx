"use client";

/**
 * Tools → Campus (TASK-2119): a live 2.5D map of where every bot runs. The
 * Claude-code mansion, other runtimes, the house pool and the café for chat
 * bots, each bot drawn with its bot-bar avatar. Read-only: it observes moves,
 * evictions and messages; it never assigns or evicts. Each house (and the
 * mansion) links to its preview site and shows what it serves (TASK-2131).
 */
import "./campus.css";
import "./campusTaskBoard.css";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchProductionUrl } from "@/lib/publicSurfaceUrls";
import { useBots } from "@/lib/useBots";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import type { BotSlug } from "@/lib/botSlug";
import { useChatStore } from "@/app/chat/useChatStore";
import { CampusScene, buildLayout, placeBots, type PlacedBot } from "./CampusScene";
import { CampusMapFrame } from "./CampusMapFrame";
import { playgroundVisit } from "./campusPlayground";
import { listPlayground } from "../../playground/api";
import { usePlaygroundLive } from "../../playground/usePlaygroundLive";
import { UNPLACED, type CampusState, type PlaceId } from "./campusModel";
import { useCampus } from "./useCampus";
import RetryButton from "../../tasks/_components/RetryButton";
import { PreviewCard } from "./PreviewCard";
import { HarnessCard } from "./HarnessCard";
import { placePreview } from "./campusPreview";
import type { CampusLayout } from "./campusLayout";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { switchFormat, useDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const DIRECTORY_PANEL = "rounded-[var(--radius-lg)] border border-white/10 bg-white/[0.03] p-3";
const PANEL_FORMAT = switchFormat("open", "closed", true);

export default function CampusPage() {
  const { bots } = useBots();
  const campus = useCampus();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const sseStatus = useChatStore((s) => s.sseStatus);
  const [selected, setSelected] = useState<PlaceId | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [portrait, setPortrait] = useState(false);
  useLayoutEffect(() => {
    const host = pageRef.current;
    if (!host) return;
    const measure = () => setPortrait(host.clientWidth < 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  const production = useQuery({
    queryKey: ["public-surface", "production"],
    queryFn: fetchProductionUrl,
    staleTime: 30_000,
  });
  // The Directory panel can be hidden so the map takes the full width
  // (TASK-2181); the choice is remembered across visits.
  const [panelOpen, setPanelOpen] = useDevicePreference(DEVICE_PREF_KEYS.campusPanel, PANEL_FORMAT);
  const [mobileDirectoryOpen, setMobileDirectoryOpen] = useState(false);
  const directoryOpen = portrait ? mobileDirectoryOpen : panelOpen;
  const showPanel = (open: boolean) => {
    if (portrait) { setMobileDirectoryOpen(open); return; }
    setPanelOpen(open);
  };
  // Same query (and key) as the Playground page, so opening an artifact there
  // sends its bot home here without a second fetch.
  const playgroundList = useQuery({
    queryKey: ["playground"],
    queryFn: ({ signal }) => listPlayground(signal),
  });
  usePlaygroundLive();
  const playground = useMemo(() => playgroundVisit(playgroundList.data), [playgroundList.data]);
  const placed = useMemo(() => placeBots(campus.state, bots, playground), [campus.state, bots, playground]);
  const layout = useMemo(() => buildLayout(campus.state, placed, portrait), [campus.state, placed, portrait]);
  const ready = campus.state.loaded;

  return (
    <div ref={pageRef} className="campus-page flex min-w-0 flex-col gap-3 pb-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold text-white">Campus</h1>
        <StatusPill status={campus.status} sse={sseStatus} />
        {ready && !campus.state.poolConfigured && (
          <span className="rounded-full border border-white/10 px-2 py-0.5 text-caption text-white/55">No house pool configured</span>
        )}
        <button type="button" onClick={() => showPanel(!directoryOpen)}
          aria-expanded={directoryOpen} aria-controls="campus-directory"
          title={directoryOpen ? "Hide the directory" : "Show the directory"}
          className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-full border border-white/12 px-3 py-1 text-caption text-white/75 hover:bg-white/5 hover:text-white">
          {directoryOpen ? <PanelRightClose size={14} aria-hidden /> : <PanelRightOpen size={14} aria-hidden />}
          {directoryOpen ? "Hide directory" : "Directory"}
        </button>
      </header>

      {portrait && ready && (
        <nav aria-label="Campus locations" className="campus-locations">
          {layout.buildings.map((b) => (
            <button key={b.id} type="button" aria-pressed={selected === b.id}
              onClick={() => { setSelected(b.id); setMobileDirectoryOpen(true); }}
              className="campus-location">
              <span className="campus-sign-dot" data-tone={b.state} />
              {b.label}
              <span className="text-white/50">{placed.filter((p) => p.place === b.id).length}</span>
            </button>
          ))}
        </nav>
      )}
      <div className="campus-layout flex min-h-0 flex-col gap-3">
        <CampusMapFrame portrait={portrait}
          aspectRatio={`${layout.bounds.maxX - layout.bounds.minX} / ${layout.bounds.maxY - layout.bounds.minY}`}>
          {(mapPortrait) => ready ? (
            <CampusScene state={campus.state} bots={bots} onMoves={campus.onMoves} reducedMotion={reducedMotion}
              selectedPlace={selected} productionUrl={production.data ?? null} playground={playground} portrait={mapPortrait} />
          ) : (
            <EmptyScene status={campus.status} onRetry={campus.retry} />
          )}
        </CampusMapFrame>
        <aside id="campus-directory" hidden={!directoryOpen} className={`min-w-0 scroll-mt-3 ${portrait ? "order-first" : "campus-directory-wide"}`}>
          {ready ? (
            <PlacePanel state={campus.state} placed={placed} layout={layout} selected={selected}
              onBack={() => setSelected(null)} onSelect={setSelected} compact={portrait} />
          ) : <EmptyDirectory status={campus.status} />}
        </aside>
      </div>
    </div>
  );
}

function StatusPill({ status, sse }: { status: string; sse: string }) {
  let text = "Live", tone = "bg-emerald-400";
  if (status === "loading") { text = "Loading…"; tone = "bg-slate-400"; }
  else if (status === "unavailable") { text = "Location feed not available"; tone = "bg-slate-400"; }
  else if (status === "error") { text = "Couldn't load campus"; tone = "bg-red-400"; }
  else if (sse !== "connected") { text = "Reconnecting — may be stale"; tone = "bg-amber-400"; }
  else if (status === "stale") { text = "Out of date — catching up"; tone = "bg-amber-400"; }
  else if (status === "degraded") { text = "Partial — some locations unknown"; tone = "bg-amber-400"; }
  return (
    <span role="status" className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-caption text-white/75">
      <span className={`h-1.5 w-1.5 rounded-full ${tone}`} />
      {text}
    </span>
  );
}

function EmptyScene({ status, onRetry }: { status: string; onRetry: () => void }) {
  const text = status === "unavailable"
    ? "The location feed isn't available on this server yet."
    : status === "error" ? "Couldn't load where bots are." : "Loading the campus…";
  return (
    <div className="campus-viewport flex h-full flex-col items-center justify-center gap-1 rounded-[var(--radius-lg)] p-6 text-center text-body text-white/60">
      {text}
      {status === "error" && <RetryButton onRetry={onRetry} />}
    </div>
  );
}

/** Before the first load nothing is known, so no place is called empty. The map has the Retry. */
function EmptyDirectory({ status }: { status: string }) {
  const text = status === "unavailable"
    ? "Locations aren't available on this server yet."
    : status === "error" ? "Couldn't load who's where." : "Loading who's where…";
  return (
    <section className={DIRECTORY_PANEL} aria-label="Campus directory">
      <h2 className="mb-2 text-body font-semibold text-white">Directory</h2>
      <p className="text-caption text-white/60">{text}</p>
    </section>
  );
}

function tenantLine(names: string, hidden: number): string {
  const extra = hidden > 0 ? `${hidden} private` : "";
  return [names, extra].filter(Boolean).join(" + ") || "empty";
}

function PlacePanel({ state, placed, layout, selected, onBack, onSelect, compact = false }: {
  state: CampusState; placed: PlacedBot[]; layout: CampusLayout; selected: PlaceId | null;
  onBack: () => void; onSelect: (id: PlaceId) => void;
  compact?: boolean;
}) {
  const navigate = useNavigateToBot();
  const botIcon = useBotIcon();
  const occupants = (id: PlaceId) => placed.filter((p) => p.place === id).sort((a, b) => a.bot.name.localeCompare(b.bot.name));
  const building = selected ? layout.byId[selected] : null;
  const hiddenAt = (id: PlaceId) => (id.startsWith("house:") ? state.houses[id.slice(6)]?.hidden_tenants ?? 0 : 0);

  const botList = (list: PlacedBot[]) => (
    <ul className="flex flex-wrap gap-1.5">
      {list.map((p) => (
        <li key={p.bot.slug}>
          <button type="button" onClick={() => navigate(p.bot.slug as BotSlug)}
            className="inline-flex min-h-11 items-center rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-caption text-white/85 hover:bg-white/10">
            <span className="mr-1 inline-flex">{botIcon(p.bot.slug)}</span>{p.bot.name}
            {p.badges?.movingIn ? <span className="text-cyan-200/80"> · moving in</span> : null}
            {p.badges?.next ?<span className="text-cyan-200/80"> · next {layout.byId[p.badges.next]?.label ?? p.badges.next}</span> : null}
            {p.badges?.fallbackFrom ? <span className="text-amber-200/80"> · {p.badges.fallbackFrom.toUpperCase()} down</span> : null}
            {p.badges?.pinned ? <span className="text-amber-200/80"> · pinned</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );

  if (building) {
    const houseId = building.id.startsWith("house:") ? building.id.slice(6) : null;
    const house = houseId ? state.houses[houseId] : null;
    const assigned = houseId ? Object.values(state.bots).filter((b) => b.assigned === houseId).map((b) => b.bot_id) : [];
    const names = (ids: string[]) => ids.map((id) => placed.find((p) => p.bot.slug === id)?.bot.name ?? id).join(", ");
    const preview = placePreview(state, building.id);
    return (
      <section className={DIRECTORY_PANEL} aria-label={`${building.label} details`}>
        <button type="button" onClick={onBack} className="mb-2 min-h-11 text-caption text-white/55 hover:text-white">← Directory</button>
        <h2 className="text-body font-semibold text-white">{building.label}</h2>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
          <dt className="text-white/50">State</dt><dd className="text-white/85">{building.state}</dd>
          <dt className="text-white/50">Runtime</dt><dd className="text-white/85">{house ? (house.harness ?? "unknown harness") : building.detail}</dd>
          {house && <><dt className="text-white/50">Configured</dt><dd className="text-white/85">{house.configured ? "yes" : "no (named by a bot only)"}</dd></>}
          {houseId && <><dt className="text-white/50">Tenants</dt><dd className="text-white/85">{tenantLine(names(assigned), house?.hidden_tenants ?? 0)}</dd></>}
        </dl>
        {preview && <PreviewCard p={preview} />}
        <HarnessCard state={state} place={building.id} />
        <h3 className="mb-1.5 mt-3 text-caption font-semibold uppercase tracking-wide text-white/45">Here now</h3>
        {occupants(building.id).length ? botList(occupants(building.id)) : <p className="text-caption text-white/50">Nobody.</p>}
      </section>
    );
  }

  const unplaced = occupants(UNPLACED);
  return (
    <section className={DIRECTORY_PANEL} aria-label="Campus directory">
      <h2 className="mb-2 text-body font-semibold text-white">Directory</h2>
      <div className={compact ? "grid grid-cols-2 gap-2" : "flex flex-col gap-3"}>
        {layout.buildings.map((b) => (
          <div key={b.id}>
            <button type="button" onClick={() => onSelect(b.id)} className="mb-1 flex min-h-11 w-full items-center gap-2 text-left text-caption font-semibold text-white/80 hover:text-white">
              <span className={`h-1.5 w-1.5 rounded-full ${b.state === "down" ? "bg-red-400" : b.state === "unknown" ? "bg-slate-400" : b.state === "recreating" ? "bg-amber-400" : "bg-emerald-400"}`} />
              {b.label}
              {compact && <span className="ml-auto font-normal text-white/55">{occupants(b.id).length}</span>}
              <span className="font-normal text-white/45">{b.state === "up" ? "" : b.state}</span>
            </button>
            {!compact && occupants(b.id).length ? botList(occupants(b.id)) : null}
            {!compact && (hiddenAt(b.id) > 0
              ? <p className="text-caption text-white/40">+{hiddenAt(b.id)} private</p>
              : !occupants(b.id).length && <p className="text-caption text-white/40">Empty</p>)}
            {(() => {
              const preview = placePreview(state, b.id);
              return !compact && preview ? <PreviewCard p={preview} compact /> : null;
            })()}
            {!compact && <HarnessCard state={state} place={b.id} compact />}
          </div>
        ))}
        {unplaced.length > 0 && (
          <div>
            <p className="mb-1 text-caption font-semibold text-white/80">Location unknown</p>
            {botList(unplaced)}
          </div>
        )}
      </div>
    </section>
  );
}
