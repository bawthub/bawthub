import { useCallback, useEffect, useRef, useState } from "react";
import { useAppResync } from "@/lib/appResync";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { actionFailed } from "../_lib/actionNotices";
import { api } from "@/lib/opsApi";
import { asSentence } from "@/lib/asSentence";
import { ADMIN_ONLY_NOTE, useAdminCheck } from "@/lib/useIsAdmin";

type Access = {
  enabled: boolean;
  recent: { bot_id: string; user_id: string; method: string; path: string; created_at: string }[];
};
const PATH = "/admin/bot-admin-access";

/**
 * TASK-3840: the one switch for bots' use of admin settings, and what they asked for.
 * It reloads on the page's Refresh button and after a real reconnect or wake,
 * never on unrelated approval or job events.
 */
export default function BotAdminAccess({ refreshPresses }: { refreshPresses: number }) {
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const botIcon = useBotIcon();
  // Only the newest answer counts, so a slow read can't undo a save.
  const sequence = useRef(0);

  const load = useCallback(() => {
    const mine = ++sequence.current;
    api<Access>(PATH).then(
      (result) => { if (mine === sequence.current) { setAccess(result); setError(null); } },
      (e: unknown) => { if (mine === sequence.current) setError(e instanceof Error ? e.message : "Unavailable"); },
    );
  }, []);
  // The answer is an admin-only read; anyone else gets a note instead (TASK-4434).
  const { isAdmin, checked } = useAdminCheck();
  const mayLoad = checked && isAdmin;
  useEffect(() => { if (mayLoad) load(); }, [load, mayLoad, refreshPresses]);
  useAppResync(({ reason }) => { if (mayLoad && reason !== "connect") load(); });

  async function change(enabled: boolean) {
    setSaving(true);
    try {
      const result = await api<Access>(PATH, { method: "PUT", body: JSON.stringify({ enabled }) });
      sequence.current += 1;
      setAccess(result);
      setError(null);
    } catch (cause) {
      actionFailed(cause, "Couldn't change bot access");
    } finally {
      setSaving(false);
    }
  }

  const about = <span>
    <span className="block font-medium text-white/90">Let bots change admin settings</span>
    Voices, preferences, models, skills, jobs, server access, updates, and deleting messages and memory. Any bot can
    do this for an admin; for anyone else it still asks. Approvals, sign-in and saved keys always need a person.
  </span>;
  if (!isAdmin) return <div className="rounded-xl border border-white/10 p-3 text-caption text-white/60">
    {about}
    <p className="mt-2">{ADMIN_ONLY_NOTE}</p>
  </div>;

  return <div className="rounded-xl border border-white/10 p-3 text-caption text-white/60">
    <label className={access ? "flex cursor-pointer items-start gap-3" : "flex items-start gap-3"}>
      {access && <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={access.enabled}
        disabled={saving} onChange={(e) => void change(e.target.checked)} />}
      {about}
    </label>
    {!access && !error && <p className="mt-2">Checking whether this is on…</p>}
    {error && <p className="mt-2 text-amber-300">
      {access ? "This may be out of date" : "Can't tell whether this is on"}: {asSentence(error)} Press Refresh to try again.
    </p>}
    {!!access?.recent.length && <details className="mt-3 border-t border-white/[0.06]">
      <summary className="min-h-11 cursor-pointer py-3">
        Recent change requests by bots ({access.recent.length})
      </summary>
      <p>Includes requests that failed.</p>
      <ul className="mt-2 space-y-1">{access.recent.map((call, i) => <li key={`${call.created_at}-${i}`} className="break-words">
        {new Date(call.created_at).toLocaleString()} · {botIcon(call.bot_id)} {call.bot_id} for {call.user_id} · {call.method} {call.path}
      </li>)}</ul>
    </details>}
  </div>;
}
