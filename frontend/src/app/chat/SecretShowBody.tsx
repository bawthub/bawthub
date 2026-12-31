"use client";

/**
 * TASK-3871: the body of a `secret_show` tool card (approved design: TASK-3872
 * revision 3). `useSecretReveal` fetches, holds and drops the value.
 */
import { useState, type ReactNode } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { copyToClipboard } from "@/lib/clipboard";
import type { ToolActivityCall } from "./activity/agentActivity";
import { askAgainMessage, secretExpired, secretShow, type SecretShow } from "./secretShow";
import { FieldPairs } from "./toolResults/ReadableFields";
import { MONO } from "./toolBodies/ToolBodyLayout";
import { RESULT_FRAME } from "./toolResults/ToolResultParts";
import { useSecretReveal, type SecretIssue } from "@/lib/useSecretReveal";
import { useSendFromCard } from "./useSendFromCard";

const MASK = "••••••••••";
const LINE = "flex flex-wrap items-center gap-2 px-1";

export default function SecretShowBody({ call, fallback }: { call: ToolActivityCall; fallback: ReactNode }) {
  const secret = secretShow(call);
  return secret ? <SecretRows key={secret.name} secret={secret} /> : <>{fallback}</>;
}

function SecretRows({ secret }: { secret: SecretShow }) {
  const { value, seconds, busy, copied, note, refused, toggle, copy, report } = useSecretReveal(secret.name, secret.expiresAt, "password");

  const issue = refused ?? (!secret.stored ? "missing" : secretExpired(secret.expiresAt) ? "expired" : null);
  const status = [value !== null ? `Hides in ${seconds}s` : "", note].filter(Boolean).join(" · ");

  return (
    <div className={RESULT_FRAME} data-testid="secret-show-card" onClick={(event) => event.stopPropagation()}>
      {/* Two cards can start with the same letters: always name the
          password in full here, since the header may cut it off at any width. */}
      <div data-secret-label="1" className={`min-w-0 px-1 break-words text-tool-header text-white/55 ${MONO}`}>
        {secret.label}
      </div>
      {issue ? <Issue issue={issue} label={secret.label} /> : (
        <>
          {secret.username && (
            <Row label="Username" value={<span className="select-text break-all">{secret.username}</span>}>
              <RowButton label="Copy username" onClick={async () => report("username", await copyToClipboard(secret.username), true)}>
                <CopyIcon done={copied === "username"} />
              </RowButton>
            </Row>
          )}
          <Row label="Password" value={<span className="select-text whitespace-pre-wrap break-all font-mono">{value ?? MASK}</span>}>
            <RowButton label={value !== null ? "Hide password" : "Show password"} disabled={busy} onClick={toggle}>
              {value !== null ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
            </RowButton>
            <RowButton label="Copy password" disabled={busy} onClick={copy}>
              <CopyIcon done={copied === "password"} />
            </RowButton>
          </Row>
        </>
      )}
      {!issue && (
        <div className={`${LINE} text-caption text-white/75`}>
          {/* Always one line tall, so the buttons stay put when it fills or clears.
              The countdown stays out of the live region, or it is read out every second. */}
          <span aria-hidden>{status || "\u00a0"}</span>
        </div>
      )}
      <span role="status" className="sr-only">{issue ? "" : note}</span>
    </div>
  );
}

function CopyIcon({ done }: { done: boolean }) {
  return done ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />;
}

function Row({ label, value, children }: { label: string; value: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1 px-1">
      <FieldPairs className="flex-1" pairs={[[label, value]]} />
      {children}
    </div>
  );
}

function RowButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11">
      {children}
    </button>
  );
}

const ISSUES: Record<SecretIssue, { text: string; action?: string; path?: string }> = {
  expired: { text: "This card expired. Ask for a new one.", action: "Ask again" },
  missing: { text: "Password not found. Check the saved name.", action: "Manage in Settings", path: "/settings/secrets" },
  signedOut: { text: "Sign in to view or copy this password.", action: "Sign in" },
  signInOff: { text: "Turn on sign-in to view or copy passwords here.", action: "Open Settings", path: "/settings/users" },
  notAdmin: { text: "Only an admin can view or copy this password." },
};

function Issue({ issue, label }: { issue: SecretIssue; label: string }) {
  const navigate = useNavigate();
  // Null where a tool card is drawn outside a chat; nobody to ask there.
  const send = useSendFromCard();
  const [asked, setAsked] = useState(false);
  const { text, action, path } = ISSUES[issue];
  const canAct = issue !== "expired" || !!send;

  const askAgain = () => {
    if (!send || asked) return;
    setAsked(true);
    void send(askAgainMessage(label)).catch(() => setAsked(false));
  };
  const act = () => {
    if (path) navigate(path);
    // The sign-in screen replaces the app on load when there is no session.
    else if (issue === "signedOut") window.location.reload();
    else askAgain();
  };

  return (
    <div className={`${LINE} text-tool text-white/85`}>
      <span>{text}</span>
      {action && canAct && (
        <button type="button" onClick={act} disabled={asked}
          className="min-h-11 rounded px-2 text-caption text-cyan-300 hover:bg-white/10 disabled:opacity-50">
          {action}
        </button>
      )}
    </div>
  );
}
