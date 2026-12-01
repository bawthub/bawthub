import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { randomUuid } from "@/lib/randomUuid";
import { isScheduleRunnable, scheduleMutation, schedulesKey, type PromptSchedule, type ScheduleRun } from "./api";

export default function ScheduleActions({ schedule, user, onEdit, onDuplicate, onHistory }: { schedule: PromptSchedule; user: string; onEdit: () => void; onDuplicate: () => void; onHistory: () => void }) {
  const client = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lock = useRef(false);
  const manualKey = useRef<string | null>(null);
  const runnable = isScheduleRunnable(schedule);
  const run = async (action: "pause" | "resume" | "cancel" | "run-now") => {
    if (lock.current) return;
    if (action === "run-now" && !window.confirm(`Run “${schedule.name}” one extra time now? This may incur model charges. It does not consume a one-time run or move the recurring cadence.`)) return;
    if ((action === "cancel" || action === "pause") && !window.confirm(`${action === "cancel" ? "Cancel" : "Pause"} “${schedule.name}”? New automatic runs stop; provably unaccepted queued work is cancelled. Already-running work continues.${action === "cancel" ? " This cannot be resumed; its history is retained." : " You can resume later without replaying paused time."}`)) return;
    lock.current = true; setPending(action); setError(null); setNotice(null);
    try {
      const path = `/${encodeURIComponent(schedule.id)}`;
      if (action === "run-now") {
        manualKey.current ??= randomUuid();
        const occurrence = await scheduleMutation<ScheduleRun>(user, `${path}/run-now`, { idempotency_key: manualKey.current });
        manualKey.current = null;
        setNotice(`Extra run accepted · ${occurrence.state}. Acceptance is not completion. Inspect run history for its result.`);
      } else {
        await scheduleMutation(user, action === "cancel" ? path : `${path}/${action}`, {}, action === "cancel" ? "DELETE" : "POST");
        setNotice(action === "resume" ? "Resumed. Future cadence continues; paused time is not replayed." : `${action === "cancel" ? "Cancelled" : "Paused"}. Already-running work continues; history is retained.`);
      }
      void client.invalidateQueries({ queryKey: schedulesKey(user) });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { lock.current = false; setPending(null); }
  };
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <button className="schedule-button" onClick={onHistory}>Focus run log</button>
      <button className="schedule-button" onClick={onEdit} disabled={!runnable || !!pending}>Edit</button>
      <button className="schedule-button" onClick={onDuplicate} disabled={!!pending}>Duplicate</button>
      {runnable && <>
        <button className="schedule-button" disabled={!!pending} onClick={() => void run(schedule.lifecycle === "paused" ? "resume" : "pause")}>{pending === "pause" || pending === "resume" ? "Updating…" : schedule.lifecycle === "paused" ? "Resume" : "Pause"}</button>
        <button className="schedule-button" disabled={!!pending} onClick={() => void run("run-now")}>{pending === "run-now" ? "Requesting…" : "Run now"}</button>
        <button className="schedule-button schedule-danger" disabled={!!pending} onClick={() => void run("cancel")}>{pending === "cancel" ? "Cancelling…" : "Cancel schedule"}</button>
      </>}
    </div>
    {error && <div role="alert" className="schedule-error">{error}</div>}
    {notice && <p role="status" className="text-body text-cyan-100">{notice}</p>}
  </div>;
}
