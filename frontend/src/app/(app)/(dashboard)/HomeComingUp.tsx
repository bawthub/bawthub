"use client";

/**
 * TASK-4086: "Coming up", the reminders and topic reports the person asked for.
 *
 * Loads on page load and app:resync; `coming_up_changed` frames carry the whole
 * list and are written straight into the cache. A reminder opens its bot's chat,
 * a report opens the report page. The X cancels a reminder, or dismisses one that
 * didn't go off, and leaves Undo in its place for a few seconds. A new install
 * also gets things to try, until the first reminder. With nothing to show, a wide
 * Home gets one line and other widths nothing.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CalendarClock, ChevronDown, ChevronRight, Newspaper, Phone, Repeat2, TriangleAlert, X, type LucideIcon } from "lucide-react";
import Link from "@/lib/AppLink";
import { useChatUiStore } from "@/app/chat/useChatUiStore";
import { useFirstRun } from "@/app/start/useFirstRun";
import { useAppStore } from "@/lib/useAppStore";
import { onAppEvent } from "@/lib/appEvents";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette, type BotColorPalette } from "@/lib/botColorUtils";
import { COMING_UP_EXAMPLES, COMING_UP_SHOWN, comingUpWhen, parseComingUpChanged, sortComingUp, type ComingUp, type ComingUpItem } from "@/lib/comingUp";
import { usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { useRouter } from "@/lib/routing";
import { useBotsToDraw } from "@/lib/useBots";
import { keptQuery, startFromLastKnown, useLastKnown } from "@/lib/lastKnown";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { HomeIdleLine } from "./HomeIdleLine";
import { scheduleMutation, scheduleRequest } from "./tools/schedules/api";

const UNDO_MS = 6000;
const SCHEDULES_PATH = "/ops/schedules";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-cyan-300";
const X_BUTTON = `inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-white ${FOCUS} active:scale-95`;

const ICONS: Record<ComingUpItem["kind"], LucideIcon> = { once: Bell, repeat: Repeat2, report: Newspaper, missed: TriangleAlert };

export interface ComingUpBot { name: string; avatar?: string | null; avatarRender?: string | null; palette: BotColorPalette | null }

interface RowProps {
  item: ComingUpItem;
  bot: ComingUpBot | null;
  timeZone: string;
  now: number;
  /** Focus the X: the row just came back from Undo or a failed cancel. */
  focusX: boolean;
  onRemove: () => void;
}

function ComingUpRow({ item, bot, timeZone, now, focusX, onRemove }: RowProps) {
  const missed = item.kind === "missed";
  const Icon = item.kind === "once" && item.ring ? Phone : ICONS[item.kind];
  const [href, opens] = item.kind === "report" ? ["/start", "Opens the report page, where you can pause, change or stop it."]
    : item.bot_id ? [`/chat/${encodeURIComponent(item.bot_id)}`, `Opens the chat with ${bot?.name ?? item.bot_id}.`]
      : [SCHEDULES_PATH, "Opens your schedules."];
  const when = comingUpWhen(item, timeZone, now);
  const remove = missed ? "Dismiss" : "Cancel";
  return (
    <>
      <Link href={href} prefetch={false} aria-label={`${item.title}. ${when.replace(/\.$/, "")}. ${opens}`}
        className={`flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 py-1.5 no-underline transition-colors hover:bg-white/[0.05] ${FOCUS}`}>
        <span aria-hidden className={`home-coming-up__icon flex shrink-0 items-center justify-center rounded-full ${missed ? "bg-red-400/[0.14] text-red-300" : "home-coming-up__icon--due text-violet-200"}`}>
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="min-w-0 flex-1 text-body leading-snug text-white/90 [overflow-wrap:anywhere]">
          {item.title}
          <span className={`home-coming-up__when text-caption ${missed ? "text-red-300" : "text-slate-300"}`}>
            {when}{" "}
            {bot ? <BotChip name={bot.name} palette={bot.palette} avatar={bot.avatar} avatarRender={bot.avatarRender}
              size="sm" variant="plain" uppercase={false} className="ml-1 whitespace-nowrap align-middle font-normal" /> : null}
          </span>
        </span>
        <ChevronRight className={`h-4 w-4 shrink-0 text-white/30 ${item.kind === "report" ? "home-coming-up__chevron--last" : ""}`} aria-hidden />
      </Link>
      {item.kind === "report" ? null : (
        <button type="button" autoFocus={focusX} onClick={onRemove} aria-label={`${remove}: ${item.title}`} title={remove} className={X_BUTTON}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
    </>
  );
}

export interface HomeComingUpPanelProps {
  items: ComingUpItem[];
  /** Ids of rows just cancelled or dismissed, which show Undo. */
  removed: ReadonlySet<string>;
  /** The row Undo or a failed cancel just brought back. */
  restored: string | null;
  botOf: (slug: string | null) => ComingUpBot | null;
  timeZone: string;
  now: number;
  onRemove: (item: ComingUpItem) => void;
  onUndo: (item: ComingUpItem) => void;
  /** Null once the person has had a reminder or hid them. */
  examples: { onTry: (text: string) => void; onHide: () => void } | null;
  error: string | null;
  /** What to say on a wide Home with nothing to show: undefined for no line at all, null while it isn't known. */
  idle?: string | null;
}

/** The panel itself; with nothing to show, one quiet line on a wide Home and nothing elsewhere. */
export function HomeComingUpPanel({ items, removed, restored, botOf, timeZone, now, onRemove, onUndo, examples, error, idle }: HomeComingUpPanelProps) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0 && !examples && !error) return idle === undefined ? null
    : <HomeIdleLine icon={CalendarClock} title="Coming up" text={idle} />;
  const more = items.length - COMING_UP_SHOWN;
  return (
    <section aria-labelledby="home-coming-up-title"
      className="home-content-grid__comingup home-coming-up min-w-0 rounded-2xl border px-3 pb-1.5 pt-3">
      <h2 id="home-coming-up-title" className="mb-1 flex items-center gap-2 px-1 text-label font-semibold uppercase tracking-[0.16em] text-violet-100/90">
        <CalendarClock className="h-4 w-4 text-violet-300" aria-hidden />
        <Link href={SCHEDULES_PATH} prefetch={false} title="See every schedule, including your bots’ own" className={`rounded-sm transition-colors hover:text-white ${FOCUS}`}>Coming up</Link>
      </h2>
      {items.length > 0 ? (
        <ol className="divide-y divide-white/[0.06]">
          {(expanded ? items : items.slice(0, COMING_UP_SHOWN)).map((item) => (
            <li key={item.id} className="flex items-center gap-1">
              {removed.has(item.id) ? (
                <div role="status" className="flex min-h-12 w-full items-center gap-3 px-1 text-body text-slate-300">
                  <span className="min-w-0 flex-1 truncate">{item.kind === "missed" ? "Dismissed" : "Cancelled"}: {item.title}</span>
                  <button type="button" autoFocus onClick={() => onUndo(item)}
                    className={`min-h-11 rounded-lg px-2 font-semibold text-violet-200 hover:bg-white/[0.05] ${FOCUS}`}>Undo</button>
                </div>
              ) : (
                <ComingUpRow item={item} bot={botOf(item.bot_id)} timeZone={timeZone} now={now}
                  focusX={restored === item.id} onRemove={() => onRemove(item)} />
              )}
            </li>
          ))}
        </ol>
      ) : null}
      {more > 0 ? (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className={`flex min-h-11 w-full items-center justify-center gap-1.5 border-t border-white/[0.06] text-label font-semibold text-violet-200 hover:text-white ${FOCUS}`}>
          <span>{expanded ? "Show fewer" : `Show ${more} more`}</span>
          <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden />
        </button>
      ) : null}
      {error ? <p role="alert" className="border-t border-white/[0.06] px-1 py-2.5 text-label text-red-300">{error}</p> : null}
      {examples ? (
        <div className={`px-1 pb-2 pt-1 ${items.length > 0 ? "border-t border-white/[0.06]" : ""}`}>
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-body text-white/75">Your bots can keep time for you. Try one:</p>
            <button type="button" onClick={examples.onHide} aria-label="Hide these examples" title="Hide these examples" className={`${X_BUTTON} -mr-1`}>
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <div className="grid gap-2">
            {COMING_UP_EXAMPLES.map((text) => (
              <button key={text} type="button" onClick={() => examples.onTry(text)}
                className={`home-coming-up__example flex min-h-11 w-full items-center rounded-xl border border-white/10 bg-white/[0.045] px-3 py-2 text-left text-body text-white/80 transition hover:bg-white/[0.08] hover:text-white ${FOCUS}`}>
                “{text}”
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function saveRemoved(user: string, item: ComingUpItem, removed: boolean): Promise<unknown> {
  if (item.kind === "report") return Promise.resolve();
  const schedule = `/${encodeURIComponent(item.schedule_id)}`;
  if (item.kind === "missed") return scheduleMutation(user, `${schedule}/runs/${encodeURIComponent(item.run_id)}/dismiss`, { dismissed: removed });
  return removed ? scheduleMutation(user, schedule, undefined, "DELETE") : scheduleMutation(user, `${schedule}/restore`);
}

/** The list, and removing a row with Undo in its place. */
export function useComingUp(user: string) {
  const qc = useQueryClient();
  const key = useMemo(() => ["home", "coming-up", user] as const, [user]);
  const query = useQuery({
    queryKey: key, enabled: !!user, staleTime: 30_000, retry: false,
    queryFn: ({ signal }) => scheduleRequest<ComingUp>(user, "/coming-up", { signal, cache: "no-store" }),
    ...startFromLastKnown<ComingUp>(user, "coming-up"),
  });
  const { data, loaded } = keptQuery(query);
  useLastKnown("coming-up", loaded ? data : undefined);
  // Rows showing Undo. The list drops them when the server does; these keep their place.
  const [removed, setRemoved] = useState<ReadonlyMap<string, ComingUpItem>>(new Map());
  const [restored, setRestored] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // An Undo waits for its cancel, so the two can't arrive the wrong way round.
  const saving = useRef(new Map<string, Promise<unknown>>());

  useEffect(() => {
    return onAppEvent("app:coming-up-changed", (detail) => {
      const changed = parseComingUpChanged(detail);
      if (!changed || changed.user_id !== user.toLowerCase()) return;
      qc.setQueryData<ComingUp>(key, (current) => current && current.at > changed.at ? current : changed);
    });
  }, [qc, key, user]);

  useEffect(() => {
    const running = timers.current;
    return () => running.forEach((timer) => clearTimeout(timer));
  }, []);

  const showUndo = (item: ComingUpItem, shown: boolean) => {
    clearTimeout(timers.current.get(item.id));
    timers.current.delete(item.id);
    if (shown) timers.current.set(item.id, setTimeout(() => showUndo(item, false), UNDO_MS));
    setRemoved((current) => {
      const next = new Map(current);
      if (shown) next.set(item.id, item); else next.delete(item.id);
      return next;
    });
  };

  const list = (item: ComingUpItem, listed: boolean) => qc.setQueryData<ComingUp>(key, (current) => {
    if (!current) return current;
    const others = current.items.filter((other) => other.id !== item.id);
    return { ...current, items: listed ? [...others, item] : others };
  });

  const save = (item: ComingUpItem, gone: boolean) => {
    setError(null);
    setRestored(gone ? null : item.id);
    showUndo(item, gone);
    list(item, !gone);
    const saved = (saving.current.get(item.id) ?? Promise.resolve()).catch(() => {}).then(() => saveRemoved(user, item, gone));
    saving.current.set(item.id, saved);
    saved.catch((reason: unknown) => {
      setRestored(gone ? item.id : null);
      showUndo(item, false);
      list(item, gone);
      setError(`Couldn’t ${gone ? item.kind === "missed" ? "dismiss" : "cancel" : "bring back"} “${item.title}”: ${reason instanceof Error ? reason.message : "try again"}`);
    });
  };

  const items = useMemo(() => sortComingUp([
    ...(data?.items ?? []).filter((item) => !removed.has(item.id)), ...removed.values(),
  ]), [data, removed]);
  return { data, loaded, failed: query.isError && !data, items, removed: useMemo(() => new Set(removed.keys()), [removed]), restored, error,
    remove: (item: ComingUpItem) => save(item, true), undo: (item: ComingUpItem) => save(item, false) };
}

export default function HomeComingUp({ idle = false }: { /** Says so when nothing is scheduled, instead of taking no room. */ idle?: boolean }) {
  const user = useAppStore((state) => state.selectedUser);
  const { data, loaded, failed, items, removed, restored, error, remove, undo } = useComingUp(user);
  const now = useMinuteNow();
  const { bots, isLoading } = useBotsToDraw();
  const colors = useBotColors();
  const prefs = usePreferences();
  const router = useRouter();
  // `started` is null on an install from before the first-run setup: no examples there.
  const firstRun = useFirstRun().data;
  const starter = firstRun?.started?.bot_id;
  const offering = useLastKnown("coming-up-examples", !loaded || !firstRun || prefs.loading || isLoading ? undefined
    : !!starter && data?.reminded === false && bots.some((bot) => bot.slug === starter)
      && !prefs.get(ACCOUNT_PREF_KEYS.comingUpExamplesHidden, false)) ?? false;

  const botOf = (slug: string | null): ComingUpBot | null => {
    if (!slug) return null;
    const bot = bots.find((candidate) => candidate.slug === slug);
    return { name: bot?.name ?? slug, avatar: bot?.avatar, avatarRender: bot?.avatar_render, palette: getPalette(colors, bot?.color ?? null) };
  };
  const onTry = (text: string) => {
    if (!starter) return;
    const chat = useChatUiStore.getState();
    const typed = chat.byBot[starter]?.draft?.trimEnd();
    chat.setDraft(starter, typed ? `${typed}\n${text}` : text);
    router.push(`/chat/${encodeURIComponent(starter)}`);
  };

  return <HomeComingUpPanel items={items} removed={removed} restored={restored} botOf={botOf} timeZone={viewerTimeZone()} now={now}
    onRemove={remove} onUndo={undo} error={error}
    idle={!idle ? undefined : failed ? "Couldn’t load" : data ? "Nothing scheduled" : null}
    examples={offering ? { onTry, onHide: () => prefs.set(ACCOUNT_PREF_KEYS.comingUpExamplesHidden, true) } : null} />;
}
