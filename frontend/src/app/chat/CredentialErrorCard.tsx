"use client";

import { ShieldAlert } from "lucide-react";
import React, { useState } from "react";
import { DeviceOauthFlow } from "../providers/ProviderConnections";
import ClaudeUsageReconnect from "./ClaudeUsageReconnect";
import { emitAppEvent } from "@/lib/appEvents";

/** Connect-adapter id for the ChatGPT subscription (matches the `codex` marker). */
const CHATGPT_ADAPTER_ID = "codex";

/** Stable bridge contract emitted on terminal credential failure.
 *  Each bridge emits its own marker — Claude: `[credential_expired:claude]`,
 *  Codex/ChatGPT: `[credential_expired:codex]`. */
export const CLAUDE_CREDENTIAL_ERROR_MARKER = "[credential_expired:claude]";
export const CODEX_CREDENTIAL_ERROR_MARKER = "[credential_expired:codex]";

/**
 * TASK-637/TASK-671 — recognize the bridge's exact credential marker first.
 * Legacy prose matching remains only for older persisted turns and is gated to
 * error-shaped messages so ordinary OAuth discussion never opens this card.
 */
const CREDENTIAL_ERROR_PATTERNS = [
  /invalid_grant/i,
  /refresh token.{0,40}(expired|invalid|revoked)/i,
  /(oauth|access) token.{0,30}(expired|invalid|revoked)/i,
  /authentication[_ ](error|failed)/i,
  /credential.{0,30}(expired|invalid|missing|stale)/i,
  /\b401\b.{0,40}(unauthorized|oauth|token|authentication)/i,
  /unauthorized.{0,30}(oauth|token|credential)/i,
  /codex oauth failed/i,
];

/** Which provider the credential error belongs to (null = unknown/legacy). */
/** `claude-N` is a later Claude subscription account (TASK-3033). */
export type CredentialErrorProvider = "claude" | `claude-${number}` | "codex" | null;

/** A marker only counts as STRUCTURAL — bridge-emitted, not prose — when it
 *  either leads a line (raw bridge error text) or sits on an error-shaped line
 *  (the TASK-790 shape: partial text + `⚠️ Turn failed — [marker] …`). A bare
 *  `includes(marker)` false-positived on ordinary replies from agent bots that
 *  work on this very codebase and type the literal marker strings in prose
 *  (verified live, 2026-08-26). */
const STRUCTURAL_MARKER_PATTERNS = [
  /^\s*\[credential_expired:(claude(?:-\d+)?|codex)\]/m,
  /^\s*(?:❌|Error:|⚠️)[^\n]*\[credential_expired:(claude(?:-\d+)?|codex)\]/m,
];

export function detectCredentialError(text: string | null | undefined): boolean {
  if (!text) return false;
  if (STRUCTURAL_MARKER_PATTERNS.some((re) => re.test(text))) return true;
  // Legacy persisted errors predating the bridge markers: only inspect an
  // error-shaped message, never prose that merely discusses tokens (agent
  // bots talk about OAuth all day).
  if (!/^(❌|Error:|⚠️)/.test(text.trim())) return false;
  return CREDENTIAL_ERROR_PATTERNS.some((re) => re.test(text));
}

/** Identify which provider's credential failed (for targeted recovery UI). */
export function credentialErrorProvider(
  text: string | null | undefined,
): CredentialErrorProvider {
  if (!text) return null;
  const account = /\[credential_expired:claude-(\d+)\]/.exec(text);
  if (account) return `claude-${Number(account[1])}`;
  if (text.includes(CLAUDE_CREDENTIAL_ERROR_MARKER)) return "claude";
  if (text.includes(CODEX_CREDENTIAL_ERROR_MARKER)) return "codex";
  if (/codex oauth failed/i.test(text)) return "codex";
  if (/401.{0,20}authentication_failed/i.test(text)) return "codex";
  return null;
}

export default function CredentialErrorCard({
  provider,
}: {
  provider?: CredentialErrorProvider;
}): React.ReactElement | null {
  const [dismissed, setDismissed] = useState(false);
  const [chatgptFlow, setChatgptFlow] = useState<"idle" | "flow" | "done">("idle");
  const isCodex = provider === "codex";

  if (dismissed) return null;

  const onReconnected = () => {
    emitAppEvent("providers:health-refresh");
  };

  return (
    <div className="mt-2 max-w-md rounded-xl border border-amber-400/25 bg-amber-400/[0.06] p-3">
      <div className="flex items-start gap-2">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
        <div className="min-w-0 space-y-1.5">
          <div className="text-caption font-medium text-amber-200/90">
            This looks like an expired provider credential.
          </div>
          <div className="text-caption leading-snug text-white/55">
            Reconnecting takes ~15 seconds and fixes it without any restarts — bots resume on the next message.
          </div>
          {isCodex ? (
            // Inline device login — the quotas page hides its button while
            // health reports "ok", so linking there dead-ended.
            chatgptFlow === "done" ? (
              <div className="text-caption text-emerald-300/90">
                ChatGPT reconnected. Resend your message.
              </div>
            ) : chatgptFlow === "flow" ? (
              <DeviceOauthFlow
                providerId={CHATGPT_ADAPTER_ID}
                onDone={() => {
                  setChatgptFlow("done");
                  onReconnected();
                }}
                onCancel={() => setChatgptFlow("idle")}
              />
            ) : (
              <button
                type="button"
                onClick={() => setChatgptFlow("flow")}
                className="min-h-9 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-3 text-caption font-medium text-cyan-300 transition-colors hover:bg-cyan-400/20"
              >
                Reconnect ChatGPT
              </button>
            )
          ) : (
            <ClaudeUsageReconnect
              providerId={provider ?? "claude"}
              onReconnected={() => {
                onReconnected();
                setDismissed(true);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
