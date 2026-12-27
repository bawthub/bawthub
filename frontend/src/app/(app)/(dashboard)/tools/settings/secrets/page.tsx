"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, LockKeyhole, Pencil, Trash2 } from "lucide-react";
import { Notice } from "@/lib/ui/Notice";
import { useSaveSection } from "@/lib/ui/SaveBar";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { BOT_SECRETS_QUERY_KEY, EXPIRY_CHOICES, describeExpiry, deleteBotSecret, listBotSecrets, saveBotSecret, type BotSecret, type ExpiryChoice } from "@/lib/botSecrets";

/**
 * Settings > Bot secrets (TASK-2942): the passwords and keys you gave bots
 * through the in-chat secret form. Names and dates only; a value can be
 * replaced or deleted here but is never shown.
 */
export default function SecretsSettingsPage() {
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const secrets = useQuery({ queryKey: BOT_SECRETS_QUERY_KEY, queryFn: listBotSecrets, enabled: isAdmin });
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: BOT_SECRETS_QUERY_KEY }); }, {
    windowEvents: ["bot-secrets:changed"],
  });
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-3">
      <SectionHeader
        title="Bot secrets"
        description={`Passwords, API keys and tokens ${isAdmin ? "you gave" : "given to"} bots. Bots read a secret by name with bawt-secret; the value never enters chat.`}
      />
      {!isAdmin ? (
        <Notice tone="info">Only an admin can see or change these.</Notice>
      ) : <LoadError what="Bot secrets" load={secrets} />}
      {!isAdmin ? null : secrets.isLoading ? (
        <p className="text-caption text-white/50">Loading…</p>
      ) : secrets.data && secrets.data.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {secrets.data.map((secret) => (
            <SecretRow
              key={secret.name}
              secret={secret}
              editing={editing === secret.name}
              onEdit={(on) => setEditing(on ? secret.name : null)}
            />
          ))}
        </ul>
      ) : !secrets.isError ? (
        <p className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-caption text-white/55">
          No bot secrets yet. When a bot needs a password or key, it asks for it with a form in chat.
        </p>
      ) : null}
    </div>
  );
}

function SecretRow({ secret, editing, onEdit }: { secret: BotSecret; editing: boolean; onEdit: (on: boolean) => void }) {
  const [value, setValue] = useState("");
  const [expiry, setExpiry] = useState<ExpiryChoice>("never");
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => { setValue(""); setError(null); onEdit(false); };
  useSaveSection({ dirty: editing && !!value, discard: close });

  const run = async (kind: "save" | "delete", action: () => Promise<unknown>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
      setValue("");
      onEdit(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (await confirmAction({
      title: `Delete the secret “${secret.name}”?`,
      description: "Bot scripts that read it will stop working.",
      confirmLabel: "Delete secret",
    })) {
      void run("delete", () => deleteBotSecret(secret.name));
    }
  };

  return (
    <li className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3" data-testid="bot-secret-row">
      <div className="flex items-start gap-2.5">
        <LockKeyhole className="mt-1 h-4 w-4 shrink-0 text-emerald-300" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="break-all font-mono text-body text-white/90">{secret.name}</div>
          <div className="text-caption text-white/50">
            Updated {new Date(secret.updated_at).toLocaleString()} · {describeExpiry(secret.expires_at)}
          </div>
        </div>
        {!editing && (
          <div className="flex shrink-0 gap-1">
            <button type="button" aria-label={`Update ${secret.name}`} onClick={() => onEdit(true)} className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 text-white/70">
              <Pencil className="h-4 w-4" />
            </button>
            <button type="button" aria-label={`Delete ${secret.name}`} disabled={busy !== null} onClick={remove} className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 text-red-300 disabled:opacity-50">
              {busy === "delete" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            </button>
          </div>
        )}
      </div>
      {editing && (
        <form
          className="flex flex-col gap-2"
          autoComplete="off"
          onSubmit={(e) => { e.preventDefault(); if (value) void run("save", () => saveBotSecret(secret.name, value, expiry)); }}
        >
          <input
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            aria-label={`New value for ${secret.name}`}
            placeholder="New value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-white/10 bg-black/30 px-3 text-body text-white placeholder:text-white/35 focus:border-emerald-300/50 focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-[44px] items-center gap-2 text-caption text-white/60">
              Expires
              <select value={expiry} onChange={(e) => setExpiry(e.target.value as ExpiryChoice)} className="min-h-[44px] rounded-lg border border-white/10 bg-black/30 px-2 text-body text-white">
                {EXPIRY_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </label>
            <button type="submit" disabled={!value || busy !== null} className="ml-auto inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-violet-500/80 px-4 text-body font-medium text-white disabled:opacity-50">
              {busy === "save" && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </button>
            <button type="button" disabled={busy !== null} onClick={close} className="min-h-[44px] rounded-lg border border-white/10 px-3 text-body text-white/80 disabled:opacity-50">
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300">{error}</p>}
    </li>
  );
}
