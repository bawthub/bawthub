"use client";

// TASK-1368: moving a task to BLOCKED always asks what the user must do or decide.
// The server rejects BLOCKED without a reason (400), so every client path into
// BLOCKED (status pickers, board drop) goes through this one dialog via
// useBlockedStatusChange.

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Hourglass, OctagonAlert } from "lucide-react";
import { FormSheet } from "@/lib/ui/FormSheet";
import { listenTopmostEscape } from "@/lib/ui/topmostEscape";
import { useFocusTrap } from "@/app/diffs/useFocusTrap";
import { timeAgo } from "@/lib/timeAgo";
import type { TaskStatus } from "@/app/tasks/api";
import { TASK_WAITING_ON, TASK_WAITING_ON_LABEL, type TaskWaitingOn } from "@/lib/taskStatuses";

/** Mirrors server/lib/taskStatusValidation.ts BLOCKED_REASON_MAX. */
export const BLOCKED_REASON_MAX = 2000;
/** Mirrors server/lib/taskStatusValidation.ts WAITING_REASON_MAX. */
export const WAITING_REASON_MAX = 2000;

export function BlockedReasonDialog({ shortId, onClose, onSubmit }: {
  shortId: string;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const inputId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  useFocusTrap(formRef);
  // Escape closes this dialog only, never the TaskModal underneath it.
  useEffect(() => listenTopmostEscape(window, onClose), [onClose]);
  const trimmed = reason.trim();
  return <FormSheet title={`Block ${shortId}`} zClassName="z-[1200]" onClose={onClose}
    icon={<OctagonAlert className="mt-1 h-5 w-5 shrink-0 text-orange-400" aria-hidden />}
    description={<span className="text-white/70">Blocked is the last gate before Completed: the work is done as far as a bot can take it, and only a person can clear what is left.</span>}>
    <form ref={formRef} className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (trimmed) onSubmit(trimmed);
    }}>
      <label htmlFor={inputId} className="block text-body font-medium text-white/90">What's needed to unblock this?</label>
      <textarea id={inputId} value={reason} onChange={(event) => setReason(event.target.value)} rows={4}
        maxLength={BLOCKED_REASON_MAX} autoFocus placeholder="e.g. Approve the shared-DB migration, then ship."
        className="w-full rounded-xl border border-white/20 bg-white/5 p-3 text-reading text-white/90 placeholder:text-white/25 focus-visible:outline-2 focus-visible:outline-orange-300" />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-white/80 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white">Cancel</button>
        <button type="submit" disabled={!trimmed} className="min-h-11 rounded-lg bg-orange-500/20 px-4 font-medium text-orange-100 hover:bg-orange-500/30 focus-visible:outline-2 focus-visible:outline-orange-300 disabled:cursor-not-allowed disabled:opacity-40">Mark blocked</button>
      </div>
    </form>
  </FormSheet>;
}

// The server rejects WAITING without waitingOn and waitingReason (400), so
// every client path into WAITING asks for both, like BLOCKED (TASK-2253).
export function WaitingReasonDialog({ shortId, onClose, onSubmit }: {
  shortId: string;
  onClose: () => void;
  onSubmit: (waitingOn: TaskWaitingOn, reason: string) => void;
}) {
  const [waitingOn, setWaitingOn] = useState<TaskWaitingOn | null>(null);
  const [reason, setReason] = useState("");
  const inputId = useId();
  const groupId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  useFocusTrap(formRef);
  useEffect(() => listenTopmostEscape(window, onClose), [onClose]);
  const trimmed = reason.trim();
  return <FormSheet title={`Park ${shortId} as waiting`} zClassName="z-[1200]" onClose={onClose}
    icon={<Hourglass className="mt-1 h-5 w-5 shrink-0 text-sky-300" aria-hidden />}
    description={<span className="text-white/70">Waiting is built work parked until something outside the task releases it.</span>}>
    <form ref={formRef} className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (waitingOn && trimmed) onSubmit(waitingOn, trimmed);
    }}>
      <fieldset aria-labelledby={groupId} className="space-y-2">
        <legend id={groupId} className="text-body font-medium text-white/90">Waiting on</legend>
        <div className="flex flex-wrap gap-2">
          {TASK_WAITING_ON.map((on) => (
            <label key={on} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 ${waitingOn === on ? "border-sky-300/60 bg-sky-400/15 text-sky-100" : "border-white/15 text-white/75 hover:bg-white/5"}`}>
              <input type="radio" name={`${groupId}-waiting-on`} value={on} checked={waitingOn === on}
                onChange={() => setWaitingOn(on)} className="accent-sky-300" />
              {TASK_WAITING_ON_LABEL[on]}
            </label>
          ))}
        </div>
      </fieldset>
      <label htmlFor={inputId} className="block text-body font-medium text-white/90">What releases it?</label>
      <textarea id={inputId} value={reason} onChange={(event) => setReason(event.target.value)} rows={3}
        maxLength={WAITING_REASON_MAX} placeholder="e.g. claude-code-bridge restart"
        className="w-full rounded-xl border border-white/20 bg-white/5 p-3 text-reading text-white/90 placeholder:text-white/25 focus-visible:outline-2 focus-visible:outline-sky-300" />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-white/80 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white">Cancel</button>
        <button type="submit" disabled={!waitingOn || !trimmed} className="min-h-11 rounded-lg bg-sky-500/20 px-4 font-medium text-sky-100 hover:bg-sky-500/30 focus-visible:outline-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:opacity-40">Mark waiting</button>
      </div>
    </form>
  </FormSheet>;
}

export type StatusChange = {
  status: TaskStatus;
  blockedReason?: string;
  waitingOn?: TaskWaitingOn;
  waitingReason?: string;
};

/** Which reason dialog a status needs before it can be applied, if any. */
export function statusReasonPrompt(status: TaskStatus): "blocked" | "waiting" | null {
  return status === "BLOCKED" ? "blocked" : status === "WAITING" ? "waiting" : null;
}

/**
 * Route a status pick through the reason dialog when it is BLOCKED or WAITING.
 * `apply` receives the PATCH fields: `{ status }`, `{ status: "BLOCKED", blockedReason }`
 * or `{ status: "WAITING", waitingOn, waitingReason }`. Cancelling applies nothing.
 * When `apply` resolves to an error message, it is shown as an alert.
 */
export function useBlockedStatusChange(
  shortId: string,
  apply: (change: StatusChange) => void | Promise<string | null | void>,
): {
  change: (status: TaskStatus) => void;
  dialog: ReactNode;
} {
  const [asking, setAsking] = useState<"blocked" | "waiting" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback((next: StatusChange) => {
    setError(null);
    void Promise.resolve(apply(next)).then((message) => { if (message) setError(message); });
  }, [apply]);
  const change = useCallback((status: TaskStatus) => {
    const prompt = statusReasonPrompt(status);
    if (prompt) setAsking(prompt);
    else run({ status });
  }, [run]);
  const close = useCallback(() => setAsking(null), []);
  const dialog = (
    <>
      {asking === "blocked" && (
        <BlockedReasonDialog shortId={shortId} onClose={close}
          onSubmit={(blockedReason) => { setAsking(null); run({ status: "BLOCKED", blockedReason }); }} />
      )}
      {asking === "waiting" && (
        <WaitingReasonDialog shortId={shortId} onClose={close}
          onSubmit={(waitingOn, waitingReason) => { setAsking(null); run({ status: "WAITING", waitingOn, waitingReason }); }} />
      )}
      {error && (
        <div role="alert" className="fixed bottom-4 left-1/2 z-[1250] flex max-w-[90vw] -translate-x-1/2 items-start gap-3 rounded-xl border border-red-300/30 bg-red-950/90 px-4 py-3 text-body text-red-100 shadow-lg">
          <span className="min-w-0 break-words">Couldn’t change {shortId}: {error}</span>
          <button type="button" onClick={() => setError(null)} className="min-h-11 shrink-0 rounded-lg px-3 text-red-100/80 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white">Dismiss</button>
        </div>
      )}
    </>
  );
  return { change, dialog };
}

/** The reason line shown on a BLOCKED card, row or detail banner. */
export function BlockedReason({ status, reason, className = "" }: {
  status: TaskStatus;
  reason: string | null | undefined;
  className?: string;
}) {
  if (status !== "BLOCKED") return null;
  return (
    <p className={`flex items-start gap-1.5 rounded-lg border border-orange-400/30 bg-orange-500/10 px-2 py-1 text-caption text-orange-100 ${className}`}>
      <OctagonAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orange-400" aria-hidden />
      <span className="min-w-0 break-words"><span className="font-semibold text-orange-300">Blocked: </span>{reason || "no reason recorded"}</span>
    </p>
  );
}

/** The detail banner for a WAITING card: what it waits on, why, and for how long. */
export function WaitingReason({ status, waitingOn, reason, since, className = "" }: {
  status: TaskStatus;
  waitingOn: TaskWaitingOn | null | undefined;
  reason: string | null | undefined;
  since: string | null | undefined;
  className?: string;
}) {
  if (status !== "WAITING") return null;
  const age = since ? timeAgo(since) : "";
  return (
    <p className={`flex items-start gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2 py-1 text-caption text-sky-100 ${className}`}>
      <Hourglass className="mt-1 h-3.5 w-3.5 shrink-0 text-sky-300" aria-hidden />
      <span className="min-w-0 whitespace-pre-wrap break-words">
        <span className="font-semibold text-sky-300">Waiting on {waitingOn ? TASK_WAITING_ON_LABEL[waitingOn] : "an event"}</span>
        {age && <span className="font-normal text-sky-200/60"> · started {age}</span>}
        <span className="font-semibold text-sky-300">: </span>{reason || "no reason recorded"}
      </span>
    </p>
  );
}
