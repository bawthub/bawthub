"use client";

/**
 * TASK-4948: the computers that take on code tests. Read once, then kept by the
 * `helper_pcs` event, which carries every row; `helpers: null` there means
 * "reload". `as_of` (server ms) orders a read against the events around it.
 */
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { onAppEvent } from "@/lib/appEvents";
import { onAppResync } from "@/lib/appResync";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { api } from "@/lib/opsApi";

export type HelperSuite = "focused" | "full";

export interface HelperRun {
  job_id: string;
  repo: string | null;
  suite: string | null;
  commit: string | null;
  tests: string[];
  /** The card (`TASK-N`) the run is for. */
  task: string | null;
  started_at: string | null;
}

export interface HelperPc {
  id: number;
  name: string;
  /** Whether it takes new work. */
  enabled: boolean;
  suites: HelperSuite[];
  /** For all its tests together; null leaves it to BawtHub. */
  memory_limit_mb: number | null;
  only_when_idle: boolean;
  /** Someone used it in the last ten minutes; null when it can't say. */
  in_use: boolean | null;
  system: string | null;
  cpus: number | null;
  memory_mb: number | null;
  /** null until the first look. */
  answering: boolean | null;
  answering_since: string | null;
  running: HelperRun[];
}

export type HelperLimits = Pick<HelperPc, "suites" | "memory_limit_mb" | "only_when_idle">;
export type HelperPatch = Partial<HelperLimits & Pick<HelperPc, "enabled">>;
/** The computer that shows a pairing code. */
export interface FoundPc { name: string; system: string | null; memory_mb: number | null; knows_idle: boolean }
interface HelperList { as_of: number; helpers: HelperPc[] }

const KEY = ["helper-pcs"] as const;

export function useHelperPcs() {
  const client = useQueryClient();
  const query = useQuery<HelperList>({
    queryKey: KEY,
    queryFn: async () => {
      const read = await api<HelperList>("/ops/helper-pcs", failureShownByCaller());
      const heard = client.getQueryData<HelperList>(KEY);
      return heard && heard.as_of > read.as_of ? heard : read;
    },
    staleTime: Infinity,
  });
  useEffect(() => {
    const reload = () => { void client.invalidateQueries({ queryKey: KEY }); };
    const offEvent = onAppEvent("app:helper-pcs", (detail) => {
      const event = detail as { as_of?: unknown; helpers?: unknown } | null;
      if (typeof event?.as_of !== "number") return;
      if (event.as_of < (client.getQueryData<HelperList>(KEY)?.as_of ?? 0)) return;
      if (Array.isArray(event.helpers)) client.setQueryData<HelperList>(KEY, event as unknown as HelperList);
      else reload();
    });
    const offResync = onAppResync(reload, undefined, { spread: true });
    return () => { offEvent(); offResync(); };
  }, [client]);
  const edit = (change: (helpers: HelperPc[]) => HelperPc[]) =>
    client.setQueryData<HelperList>(KEY, (old) => old && { ...old, helpers: change(old.helpers) });
  const pairing = <T,>(body: { code: string; settings?: HelperLimits & { name: string } }) =>
    api<T>("/ops/helper-pcs/pairing", failureShownByCaller({
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
  return {
    query,
    find: (code: string) => pairing<FoundPc>({ code }),
    pair: async (code: string, settings: HelperLimits & { name: string }) => {
      const added = await pairing<Omit<HelperPc, "running">>({ code, settings });
      edit((helpers) => [...helpers.filter((helper) => helper.id !== added.id), { running: [], ...added }]);
    },
    helpers: query.data?.helpers ?? [],
    save: async (id: number, patch: HelperPatch) => {
      const saved = await api<HelperPc>(`/ops/helper-pcs/${id}`, failureShownByCaller({
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch),
      }));
      edit((helpers) => helpers.map((helper) => helper.id === id ? saved : helper));
    },
    remove: async (id: number) => {
      await api(`/ops/helper-pcs/${id}`, failureShownByCaller({ method: "DELETE" }));
      edit((helpers) => helpers.filter((helper) => helper.id !== id));
    },
  };
}
