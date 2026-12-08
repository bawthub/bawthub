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
import { Check, Loader2, LockKeyhole } from "lucide-react";
import { Link } from "react-router-dom";
import { useAppStore } from "@/app/useAppStore";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { isAgentBot, useBots } from "@/lib/useBots";
import {
  BOT_SECRETS_CHANGED,
  BOT_SECRETS_QUERY_KEY,
  EXPIRY_CHOICES,
  describeExpiry,
  listBotSecrets,
  saveBotSecret,
  type ExpiryChoice,
} from "@/lib/botSecrets";
import type { ToolActivityCall } from "./activity/agentActivity";
import { useChatPaneBot } from "./chatPaneBot";
import { makeMessageId } from "./makeMessageId";
import { resolvedAuthorOr } from "./messageAuthor";
import { savedSecretMessage, secretRequest, type SecretRequest } from "./secretRequest";
import { useChatStreamActions } from "./stream/ChatStreamContext";
import { useViewerAuthor } from "./useViewerAuthor";

export default function SecretRequestCard({ call }: { call: ToolActivityCall }) {
  const request = secretRequest(call);
  return request ? <SecretForm request={request} /> : null;
}

function SecretForm({ request }: { request: SecretRequest }) {
  const inputId = useId();
  const botId = useChatPaneBot() ?? "";
  const userId = useAppStore((s) => s.selectedUser) || null;
  const viewerAuthor = useViewerAuthor(userId);
  const { bots } = useBots();
  const chatStream = useChatStreamActions();
  const queryClient = useQueryClient();
  const stored = useQuery({ queryKey: BOT_SECRETS_QUERY_KEY, queryFn: listBotSecrets, staleTime: 10_000 });
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: BOT_SECRETS_QUERY_KEY }); }, {
    windowEvents: [BOT_SECRETS_CHANGED],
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
      await saveBotSecret(request.name, value, expiry);
      void queryClient.invalidateQueries({ queryKey: BOT_SECRETS_QUERY_KEY });
      // The bot waits on this message, so send it even if the card unmounted
      // mid-save (the user navigated away); only the local form reset is skipped.
      if (mounted.current) {
        setValue("");
        setEditing(false);
      }
      if (botId && userId) {
        void chatStream.startStream({
          botId,
          userId,
          userMessage: {
            id: makeMessageId(),
            role: "user",
            content: savedSecretMessage(request.name),
            author: resolvedAuthorOr("user", userId, viewerAuthor),
            timestamp: new Date().toISOString(),
          },
          assistantAuthor: resolvedAuthorOr("bot", botId, null),
          isAgentBot: isAgentBot(bots.find((b) => b.slug === botId)),
        }).catch(() => { /* the shared stream context shows the error */ });
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Couldn't save it. Try again.");
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <div className="px-2.5 pb-2" data-testid="secret-request-card" onClick={(e) => e.stopPropagation()}>
      <div className="flex w-full max-w-[460px] flex-col gap-2 rounded-xl border border-emerald-300/30 bg-emerald-400/[0.06] px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="break-all font-mono text-body text-white/90">{request.name}</div>
            {request.purpose && <div className="text-caption text-white/65">{request.purpose}</div>}
            {current && !editing && (
              <div className="mt-1 inline-flex items-center gap-1 text-caption text-emerald-200">
                <Check className="h-3 w-3" aria-hidden /> Saved · {describeExpiry(current.expires_at)}
              </div>
            )}
          </div>
        </div>

        {showForm ? (
          <form
            className="flex flex-col gap-2"
            autoComplete="off"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
          >
            <label htmlFor={inputId} className="sr-only">Value for {request.name}</label>
            <input
              id={inputId}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder="Paste or type the secret"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-white/10 bg-black/30 px-3 text-body text-white placeholder:text-white/35 focus:border-emerald-300/50 focus:outline-none"
            />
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
              <button
                type="submit"
                disabled={!value || saving}
                className="ml-auto inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-500/80 px-4 text-body font-medium text-white disabled:opacity-50"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Save
              </button>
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
        {error && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300">{error}</p>}
      </div>
    </div>
  );
}
