"use client";

/**
 * TASK-4795: the form a bot's `secret_request` opens to connect a mailbox. The
 * bot fills in the address and servers, which show here because the password goes
 * to them; the person types only the password. It goes to the same admin-only
 * route as Settings > Integrations, which signs in before it saves.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Link } from "react-router-dom";
import { failureText } from "@/lib/apiClient";
import { useAdminCheck } from "@/lib/useIsAdmin";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { integrationsApi, type IntegrationDescriptor } from "@/app/integrations/api";
import { integrationDetailPath } from "@/app/integrations/integrationPages";
import { SecretCardFrame, SecretInput, SecretSaveButton } from "./secretCardParts";
import { emailConnectedMessage, emailRefusedMessage, type EmailRequest } from "./secretRequest";
import { useSendFromCard } from "./useSendFromCard";

const INTEGRATIONS_QUERY_KEY = ["integrations"];

/** "imap.example.com:993" */
const server = (url: string) => url.replace(/^\w+:\/\//, "");

/** When the connected mailbox was saved; 0 when none is. */
const connectedTime = (item?: IntegrationDescriptor) =>
  item?.connection.connected && item.connection.connected_at ? Date.parse(item.connection.connected_at) : 0;

/** Empty for anyone but an admin, who alone is told the address. */
const emailAddress = (item?: IntegrationDescriptor) => {
  const field = item?.fields?.find((entry) => entry.name === "address");
  return field && field.kind !== "secret" ? field.value : "";
};

const isSameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function EmailAccountForm({ request, purpose }: { request: EmailRequest; purpose: string }) {
  const inputId = useId();
  const send = useSendFromCard();
  const queryClient = useQueryClient();
  const { isAdmin, checked } = useAdminCheck();
  const list = useQuery({ queryKey: INTEGRATIONS_QUERY_KEY, queryFn: integrationsApi.list, staleTime: 10_000 });
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: INTEGRATIONS_QUERY_KEY }); };
  useLiveRefresh(refresh, {});

  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const { address, imapUrl, smtpUrl, username, replaces } = request;
  const mailbox = list.data?.find((item) => item.id === "email");
  const connectedAt = connectedTime(mailbox);
  // A mailbox saved since the bot asked: this one, or another that took its place.
  const newer = connectedAt > (replaces?.since ? Date.parse(replaces.since) : 0);
  const current = emailAddress(mailbox);
  const connected = newer && isSameAddress(current, address);
  const sameAddress = !!replaces && isSameAddress(replaces.address, address);

  const save = async () => {
    if (!value.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await integrationsApi.connectEmail({
        address, imap_url: imapUrl, smtp_url: smtpUrl, username, password: value,
        // Another mailbox's sender name doesn't carry over.
        ...(sameAddress ? {} : { display_name: "" }),
      });
      // The reply is the state as of this save; a list read that started before it must not undo it.
      await queryClient.cancelQueries({ queryKey: INTEGRATIONS_QUERY_KEY });
      const listed = queryClient.getQueryData<IntegrationDescriptor[]>(INTEGRATIONS_QUERY_KEY)?.find((item) => item.id === result.id);
      // A slow reply can arrive after a later save already showed in the list: the later one stands.
      const overtaken = connectedTime(listed) > connectedTime(result);
      if (!overtaken) {
        queryClient.setQueryData<IntegrationDescriptor[]>(INTEGRATIONS_QUERY_KEY,
          (items) => items?.map((item) => item.id === result.id ? result : item));
      }
      const inUse = overtaken ? emailAddress(listed) : address;
      // The bot waits on this message, so it goes even if the card is gone by now.
      void send?.(isSameAddress(inUse, address)
        ? emailConnectedMessage(request)
        : emailRefusedMessage(request, `${inUse || "Another account"} was connected after it`)).catch(() => {});
      // The read cancelled above may have been carrying a later save.
      refresh();
      if (mounted.current) setValue("");
    } catch (err) {
      const why = failureText(err) ?? "Couldn't connect it. Try again.";
      void send?.(emailRefusedMessage(request, why)).catch(() => {});
      if (mounted.current) setError(why);
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const settingsLink = isAdmin && (
    <Link to={integrationDetailPath("email")} className="inline-flex min-h-[44px] items-center text-caption text-white/55 underline-offset-2 hover:underline">
      Manage in Settings
    </Link>
  );
  let body;
  if (connected) {
    body = (
      <div className="flex flex-wrap items-center gap-x-3">
        <span className="inline-flex min-w-0 items-center gap-1 text-caption text-emerald-200 [overflow-wrap:anywhere]">
          <Check className="h-3 w-3 shrink-0" aria-hidden /> Connected
        </span>
        {settingsLink}
      </div>
    );
  } else if (newer) {
    body = (
      <div className="flex flex-wrap items-center gap-x-3">
        <span className="min-w-0 text-caption text-white/65 [overflow-wrap:anywhere]">
          {current ? `Not connected. Your bots now use ${current}.` : "Email was set up after the bot asked for this."}
        </span>
        {settingsLink}
      </div>
    );
  } else if (checked && !isAdmin) {
    body = <p className="text-caption text-white/65">Only an admin can connect email here. Ask one to do it.</p>;
  } else if (!list.data || !checked) {
    body = <div className="text-caption text-white/45">{list.isError ? "Couldn't check which email is connected now." : "Checking…"}</div>;
  } else {
    body = (
      <form className="flex flex-col gap-2" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p className="text-caption text-white/80 [overflow-wrap:anywhere]">
          {replaces && (sameAddress ? "Replaces the saved password. " : `Your bots will use this instead of ${replaces.address}. `)}
          Signs in to {server(imapUrl)} and {server(smtpUrl)}{username ? ` as ${username}` : ""}.
        </p>
        <SecretInput id={inputId} label={`App password for ${address}`} placeholder="App password" value={value} onChange={setValue} />
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-caption text-white/45">Stored encrypted. The bot never sees it.</p>
          <SecretSaveButton disabled={!value.trim()} saving={saving}>Connect</SecretSaveButton>
        </div>
      </form>
    );
  }

  return (
    <SecretCardFrame
      title={<div className="text-body text-white/90 [overflow-wrap:anywhere]">Email {address}</div>}
      purpose={purpose}
      error={newer ? null : error}
    >
      {body}
    </SecretCardFrame>
  );
}
