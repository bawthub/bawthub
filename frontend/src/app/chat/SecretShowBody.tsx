"use client";

/**
 * TASK-3871: the body of a `secret_show` tool card (approved design: TASK-3872
 * revision 3). Show or Copy fetches the value from the encrypted store straight
 * to this browser. It is held in this component's state only, for 30 seconds at
 * most, and dropped when the tab hides, Escape is pressed or the card closes.
 */
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAppStore } from "@/app/useAppStore";
import { revealBotSecret } from "@/lib/botSecrets";
import { copyToClipboard, copyToClipboardDeferred } from "@/lib/clipboard";
import { isAgentBot, useBots } from "@/lib/useBots";
import type { ToolActivityCall } from "./activity/agentActivity";
import { useNow } from "./agentDock/FloatingAgentPill";
import { useChatPaneBot } from "./chatPaneBot";
import { makeMessageId } from "./makeMessageId";
import { resolvedAuthorOr } from "./messageAuthor";
import { askAgainMessage, secretExpired, secretIssue, secretShow, SHOWN_MS, type SecretIssue, type SecretShow } from "./secretShow";
import { ChatStreamActionsContext } from "./stream/chatStreamActions";
import { FieldPairs } from "./toolResults/ReadableFields";
import { MONO } from "./toolBodies/ToolBodyLayout";
import { RESULT_FRAME } from "./toolResults/ToolResultParts";
import { useViewerAuthor } from "./useViewerAuthor";

const NOTE_MS = 3500;
const MASK = "••••••••••";
const LINE = "flex flex-wrap items-center gap-2 px-1";

export default function SecretShowBody({ call, fallback }: { call: ToolActivityCall; fallback: ReactNode }) {
  const secret = secretShow(call);
  return secret ? <SecretRows key={secret.name} secret={secret} /> : <>{fallback}</>;
}

type Shown = { value: string; until: number };
type Copied = "username" | "password" | null;

function SecretRows({ secret }: { secret: SecretShow }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<Copied>(null);
  const [note, setNote] = useState("");
  const [refused, setRefused] = useState<SecretIssue | null>(null);
  const now = useNow(!!shown);
  const request = useRef<AbortController | null>(null);

  const hide = useCallback(() => {
    // A value still on its way must not appear after the card was hidden.
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setShown(null);
  }, []);
  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(hide, Math.max(0, shown.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [shown, hide]);

  // Covers a value still loading too, so leaving during the fetch cancels it.
  const live = !!shown || busy;
  useEffect(() => {
    if (!live) return;
    const onHide = () => { if (document.hidden) hide(); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", hide);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("keydown", onKey);
    };
  }, [live, hide]);

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => { setNote(""); setCopied(null); }, NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note, copied]);

  const begin = () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNote("");
    setCopied(null);
    return controller;
  };
  const settled = (controller: AbortController) => {
    if (request.current !== controller) return false;
    request.current = null;
    setBusy(false);
    return true;
  };
  const failed = (error: unknown) => {
    const issue = secretIssue(error, secret.expiresAt);
    if (issue) setRefused(issue);
    else setNote("Couldn’t get the password. Try again.");
  };

  const show = async () => {
    if (shown) { hide(); return; }
    const controller = begin();
    try {
      const text = await revealBotSecret(secret.name, controller.signal);
      if (settled(controller)) setShown({ value: text, until: Date.now() + SHOWN_MS });
    } catch (error) {
      if (settled(controller)) failed(error);
    }
  };

  const report = (what: "username" | "password", ok: boolean) => {
    setCopied(ok ? what : null);
    if (ok) setNote(what === "username" ? "Username copied." : "Password copied.");
    else if (what === "username" || shown) setNote("Couldn’t copy. Select the value and copy it manually.");
    else setNote("Couldn’t copy. Show the value and copy it manually.");
  };
  const copyPassword = async () => {
    const controller = begin();
    const { signal } = controller;
    try {
      // Starts inside the tap: Safari refuses a clipboard write after a fetch.
      // Hiding the card aborts, so a refused write is not retried after that.
      const ok = await (shown
        ? copyToClipboard(shown.value, signal)
        : copyToClipboardDeferred(revealBotSecret(secret.name, signal), signal));
      if (settled(controller)) report("password", ok);
    } catch (error) {
      if (settled(controller)) failed(error);
    }
  };

  const issue = refused ?? (!secret.stored ? "missing" : secretExpired(secret.expiresAt) ? "expired" : null);
  const seconds = shown ? Math.max(1, Math.ceil((shown.until - Math.max(now, shown.until - SHOWN_MS)) / 1000)) : 0;
  const status = [shown ? `Hides in ${seconds}s` : "", note].filter(Boolean).join(" · ");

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
              <RowButton label="Copy username" onClick={async () => report("username", await copyToClipboard(secret.username))}>
                <CopyIcon done={copied === "username"} />
              </RowButton>
            </Row>
          )}
          <Row label="Password" value={<span className="select-text whitespace-pre-wrap break-all font-mono">{shown?.value ?? MASK}</span>}>
            <RowButton label={shown ? "Hide password" : "Show password"} disabled={busy} onClick={show}>
              {shown ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
            </RowButton>
            <RowButton label="Copy password" disabled={busy} onClick={copyPassword}>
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
  const botId = useChatPaneBot() ?? "";
  const userId = useAppStore((state) => state.selectedUser) || null;
  const viewerAuthor = useViewerAuthor(userId);
  const { bots } = useBots();
  // Null where a tool card is drawn outside a chat; nobody to ask there.
  const chatStream = useContext(ChatStreamActionsContext);
  const [asked, setAsked] = useState(false);
  const { text, action, path } = ISSUES[issue];
  const canAct = issue !== "expired" || (!!chatStream && !!botId && !!userId);

  const askAgain = () => {
    if (!chatStream || !botId || !userId || asked) return;
    setAsked(true);
    void chatStream.startStream({
      botId,
      userId,
      userMessage: {
        id: makeMessageId(),
        role: "user",
        content: askAgainMessage(label),
        author: resolvedAuthorOr("user", userId, viewerAuthor),
        timestamp: new Date().toISOString(),
      },
      assistantAuthor: resolvedAuthorOr("bot", botId, null),
      isAgentBot: isAgentBot(bots.find((bot) => bot.slug === botId)),
    }).catch(() => { setAsked(false); /* the shared stream context shows the error */ });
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
