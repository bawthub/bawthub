import { useId, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Check, Plus, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, useSaveSection } from "@/lib/ui";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import {
  covered, HOME_NETWORK_SETTINGS_KEY, homeRange, readHomeNetworkSettings,
  saveHomeNetworkSettings, untrustedProxies, verifiedDevice, type HomeNetworkSettings as Settings,
} from "@/lib/auth/homeNetworkSettings";
import type { HomeNetworkConfig } from "@/lib/wire/settings";
import { busyClick } from "@/lib/pressFeedback";

const UNAVAILABLE = {
  off: "This only works once BawtHub requires people to sign in, which is off on this site.",
  "sign-in": "Sign in with an admin account to change this.",
  forbidden: "Only an admin can change this.",
} as const;

/** Approved mockup pg_01MAD2AYPZKRV7R860W2P76V0C: a tap-your-name sign-in at home. */
export function HomeNetworkSettings() {
  const query = useQuery({ queryKey: HOME_NETWORK_SETTINGS_KEY, queryFn: readHomeNetworkSettings, retry: false });
  useLiveRefresh(() => { void query.refetch(); }, { windowEvents: ["app:auth-settings-changed"] });

  return (
    <section aria-labelledby="home-network-heading" className="space-y-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4">
      <h2 id="home-network-heading" className="text-reading font-semibold text-[var(--text-primary)]">Home network sign-in</h2>
      <p className="text-reading text-[var(--text-secondary)]">On your home network, the sign-in screen offers a list of people to tap instead of a passkey. Anywhere else, people sign in normally.</p>
      {query.isPending ? <p role="status" className="text-reading text-[var(--text-secondary)]">Loading home network settings…</p> : null}
      {query.isError ? (
        <div className="space-y-2">
          <p role="alert" className="text-reading text-rose-200">{query.error.message}</p>
          <Button className="min-h-11" onClick={(event) => busyClick(event, () => query.refetch())}>Retry</Button>
        </div>
      ) : null}
      {query.data?.kind === "admin" ? <Editor settings={query.data.settings} />
        : query.data ? <p className="text-reading text-[var(--text-secondary)]">{UNAVAILABLE[query.data.kind]}</p> : null}
    </section>
  );
}

type Draft = { config: HomeNetworkConfig; proxies: string[]; revision: number };

function Editor({ settings }: { settings: Settings }) {
  const queryClient = useQueryClient();
  // Null until something is edited, so a change made elsewhere shows up here.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { config, proxies, revision } = draft ?? { config: settings.homeNetwork, proxies: settings.trustedProxies, revision: settings.revision };
  const { authority, people, request } = settings;
  const discard = () => { setDraft(null); setError(null); };
  useSaveSection({ dirty: !!draft, discard });

  const edit = (next: Partial<HomeNetworkConfig>, nextProxies = proxies) => {
    setSaved(false);
    setDraft({ config: { ...config, ...next }, proxies: nextProxies, revision });
  };
  const suggestedProxies = untrustedProxies(request.hops, proxies);
  const device = verifiedDevice(request.hops, proxies);
  const range = homeRange(device);
  const siteListed = config.allowedHosts.includes(authority);
  const others = people.filter((person) => !person.admin);
  const admins = people.filter((person) => person.admin);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveHomeNetworkSettings(config, proxies, revision);
      await queryClient.invalidateQueries({ queryKey: HOME_NETWORK_SETTINGS_KEY });
      setDraft(null);
      setSaved(true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Couldn't save home network settings.");
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4 text-reading">
      <label className="flex min-h-11 items-center gap-3 text-[var(--text-primary)]">
        <input type="checkbox" checked={config.enabled} disabled={busy} className="h-5 w-5 shrink-0"
          onChange={(event) => edit({
            enabled: event.target.checked,
            ...(event.target.checked && !config.allowedHosts.length ? { allowedHosts: [authority] } : {}),
          })} />
        Offer the people list on my home network
      </label>
      {config.enabled && request.throughEdge ? (
        <Hint warn>You reached this page through a login page or public proxy. The list never shows on that route, even at home.</Hint>
      ) : null}
      <AddressList label="Home network addresses" entries={config.cidrs} placeholder="192.168.1.0/24" disabled={busy} onChange={(cidrs) => edit({ cidrs })}>
        {device && range && !covered(device, config.cidrs) ? (
          <Hint action={`Add ${range}`} disabled={busy} onAction={() => edit({ cidrs: [...config.cidrs, range] })}>You&apos;re connecting from {device}. Add this only if you&apos;re at home and that&apos;s this device&apos;s own address.</Hint>
        ) : null}
        {request.hops.length === 1 && !covered(request.hops[0], [...config.cidrs, ...proxies]) ? (
          <Hint>BawtHub sees this connection as {request.hops[0]}. If that&apos;s a proxy, set it to send X-Forwarded-For. Don&apos;t add its address as a home address.</Hint>
        ) : null}
        {config.enabled && !config.cidrs.length ? <Hint warn>Add your home network&apos;s addresses, or nobody will see the list.</Hint> : null}
      </AddressList>
      <AddressList label="Proxies in front of BawtHub" entries={proxies} placeholder="192.168.1.10/32" disabled={busy}
        description="Needed so BawtHub sees your device's address instead of the proxy's. If a proxy's address changes, update it here."
        onChange={(next) => edit({}, next)}>
        {suggestedProxies.length ? (
          <Hint action={suggestedProxies.length > 1 ? "Trust these" : "Trust it"} disabled={busy}
            onAction={() => edit({}, [...new Set([...proxies, ...suggestedProxies.map((ip) => `${ip}/32`)])])}>
            This request came through {suggestedProxies.join(", then ")}. Trust only proxies you run.
          </Hint>
        ) : null}
      </AddressList>
      <Group label="Sites that show the list">
        <div className="flex flex-wrap gap-2">
          {config.allowedHosts.map((host) => <Chip key={host} label={host} disabled={busy}
            onRemove={() => edit({ allowedHosts: config.allowedHosts.filter((entry) => entry !== host) })} />)}
          {!siteListed ? <Button className="min-h-11" disabled={busy} onClick={() => edit({ allowedHosts: [...config.allowedHosts, authority] })}>
            <Plus aria-hidden className="h-4 w-4" /> Add {authority}
          </Button> : null}
        </div>
      </Group>
      <Group label="People in the list" description={admins.length
        ? `${admins.map((person) => person.name).join(", ")} ${admins.length > 1 ? "are admins and always sign" : "is an admin and always signs"} in with a passkey or password.` : undefined}>
        {others.length ? (
          <div className="flex flex-wrap gap-2">
            {others.map((person) => {
              const shown = !config.excludedUserIds.includes(person.id);
              return (
                <button key={person.id} type="button" aria-pressed={shown} disabled={busy}
                  onClick={() => edit({ excludedUserIds: shown ? [...config.excludedUserIds, person.id] : config.excludedUserIds.filter((id) => id !== person.id) })}
                  className={clsx(
                    "inline-flex min-h-11 min-w-0 items-center gap-2 rounded-full border px-4 text-body transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50",
                    shown ? "border-cyan-300/40 bg-cyan-400/10 text-cyan-50" : "border-white/15 bg-white/[0.03] text-white/65",
                  )}>
                  {shown ? <Check aria-hidden className="h-4 w-4 shrink-0" /> : null}
                  <span className="min-w-0 text-left [overflow-wrap:anywhere]">{person.name}{shown ? "" : " (hidden)"}</span>
                </button>
              );
            })}
          </div>
        ) : <p className="text-[var(--text-secondary)]">Nobody can be listed yet. Only people with their own non-admin sign-in account appear here.</p>}
      </Group>
      {error ? <p role="alert" className="text-rose-200">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button className="min-h-11" variant="primary" disabled={busy || !draft} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
        {draft ? <Button className="min-h-11" disabled={busy} onClick={discard}>Discard changes</Button> : null}
        {saved ? <p role="status" className="text-emerald-200">Saved.</p> : null}
      </div>
    </div>
  );
}

function Group({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="font-medium text-[var(--text-primary)]">{label}</h3>
      {description ? <p className="text-body text-[var(--text-secondary)]">{description}</p> : null}
      {children}
    </div>
  );
}

function Chip({ label, disabled, onRemove }: { label: string; disabled: boolean; onRemove: () => void }) {
  return (
    <span className="inline-flex min-h-11 min-w-0 items-center rounded-full border border-white/20 pl-4 text-body text-[var(--text-primary)]">
      <span className="min-w-0 break-all">{label}</span>
      <button type="button" aria-label={`Remove ${label}`} disabled={disabled} onClick={onRemove}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50">
        <X aria-hidden className="h-4 w-4" />
      </button>
    </span>
  );
}

function Hint({ children, action, onAction, disabled, warn }: { children: ReactNode; action?: string; onAction?: () => void; disabled?: boolean; warn?: boolean }) {
  return (
    <div className={clsx("flex flex-wrap items-center gap-x-3 rounded-xl border px-3 py-2 text-body", warn ? "border-amber-400/40 text-amber-200" : "border-cyan-300/35 text-cyan-100")}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      {action ? <button type="button" disabled={disabled} onClick={onAction}
        className="min-h-11 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50">{action}</button> : null}
    </div>
  );
}

function AddressList({ label, description, entries, placeholder, disabled, onChange, children }: {
  label: string; description?: string; entries: string[]; placeholder: string; disabled: boolean;
  onChange: (entries: string[]) => void; children?: ReactNode;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  useSaveSection({ dirty: !!adding?.trim(), discard: () => setAdding(null) });
  const add = () => {
    const value = adding?.trim();
    if (value && !entries.includes(value)) onChange([...entries, value]);
    setAdding(null);
  };
  return (
    <Group label={label} description={description}>
      <div className="flex flex-wrap gap-2">
        {entries.map((entry) => <Chip key={entry} label={entry} disabled={disabled} onRemove={() => onChange(entries.filter((other) => other !== entry))} />)}
        {adding === null ? (
          <Button className="min-h-11" disabled={disabled} aria-label={`Add to ${label}`} onClick={() => setAdding("")}><Plus aria-hidden className="h-4 w-4" /> Add</Button>
        ) : (
          <form className="flex min-w-0 gap-2" onSubmit={(event) => { event.preventDefault(); add(); }}>
            <input autoFocus aria-label={label} value={adding} placeholder={placeholder} autoComplete="off" onChange={(event) => setAdding(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setAdding(null); } }}
              className="min-h-11 w-44 min-w-0 rounded-lg border border-white/20 bg-black/20 px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300" />
            <Button type="submit" className="min-h-11">Add</Button>
          </form>
        )}
      </div>
      {children}
    </Group>
  );
}
