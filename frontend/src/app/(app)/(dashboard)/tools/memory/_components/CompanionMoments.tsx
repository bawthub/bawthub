import { BellOff, Bell, Loader2, Pencil, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { onAppResync } from "@/app/chat/stream/appResync";
import { toolsApi, type CompanionMoment } from "@/app/tools/api";

/**
 * TASK-2725: what a companion bot remembers about the person: moments it may
 * bring up later. Edit the wording, stop it coming up ("muted"), or forget it.
 * Refreshes on bot change, after each change, and on app:resync; no polling.
 */

const chip = "rounded-full border px-1.5 py-0.5 text-caption leading-none";
const btn =
  "inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-caption font-medium transition disabled:opacity-40 disabled:pointer-events-none";

function fmtDate(value: string | null) {
  if (!value) return null;
  const d = new Date(value.length === 10 ? `${value}T12:00:00` : value);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(d);
}

function errorText(e: unknown) {
  return e instanceof Error ? e.message : "Failed";
}

export default function CompanionMoments({ botId }: { botId: string | null }) {
  const [moments, setMoments] = useState<CompanionMoment[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [confirmForget, setConfirmForget] = useState<string | null>(null);
  const current = useRef(botId);

  const load = useCallback(async (bot: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await toolsApi.getCompanionMoments(bot);
      if (current.current === bot) setMoments(data.moments ?? []);
    } catch (e) {
      if (current.current === bot) setError(errorText(e));
    } finally {
      if (current.current === bot) setLoading(false);
    }
  }, []);

  useEffect(() => {
    current.current = botId;
    queueMicrotask(() => {
      setMoments(null);
      setEditing(null);
      setConfirmForget(null);
      if (botId) void load(botId);
    });
    if (!botId) return;
    return onAppResync(() => void load(botId));
  }, [botId, load]);

  const change = async (id: string, run: () => Promise<unknown>) => {
    if (!botId) return;
    setBusyId(id);
    setError(null);
    let failure: string | null = null;
    try {
      await run();
      setEditing(null);
      setConfirmForget(null);
    } catch (e) {
      failure = errorText(e);
    } finally {
      setBusyId(null);
      await load(botId);
      // The reload clears errors, so show a failed change after it.
      if (failure && current.current === botId) setError(failure);
    }
  };

  const list = moments ?? [];

  return (
    <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-body font-semibold text-white">
          Companion memories
          {moments ? <span className="ml-1.5 text-caption font-normal text-white/40">({list.length})</span> : null}
        </h2>
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-white/40" /> : null}
      </div>
      <p className="mt-0.5 text-caption text-white/45">
        Moments this bot may bring up later. Muted ones stay remembered but never come up.
      </p>
      {error ? <p className="mt-2 text-caption text-red-300">{error}</p> : null}

      <div className="mt-2 max-h-[45vh] space-y-1.5 overflow-y-auto">
        {list.map((m) => {
          const busy = busyId === m.id;
          const muted = m.status !== "active";
          const isEditing = editing?.id === m.id;
          const when = fmtDate(m.when_happened) ?? fmtDate(m.told_at);
          return (
            <div
              key={m.id}
              className={`rounded-xl border border-white/[0.06] bg-white/[0.015] px-3 py-2.5 ${muted ? "opacity-60" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-1.5 text-caption text-white/50">
                <span className={`${chip} border-white/12 text-white/70`}>{m.kind.replace(/_/g, " ")}</span>
                {m.sensitivity === "tender" ? (
                  <span className={`${chip} border-rose-400/30 text-rose-200`}>tender</span>
                ) : null}
                {m.status === "muted" ? <span className={`${chip} border-amber-400/30 text-amber-200`}>muted</span> : null}
                {m.status === "resolved" ? <span className={`${chip} border-emerald-400/30 text-emerald-200`}>resolved</span> : null}
                {when ? <span className="text-white/45">{when}</span> : null}
                {m.mention_count > 0 ? (
                  <span className="text-white/35">brought up {m.mention_count}×</span>
                ) : null}
              </div>

              {isEditing ? (
                <div className="mt-1.5 space-y-1.5">
                  <textarea
                    value={editing.text}
                    onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                    maxLength={500}
                    rows={3}
                    aria-label="Moment wording"
                    className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-caption text-white outline-none focus:border-cyan-300/40"
                  />
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={busy || !editing.text.trim()}
                      onClick={() => void change(m.id, () => toolsApi.updateCompanionMoment(botId!, m.id, { what: editing.text }))}
                      className={`${btn} border-cyan-400/30 bg-cyan-500/10 text-cyan-100`}
                    >
                      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null} Save
                    </button>
                    <button type="button" onClick={() => setEditing(null)} className={`${btn} border-white/10 bg-white/5 text-white/60`}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 whitespace-pre-wrap break-words text-caption leading-relaxed text-white/80">{m.what}</p>
              )}

              {!isEditing ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { setConfirmForget(null); setEditing({ id: m.id, text: m.what }); }}
                    className={`${btn} border-white/12 bg-white/[0.05] text-white/75 hover:bg-white/[0.08]`}
                  >
                    <Pencil className="h-3 w-3" /> Edit
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void change(m.id, () => toolsApi.updateCompanionMoment(botId!, m.id, { status: muted ? "active" : "muted" }))}
                    className={`${btn} border-amber-400/30 bg-amber-500/10 text-amber-100 hover:bg-amber-500/15`}
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : muted ? <Bell className="h-3 w-3" /> : <BellOff className="h-3 w-3" />}
                    {muted ? "Allow again" : "Don't bring up again"}
                  </button>
                  {confirmForget === m.id ? (
                    <>
                      <span className="text-caption text-red-200">Forget for good?</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void change(m.id, () => toolsApi.forgetCompanionMoment(botId!, m.id))}
                        className={`${btn} border-red-500/30 bg-red-500/10 text-red-100`}
                      >
                        Yes
                      </button>
                      <button type="button" onClick={() => setConfirmForget(null)} className={`${btn} border-white/10 bg-white/5 text-white/60`}>
                        No
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmForget(m.id)}
                      className={`${btn} border-red-400/25 bg-red-500/10 text-red-100 hover:bg-red-500/15`}
                    >
                      <Trash2 className="h-3 w-3" /> Forget
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {moments && !list.length && !error ? (
        <p className="mt-3 text-center text-caption text-white/40">
          Nothing remembered yet. Moments appear after conversations with companion memory on are summarized.
        </p>
      ) : null}
    </section>
  );
}
