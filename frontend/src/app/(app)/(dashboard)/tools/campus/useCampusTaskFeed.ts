import { useEffect, useState } from "react";
import { onAppResync } from "@/app/chat/stream/appResync";
import { useChatStore } from "@/app/chat/useChatStore";
import { createTaskChangeCoalescer, TASK_CHANGED_WINDOW_EVENT, taskChangedIds } from "@/app/tasks/taskChangedEvents";
import { CAMPUS_CHANGED_LIMIT, type CampusTaskSnapshot, type CampusTaskTell } from "@/lib/taskCampus";
import { requestApi } from "../approvals/_lib/types";

/** Audits decorate new visible state, not replays or an off-board edit. */
export function campusLiveTells(previous: CampusTaskSnapshot, next: CampusTaskSnapshot): CampusTaskTell[] {
  const before = new Map(previous.notes.map((note) => [note.id, note]));
  const after = new Map(next.notes.map((note) => [note.id, note]));
  return next.tells.filter((tell) => {
    const old = before.get(tell.taskId), current = after.get(tell.taskId);
    if (tell.kind === "close") return old && !current;
    if (tell.kind === "create") return current && !old;
    return old && current && old.updatedAt < current.updatedAt;
  });
}

export function useCampusTaskFeed() {
  const [data, setData] = useState<CampusTaskSnapshot>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let stopped = false;
    let previous: CampusTaskSnapshot | undefined;
    let running: AbortController | undefined;
    let queued: ReadonlySet<string> | null | undefined;

    async function load() {
      if (stopped || running || queued === undefined) return;
      const batch = queued;
      queued = undefined;
      const controller = new AbortController();
      running = controller;
      const current = previous;
      const live = batch && batch.size <= CAMPUS_CHANGED_LIMIT && current
        && document.visibilityState === "visible" && useChatStore.getState().sseStatus === "connected";
      const params = new URLSearchParams({ view: "campus" });
      if (live) {
        params.set("changed", [...batch].join(","));
        params.set("previous", current.notes.map(({ id }) => id).join(","));
        params.set("after", String(current.sampledAt));
      }
      try {
        const snapshot = await requestApi<CampusTaskSnapshot>(`/api/tasks/activity?${params}`, { signal: controller.signal });
        if (!Array.isArray(snapshot.notes) || !Array.isArray(snapshot.tells) || !Number.isSafeInteger(snapshot.sampledAt)) {
          throw new Error("Task Board projection unavailable");
        }
        if (!controller.signal.aborted && !stopped) {
          const tells = live && document.visibilityState === "visible" && useChatStore.getState().sseStatus === "connected"
            ? campusLiveTells(current, snapshot) : [];
          previous = snapshot;
          setData({ ...snapshot, tells });
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted && !stopped) {
          previous = undefined;
          setError(true);
        }
      } finally {
        running = undefined;
        void load();
      }
    }

    const coalescer = createTaskChangeCoalescer((ids) => {
      if (ids === null || queued === null) queued = null;
      else queued = new Set([...(queued ?? []), ...ids]);
      void load();
    });
    const onChanged = (event: Event) => coalescer.push(taskChangedIds((event as CustomEvent).detail));
    const quiet = () => {
      coalescer.dispose();
      running?.abort();
      previous = undefined;
      queued = null;
      void load();
    };
    window.addEventListener(TASK_CHANGED_WINDOW_EVENT, onChanged);
    const offResync = onAppResync(quiet);
    quiet();
    return () => {
      stopped = true;
      running?.abort();
      coalescer.dispose();
      offResync();
      window.removeEventListener(TASK_CHANGED_WINDOW_EVENT, onChanged);
    };
  }, []);
  return { data, error };
}
