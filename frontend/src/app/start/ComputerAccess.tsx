"use client";

import { useState } from "react";
import { Lock, LockOpen } from "lucide-react";
import { SECONDARY } from "./styles";
import { useComputerAccess } from "./useComputerAccess";
import { useFirstRun } from "./useFirstRun";

/** Lets bots use the computer, or takes it back. Only a signed-in admin's press changes it. */
export default function ComputerAccess({ place = "settings", turnIds = [] }: {
  place?: "settings" | "chat" | "home";
  /** The turns whose questions "Not now" here answers; any other task's stays open. */
  turnIds?: readonly string[];
}) {
  const { access, failed, set, dismiss } = useComputerAccess();
  const account = useFirstRun().data?.facts.account;
  const [saving, setSaving] = useState(false);
  const [later, setLater] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!access) return failed ? <p className="text-body text-white/60">Couldn’t check whether bots can use this computer.</p> : null;
  const { allowed, canManage } = access;
  const whose = account ? `${account}, the account that installed BawtHub` : "the account that installed BawtHub";
  // Home offers it to anyone who was asked. The chat card keeps its approved layout: the two buttons, for an admin.
  const notNow = place === "home" ? turnIds.length > 0 : place === "chat" && canManage && !allowed && !later;
  const rights = `run commands, open files and reach your network, with the same rights as ${whose}`;
  const locked = place === "home"
    ? canManage ? `If you allow it, they can ${rights}. This turns access on for all bots until you turn it off. Waiting tasks can resume.`
      : `With access, bots can ${rights}. Only an admin can turn this on.`
    : `If you allow it, they can ${rights}. ${canManage ? "Nothing changes until you press this." : "Only an admin can allow it."}`;
  const save = async (run: () => Promise<void>) => {
    setSaving(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t change that. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const change = () => save(async () => {
    await set(!allowed);
    setLater(false);
  });
  const putOff = () => save(async () => {
    const saved = await dismiss(turnIds);
    setLater(saved);
    if (!saved) setError("Nothing is waiting on this question any more.");
  });
  const Icon = allowed ? LockOpen : Lock;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-[300px]" role="status">
          <p className="flex items-center gap-2 text-body font-medium text-white/90">
            <Icon className={`h-4 w-4 shrink-0 ${allowed ? "text-emerald-200" : "text-white/60"}`} aria-hidden="true" />
            {allowed ? "Your bots can use this computer" : "Your bots can’t use this computer yet"}
          </p>
          <p className="mt-1 text-body leading-6 text-white/60">
            {allowed ? `They have the same rights as ${whose}.` : locked}
          </p>
        </div>
        {(canManage || notNow) && (
          <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-col">
            {canManage && <button type="button" className={SECONDARY} disabled={saving} onClick={() => void change()}>{allowed ? "Turn off" : "Let my bots use this computer"}</button>}
            {notNow && <button type="button" className={SECONDARY} disabled={saving} onClick={() => void putOff()}>Not now</button>}
          </div>
        )}
      </div>
      {later && !allowed && <p role="status" className="mt-3 text-body text-white/65">OK. That task waits, and everything else carries on.</p>}
      {error && <p role="alert" className="mt-3 text-body text-amber-100/85">{error}</p>}
    </div>
  );
}
