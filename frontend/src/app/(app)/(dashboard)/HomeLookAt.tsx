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
 * the row in the message box. Nothing renders when the list is empty.
 *
 * One line per item, two on a phone (TASK-4469); home-clock.css lays it out, and
 * shows only the question or only the subject where there is no room for both.
 */
import { requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Reply } from "lucide-react";
import { TaskLink } from "@/app/tasks/TaskLink";
import { TaskTag } from "@/app/tasks/TaskTag";
import Link from "@/lib/AppLink";
import { getPalette } from "@/lib/botColorUtils";
import { BotChip, type BotChipProps } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { timeAgo } from "@/lib/dates";
import { useAppStore } from "@/lib/useAppStore";
import { useBots } from "@/lib/useBots";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { usePreferences } from "@/lib/preferences";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { isReviewItemId, lookAtFullText, lookAtTaskRef, type LookAtItem } from "@/lib/lookAt";
import { parseLookAtChanged } from "@/lib/lookAtLive";
import { onAppEvent } from "@/lib/appEvents";
import { useRouter } from "@/lib/routing";
import { busyClick } from "@/lib/pressFeedback";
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
}

const ACT = "home-look-at__act inline-flex items-center justify-center rounded-xl transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-300 active:scale-95";
const MAIN = "home-look-at__main text-body text-white/90";

/** The panel itself; renders nothing with no items and nothing to undo. */
export function HomeLookAtPanel({ items, botOf, onReply, onDismiss, onOpenTask, onUndo, error, now }: ListProps) {
  if (items.length === 0 && !onUndo && !error) return null;
  // A plain click opens the card's popup here; modified clicks keep the link (new tab).
  const openInPlace = (taskRef: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenTask(taskRef);
  };
  return (
    <section aria-labelledby="home-look-at-title"
      className="home-content-grid__lookat home-look-at min-w-0 rounded-2xl border border-cyan-300/[0.18] px-3 pb-1.5 pt-3">
      <h2 id="home-look-at-title" className="mb-1 flex items-center gap-2 px-1 text-label font-semibold uppercase tracking-[0.16em] text-cyan-100/90">
        <Eye className="h-4 w-4 text-cyan-300" aria-hidden /> Look at
        {items.length > 0 ? <span className="tracking-normal tabular-nums text-slate-400">{items.length}</span> : null}
      </h2>
      {items.length > 0 ? (
        <>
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
          <ol className="divide-y divide-white/[0.06]">
            {items.map((item, index) => {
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
                <li key={item.id} className="home-look-at__row">
                  <span aria-hidden className="home-look-at__num text-caption tabular-nums">{index + 1}</span>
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
            })}
          </ol>
        </>
      ) : null}
      {onUndo || error ? (
        // Pinned to the bottom of the screen, so Undo is in reach from any row of a long list.
        <div role="status" className="sticky bottom-3 z-10 mx-auto mt-1 flex min-h-11 w-fit max-w-full items-center gap-3 rounded-xl border border-white/20 bg-slate-900 pl-3.5 pr-1 text-label text-slate-200 shadow-lg">
          <span className="min-w-0 flex-1 truncate">{error ?? "Marked looked at"}</span>
          {onUndo && !error ? (
            <button type="button" onClick={onUndo}
              className="min-h-11 rounded-lg px-3 font-semibold text-cyan-300 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300">
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export default function HomeLookAt() {
  const user = useAppStore((state) => state.selectedUser);
  // The server's name for this user; the event is addressed to it.
  const { owner } = usePreferences();
  const qc = useQueryClient();
  const key = useMemo(() => queryKey(user), [user]);
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => fetchLookAt(signal), staleTime: 30_000, retry: false });
  const { bots } = useBots();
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
    } catch (err) {
      if (before) qc.setQueryData(key, before);
      setUndo(null);
      setError(err instanceof Error ? `Couldn't save: ${err.message}` : "Couldn't save");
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

  return <HomeLookAtPanel items={query.data?.items ?? []} botOf={botOf} onReply={onReply} onDismiss={onDismiss} onOpenTask={openTask}
    onUndo={undo ? onUndo : null} error={error} now={now} />;
}
