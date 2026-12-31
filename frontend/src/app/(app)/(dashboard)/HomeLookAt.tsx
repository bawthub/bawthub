"use client";

/**
 * TASK-3335: "Look at": up to 4 things a coordinator bot picked for the user,
 * then every card in review that waits on a Playground item.
 *
 * Loads on page load and app:resync (React Query's focus refetch is bound to
 * resync); `look_at_changed` frames carry the whole active list and are
 * written straight into the cache. Tapping a row opens its link, and a card
 * link or the row's task badge opens the shared task popup in place without
 * leaving the homepage; the check marks it looked at, with a few seconds of
 * Undo. Reply (TASK-4278) opens the chat of the bot that added the row, with
 * the row in the message box.
 *
 * Home shows a few at a time, as many as the user picked (TASK-4953), and
 * "Full list" opens them all over it (TASK-4469).
 * One line per item, two on a phone; home-clock.css lays it out, and shows only
 * the question or only the subject where there is no room for both.
 */
import { requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Eye, Maximize2, Reply, X } from "lucide-react";
import { TaskLink } from "@/app/tasks/TaskLink";
import { TaskTag } from "@/app/tasks/TaskTag";
import Link from "@/lib/AppLink";
import { getPalette } from "@/lib/botColorUtils";
import { BotChip, type BotChipProps } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { timeAgo } from "@/lib/dates";
import { useAppStore } from "@/lib/useAppStore";
import { useBotsToDraw } from "@/lib/useBots";
import { keptQuery, startFromLastKnown, useLastKnown } from "@/lib/lastKnown";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { usePreference, usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { isReviewItemId, lookAtFullText, lookAtTaskRef, type LookAtItem } from "@/lib/lookAt";
import { parseLookAtChanged } from "@/lib/lookAtLive";
import { onAppEvent } from "@/lib/appEvents";
import { useRouter } from "@/lib/routing";
import { busyClick } from "@/lib/pressFeedback";
import { EditorDialog } from "@/lib/ui/EditorDialog";
import { Select } from "@/lib/ui/Select";
import { HomeIdleLine } from "./HomeIdleLine";
import { lookAtReference } from "./lookAtReply";
import { getArtifact } from "./playground/api";
import { replyInChat } from "./playground/replyInChat";

const UNDO_MS = 6000;
const LOOK_AT_PATH = "/api/preferences/look-at";

interface LookAtReply { at: number; items: LookAtItem[] }

const queryKey = (user: string) => ["home", "look-at", user] as const;

async function fetchLookAt(signal: AbortSignal): Promise<LookAtReply> {
  const response = await fetch(LOOK_AT_PATH, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Look at list unavailable");
  return response.json();
}

async function postDismissed(id: string, dismissed: boolean): Promise<LookAtReply> {
  return requestJson<LookAtReply>(`${LOOK_AT_PATH}/${encodeURIComponent(id)}/dismiss`,
    failureShownByCaller({ method: "POST", body: JSON.stringify({ dismissed }) }), "Couldn't save");
}

type LookAtBot = Pick<BotChipProps, "name" | "palette" | "avatar" | "avatarRender">;

interface ListProps {
  items: LookAtItem[];
  /** The bot that added the row, or null when it can't be written to; the row then has no badge and no Reply. */
  botOf: (slug: string) => LookAtBot | null;
  onReply: (item: LookAtItem) => void;
  onDismiss: (item: LookAtItem) => void;
  /** Opens a card (TASK-N) in the task popup, in place. */
  onOpenTask: (taskRef: string) => void;
  onUndo: (() => void) | null;
  error: string | null;
  now: number;
  /** Home has room for both columns; an empty list then keeps its place with one line. */
  wide?: boolean;
  /** Says "Nothing to look at" when empty, instead of taking no room; so does a wide Home. */
  idle?: boolean;
  /** The list has been read, so empty means empty. */
  loaded?: boolean;
}

const ACT = "home-look-at__act inline-flex items-center justify-center rounded-xl transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-300 active:scale-95";
const PAGE = "h-11 w-11 text-cyan-200 disabled:pointer-events-none disabled:text-slate-500";
const MAIN = "home-look-at__main text-body text-white/90";

/** How many rows one page of Home can show; the full list shows them all. */
const PAGE_ROWS = [3, 6, 10, 20];
const DEFAULT_ROWS = 6;
const ROW_OPTIONS = PAGE_ROWS.map((rows) => ({ value: String(rows), label: `Show ${rows}` }));

type RowProps = Omit<ListProps, "items" | "onUndo" | "error" | "wide" | "idle" | "loaded"> & { item: LookAtItem; number: number };

function LookAtRow({ item, number, botOf, onReply, onDismiss, onOpenTask, now }: RowProps) {
  // A plain click opens the card's popup here; modified clicks keep the link (new tab).
  const openInPlace = (taskRef: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenTask(taskRef);
  };
  const linkedTask = lookAtTaskRef(item.link);
  const bot = botOf(item.setBy);
  const full = lookAtFullText(item);
  // Too narrow for both columns, the line is the question: one a coordinator
  // wrote, or a real one from the card's steps. Else it is the subject.
  const asksFirst = Boolean(item.ask) && (!isReviewItemId(item.id) || item.ask?.endsWith("?"));
  const main = asksFirst ? `${MAIN} home-look-at__main--asks` : MAIN;
  const words = (
    <>
      <span className="home-look-at__subject">{item.text}</span>
      {item.ask ? <span className="home-look-at__ask">{item.ask}</span> : null}
    </>
  );
  return (
    <li className="home-look-at__row">
      <span aria-hidden className="home-look-at__num text-caption tabular-nums">{number}</span>
      <div className="home-look-at__copy">
        {item.link ? (
          <Link href={item.link} prefetch={false} title={full} aria-label={full}
            onClick={linkedTask ? openInPlace(linkedTask) : undefined}
            className={`${main} no-underline hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300`}>
            {words}
          </Link>
        ) : <span title={full} className={main}>{words}</span>}
        <div className="home-look-at__meta text-caption">
          {item.task ? (
            <TaskLink taskRef={item.task} aria-label={`Open ${item.task}`}
              className="home-look-at__task no-underline focus-visible:outline-2 focus-visible:outline-cyan-300">
              <TaskTag shortId={item.task} className="transition-colors hover:bg-sky-400/25" />
            </TaskLink>
          ) : <span aria-hidden className="home-look-at__none">—</span>}
          {bot ? <span className="home-look-at__maker"><BotChip {...bot} size="xs" truncateName /></span> : null}
          <time dateTime={item.setAt} title={`${isReviewItemId(item.id) ? "Task updated" : "Added"} ${new Date(item.setAt).toLocaleString()}`}
            className="home-look-at__time tabular-nums">{timeAgo(item.setAt, now, { short: true })}</time>
        </div>
      </div>
      {bot ? (
        <button type="button" onClick={(event) => busyClick(event, () => onReply(item))} aria-label={`Reply to ${bot.name} about: ${item.text}`} title={`Reply to ${bot.name}`}
          className={`${ACT} home-look-at__reply text-cyan-300`}>
          <Reply className="h-[18px] w-[18px]" aria-hidden />
        </button>
      ) : null}
      <button type="button" onClick={() => onDismiss(item)} aria-label={`Looked at: ${item.text}`} title="Mark looked at"
        className={`${ACT} home-look-at__check text-slate-400 hover:text-white`}>
        <Check className="h-[18px] w-[18px]" aria-hidden />
      </button>
    </li>
  );
}

function ColumnNames() {
  return (
    <div aria-hidden className="home-look-at__cols text-caption font-medium">
      <span className="text-center">#</span>
      <span>Task</span>
      <span className="home-look-at__main">
        <span className="home-look-at__subject">Subject</span>
        <span className="home-look-at__ask">Question or action</span>
      </span>
      <span className="home-look-at__maker">From</span>
      <span className="home-look-at__time">Updated</span>
      <span className="home-look-at__reply">Reply</span>
      <span className="home-look-at__check">Seen</span>
    </div>
  );
}

/** `inHeader`: in the title line's free space, where it covers and moves nothing. Otherwise it is
    pinned to the bottom of what scrolls, so Undo is in reach from any row of a long list. */
function UndoBar({ onUndo, error, inHeader = false }: Pick<ListProps, "onUndo" | "error"> & { inHeader?: boolean }) {
  if (!onUndo && !error) return null;
  return (
    <div role="status" className={`flex min-h-11 items-center text-label text-slate-200 ${inHeader
      ? "ml-3 min-w-0 gap-1"
      : "sticky bottom-3 z-10 mx-auto mt-1 w-fit max-w-full gap-3 rounded-xl border border-white/20 bg-slate-900 pl-3.5 pr-1 shadow-lg"}`}>
      <span className="min-w-0 flex-1 truncate">{error ?? "Marked looked at"}</span>
      {onUndo && !error ? (
        <button type="button" onClick={onUndo}
          className="min-h-11 rounded-lg px-3 font-semibold text-cyan-300 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300">
          Undo
        </button>
      ) : null}
    </div>
  );
}

/** Every item with every column, over Home and as wide as both its columns. */
function FullList({ items, onUndo, error, onClose, ...row }: ListProps & { onClose: () => void }) {
  return (
    <EditorDialog label={`Look at, all ${items.length}`} size="wide" onClose={onClose} bodyClassName="px-1 pb-2 sm:px-3"
      header={<>
        <Eye className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden />
        <h2 className="min-w-0 flex-1 text-reading font-semibold text-cyan-100">
          Look at <span className="tabular-nums text-slate-400">{items.length}</span>
        </h2>
        <button type="button" onClick={onClose} aria-label="Close" title="Close" className={`${ACT} text-white/75 hover:text-white`}>
          <X className="h-5 w-5" aria-hidden />
        </button>
      </>}>
      {/* Its own home-shell, so the rows fit the dialog's width. */}
      <div className="home-shell">
        <div className="home-look-at home-look-at--full">
          {items.length > 0 ? <ColumnNames /> : <p className="px-2 py-6 text-center text-body text-slate-300">Nothing to look at</p>}
          <ol className="divide-y divide-white/[0.06]">
            {items.map((item, index) => <LookAtRow key={item.id} {...row} item={item} number={index + 1} />)}
          </ol>
          <UndoBar onUndo={onUndo} error={error} />
        </div>
      </div>
    </EditorDialog>
  );
}

/** A page of items, sized from the menu on its range and saved to the account. With no items and nothing to undo it is one quiet line on a wide or arranged Home, and nothing elsewhere. */
export function HomeLookAtPanel(props: ListProps) {
  const { items, onUndo, error, wide = false, idle = wide, loaded = true, ...row } = props;
  const [savedRows, saveRows] = usePreference<unknown>(ACCOUNT_PREF_KEYS.homeLookAtRows, null);
  const rows = PAGE_ROWS.find((option) => option === savedRows) ?? DEFAULT_ROWS;
  // The item at the top when the page or its size was last changed, so another size still shows it.
  const [first, setFirst] = useState(0);
  const [full, setFull] = useState(false);
  const pages = Math.max(1, Math.ceil(items.length / rows));
  // Items leave the list by themselves, so the page asked for may be gone.
  const shown = Math.min(Math.floor(first / rows), pages - 1);
  const start = shown * rows;
  const range = `${start + 1}–${Math.min(start + rows, items.length)} of ${items.length}`;
  if (items.length === 0 && !onUndo && !error && !full) {
    return idle ? <HomeIdleLine icon={Eye} title="Look at" text={loaded ? "Nothing to look at" : null} /> : null;
  }
  return (
    <section aria-labelledby="home-look-at-title"
      className="home-content-grid__lookat home-look-at home-look-at--preview min-w-0 rounded-2xl border border-cyan-300/[0.18] px-3 pb-1.5 pt-1.5">
      <header className={`home-look-at__head ${pages > 1 ? "home-look-at__head--arrows" : ""}`}>
        <h2 id="home-look-at-title" className="flex items-center gap-2 px-1 text-label font-semibold uppercase tracking-[0.16em] text-cyan-100/90">
          <Eye className="h-4 w-4 text-cyan-300" aria-hidden /> Look at
        </h2>
        {wide && !full ? <UndoBar inHeader onUndo={onUndo} error={error} /> : null}
        {items.length > 0 ? (
          <>
            <div role="group" aria-label="Look at pages" className="home-look-at__pages text-label">
              {pages > 1 ? (
                <button type="button" disabled={shown === 0} onClick={() => setFirst(start - rows)} aria-label={`Previous ${rows}`} title={`Previous ${rows}`} className={`${ACT} ${PAGE}`}>
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
              {/* Says the new range when a page turns; the button only says it when reached. */}
              <output aria-live="polite" className="sr-only">{range}</output>
              <Select value={String(rows)} onChange={(value) => { setFirst(start); saveRows(Number(value)); }} options={ROW_OPTIONS} align="end"
                ariaLabel={`${range}, how many to show`}
                triggerClassName="min-h-11 items-center rounded-lg transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-300"
                renderTrigger={({ open }) => (
                  <span title="How many to show" className="home-look-at__range tabular-nums text-slate-200">
                    {range}
                    <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                  </span>
                )} />
              {pages > 1 ? (
                <button type="button" disabled={shown === pages - 1} onClick={() => setFirst(start + rows)} aria-label={`Next ${rows}`} title={`Next ${rows}`} className={`${ACT} ${PAGE}`}>
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
            </div>
            <button type="button" aria-haspopup="dialog" onClick={() => setFull(true)}
              className="home-look-at__open inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-label font-medium text-cyan-200 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300">
              Full list <Maximize2 className="h-4 w-4" aria-hidden />
            </button>
          </>
        ) : null}
      </header>
      {items.length > 0 ? (
        <>
          <ColumnNames />
          {/* A short last page keeps the height of a full one, so nothing below moves. */}
          <ol className={`divide-y divide-white/[0.06] ${pages > 1 ? "home-look-at__list--paged" : ""}`}
            style={{ "--rows": rows } as CSSProperties}>
            {items.slice(start, start + rows).map((item, index) => <LookAtRow key={item.id} {...row} item={item} number={start + index + 1} />)}
          </ol>
        </>
      ) : null}
      {full ? <FullList {...props} onClose={() => setFull(false)} /> : null}
      {wide || full ? null : <UndoBar onUndo={onUndo} error={error} />}
    </section>
  );
}

export default function HomeLookAt({ wide, idle }: Pick<ListProps, "wide" | "idle">) {
  const user = useAppStore((state) => state.selectedUser);
  // The server's name for this user; the event is addressed to it.
  const { owner } = usePreferences();
  const qc = useQueryClient();
  const key = useMemo(() => queryKey(user), [user]);
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => fetchLookAt(signal), staleTime: 30_000, retry: false,
    ...startFromLastKnown<LookAtReply>(user, "look-at") });
  const { data, loaded } = keptQuery(query);
  useLastKnown("look-at", loaded ? data : undefined);
  const { bots } = useBotsToDraw();
  const colors = useBotColors();
  const now = useMinuteNow();
  const botOf = (slug: string): LookAtBot | null => {
    const bot = bots.find((candidate) => candidate.slug === slug);
    return bot ? { name: bot.name, avatar: bot.avatar, avatarRender: bot.avatar_render, palette: getPalette(colors, bot.color ?? null) } : null;
  };
  const router = useRouter();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const onReply = useCallback(async (item: LookAtItem) => {
    const reference = await lookAtReference(item, getArtifact);
    // He went somewhere else while the version was looked up.
    if (mounted.current) replyInChat(item.setBy, reference, router.push);
  }, [router]);
  const openTask = useTaskModalStore((state) => state.openTask);
  const [undo, setUndo] = useState<{ item: LookAtItem } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The event carries the whole active list; keep whichever snapshot is newer.
  useEffect(() => {
    return onAppEvent("app:look-at-changed", (detail) => {
      const changed = parseLookAtChanged(detail);
      if (!changed || (owner && changed.user_id !== owner)) return;
      qc.setQueryData<LookAtReply>(key, (current) =>
        current && current.at > changed.at ? current : { at: changed.at, items: changed.items });
    });
  }, [qc, key, owner]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const write = useCallback(async (id: string, dismissed: boolean, optimistic: (items: LookAtItem[]) => LookAtItem[]) => {
    setError(null);
    const before = qc.getQueryData<LookAtReply>(key);
    qc.setQueryData<LookAtReply>(key, (current) => current && { ...current, items: optimistic(current.items) });
    try {
      const saved = await postDismissed(id, dismissed);
      qc.setQueryData<LookAtReply>(key, (current) => current && current.at > saved.at ? current : saved);
    } catch {
      if (before) qc.setQueryData(key, before);
      setUndo(null);
      setError("Couldn't save. Try again.");
    }
  }, [qc, key]);

  const onDismiss = useCallback((item: LookAtItem) => {
    if (timer.current) clearTimeout(timer.current);
    setUndo({ item });
    timer.current = setTimeout(() => setUndo(null), UNDO_MS);
    void write(item.id, true, (items) => items.filter((i) => i.id !== item.id));
  }, [write]);

  const onUndo = useCallback(() => {
    if (!undo) return;
    if (timer.current) clearTimeout(timer.current);
    const { item } = undo;
    setUndo(null);
    void write(item.id, false, (items) => items.some((i) => i.id === item.id) ? items : [...items, item]);
  }, [undo, write]);

  return <HomeLookAtPanel items={data?.items ?? []} botOf={botOf} onReply={onReply} onDismiss={onDismiss} onOpenTask={openTask}
    onUndo={undo ? onUndo : null} error={error} now={now} wide={wide} idle={idle} loaded={!!data} />;
}
