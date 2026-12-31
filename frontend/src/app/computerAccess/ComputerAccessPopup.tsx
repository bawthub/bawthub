"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ShieldAlert, X } from "lucide-react";
import { approvalConversationHref } from "@/app/chat/approvalSummary";
import { TEXT_LINK } from "@/app/start/styles";
import Link from "@/lib/AppLink";
import { ACCESS_PART } from "@/lib/computerAccess";
import { notify } from "@/lib/notifications/notify";
import { Button } from "@/lib/ui/Button";
import { PopupShell } from "@/lib/ui/PopupShell";
import { closeAccessPopup, useAccessPopup, type OpenAccessPopup } from "./popupStore";
import { useAccessState } from "./useAccessState";
import { STILL_WORKS } from "./wording";

/**
 * TASK-4785: asks an admin to let bots sign in to the computer BawtHub runs on,
 * or to take that back, saying what it gives. Only its two buttons decide:
 * the X, Escape and the backdrop leave everything as it was.
 */
export default function ComputerAccessPopup({ onClosed }: { /** Closed without a choice. */ onClosed?: (popup: OpenAccessPopup) => void }) {
  const open = useAccessPopup((state) => state.open);
  return open && <Question key={`${open.intent} ${open.kind}`} open={open} onClosed={onClosed} />;
}

function Question({ open, onClosed }: { open: OpenAccessPopup; onClosed?: (popup: OpenAccessPopup) => void }) {
  const { access, kind, waiting, who, many, words, set } = useAccessState();
  const [saving, setSaving] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const question = useRef<HTMLHeadingElement>(null);
  useEffect(() => question.current?.focus({ preventScroll: true }), []);
  const answered = kind !== null && kind !== open.kind;
  useEffect(() => { if (answered) closeAccessPopup(); }, [answered]);
  if (!access?.canManage || answered) return null;

  const stop = open.intent === "stop";
  const legacy = open.kind === "legacy";
  const { target, uses, scope, details } = words;
  const close = () => { closeAccessPopup(); onClosed?.(open); };
  const choose = async (allowed: boolean) => {
    setSaving(allowed);
    setError(null);
    try {
      await set(allowed);
      closeAccessPopup();
      notify.success(!allowed ? (access.allowed ? "Access turned off for all bots." : "Access stays off.")
        : legacy ? "Access stays on for all bots." : "Access is on for all bots.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t change that. Try again.");
      setSaving(null);
    }
  };
  const [asker] = waiting;
  const message = waiting.length === 1 && asker.mine && asker.messageId
    ? `${approvalConversationHref(asker.botId, asker.messageId)}&part=${ACCESS_PART}` : null;
  const consequence = stop ? "You can allow access again in Settings › Computer access."
    : "Turn access off in Settings › Computer access.";

  return (
    <PopupShell labelledBy={`${id}-question`} describedBy={`${id}-reason ${id}-uses ${id}-scope`} onClose={close} closeDisabled={saving !== null}
      dataAttribute="computer-access" overlayClassName="bg-black/60 backdrop-blur-sm" panelClassName="bg-[#10141b] max-sm:w-full sm:w-[31rem]">
      <div className="flex shrink-0 items-center gap-2 pl-4 pr-2 pt-1.5 text-label font-semibold text-amber-200 sm:pl-5">
        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        Computer access
        <button type="button" onClick={close} disabled={saving !== null} aria-label="Close without deciding"
          className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white disabled:opacity-40">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-1 text-body leading-6 text-white/80 sm:px-5">
        <h2 ref={question} id={`${id}-question`} tabIndex={-1} className="text-title font-semibold leading-snug text-white outline-none [overflow-wrap:anywhere] [text-wrap:pretty]">
          {stop ? "Turn off access for all bots?" : `${legacy ? "Keep letting" : "Let"} all bots sign in to ${target}?`}
        </h2>
        <p id={`${id}-reason`} className="mt-2.5 text-white/90">
          {stop ? "Tasks that need access may stop."
            : legacy ? "Access is already on. Closing this leaves it on. Turning it off may interrupt tasks that need it."
            : who ? `${who} ${many ? "are" : "is"} waiting for access. It stays on until you turn it off.`
            : "Access stays on until you turn it off."}
          {/* Said even with nobody listed: Keep off hides requests, and allowing later still answers them. */}
          {!stop && !legacy && " Tasks waiting for access can resume, even ones you put off earlier."}
        </p>
        {!stop && message && <Link href={message} onClick={close} className={`inline-flex min-h-11 items-center ${TEXT_LINK}`}>Open {who}’s message</Link>}
        <div id={`${id}-uses`} className="mt-3">
          <p className="font-semibold text-white">{stop ? "Bots will no longer be able to:" : "With access, bots can:"}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 marker:text-white/40 [overflow-wrap:anywhere]">
            {uses.map((use) => <li key={use}>{use}</li>)}
          </ul>
          <p className="mt-2">{stop ? "" : "Without it, they can’t do any of that. "}{STILL_WORKS} {stop ? "keep working." : "work either way."}</p>
        </div>
        <p id={`${id}-scope`} className="mt-3 text-amber-200">{stop ? "Earlier changes won’t be undone." : scope}</p>
        <details>
          <summary className="flex min-h-11 w-fit cursor-pointer items-center text-cyan-200/90 focus-visible:outline-2 focus-visible:outline-cyan-300">Details</summary>
          <div className="space-y-2.5 pb-3">
            {[...details, consequence].map((line) => <p key={line}>{line}</p>)}
          </div>
        </details>
        {error && <p role="alert" className="pb-3 text-amber-100">{error}</p>}
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-2.5 border-t border-white/10 px-4 py-3 sm:px-5">
        <Button size="lg" className="min-h-11" disabled={saving !== null} loading={!stop && saving === false}
          onClick={() => stop ? close() : choose(false)}>{stop ? "Cancel" : legacy ? "Turn off" : "Keep off"}</Button>
        <Button size="lg" className="min-h-11" variant={stop ? "danger" : "primary"} disabled={saving !== null} loading={saving === !stop}
          onClick={() => choose(!stop)}>{stop ? "Turn off" : legacy ? "Keep on" : "Allow all bots"}</Button>
      </div>
    </PopupShell>
  );
}
