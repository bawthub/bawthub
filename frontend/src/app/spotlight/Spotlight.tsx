"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Search, Tag } from "lucide-react";
import { useKnownLabels } from "@/app/tasks/TaskLabels";
import { completeLabelDraft, labelDraft, parseLabelQuery, suggestLabels } from "@/lib/taskLabels";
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
import { useAppStore } from "@/lib/useAppStore";
import { useBots } from "@/lib/useBots";
import { asBotSlug } from "@/lib/botSlug";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { isMac, useSpotlight } from "./SpotlightContext";
import { useProviderResults } from "./useSearchResults";
import { resolveSources, resultKey, SOURCES_PREF, SOURCE_IDS, PREVIOUS_SOURCES_PREF } from "./searchState";
import { DEFAULT_MATCH_MODE, DEFAULT_SORT_BY, DEFAULT_TIME_RANGE, SPOTLIGHT_PREF_KEYS, spotlightDefaultsMigration } from "./searchDefaults";
import { TIME_RANGES } from "./facets";
import SearchControls from "./SearchControls";
import SearchField, { CONTROL, SEARCH_BACKDROP, SEARCH_PANEL, trapTab } from "./SearchField";
import SearchResults from "./SearchResults";
import { useRowExpansion } from "./useRowExpansion";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { arrowExpansion, arrowRowKey } from "./messageExpansion";
import type { SearchResult } from "./SearchProvider";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { busyClick } from "@/lib/pressFeedback";

/** Command-search shell. Source lifecycles, navigation indexing and result
 * presentation live in independent modules so new formats don't grow this modal. */
export default function Spotlight({ startQuery = "" }: {
  /** Text typed while search was still loading. */
  startQuery?: string;
}) {
  const { isOpen, open, given, close: closeSpotlight } = useSpotlight();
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
  const [query, setQuery] = useState(startQuery);
  const continueTyping = useRef(isOpen && startQuery !== "");
  const [deferred, setDeferred] = useState(() => ({ query: "", now: Date.now() }));
  const debounced = deferred.query;
  const [scope, setScope] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [help, setHelp] = useState<HelpState>("closed");
  // TASK-3047: open search covers the page, so it registers as a covering
  // overlay (the call follower card then shows). Help and filters close first.
  useOverlayEscape(isOpen, close, { modal: true });
  useOverlayEscape(isOpen && filtersOpen, () => { setFiltersOpen(false); inputRef.current?.focus(); });
  useOverlayEscape(isOpen && help !== "closed", () => { setHelp("closed"); inputRef.current?.focus(); });
  const [selection, setSelection] = useState<{ query: string; key: string }>();
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const locations = useMemo(() => createLocationsProvider(navigation.data), [navigation.data]);
  const rawStatus = prefs.get<string>(ACCOUNT_PREF_KEYS.spotlightSessionStatus, "all");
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
  // TASK-4931: label: is a task filter, the same way.
  const typedLabel = isOpen ? labelDraft(query) : null;
  const labelSearch = typedLabel !== null || parseLabelQuery(trimmed).labels.length > 0;
  const knownLabels = useKnownLabels(typedLabel !== null);
  const labelSuggestions = typedLabel === null ? [] : suggestLabels(knownLabels, typedLabel, parseLabelQuery(trimmed).labels);
  // Enter finishes a half-typed label; a whole one already searches, so Enter opens its result.
  const enterLabel = knownLabels.some(({ label }) => label === typedLabel) ? undefined : labelSuggestions[0]?.label;
  const paused = { ...request, open: false };
  const otherRequest = messageFilters || labelSearch ? paused : request;
  const locationSection = useProviderResults(locations, otherRequest);
  const sessionSection = useProviderResults(sessions, otherRequest);
  const taskSection = useProviderResults(SEARCH_PROVIDERS[0], messageFilters && !labelSearch ? paused : request);
  const projectSection = useProviderResults(SEARCH_PROVIDERS[1], otherRequest);
  const messageSection = useProviderResults(messages, labelSearch ? paused : request);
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
    labelSearch && !activeSources.includes("tasks") ? "label: searches Tasks only" : "",
    messageFilters && !labelSearch ? (activeSources.includes("messages") ? describeMessageFilters(parsedMessages) : "from:/in: filters search Messages only") : "",
    scope === "all" && sources.length < SOURCE_IDS.length ? `Searching ${sources.map((id) => providers.find((provider) => provider.id === id)?.label).join(", ")}` : "",
    dateActive && timeRange !== "all" ? TIME_RANGES.find((range) => range.id === timeRange)?.description : "",
    contentActive && sortBy !== DEFAULT_SORT_BY ? { recent: "Newest first", oldest: "Oldest loaded", title: "A–Z loaded" }[sortBy] : "",
    activeSources.includes("messages") && matchMode === "fts" ? "Related words" : "",
    activeSources.includes("sessions") && sessionStatus !== "all" ? `${sessionStatus} sessions` : "",
  ].filter(Boolean).join(" · ");

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Focus now, so no key reaches the page behind; select once it has painted.
    inputRef.current?.focus();
    const typing = continueTyping.current;
    continueTyping.current = false;
    if (typing) inputRef.current?.setSelectionRange(startQuery.length, startQuery.length);
    const frame = requestAnimationFrame(() => {
      if (typing) return;
      const input = inputRef.current;
      input?.focus();
      input?.select();
    });
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps -- startQuery only matters on the first open

  useEffect(() => {
    if (!isOpen || !selected) return;
    const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-spotlight-key]") ?? []).find((item) => item.dataset.spotlightKey === selected.key);
    row?.scrollIntoView({ block: "nearest" });
  }, [isOpen, selected?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const [taken, setTaken] = useState(given);
  if (given && given !== taken) {
    setTaken(given);
    setQuery(given.words);
    setActionError(undefined);
    setFiltersOpen(false);
  }
  // The shortcut (SpotlightHost) opens and closes search without going through close().
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    setActionError(undefined);
    if (isOpen) setDetails(undefined);
    else { setFiltersOpen(false); setHelp("closed"); }
  }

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
    if (event.key === "Tab") { trapTab(event, panelRef.current); return; }
    // Don't steal Enter/arrow keys from filter controls, retry, copy or load more.
    const target = event.target as HTMLElement;
    if (target !== inputRef.current && !target.dataset.resultKey) return;
    if (event.key === "Enter" && target === inputRef.current && enterLabel) {
      event.preventDefault();
      pickLabel(enterLabel);
      return;
    }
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

  function pickLabel(label: string) {
    setQuery((current) => completeLabelDraft(current, label));
    setActionError(undefined);
    inputRef.current?.focus();
  }

  function changeScope(value: string) { setScope(value); setSelection(undefined); setActionError(undefined); }
  function resetFilters() {
    setQuery((value) => setMessageFilter(setMessageFilter(value, "from", null), "in", null));
    prefs.set(SOURCES_PREF, SOURCE_IDS);
    prefs.set(ACCOUNT_PREF_KEYS.spotlightSessionStatus, "all");
    prefs.set(SPOTLIGHT_PREF_KEYS.matchMode, DEFAULT_MATCH_MODE);
    prefs.set(SPOTLIGHT_PREF_KEYS.sortBy, DEFAULT_SORT_BY);
    prefs.set(SPOTLIGHT_PREF_KEYS.timeRange, DEFAULT_TIME_RANGE);
  }

  if (details?.session?.userId === userId && !isOpen) return <SessionDetailsDialog
    sessionId={details.id} botId={details.session.botId} userId={userId} open
    onClose={(reason) => { setDetails(undefined); if (reason !== "navigate") open(); }} />;
  if (!isOpen || typeof document === "undefined") return null;
  return createPortal(<div role="dialog" aria-modal="true" aria-labelledby="spotlight-title"
    className={SEARCH_BACKDROP}
    onKeyDown={onKeyDown} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div ref={panelRef} className={`${SEARCH_PANEL} ${filtersOpen ? "min-h-[min(80dvh,30rem)] lg:max-w-5xl" : help !== "closed" ? "min-h-[min(calc(100dvh-1rem),46rem)] sm:min-h-[min(82dvh,46rem)]" : ""}`}>
      <SearchField inputRef={inputRef} value={query} onChange={(value) => { setQuery(value); setActionError(undefined); setFiltersOpen(false); }}
        onClose={close} describedBy="spotlight-help">
        <SearchHelp state={help} onState={changeHelp} onInsert={insertFilter} shortcut={isMac() ? "⌘K" : "Ctrl+K"}
          exampleBot={bots.find(isSearchableBot)?.slug} />
      </SearchField>
      <SearchControls providers={providers} sections={sections} scope={scope} onScope={changeScope} sources={sources} onSources={(value) => prefs.set(SOURCES_PREF, value)}
        expanded={filtersOpen} onExpanded={() => setFiltersOpen((value) => !value)} matchMode={matchMode} sortBy={sortBy} timeRange={timeRange}
        onMatchMode={(value) => prefs.set(SPOTLIGHT_PREF_KEYS.matchMode, value)} onSort={(value) => prefs.set(SPOTLIGHT_PREF_KEYS.sortBy, value)} onTimeRange={(value) => prefs.set(SPOTLIGHT_PREF_KEYS.timeRange, value)} onReset={resetFilters} filtered={filtered} sessionStatus={sessionStatus} onSessionStatus={(value) => prefs.set(ACCOUNT_PREF_KEYS.spotlightSessionStatus, value)}
        messageFilters={<MessageFilterControls bots={bots} parsed={parsedMessages} query={query} userId={userId} onQuery={(value) => { setQuery(value); setActionError(undefined); }} />} />
      {!filtersOpen && filterSummary && <p className="shrink-0 truncate px-3 pb-1 text-caption text-white/65" title={filterSummary}>{filterSummary}</p>}
      <div ref={listRef} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 [overflow-anchor:none] sm:p-3 ${filtersOpen ? "lg:mr-[23rem]" : ""}`}>
        {navigation.isError && activeSources.includes("locations") && <div role="status" className="mb-3 flex items-center justify-between gap-2 rounded-lg bg-amber-300/[0.07] px-3 text-body text-amber-100"><span>Menu refresh failed. Showing cached locations.</span><button type="button" className={CONTROL} onClick={(event) => busyClick(event, () => navigation.refetch())}>Retry</button></div>}
        {actionError && <p role="status" className="mb-3 rounded-lg bg-white/[0.05] px-3 py-2 text-body text-white/80">{actionError}</p>}
        {messageFilters && parsedMessages.error && activeSources.includes("messages") && <p role="status" className="mb-2 px-1 text-caption text-amber-100">{parsedMessages.error}</p>}
        {activeSources.includes("sessions") && !messageFilters && !userId && <p className="mb-2 px-1 text-caption text-white/60">Select a user to search sessions.</p>}
        {labelSuggestions.length > 0 && <div role="group" aria-label="Labels in use" className="mb-3 flex flex-wrap gap-2">
          {labelSuggestions.map(({ label, count }) => <button key={label} type="button" onClick={() => pickLabel(label)}
            title={label === enterLabel ? "Enter picks this one" : undefined}
            className={`${CONTROL} inline-flex max-w-full items-center gap-2 border ${label === enterLabel ? "border-sky-300/40 bg-sky-300/[0.09] text-white" : "border-white/10 bg-white/[0.04]"}`}>
            <Tag className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden /><span className="truncate">{label}</span><span className="text-caption tabular-nums text-white/55">{count}</span>
          </button>)}
        </div>}
        <SearchResults onLabel={close} sections={sections} query={trimmed} selectedKey={selected?.key} expansion={expansion} onSelect={selectResult}
          onDetails={(result) => { if (result.session?.userId === userId) { setDetails(result); close(); } }} />
        {trimmed && !loading && !flat.length && !failed && !labelSuggestions.length && <div className="px-4 py-10 text-center">
          <Search className="mx-auto mb-3 h-6 w-6 text-white/50" aria-hidden /><p className="break-words text-reading text-white/90">No matches for “{trimmed}”</p>
          <p className="mt-2 text-body text-white/65">Try a page name, keyword, task ID, or a phrase from a conversation. Filter messages with from:&lt;bot or user&gt; and in:&lt;bot&gt;, tasks with label:&lt;name&gt;.</p>
          {(scope !== "all" || filtered) && <button type="button" className={`${CONTROL} mt-4 inline-flex items-center gap-2 btn-raised btn-edged`} onClick={() => { changeScope("all"); resetFilters(); }}>Search everywhere <ArrowRight className="h-4 w-4" /></button>}
        </div>}
      </div>
      <span className="sr-only" id="spotlight-help">Type to search, or use the scope tabs and filters. Arrow keys navigate results; Enter opens one; Escape closes search.</span>
      <span className="sr-only" role="status" aria-live="polite">{loading ? "Searching…" : failed ? "Some sources unavailable" : `${flat.length} ${trimmed ? "results" : "suggestions"}`}</span>
      <span className="sr-only" aria-live="polite">{selected ? `Selected: ${selected.result.title}` : ""}</span>
    </div>
  </div>, document.body);
}