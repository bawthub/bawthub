"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Search, X } from "lucide-react";
import { useRouter } from "@/lib/routing";
import { usePreferences } from "@/lib/preferences";
import { useNavigationQuery } from "@/lib/navigation/client";
import { SEARCH_PROVIDERS } from "./providers";
import { createLocationsProvider } from "./providers/LocationsProvider";
import { createSessionsProvider, type SessionStatusFilter } from "./providers/SessionsProvider";
import { createMessagesProvider } from "./providers/MessagesProvider";
import { describeMessageFilters, hasMessageFilters, parseMessageQuery, setMessageFilter } from "./messageQuery";
import MessageFilterControls from "./MessageFilterControls";
import SearchHelp, { type HelpState } from "./SearchHelp";
import { isSearchableBot } from "@/lib/botTags";
import { SessionDetailsDialog } from "@/app/chat/threads/SessionDetailsDialog";
import { useAppStore } from "@/app/useAppStore";
import { useBots } from "@/lib/useBots";
import { asBotSlug } from "@/lib/botSlug";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { useSpotlight } from "./SpotlightContext";
import { useProviderResults } from "./useSearchResults";
import { resolveSources, resultKey, SOURCES_PREF, SOURCE_IDS, PREVIOUS_SOURCES_PREF } from "./searchState";
import { DEFAULT_MATCH_MODE, DEFAULT_SORT_BY, DEFAULT_TIME_RANGE, SPOTLIGHT_PREF_KEYS, spotlightDefaultsMigration } from "./searchDefaults";
import { TIME_RANGES } from "./facets";
import SearchControls, { CONTROL } from "./SearchControls";
import SearchResults from "./SearchResults";
import { useRowExpansion } from "./useRowExpansion";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import { arrowExpansion, arrowRowKey } from "./messageExpansion";
import type { SearchResult } from "./SearchProvider";

const isMac = () => /Mac|iPhone|iPad/i.test(navigator.platform);

/** Command-search shell. Source lifecycles, navigation indexing and result
 * presentation live in independent modules so new formats don't grow this modal. */
export default function Spotlight() {
  const { isOpen, open, close: closeSpotlight, toggle } = useSpotlight();
  const router = useRouter();
  const userId = useAppStore((state) => state.selectedUser);
  const { bots } = useBots();
  const navigateToBot = useNavigateToBot();
  const [details, setDetails] = useState<SearchResult>();
  const [actionError, setActionError] = useState<string>();
  const openRequest = useRef<AbortController | null>(null);
  function close() {
    openRequest.current?.abort();
    setActionError(undefined);
    setFiltersOpen(false);
    setHelp("closed");
    closeSpotlight();
  }
  const prefs = usePreferences();
  const navigation = useNavigationQuery();
  const [query, setQuery] = useState("");
  const [deferred, setDeferred] = useState(() => ({ query: "", now: Date.now() }));
  const debounced = deferred.query;
  const [scope, setScope] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [help, setHelp] = useState<HelpState>("closed");
  // TASK-3047: open search covers the page, so it registers as a covering
  // overlay (the call follower card then shows). Its own onKeyDown handles
  // Escape first; this only catches Escape from outside the dialog.
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; });
  useEffect(() => (isOpen ? pushOverlayEscape(window, () => closeRef.current(), { modal: true }) : undefined), [isOpen]);
  const [selection, setSelection] = useState<{ query: string; key: string }>();
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const locations = useMemo(() => createLocationsProvider(navigation.data), [navigation.data]);
  const rawStatus = prefs.get<string>("spotlight-session-status", "all");
  const sessionStatus: SessionStatusFilter = rawStatus === "active" || rawStatus === "archived" ? rawStatus : "all";
  const sessions = useMemo(() => createSessionsProvider(userId, sessionStatus), [userId, sessionStatus]);
  const botSlugKey = bots.map((bot) => bot.slug).join("\n");
  const messageContext = useMemo(() => ({ botSlugs: botSlugKey ? botSlugKey.split("\n") : [], userId }), [botSlugKey, userId]);
  const messages = useMemo(() => createMessagesProvider(messageContext), [messageContext]);
  const providers = useMemo(() => [locations, sessions, ...SEARCH_PROVIDERS, messages], [locations, sessions, messages]);
  const rawSources = prefs.get<unknown>(SOURCES_PREF, undefined);
  const legacySources = prefs.get<unknown>(SPOTLIGHT_PREF_KEYS.providers, undefined);
  const previousSources = prefs.get<unknown>(PREVIOUS_SOURCES_PREF, undefined);
  const sources = useMemo(() => resolveSources(rawSources, legacySources, previousSources), [rawSources, legacySources, previousSources]);
  const activeSources = useMemo(() => scope === "all" ? sources : [scope], [scope, sources]);
  const rawMode = prefs.get<string>(SPOTLIGHT_PREF_KEYS.matchMode, DEFAULT_MATCH_MODE);
  const matchMode = ["trgm", "fts"].includes(rawMode) ? rawMode : DEFAULT_MATCH_MODE;
  const rawSort = prefs.get<string>(SPOTLIGHT_PREF_KEYS.sortBy, DEFAULT_SORT_BY);
  const sortBy = ["relevance", "recent", "oldest", "title"].includes(rawSort) ? rawSort : DEFAULT_SORT_BY;
  const rawTime = prefs.get<string>(SPOTLIGHT_PREF_KEYS.timeRange, DEFAULT_TIME_RANGE);
  const timeRange = TIME_RANGES.some((range) => range.id === rawTime) ? rawTime : DEFAULT_TIME_RANGE;
  const trimmed = query.trim();
  const since = useMemo(() => {
    const seconds = TIME_RANGES.find((range) => range.id === timeRange)?.sinceSecondsAgo;
    return seconds == null ? undefined : Math.floor(deferred.now / 1000) - seconds;
  }, [timeRange, deferred.now]);

  const migrated = useRef(false);
  useEffect(() => {
    if (prefs.loading || migrated.current) return;
    migrated.current = true;
    const migration = spotlightDefaultsMigration(prefs.get(SPOTLIGHT_PREF_KEYS.defaultsVersion, undefined));
    if (migration) Object.entries(migration).forEach(([key, value]) => prefs.set(key, value));
  }, [prefs]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDeferred({ query: trimmed, now: Date.now() }), 200);
    return () => window.clearTimeout(timer);
  }, [trimmed, isOpen]);

  const request = { query: trimmed, debounced, open: isOpen, sources: activeSources, matchMode, sortBy, since };
  // from:/in: are message filters; other sources sit out rather than search the tokens as text.
  const messageFilters = hasMessageFilters(trimmed);
  const parsedMessages = useMemo(() => parseMessageQuery(trimmed, messageContext), [trimmed, messageContext]);
  const otherRequest = messageFilters ? { ...request, open: false } : request;
  const locationSection = useProviderResults(locations, otherRequest);
  const sessionSection = useProviderResults(sessions, otherRequest);
  const taskSection = useProviderResults(SEARCH_PROVIDERS[0], otherRequest);
  const projectSection = useProviderResults(SEARCH_PROVIDERS[1], otherRequest);
  const messageSection = useProviderResults(messages, request);
  const sections = [locationSection, sessionSection, taskSection, projectSection, messageSection].filter((section) => activeSources.includes(section.provider.id));
  const flat = sections.flatMap((section) => section.results.map((result) => ({ result, key: resultKey(section.provider.id, result) })));
  const selected = (selection?.query === trimmed && flat.find((item) => item.key === selection.key)) || flat[0];
  const expansionContext = useMemo(() => JSON.stringify([trimmed, activeSources, matchMode, sortBy, since, isOpen]), [trimmed, activeSources, matchMode, sortBy, since, isOpen]);
  const expansion = useRowExpansion(listRef, expansionContext);
  const loading = sections.some((section) => section.loading);
  const failed = sections.some((section) => section.error);
  const filtered = messageFilters || sessionStatus !== "all" || sources.length < SOURCE_IDS.length || matchMode !== DEFAULT_MATCH_MODE || sortBy !== DEFAULT_SORT_BY || timeRange !== DEFAULT_TIME_RANGE;
  const contentActive = activeSources.some((id) => id !== "locations");
  const dateActive = providers.some((provider) => activeSources.includes(provider.id) && provider.timeRanges?.length);
  const filterSummary = [
    messageFilters ? (activeSources.includes("messages") ? describeMessageFilters(parsedMessages) : "from:/in: filters search Messages only") : "",
    scope === "all" && sources.length < SOURCE_IDS.length ? `Searching ${sources.map((id) => providers.find((provider) => provider.id === id)?.label).join(", ")}` : "",
    dateActive && timeRange !== "all" ? TIME_RANGES.find((range) => range.id === timeRange)?.description : "",
    contentActive && sortBy !== DEFAULT_SORT_BY ? { recent: "Newest first", oldest: "Oldest loaded", title: "A–Z loaded" }[sortBy] : "",
    activeSources.includes("messages") && matchMode === "fts" ? "Related words" : "",
    activeSources.includes("sessions") && sessionStatus !== "all" ? `${sessionStatus} sessions` : "",
  ].filter(Boolean).join(" · ");

  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if ((isMac() ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openRequest.current?.abort();
        setActionError(undefined);
        setDetails(undefined);
        toggle();
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [toggle]);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      input?.focus();
      input?.select();
    });
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !selected) return;
    const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-spotlight-key]") ?? []).find((item) => item.dataset.spotlightKey === selected.key);
    row?.scrollIntoView({ block: "nearest" });
  }, [isOpen, selected?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen) { setFiltersOpen(false); setHelp("closed"); }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !filtersOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.querySelector("#spotlight-filters")?.contains(target) ||
        panelRef.current?.querySelector('[aria-label="Search filters"]')?.contains(target)) return;
      setFiltersOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [isOpen, filtersOpen]);

  useEffect(() => () => openRequest.current?.abort(), [isOpen, userId, trimmed, scope, sessionStatus]);

  async function selectResult(result: SearchResult) {
    if (result.session) {
      if (result.session.userId !== userId) return;
      const bot = asBotSlug(result.session.botId, bots);
      if (!bot) { setActionError("This bot is unavailable. Session details are still accessible."); return; }
      openRequest.current?.abort();
      const controller = new AbortController();
      openRequest.current = controller;
      setActionError("Opening conversation…");
      try {
        const params = new URLSearchParams({ user: userId, bot_id: bot, limit: "1" });
        const response = await fetch(`/api/chat/sessions/${encodeURIComponent(result.id)}/details?${params}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error(response.status === 404 || response.status === 410
          ? "This session is no longer available. Refresh the search or choose another conversation."
          : "Couldn’t open this conversation. Select it again to retry.");
        if (controller.signal.aborted) return;
        setActionError(undefined);
        close();
        navigateToBot(bot, { surface: "chat", thread: result.id });
      } catch (error) {
        if (!controller.signal.aborted) setActionError(error instanceof Error ? error.message : "Couldn’t open this conversation.");
      }
      return;
    }
    if (result.location?.external) window.open(result.href, "_blank", "noopener,noreferrer");
    close();
    if (result.onSelect) result.onSelect();
    else if (!result.location?.external) router.push(result.href);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      if (help !== "closed") { setHelp("closed"); inputRef.current?.focus(); }
      else if (filtersOpen) { setFiltersOpen(false); inputRef.current?.focus(); }
      else close();
      return;
    }
    if (event.key === "Tab") {
      const controls = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? []).filter((element) => element.getClientRects().length);
      const first = controls[0]; const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      return;
    }
    // Don't steal Enter/arrow keys from filter controls, retry, copy or load more.
    const target = event.target as HTMLElement;
    if (target !== inputRef.current && !target.dataset.resultKey) return;
    if (!flat.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = target.dataset.resultKey ? flat.findIndex((item) => item.key === target.dataset.resultKey) : flat.findIndex((item) => item.key === selected?.key);
      const next = flat[(index + (event.key === "ArrowDown" ? 1 : -1) + flat.length) % flat.length];
      setSelection({ query: trimmed, key: next.key });
      inputRef.current?.focus();
    } else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const rowKey = arrowRowKey(target.dataset.resultKey, selected?.key);
      if (!rowKey) return;
      const input = inputRef.current;
      const caretAtEnd = target !== input || (!!input && input.selectionStart === input.value.length && input.selectionEnd === input.value.length);
      const next = arrowExpansion(event.key, caretAtEnd, expansion.expandedKeys.includes(rowKey), expansion.isExpandable(rowKey));
      if (next === undefined) return;
      event.preventDefault();
      expansion.set(rowKey, next);
    } else if (event.key === "Enter" && target === inputRef.current && selected) {
      event.preventDefault(); selectResult(selected.result);
    }
  }

  function changeHelp(next: HelpState) {
    if (help === "pinned" && next === "closed") inputRef.current?.focus();
    setHelp(next);
  }
  function insertFilter(key: "from" | "in", value: string) {
    setQuery((current) => setMessageFilter(current, key, value));
    setActionError(undefined);
    setHelp("closed");
    inputRef.current?.focus();
  }

  function changeScope(value: string) { setScope(value); setSelection(undefined); setActionError(undefined); }
  function resetFilters() {
    setQuery((value) => setMessageFilter(setMessageFilter(value, "from", null), "in", null));
    prefs.set(SOURCES_PREF, SOURCE_IDS);
    prefs.set("spotlight-session-status", "all");
    prefs.set(SPOTLIGHT_PREF_KEYS.matchMode, DEFAULT_MATCH_MODE);
    prefs.set(SPOTLIGHT_PREF_KEYS.sortBy, DEFAULT_SORT_BY);
    prefs.set(SPOTLIGHT_PREF_KEYS.timeRange, DEFAULT_TIME_RANGE);
  }

  if (details?.session?.userId === userId && !isOpen) return <SessionDetailsDialog
    sessionId={details.id} botId={details.session.botId} userId={userId} open
    onClose={(reason) => { setDetails(undefined); if (reason !== "navigate") open(); }} />;
  if (!isOpen || typeof document === "undefined") return null;
  return createPortal(<div role="dialog" aria-modal="true" aria-labelledby="spotlight-title"
    className="fixed inset-0 z-[2000] flex items-start justify-center bg-slate-950/75 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-6 sm:pt-[8dvh]"
    onKeyDown={onKeyDown} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div ref={panelRef} className={`floating-glass-surface relative flex max-h-[calc(100dvh-1rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border sm:max-h-[82dvh] ${filtersOpen ? "min-h-[min(80dvh,30rem)] lg:max-w-5xl" : help !== "closed" ? "min-h-[min(calc(100dvh-1rem),46rem)] sm:min-h-[min(82dvh,46rem)]" : ""}`}>
      <div className="shrink-0 px-3 pt-1 sm:px-4 sm:pt-2">
        <h1 id="spotlight-title" className="sr-only">Spotlight</h1>
        <div className="flex items-center gap-2 pb-1">
          <Search className="h-5 w-5 shrink-0 text-sky-200/80" aria-hidden />
          <input ref={inputRef} type="search" value={query} onChange={(event) => { setQuery(event.target.value); setActionError(undefined); setFiltersOpen(false); }} aria-label="Search BawtHub" aria-describedby="spotlight-help"
            placeholder="Where do you want to go?" className="min-h-11 min-w-0 flex-1 rounded-none border-0 border-b border-transparent bg-transparent text-reading text-white/90 caret-[var(--text-primary)] placeholder:text-white/50 focus:border-[var(--focus-border)] focus:outline-none focus:shadow-[0_1px_0_var(--focus-ring)]"
            spellCheck={false} autoComplete="off" autoCorrect="off" />
          <SearchHelp state={help} onState={changeHelp} onInsert={insertFilter} shortcut={isMac() ? "⌘K" : "Ctrl+K"}
            exampleBot={bots.find(isSearchableBot)?.slug} />
          <button type="button" onClick={close} aria-label="Close search" className={`${CONTROL} !px-3`}><X className="h-5 w-5" /></button>
        </div>
      </div>
      <SearchControls providers={providers} sections={sections} scope={scope} onScope={changeScope} sources={sources} onSources={(value) => prefs.set(SOURCES_PREF, value)}
        expanded={filtersOpen} onExpanded={() => setFiltersOpen((value) => !value)} matchMode={matchMode} sortBy={sortBy} timeRange={timeRange}
        onMatchMode={(value) => prefs.set(SPOTLIGHT_PREF_KEYS.matchMode, value)} onSort={(value) => prefs.set(SPOTLIGHT_PREF_KEYS.sortBy, value)} onTimeRange={(value) => prefs.set(SPOTLIGHT_PREF_KEYS.timeRange, value)} onReset={resetFilters} filtered={filtered} sessionStatus={sessionStatus} onSessionStatus={(value) => prefs.set("spotlight-session-status", value)}
        messageFilters={<MessageFilterControls bots={bots} parsed={parsedMessages} query={query} userId={userId} onQuery={(value) => { setQuery(value); setActionError(undefined); }} />} />
      {!filtersOpen && filterSummary && <p className="shrink-0 truncate px-3 pb-1 text-caption text-white/65" title={filterSummary}>{filterSummary}</p>}
      <div ref={listRef} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 [overflow-anchor:none] sm:p-3 ${filtersOpen ? "lg:mr-[23rem]" : ""}`}>
        {navigation.isError && activeSources.includes("locations") && <div role="status" className="mb-3 flex items-center justify-between gap-2 rounded-lg bg-amber-300/[0.07] px-3 text-body text-amber-100"><span>Menu refresh failed. Showing cached locations.</span><button type="button" className={CONTROL} onClick={() => void navigation.refetch()}>Retry</button></div>}
        {actionError && <p role="status" className="mb-3 rounded-lg bg-white/[0.05] px-3 py-2 text-body text-white/80">{actionError}</p>}
        {messageFilters && parsedMessages.error && activeSources.includes("messages") && <p role="status" className="mb-2 px-1 text-caption text-amber-100">{parsedMessages.error}</p>}
        {activeSources.includes("sessions") && !messageFilters && !userId && <p className="mb-2 px-1 text-caption text-white/60">Select a user to search sessions.</p>}
        <SearchResults sections={sections} query={trimmed} selectedKey={selected?.key} expansion={expansion} onSelect={selectResult}
          onDetails={(result) => { if (result.session?.userId === userId) { setDetails(result); close(); } }} />
        {trimmed && !loading && !flat.length && !failed && <div className="px-4 py-10 text-center">
          <Search className="mx-auto mb-3 h-6 w-6 text-white/50" aria-hidden /><p className="break-words text-reading text-white/90">No matches for “{trimmed}”</p>
          <p className="mt-2 text-body text-white/65">Try a page name, keyword, task ID, or a phrase from a conversation. Filter messages with from:&lt;bot or user&gt; and in:&lt;bot&gt;.</p>
          {(scope !== "all" || filtered) && <button type="button" className={`${CONTROL} mt-4 inline-flex items-center gap-2 bg-white/[0.06]`} onClick={() => { changeScope("all"); resetFilters(); }}>Search everywhere <ArrowRight className="h-4 w-4" /></button>}
        </div>}
      </div>
      <span className="sr-only" id="spotlight-help">Type to search, or use the scope tabs and filters. Arrow keys navigate results; Enter opens one; Escape closes search.</span>
      <span className="sr-only" role="status" aria-live="polite">{loading ? "Searching…" : failed ? "Some sources unavailable" : `${flat.length} ${trimmed ? "results" : "suggestions"}`}</span>
      <span className="sr-only" aria-live="polite">{selected ? `Selected: ${selected.result.title}` : ""}</span>
    </div>
  </div>, document.body);
}

export { useSpotlight } from "./SpotlightContext";
