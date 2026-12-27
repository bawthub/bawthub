import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { api } from "@/lib/opsApi";
import { asSentence } from "@/lib/asSentence";
type Status = { database_available: boolean; default_action: string; coverage: { backend: string; enforcement: string; configured: boolean | null; scope?: string }[]; notes?: string[] };
export default function PolicyStatus() {
  const [state, setState] = useState<{ result?: Status; error?: string }>({});
  const sequence = useRef(0);
  const mounted = useRef(true);
  const load = useCallback(() => {
    const request = ++sequence.current;
    void api<Status>("/tool-approval-policies/status").then(
      (result) => { if (mounted.current && request === sequence.current) setState({ result }); },
      (e: unknown) => { if (mounted.current && request === sequence.current) setState({ error: e instanceof Error ? e.message : "Unavailable" }); },
    );
  }, []);
  useEffect(() => {
    mounted.current = true;
    load();
    return () => { mounted.current = false; };
  }, [load]);
  // No timer (TASK-1184): policy edits arrive as state_changed (TASK-2109),
  // and app:resync repairs anything missed.
  useLiveRefresh(load, { stateTopics: ["approval_policies"] });
  return <div className="rounded-xl border border-white/10 p-3 text-caption text-white/60">
    <h3 className="mb-2 font-medium text-white/90">Policy coverage (server reported)</h3>
    {state.error ? <p className="text-amber-300">Coverage unavailable: {asSentence(state.error)} Preview is not proof that a backend enforces the policy.</p> : !state.result ? <p>Checking coverage…</p> : <>
      <p>Policy database: {state.result.database_available ? "available" : "unavailable"} · default: {state.result.default_action}</p>
      <ul className="mt-2 space-y-1">{state.result.coverage.map((c) => <li key={c.backend}>{c.backend}: {c.enforcement}{c.configured === null ? " · runtime configuration unverified" : c.configured ? " · configured" : " · not configured"}{c.scope ? ` (${c.scope})` : ""}</li>)}</ul>
      {state.result.notes?.map((note) => <p className="mt-2" key={note}>{note}</p>)}
    </>}
  </div>;
}
