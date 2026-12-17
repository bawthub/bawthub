"use client";

/**
 * TASK-3335: "Look at", up to 4 things a coordinator bot picked for the user.
 *
 * Loads on page load and app:resync (React Query's focus refetch is bound to
 * resync); `look_at_changed` frames carry the whole active list and are
 * written straight into the cache. Tapping a row opens its link, and a card
 * link opens the shared task popup in place without leaving the homepage; the
 * check marks it looked at, with a few seconds of Undo. Nothing renders when
 * the list is empty.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, Eye } from "lucide-react";
import Link from "@/lib/AppLink";
import { useAppStore } from "@/app/useAppStore";
import { useBots } from "@/lib/useBots";
import { usePreferences } from "@/lib/preferences";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { lookAtTaskRef, lookAtWhere, type LookAtItem } from "@/lib/lookAt";
import { LOOK_AT_CHANGED_WINDOW_EVENT, parseLookAtChanged } from "@/lib/lookAtLive";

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
  const response = await fetch(`${LOOK_AT_PATH}/${encodeURIComponent(id)}/dismiss`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dismissed }),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? "Couldn't save");
  return response.json();
}

interface ListProps {
  items: LookAtItem[];
  botName: (slug: string) => string;
  onDismiss: (item: LookAtItem) => void;
  /** Opens a card (TASK-N) in the task popup, in place. */
  onOpenTask: (taskRef: string) => void;
  undo: { text: string; onUndo: () => void } | null;
  error: string | null;
}

/** The panel itself; renders nothing with no items and nothing to undo. */
export function HomeLookAtPanel({ items, botName, onDismiss, onOpenTask, undo, error }: ListProps) {
  if (items.length === 0 && !undo && !error) return null;
  return (
    <section aria-labelledby="home-look-at-title"
      className="home-content-grid__lookat min-w-0 rounded-2xl border border-cyan-300/[0.18] bg-cyan-400/[0.045] px-3 pb-1.5 pt-3">
      <h2 id="home-look-at-title" className="mb-1 flex items-center gap-2 px-1 text-label font-semibold uppercase tracking-[0.16em] text-cyan-100/90">
        <Eye className="h-4 w-4 text-cyan-300" aria-hidden /> Look at
      </h2>
      {items.length > 0 ? (
        <ol className="divide-y divide-white/[0.06]">
          {items.map((item, index) => {
            const where = lookAtWhere(item.link, botName);
            const taskRef = lookAtTaskRef(item.link);
            const content = (
              <>
                <span aria-hidden className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-cyan-400/[0.14] text-caption font-semibold tabular-nums text-cyan-100">{index + 1}</span>
                <span className="min-w-0 flex-1 text-body leading-snug text-white/90 [overflow-wrap:anywhere]">
                  {item.text}
                  {where ? <span className="block text-caption text-slate-400">{where}</span> : null}
                </span>
                {item.link ? <ChevronRight className="h-4 w-4 shrink-0 text-white/30" aria-hidden /> : null}
              </>
            );
            return (
              <li key={item.id} className="flex items-center gap-1">
                {item.link ? (
                  <Link href={item.link} prefetch={false}
                    onClick={taskRef ? (event) => {
                      // A plain click opens the popup here; modified clicks keep the link (new tab).
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      onOpenTask(taskRef);
                    } : undefined}
                    className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 py-1.5 no-underline transition-colors hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300">
                    {content}
                  </Link>
                ) : (
                  <div className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 px-1 py-1.5">{content}</div>
                )}
                <button type="button" onClick={() => onDismiss(item)} aria-label={`Looked at: ${item.text}`} title="Looked at"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 active:scale-95">
                  <Check className="h-4 w-4" aria-hidden />
                </button>
              </li>
            );
          })}
        </ol>
      ) : null}
      {undo || error ? (
        <div role="status" className="flex min-h-11 items-center gap-3 border-t border-white/[0.06] px-1 text-label text-slate-300">
          <span className="min-w-0 flex-1 truncate">{error ?? "Marked looked at"}</span>
          {undo && !error ? (
            <button type="button" onClick={undo.onUndo}
              className="min-h-11 rounded-lg px-2 font-semibold text-cyan-300 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300">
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
  const botName = useCallback((slug: string) => bots.find((b) => b.slug === slug)?.name ?? slug, [bots]);
  const openTask = useTaskModalStore((state) => state.openTask);
  const [undo, setUndo] = useState<{ item: LookAtItem } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The event carries the whole active list; keep whichever snapshot is newer.
  useEffect(() => {
    const onChanged = (event: Event) => {
      const changed = parseLookAtChanged((event as CustomEvent).detail);
      if (!changed || (owner && changed.user_id !== owner)) return;
      qc.setQueryData<LookAtReply>(key, (current) =>
        current && current.at > changed.at ? current : { at: changed.at, items: changed.items });
    };
    window.addEventListener(LOOK_AT_CHANGED_WINDOW_EVENT, onChanged);
    return () => window.removeEventListener(LOOK_AT_CHANGED_WINDOW_EVENT, onChanged);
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

  return <HomeLookAtPanel items={query.data?.items ?? []} botName={botName} onDismiss={onDismiss} onOpenTask={openTask}
    undo={undo ? { text: undo.item.text, onUndo } : null} error={error} />;
}
