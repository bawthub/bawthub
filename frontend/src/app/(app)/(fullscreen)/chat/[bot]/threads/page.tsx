"use client";

/**
 * `/chat/[bot]/threads` — full-screen conversation index (TASK-255 / M2b).
 *
 * Searchable, status-filterable list of the bot's conversations, sorted by
 * last activity (current first). Rows link into the TASK-254 routes:
 * current → `/chat/[bot]` (continuous), past → `/chat/[bot]/<id>`.
 * Fork lineage folding arrives with M3 (TASK-259).
 */

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useSelectedBot } from "@/app/useSelectedBot";
import { useAppStore } from "@/lib/useAppStore";
import { threadScopeKey, useThreadStore } from "@/app/chat/threads/useThreadStore";
import { useThreadSearch } from "@/app/chat/threads/useThreadSearch";

type StatusFilter = "all" | "active" | "archived";
const EMPTY_THREADS: [] = [];

export default function ChatThreadsIndexPage() {
  const bot = useSelectedBot() ?? "";
  const selectedUser = useAppStore((s) => s.selectedUser);
  const scopeKey = threadScopeKey(bot, selectedUser || null);
  const threads = useThreadStore((s) => (bot ? s.threadsByBot[scopeKey] : undefined)) ?? EMPTY_THREADS;
  const loading = useThreadStore((s) => !!s.loadingBots[scopeKey] || (!s.loadedBots[scopeKey] && !s.failedBots[scopeKey]));
  const failed = useThreadStore((s) => !!s.failedBots[scopeKey]);
  const hydrateThreads = useThreadStore((s) => s.hydrateThreads);

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");

  useEffect(() => {
    // Opening this page is an explicit view: refresh counts and activity.
    if (bot) void hydrateThreads(bot, selectedUser || null, { force: true });
  }, [bot, selectedUser, hydrateThreads]);

  const matching = useThreadSearch({ botId: bot, userId: selectedUser || null, query, threads });
  const visible = useMemo(
    () => matching.filter((t) => status === "all" || t.status === status),
    [matching, status],
  );

  const filterChip = (value: StatusFilter, label: string) => (
    <button
      type="button"
      onClick={() => setStatus(value)}
      className={`rounded-full px-3 py-1.5 text-caption transition-colors ${
        status === value
          ? "bg-violet-400/20 text-violet-200"
          : "bg-white/5 text-white/60 hover:bg-white/10 hover:text-white/90"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-20">
      <div className="mb-4 flex items-baseline justify-between">
        <h1 className="text-title font-semibold text-white/90">Conversations</h1>
        <Link
          to={`/chat/${encodeURIComponent(bot)}`}
          className="text-body text-white/60 hover:text-white/90"
        >
          ← Back to chat
        </Link>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search conversations…"
          className="min-w-0 flex-1 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-body text-white/90 outline-none placeholder:text-white/25 focus:border-white/30"
        />
        <div className="flex items-center gap-1.5">
          {filterChip("all", "All")}
          {filterChip("active", "Current")}
          {filterChip("archived", "Past")}
        </div>
      </div>

      {loading && threads.length === 0 ? (
        <div className="py-12 text-center text-body text-white/40">Loading…</div>
      ) : visible.length === 0 ? (
        <div className="py-12 text-center text-body text-white/40">
          {threads.length > 0 ? "No matches." : failed ? "Couldn't load conversations." : "No conversations yet."}
        </div>
      ) : (
        <ul className="flex flex-col gap-1">
          {visible.map((t) => (
            <li key={t.id}>
              <Link
                to={
                  t.status === "active"
                    ? `/chat/${encodeURIComponent(bot)}`
                    : `/chat/${encodeURIComponent(bot)}/${encodeURIComponent(t.id)}`
                }
                className="flex min-h-[44px] items-center justify-between gap-3 rounded-lg px-3 py-2 hover:bg-white/5"
              >
                <span className="min-w-0">
                  <span className="block truncate text-body text-white/90">{t.title}</span>
                  {t.forkedFrom ? (
                    <span className="block truncate text-caption text-white/35">
                      forked from {t.forkedFrom.sessionId.slice(0, 8)}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-caption text-white/40">
                  {t.status === "active"
                    ? "current"
                    : new Date(t.endedAt ?? t.startedAt).toLocaleDateString()}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
