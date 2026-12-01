import { useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/lib/ui";

const PATH = "/api/auth/bot-inspection";
type Setup = { bots: { id: string; name: string }[]; available: boolean; durationMinutes: number };
type Grant = { status: "connected"; expiresAt: string } | { status: "authorization_required" | "expired" | "revoked" | "wrong_origin" };
const NOT_VISIBLE = [401, 403, 404];

async function loadSetup(signal: AbortSignal): Promise<Setup | null> {
  const response = await fetch(PATH, { signal, cache: "no-store" });
  if (NOT_VISIBLE.includes(response.status)) return null;
  if (!response.ok) throw new Error("Inspection settings are unavailable.");
  return response.json();
}

async function grantRequest(botId: string, method: "GET" | "POST" | "DELETE", signal?: AbortSignal): Promise<Grant> {
  const response = await fetch(`${PATH}/${encodeURIComponent(botId)}`, { method, signal, cache: "no-store" });
  if (!response.ok) throw new Error(method === "DELETE" ? "Could not revoke access. Try again." : method === "POST"
    ? "Could not authorize access. Try again." : "Could not check access.");
  return method === "DELETE" ? { status: "revoked" } : response.json();
}

export default function BotInspectionSection({ profileId }: { profileId: string }) {
  const titleId = useId();
  const selectId = useId();
  const [botId, setBotId] = useState("");
  const queryClient = useQueryClient();
  const setup = useQuery({ queryKey: ["bot-inspection", profileId], queryFn: ({ signal }) => loadSetup(signal), retry: false });
  const selected = setup.data?.bots.find((bot) => bot.id === botId);
  const grantKey = ["bot-inspection-grant", profileId, botId] as const;
  const grant = useQuery({
    queryKey: grantKey, queryFn: ({ signal }) => grantRequest(botId, "GET", signal), enabled: Boolean(selected), retry: false,
  });
  const update = useMutation({
    mutationFn: ({ id, method }: { id: string; method: "POST" | "DELETE" }) => grantRequest(id, method),
    onMutate: ({ id }) => queryClient.cancelQueries({ queryKey: ["bot-inspection-grant", profileId, id] }),
    onSuccess: (value, { id }) => queryClient.setQueryData(["bot-inspection-grant", profileId, id], value),
  });
  const expiresAt = grant.data?.status === "connected" ? grant.data.expiresAt : null;

  // Update the local expiry indicator at the known deadline; no polling.
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => queryClient.setQueryData<Grant>(["bot-inspection-grant", profileId, botId], (value) =>
      value?.status === "connected" && value.expiresAt === expiresAt ? { status: "expired" } : value), Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [botId, expiresAt, profileId, queryClient]);

  if (!setup.data && !setup.isError) return null;
  const connected = expiresAt !== null;
  const status = grant.isPending ? "Checking access…" : grant.isError ? grant.error.message
    : connected ? `Connected until ${new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
      : grant.data?.status === "expired" ? "Access expired."
        : grant.data?.status === "revoked" ? "Access revoked."
          : grant.data?.status === "wrong_origin" ? "Not authorized for this site." : "Not authorized.";
  return (
    <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4" aria-labelledby={titleId}>
      <h2 id={titleId} className="text-reading font-semibold text-[var(--text-primary)]">Bot inspection</h2>
      {setup.isError ? <p role="alert" className="mt-2 text-body text-[var(--text-secondary)]">{setup.error.message}</p> : setup.data && <>
        <p className="mt-1 max-w-prose text-body text-[var(--text-secondary)]">
          Let one bot see a read-only snapshot of its assigned tasks for {setup.data.durationMinutes} minutes. It cannot sign in as you or see Chat or Settings.
        </p>
        {!setup.data.available && <p className="mt-2 text-body text-[var(--text-secondary)]">Snapshots are unavailable right now. You can still revoke access.</p>}
        {setup.data.bots.length === 0 ? <p className="mt-3 text-body text-[var(--text-secondary)]">No installed bots.</p> : <div className="mt-4 max-w-md space-y-2">
          <label htmlFor={selectId} className="block text-caption font-medium text-[var(--text-primary)]">Installed bot</label>
          <select id={selectId} value={selected ? botId : ""} disabled={update.isPending}
            onChange={(event) => { setBotId(event.currentTarget.value); update.reset(); }}
            className="min-h-11 w-full rounded-lg border border-[var(--border-default)] bg-[var(--surface-1)] px-3 text-body text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
            <option value="">Choose a bot</option>
            {setup.data.bots.map(({ id, name }) => <option key={id} value={id}>{name === id ? name : `${name} (${id})`}</option>)}
          </select>
          {selected && <>
            <p role="status" className="break-words text-body text-[var(--text-secondary)]">{status}</p>
            {connected && <p className="text-caption text-[var(--text-secondary)]">Ask this bot for a Tasks snapshot in a new chat message here while signed in.</p>}
            <Button type="button" size="lg" className="min-h-11" variant={connected ? "secondary" : "primary"}
              loading={update.isPending} disabled={!grant.data || (grant.isError && !connected) || (!connected && !setup.data.available)}
              onClick={() => update.mutate({ id: selected.id, method: connected ? "DELETE" : "POST" })}>
              {connected ? "Revoke access" : "Authorize Tasks snapshot"}
            </Button>
            {update.isError && <p role="alert" className="text-body text-rose-300">{update.error.message}</p>}
          </>}
        </div>}
      </>}
    </section>
  );
}
