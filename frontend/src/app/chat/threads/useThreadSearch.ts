import { useEffect, useMemo, useState } from "react";
import { matchesThread } from "./threadPresentation";
import { normalizeThread, threadScopeKey, type ThreadMeta } from "./useThreadStore";

/**
 * TASK-2061: thread search over the full history, not just the loaded rows.
 *
 * Loaded matches show at once; the server's matches (given name or any
 * message, applied before its LIMIT) merge in after a short debounce. Store
 * rows win so renames and archives show immediately. Server hits belong to
 * the store snapshot they were fetched against: any store change (rename,
 * archive, remove, including of a server-only row) hides them until the
 * refetch succeeds, so a failed refetch cannot resurrect a removed thread.
 */
export function useThreadSearch({ enabled = true, botId, userId, query, threads }: {
  enabled?: boolean;
  botId: string;
  userId: string | null;
  query: string;
  threads: ThreadMeta[];
}): ThreadMeta[] {
  const trimmed = query.trim();
  const scopeKey = threadScopeKey(botId, userId);
  const [serverHits, setServerHits] = useState<{
    key: string; query: string; base: ThreadMeta[]; threads: ThreadMeta[];
  } | null>(null);

  useEffect(() => {
    if (!enabled || !botId || !trimmed) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ bot_id: botId, limit: "200", query: trimmed });
        if (userId) params.set("user", userId);
        const res = await fetch(`/api/chat/sessions?${params.toString()}`, { cache: "no-store", signal: controller.signal });
        if (!res.ok) return;
        const payload = (await res.json()) as { sessions?: Parameters<typeof normalizeThread>[0][] };
        setServerHits({
          key: scopeKey,
          query: trimmed,
          base: threads,
          threads: (payload.sessions ?? []).map(normalizeThread).filter((t) => t.status !== "deleted"),
        });
      } catch {
        // Aborted or offline: the loaded-list matches stay visible.
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, botId, userId, trimmed, scopeKey, threads]);

  return useMemo(() => {
    const local = threads.filter((thread) => matchesThread(thread, trimmed));
    if (!trimmed || serverHits?.key !== scopeKey || serverHits.query !== trimmed
      || serverHits.base !== threads) return local;
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    const merged = new Map(local.map((thread) => [thread.id, thread]));
    for (const hit of serverHits.threads) {
      if (!merged.has(hit.id)) merged.set(hit.id, byId.get(hit.id) ?? hit);
    }
    // Keep the store's order (current first, newest activity) and append
    // older server-only hits newest first.
    const order = new Map(threads.map((thread, index) => [thread.id, index]));
    return [...merged.values()].sort((a, b) => {
      const ai = order.get(a.id);
      const bi = order.get(b.id);
      if (ai !== undefined && bi !== undefined) return ai - bi;
      if (ai !== undefined) return -1;
      if (bi !== undefined) return 1;
      return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
    });
  }, [threads, trimmed, serverHits, scopeKey]);
}
