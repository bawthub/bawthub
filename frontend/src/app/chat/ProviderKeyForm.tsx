"use client";

/**
 * TASK-4695: the form a bot's `secret_request` opens for a provider's API key.
 * Saving is the user's consent, so it says first which key it adds or replaces.
 * The key goes to the same admin-only routes as Settings > Models; the bot gets
 * a short message saying it works, or what the provider said.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Link } from "react-router-dom";
import { failureText } from "@/lib/apiClient";
import { useAdminCheck } from "@/lib/useIsAdmin";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { providerSettingsPath, providersApi, useProviders, type ProviderDescriptor } from "@/app/providers/useProviders";
import { useChatPaneBot } from "./chatPaneBot";
import { SecretCardFrame, SecretInput, SecretSaveButton } from "./secretCardParts";
import { keyRefusedMessage, keySavedMessage, keyTitle, type ProviderKeyRequest } from "./secretRequest";
import { useSendFromCard } from "./useSendFromCard";

/** The connected key the request names, if there is one. */
function namedKey(providers: readonly ProviderDescriptor[], request: ProviderKeyRequest): ProviderDescriptor | undefined {
  const wanted = request.keyName.toLowerCase();
  return providers.find((p) => p.connection.connected && (p.key
    ? p.key.provider === request.providerId && p.key.name.toLowerCase() === wanted
    : p.id === request.providerId));
}

export function ProviderKeyForm({ request, purpose }: { request: ProviderKeyRequest; purpose: string }) {
  const inputId = useId();
  const send = useSendFromCard();
  const botId = useChatPaneBot() ?? undefined;
  const { isAdmin, checked } = useAdminCheck();
  const { providers, error: listError, refresh } = useProviders();
  useLiveRefresh(() => { void refresh(); }, {});

  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const current = providers ? namedKey(providers, request) : undefined;
  // Only the key the bot asked to replace is replaced; a newer one is this request, done.
  const replacing = !!current && !!request.replaces && current.connection.connected_at === request.replaces.since;
  const connected = saved || (!!current && !replacing);
  const last4 = current?.key?.last4 ?? (replacing ? request.replaces?.last4 : null) ?? null;
  const named = request.keyName !== request.provider;

  const save = async () => {
    const key = value.trim();
    if (!key || saving || !providers) return;
    setSaving(true);
    setError(null);
    try {
      const base = providers.find((p) => p.id === request.providerId);
      let ending: string | null = null;
      if (current) await providersApi.setApiKey(current.id, key, botId);
      else if (base?.key) ending = (await providersApi.addKey(request.providerId, { name: request.keyName, api_key: key }, botId)).key.last4;
      else await providersApi.setApiKey(request.providerId, key, botId);
      // The bot waits on this message, so it goes even if the card is gone by now.
      void send?.(keySavedMessage(request, ending)).catch(() => {});
      if (!mounted.current) return;
      setValue("");
      setSaved(true);
      void refresh();
    } catch (err) {
      const why = failureText(err) ?? "Couldn't save it. Try again.";
      void send?.(keyRefusedMessage(request, why)).catch(() => {});
      if (mounted.current) setError(why);
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const where = named ? `${request.keyName} under ${request.provider}` : `the ${request.provider} key`;
  let body;
  if (connected) {
    // Everyone sees that it's done; which key it is and where to manage it are for admins.
    body = (
      <div className="flex flex-wrap items-center gap-x-3">
        <span className="inline-flex items-center gap-1 text-caption text-emerald-200">
          <Check className="h-3 w-3" aria-hidden /> Connected{isAdmin && last4 && !replacing ? ` · ends in ${last4}` : ""}
        </span>
        {isAdmin && (
          <Link to={providerSettingsPath(current)} className="inline-flex min-h-[44px] items-center text-caption text-white/55 underline-offset-2 hover:underline">
            Manage in Settings
          </Link>
        )}
      </div>
    );
  } else if (checked && !isAdmin) {
    body = <p className="text-caption text-white/65">Only an admin can add or replace API keys here. Ask one to do it.</p>;
  } else if (!providers || !checked) {
    body = <div className="text-caption text-white/45">{listError ? "Couldn't check the keys there are now." : "Checking…"}</div>;
  } else {
    body = (
      <form className="flex flex-col gap-2" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="text-caption text-white/80 [overflow-wrap:anywhere]">
          {replacing
            ? `Replaces ${where}${last4 ? `, the key that ends in ${last4}` : ""}. Bots on it use the new key from their next message.`
            : `Adds this as ${where}.`}
        </p>
        <SecretInput id={inputId} label={keyTitle(request)} placeholder="Paste the API key" value={value} onChange={setValue} />
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-caption text-white/45">Stored encrypted. The bot never sees it.</p>
          <SecretSaveButton disabled={!value.trim()} saving={saving}>{replacing ? "Replace key" : "Add key"}</SecretSaveButton>
        </div>
      </form>
    );
  }

  return (
    <SecretCardFrame
      title={<div className="text-body text-white/90 [overflow-wrap:anywhere]">{keyTitle(request)}</div>}
      purpose={purpose}
      error={error}
    >
      {body}
    </SecretCardFrame>
  );
}
