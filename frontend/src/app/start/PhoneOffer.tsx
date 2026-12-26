"use client";

import { useState } from "react";
import { Smartphone } from "lucide-react";
import Link from "@/lib/AppLink";
import { declinePhone } from "./reportStore";
import { CARD, PRIMARY, SECONDARY } from "./styles";

/** Offers the phone app once there is a report worth having on it. Asked once. */
export default function PhoneOffer({ bot, name, declined }: { bot: string; name: string; declined: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const answer = async (no: boolean) => {
    setError(null);
    try {
      await declinePhone(bot, no);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save that. Try again.");
    }
  };
  return (
    <section aria-label="Phone app" className={`${CARD} px-4 py-4 sm:px-5`}>
      {declined ? (
        <p role="status" className="flex min-h-11 flex-wrap items-center gap-x-3 text-body text-white/65">
          <span>OK, you won’t be asked again. It’s in Settings › Phone app if you want it later.</span>
          <button type="button" className="min-h-11 font-semibold text-cyan-300 hover:underline" onClick={() => void answer(false)}>Undo</button>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-cyan-300/20 bg-cyan-300/10 text-cyan-200">
            <Smartphone className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-[200px]">
            <h2 className="text-reading font-semibold text-white/90">Get tomorrow’s report on your phone</h2>
            <p className="mt-0.5 text-body leading-6 text-white/65">Free, about 5 minutes. {name} walks you through it.</p>
          </div>
          <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
            <Link href="/settings/phone-app" className={PRIMARY}>Set it up</Link>
            <button type="button" className={SECONDARY} onClick={() => void answer(true)}>No thanks</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-body text-amber-100/85">{error}</p>}
    </section>
  );
}
