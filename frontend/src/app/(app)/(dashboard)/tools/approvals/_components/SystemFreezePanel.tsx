import clsx from "clsx";
import { Snowflake } from "lucide-react";
import { useState } from "react";

import { Select } from "@/lib/ui";
import { currentFreezeStatus, useFreezeActions, useSystemFreeze } from "@/lib/systemFreezeApi";
import {
  FREEZE_MIN_TTL_SECONDS,
  FREEZE_REASON_MAX_CHARS,
  freezeScopeLabel,
  type FreezeInput,
  type SystemFreeze,
  type SystemFreezeStatus,
} from "@/lib/systemGate";
import ConfirmDialog from "../../settings/_components/ConfirmDialog";
import { formatFullTimestamp, formatRelativeTime } from "../../_lib/dates";
import { untilLabel } from "../_lib/quiesce";

const DURATIONS: { seconds: number; label: string }[] = [
  { seconds: 5 * 60, label: "5 minutes" },
  { seconds: 15 * 60, label: "15 minutes" },
  { seconds: 30 * 60, label: "30 minutes" },
  { seconds: 60 * 60, label: "1 hour" },
  { seconds: 2 * 60 * 60, label: "2 hours" },
  { seconds: 4 * 60 * 60, label: "4 hours" },
  { seconds: 12 * 60 * 60, label: "12 hours" },
];

export interface SystemFreezePanelViewProps {
  status: SystemFreezeStatus | undefined;
  error: string | null;
  now: number;
  busy: boolean;
  actionError: string | null;
  /** Resolves when the freeze is live; rejects with the error shown in `actionError`. */
  onFreeze: (input: FreezeInput) => Promise<unknown>;
  onThaw: (freeze: SystemFreeze, override: boolean) => void;
}

function FreezeRow({ freeze, canManage, busy, now, onThaw, onOverride }: {
  freeze: SystemFreeze; canManage: boolean; busy: boolean; now: number;
  onThaw: () => void; onOverride: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-white/60">
      <Snowflake className="h-3 w-3 text-sky-300" aria-hidden />
      <span className="font-mono text-white/85">{freeze.actor}</span>
      {freeze.reason && <span className="text-white/70">{freeze.reason}</span>}
      <span className="text-white/40">{freezeScopeLabel(freeze.scope)}</span>
      {freeze.admitUser && <span className="rounded bg-sky-400/15 px-1.5 text-sky-200">in the room</span>}
      <span className="ml-auto tabular-nums text-white/40">
        <span title={formatFullTimestamp(freeze.createdAt)}>frozen {formatRelativeTime(freeze.createdAt, now)}</span>
        {" · "}
        <span title={formatFullTimestamp(freeze.expiresAt)}>lifts {untilLabel(freeze.expiresAt, now)}</span>
      </span>
      {freeze.mine ? (
        <button type="button" disabled={busy} onClick={onThaw}
          className="rounded-lg border border-sky-300/30 px-2 py-0.5 text-caption text-sky-200 hover:bg-sky-300/10 disabled:opacity-40">
          Thaw
        </button>
      ) : (
        <button type="button" disabled={busy || !canManage} onClick={onOverride}
          title={canManage ? "Thaw someone else's freeze" : "Sign in to thaw"}
          className="rounded-lg border border-amber-300/30 px-2 py-0.5 text-caption text-amber-200 hover:bg-amber-300/10 disabled:opacity-40">
          {canManage ? "Override thaw" : "Sign in to thaw"}
        </button>
      )}
    </div>
  );
}

/** The freeze control, without data fetching (tested directly). */
export function SystemFreezePanelView({ status, error, now, busy, actionError, onFreeze, onThaw }: SystemFreezePanelViewProps) {
  const [reason, setReason] = useState("");
  const [ttl, setTtl] = useState(String(DURATIONS[0].seconds));
  const [overriding, setOverriding] = useState<SystemFreeze | null>(null);
  const [inRoom, setInRoom] = useState(true);
  const canManage = !!status?.canManage;
  const ownFreeze = status?.freezes.find((f) => f.mine) ?? null;
  const durations = DURATIONS.filter((d) => d.seconds >= FREEZE_MIN_TTL_SECONDS && d.seconds <= (status?.maxTtlSeconds ?? 0));
  const trimmed = reason.trim();
  const canSubmit = canManage && !busy && !ownFreeze && !!trimmed && trimmed.length <= FREEZE_REASON_MAX_CHARS;
  const freezeLabel = !canManage ? "Sign in to freeze" : ownFreeze ? "You have a live freeze" : "Freeze";

  return (
    <div className="rounded-2xl border border-white/10 bg-black/20 p-3">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-caption uppercase tracking-wide text-white/40">System freeze</span>
        {status && (
          <span className={clsx("rounded px-1.5 py-0.5 text-caption font-semibold uppercase",
            status.frozen ? "bg-sky-400/15 text-sky-200" : "bg-white/[0.06] text-white/40")}>
            {status.frozen ? "Frozen" : "Not frozen"}
          </span>
        )}
      </div>
      <p className="mb-2 text-caption text-white/45">
        A freeze refuses new agent turns until it is thawed or lapses. Turns already running finish.
      </p>
      {error ? (
        <div className="text-caption text-white/40">Freeze status unavailable: {error}</div>
      ) : !status ? (
        <div className="text-caption text-white/30">Loading…</div>
      ) : !status.supported ? (
        <div className="text-caption text-white/40">This llm-bawt doesn&rsquo;t support freezing yet.</div>
      ) : (
        <>
          {status.freezes.length > 0 && (
            <div className="mb-2 space-y-1.5">
              {status.freezes.map((freeze) => (
                <FreezeRow key={freeze.gateId} freeze={freeze} canManage={canManage} busy={busy} now={now}
                  onThaw={() => onThaw(freeze, false)} onOverride={() => setOverriding(freeze)} />
              ))}
            </div>
          )}
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSubmit) onFreeze({ reason: trimmed, ttlSeconds: Number(ttl), admitUser: inRoom }).then(() => setReason(""), () => {});
            }}
          >
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={!canManage || busy}
              maxLength={FREEZE_REASON_MAX_CHARS}
              placeholder="Reason (shown to everyone)"
              aria-label="Freeze reason"
              className="min-w-[12rem] flex-1 rounded-lg border border-white/10 bg-black/30 px-2 py-1 text-caption text-white/90 placeholder:text-white/25 disabled:opacity-50"
            />
            <Select size="sm" value={ttl} onChange={setTtl} disabled={!canManage || busy}
              options={durations.map((d) => ({ value: String(d.seconds), label: d.label }))} />
            <button type="submit" disabled={!canSubmit}
              className="flex items-center gap-1.5 rounded-lg border border-sky-300/30 px-2.5 py-1 text-caption text-sky-200 hover:bg-sky-300/10 disabled:opacity-40">
              <Snowflake className="h-3 w-3" aria-hidden /> {freezeLabel}
            </button>
            <label className="flex basis-full items-center gap-1.5 text-caption text-white/60">
              <input type="checkbox" checked={inRoom} onChange={(event) => setInRoom(event.target.checked)}
                disabled={!canManage || busy} className="h-3.5 w-3.5 accent-sky-400" />
              I&rsquo;m in the room: my own messages still reach bots; bot-to-bot work queues and commits need my ask
            </label>
          </form>
          {actionError && <div className="mt-1.5 text-caption text-red-400/80">{actionError}</div>}
        </>
      )}
      <ConfirmDialog
        open={overriding !== null}
        tone="warn"
        title="Override someone else's freeze?"
        description={overriding && (
          <>
            <span className="font-mono">{overriding.actor}</span> froze the system
            {overriding.reason ? <> for &ldquo;{overriding.reason}&rdquo;</> : null}. Thawing it lets agents start
            new turns now. The thaw is logged as your override.
          </>
        )}
        confirmPhrase="override"
        confirmLabel="Thaw it"
        working={busy}
        onCancel={() => setOverriding(null)}
        onConfirm={() => {
          if (overriding) onThaw(overriding, true);
          setOverriding(null);
        }}
      />
    </div>
  );
}

export default function SystemFreezePanel({ now }: { now: number }) {
  const query = useSystemFreeze();
  const { freeze, thaw } = useFreezeActions();
  const failed = freeze.error ?? thaw.error;
  return (
    <SystemFreezePanelView
      status={currentFreezeStatus(query)}
      error={query.error ? query.error.message : null}
      now={now}
      busy={freeze.isPending || thaw.isPending}
      actionError={failed ? failed.message : null}
      onFreeze={(input) => { thaw.reset(); return freeze.mutateAsync(input); }}
      onThaw={(target, override) => { freeze.reset(); thaw.mutate({ gateId: target.gateId, override }); }}
    />
  );
}
