"use client";

/**
 * TASK-3871, TASK-4735: Show and Copy for one stored secret, in the chat's
 * password card and on Settings > Bot secrets. A tap fetches the value straight
 * to this browser. It is held in component state only, for 30 seconds at most,
 * and dropped when the tab hides, Escape is pressed or the caller unmounts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { revealBotSecret } from "@/lib/botSecrets";
import { copyToClipboard, copyToClipboardDeferred } from "@/lib/clipboard";
import { RequestError } from "@/lib/requestError";
import { useNow } from "@/lib/useNow";

/** How long a shown value stays on screen. */
const SHOWN_MS = 30_000;
const NOTE_MS = 3500;

export type SecretIssue = "expired" | "missing" | "signedOut" | "signInOff" | "notAdmin";

/** Why the value can’t be had; null for a failure worth another tap. */
export function secretIssue(error: unknown, expiresAt: string | null): SecretIssue | null {
  if (!(error instanceof RequestError)) return null;
  if (error.status === 401) return "signedOut";
  if (error.code === "sign_in_required") return "signInOff";
  if (error.code === "admin_required" || error.code === "operator_required") return "notAdmin";
  if (error.status === 404) return expiresAt ? "expired" : "missing";
  return null;
}

type Shown = { value: string; until: number };

/** `noun` is what the messages call the value. */
export function useSecretReveal(name: string, expiresAt: string | null, noun: "password" | "value") {
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [refused, setRefused] = useState<SecretIssue | null>(null);
  const now = useNow(!!shown);
  const request = useRef<AbortController | null>(null);

  const hide = useCallback(() => {
    // A value still on its way must not appear after it was hidden.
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
    setRefused(null);
    return controller;
  };
  const settled = (controller: AbortController) => {
    if (request.current !== controller) return false;
    request.current = null;
    setBusy(false);
    return true;
  };
  const failed = (error: unknown) => {
    const issue = secretIssue(error, expiresAt);
    if (issue) setRefused(issue);
    else setNote(`Couldn’t get the ${noun}. Try again.`);
  };

  const toggle = async () => {
    if (shown) { hide(); return; }
    const controller = begin();
    try {
      const text = await revealBotSecret(name, controller.signal);
      if (settled(controller)) setShown({ value: text, until: Date.now() + SHOWN_MS });
    } catch (error) {
      if (settled(controller)) failed(error);
    }
  };

  /** Say how a copy went; `selectable` when the text is on screen to copy by hand. */
  const report = (what: string, ok: boolean, selectable: boolean) => {
    setCopied(ok ? what : null);
    setNote(ok ? `${what[0].toUpperCase()}${what.slice(1)} copied.`
      : `Couldn’t copy. ${selectable ? "Select" : "Show"} the value and copy it manually.`);
  };
  const copy = async () => {
    const controller = begin();
    const { signal } = controller;
    try {
      // Starts inside the tap: Safari refuses a clipboard write after a fetch.
      // Hiding aborts, so a refused write is not retried after that.
      const ok = await (shown
        ? copyToClipboard(shown.value, signal)
        : copyToClipboardDeferred(revealBotSecret(name, signal), signal));
      if (settled(controller)) report(noun, ok, !!shown);
    } catch (error) {
      if (settled(controller)) failed(error);
    }
  };

  const seconds = shown ? Math.max(1, Math.ceil((shown.until - Math.max(now, shown.until - SHOWN_MS)) / 1000)) : 0;
  return { value: shown?.value ?? null, seconds, busy, copied, note, refused, hide, toggle, copy, report };
}
