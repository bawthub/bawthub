"use client";

/**
 * TASK-2942: the form a bot's `secret_request` opens in chat. The user types
 * the value here; it goes straight to the encrypted store and never into the
 * chat, history or the bot's context. After a save the card sends a short
 * "Saved secret NAME" message so the bot can continue, reading the value
 * itself with `bawt-secret NAME`.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Link } from "react-router-dom";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { BOT_SECRETS_QUERY_KEY, EXPIRY_CHOICES, describeExpiry, listBotSecrets, saveBotSecret, type ExpiryChoice } from "@/lib/botSecrets";
import type { ToolActivityCall } from "./activity/agentActivity";
import { EmailAccountForm } from "./EmailAccountForm";
import { ProviderKeyForm } from "./ProviderKeyForm";
import { SecretCardFrame, SecretInput, SecretSaveButton } from "./secretCardParts";
import { savedSecretMessage, secretRequest, type SecretRequest } from "./secretRequest";
import { useChatPaneBot } from "./chatPaneBot";
import { useSendFromCard } from "./useSendFromCard";

export default function SecretRequestCard({ call }: { call: ToolActivityCall }) {
  const request = secretRequest(call);
  if (!request) return null;
  if (request.email) return <EmailAccountForm request={request.email} purpose={request.purpose} />;
  return request.providerKey
    ? <ProviderKeyForm request={request.providerKey} purpose={request.purpose} />
    : <SecretForm request={request} />;
}

function SecretForm({ request }: { request: SecretRequest }) {
  const inputId = useId();
  const send = useSendFromCard();
  const botId = useChatPaneBot();
  const queryClient = useQueryClient();
  const stored = useQuery({ queryKey: BOT_SECRETS_QUERY_KEY, queryFn: listBotSecrets, staleTime: 10_000 });
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: BOT_SECRETS_QUERY_KEY }); }, {
    windowEvents: ["bot-secrets:changed"],
  });
  const current = stored.data?.find((s) => s.name === request.name) ?? null;

  const [value, setValue] = useState("");
  const [expiry, setExpiry] = useState<ExpiryChoice>(request.expiry);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const showForm = editing || (!stored.isLoading && !current);

  const save = async () => {
    if (!value || saving) return;
    setSaving(true);
    setError(null);
    try {
      await saveBotSecret(request.name, value, expiry, { purpose: request.purpose, askedBy: botId });
      void queryClient.invalidateQueries({ queryKey: BOT_SECRETS_QUERY_KEY });
      // The bot waits on this message, so send it even if the card unmounted
      // mid-save (the user navigated away); only the local form reset is skipped.
      if (mounted.current) {
        setValue("");
        setEditing(false);
      }
      void send?.(savedSecretMessage(request.name)).catch(() => {});
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Couldn't save it. Try again.");
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <SecretCardFrame
      title={<div className="break-all font-mono text-body text-white/90">{request.name}</div>}
      purpose={request.purpose}
      status={current && !editing && (
        <div className="mt-1 inline-flex items-center gap-1 text-caption text-emerald-200">
          <Check className="h-3 w-3" aria-hidden /> Saved · {describeExpiry(current.expires_at)}
        </div>
      )}
      error={error}
    >
      {showForm ? (
        <form
          className="flex flex-col gap-2"
          autoComplete="off"
          onSubmit={(e) => { e.preventDefault(); void save(); }}
        >
          <SecretInput id={inputId} label={`Value for ${request.name}`} placeholder="Paste or type the secret" value={value} onChange={setValue} />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-[44px] items-center gap-2 text-caption text-white/60">
              Expires
              <select
                value={expiry}
                onChange={(e) => setExpiry(e.target.value as ExpiryChoice)}
                className="min-h-[44px] rounded-lg border border-white/10 bg-black/30 px-2 text-body text-white"
              >
                {EXPIRY_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </label>
            <SecretSaveButton disabled={!value} saving={saving}>Save</SecretSaveButton>
            {editing && (
              <button type="button" onClick={() => { setEditing(false); setValue(""); }} className="min-h-[44px] rounded-lg border border-white/10 px-3 text-body text-white/80">
                Cancel
              </button>
            )}
          </div>
          <p className="text-caption text-white/45">Stored encrypted. The bot gets only the name, never the value.</p>
        </form>
      ) : current ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setEditing(true)} className="min-h-[44px] rounded-lg border border-white/10 px-3 text-body text-white/80">
            Update
          </button>
          <Link to="/settings/secrets" className="inline-flex min-h-[44px] items-center px-2 text-caption text-white/55 underline-offset-2 hover:underline">
            Manage in Settings
          </Link>
        </div>
      ) : (
        <div className="text-caption text-white/45">{stored.isError ? "Couldn't check saved secrets." : "Checking…"}</div>
      )}
    </SecretCardFrame>
  );
}
