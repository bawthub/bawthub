"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Eye, EyeOff, Loader2, LockKeyhole, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "@/lib/AppLink";
import { getPalette } from "@/lib/botColorUtils";
import { BOT_SECRETS_QUERY_KEY, deleteBotSecret, describeExpiry, listBotSecrets, type BotSecret } from "@/lib/botSecrets";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { Button } from "@/lib/ui/Button";
import { confirmAction } from "@/lib/ui/confirmAction";
import { Notice } from "@/lib/ui/Notice";
import { useAppStore } from "@/lib/useAppStore";
import { useBotBySlug } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useSecretReveal, type SecretIssue } from "@/lib/useSecretReveal";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import { SecretDialog } from "./SecretDialog";

const LINK = "text-cyan-200 underline underline-offset-4";

/**
 * Settings > Bot secrets (TASK-2942, TASK-4735): the passwords and keys bots
 * can use. Lists names, purposes and dates. A value is fetched only when an
 * admin taps Show or Copy on its row.
 */
export default function SecretsSettingsPage() {
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const secrets = useQuery({ queryKey: BOT_SECRETS_QUERY_KEY, queryFn: listBotSecrets, enabled: isAdmin });
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: BOT_SECRETS_QUERY_KEY }); }, {
    windowEvents: ["bot-secrets:changed"],
  });
  const [dialog, setDialog] = useState<{ secret: BotSecret | null } | null>(null);
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="flex flex-col gap-3">
      <SectionHeader
        title="Bot secrets"
        description={<>
          Passwords and keys your bots can use. Bots read one by its name, and the value never enters chat. Sign-in and AI provider keys aren’t kept here
          {isAdmin ? <>: <Link href="/settings/models" className={LINK}>manage provider keys in Models</Link></> : null}.
        </>}
        rightSlot={isAdmin ? (
          <Button variant="primary" size="lg" className="min-h-[44px]" onClick={() => setDialog({ secret: null })}>
            <Plus className="h-4 w-4" aria-hidden /> Add a secret
          </Button>
        ) : null}
      />
      {!isAdmin ? (
        <Notice tone="info">Only an admin can see or change these.</Notice>
      ) : <LoadError what="Bot secrets" load={secrets} />}
      {!isAdmin ? null : secrets.isLoading ? (
        <p className="text-caption text-white/65">Loading…</p>
      ) : secrets.data && secrets.data.length > 0 ? (
        <ul className="@container flex flex-col gap-2">
          {secrets.data.map((secret) => (
            <SecretRow key={secret.name} secret={secret} covered={!!dialog || confirming} onConfirming={setConfirming}
              onEdit={() => setDialog({ secret })} />
          ))}
        </ul>
      ) : !secrets.isError ? (
        <p className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-caption text-white/65">
          No bot secrets yet. Add one here, or a bot will ask for it with a form in chat when it needs one.
        </p>
      ) : null}
      {isAdmin && dialog && <SecretDialog secret={dialog.secret} onClose={() => setDialog(null)} />}
    </div>
  );
}

function shortDate(iso: string): string {
  const date = new Date(iso);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) });
}

const REFUSALS: Record<SecretIssue, ReactNode> = {
  expired: "It expired or was deleted, so there’s nothing to show.",
  missing: "It was deleted, so there’s nothing to show.",
  signedOut: "Sign in to view or copy this.",
  signInOff: <>Turn on sign-in to view or copy values here. <Link href="/settings/users" className={LINK}>Open Settings</Link></>,
  notAdmin: "Only an admin can view or copy this.",
};

function SecretRow({ secret, covered, onConfirming, onEdit }: {
  secret: BotSecret; covered: boolean; onConfirming: (open: boolean) => void; onEdit: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { value, seconds, busy, copied, note, refused, hide, toggle, copy } = useSecretReveal(secret.name, secret.expires_at, "value");
  // No value stays up behind a dialog, or once a new one is saved.
  useEffect(hide, [secret.updated_at, covered, hide]);

  const remove = async () => {
    onConfirming(true);
    const confirmed = await confirmAction({
      title: `Delete the secret “${secret.name}”?`,
      description: "Bot scripts that read it will stop working.",
      confirmLabel: "Delete secret",
    }).finally(() => onConfirming(false));
    if (!confirmed) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteBotSecret(secret.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t delete it. Try again.");
    } finally {
      setDeleting(false);
    }
  };

  const problem = refused ? REFUSALS[refused] : error ?? (note && !copied ? note : null);
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3" data-testid="bot-secret-row">
      <div className="flex flex-col gap-3 @[40rem]:flex-row @[40rem]:items-start @[40rem]:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <LockKeyhole className="mt-1 h-4 w-4 shrink-0 text-emerald-300" aria-hidden />
          <div className="min-w-0 flex-1">
            {secret.purpose ? (
              <div className="text-body font-medium text-white/90 [overflow-wrap:anywhere]">{secret.purpose}</div>
            ) : (
              <button type="button" onClick={onEdit} className={`touch-hit relative text-left text-body ${LINK}`}>Say what this is for</button>
            )}
            <div className="break-all font-mono text-caption text-white/65">{secret.name}</div>
            <div className="mt-1 text-caption text-white/65" title={new Date(secret.updated_at).toLocaleString()}>
              Updated {shortDate(secret.updated_at)} · {describeExpiry(secret.expires_at)}
            </div>
            <Origin secret={secret} />
          </div>
        </div>
        <div className="grid shrink-0 grid-cols-4 gap-1">
          <RowButton label={value === null ? "Show" : "Hide"} name={secret.name} icon={value === null ? Eye : EyeOff} disabled={busy} onClick={() => void toggle()} />
          <RowButton label={copied ? "Copied" : "Copy"} name={secret.name} icon={copied ? Check : Copy} disabled={busy} onClick={() => void copy()} />
          <RowButton label="Edit" name={secret.name} icon={Pencil} onClick={onEdit} />
          <RowButton label="Delete" name={secret.name} icon={deleting ? Loader2 : Trash2} spin={deleting} danger disabled={deleting} onClick={() => void remove()} />
        </div>
      </div>
      {value !== null && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-black/30 px-3 py-2">
          <span className="min-w-0 flex-1 select-text whitespace-pre-wrap break-all font-mono text-body text-white">{value}</span>
          {/* Outside any live region, or it is read out every second. */}
          <span aria-hidden className="text-caption tabular-nums text-white/65">Hides in {seconds}s</span>
        </div>
      )}
      {problem && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300">{problem}</p>}
      <span role="status" className="sr-only">{copied ? note : ""}</span>
    </li>
  );
}

/** The bot that asked for it, or the person who added it; nothing on one saved before that was kept. */
function Origin({ secret }: { secret: BotSecret }) {
  const user = useAppStore((state) => state.selectedUser);
  const { bot } = useBotBySlug(secret.asked_by);
  const colors = useBotColors();
  if (secret.asked_by) {
    return (
      <div className="mt-1 flex items-center gap-1.5 text-caption text-white/65">
        <span className="shrink-0">Asked for by</span>
        <BotChip name={bot?.name ?? secret.asked_by} palette={getPalette(colors, bot?.color ?? null)} avatar={bot?.avatar}
          avatarRender={bot?.avatar_render} size="xs" truncateName />
      </div>
    );
  }
  if (!secret.added_by) return null;
  return <div className="mt-1 text-caption text-white/65">Added by {secret.added_by === user ? "you" : secret.added_by}</div>;
}

function RowButton({ label, name, icon: Icon, spin, danger, disabled, onClick }: {
  label: string; name: string; icon: typeof Eye; spin?: boolean; danger?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" aria-label={`${label} ${name}`} disabled={disabled} onClick={onClick}
      className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-caption transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 ${danger ? "text-red-300" : label === "Hide" ? "text-white" : "text-white/70"}`}>
      <Icon className={`h-3.5 w-3.5 shrink-0 ${spin ? "animate-spin" : ""}`} aria-hidden />
      <span>{label}</span>
    </button>
  );
}
