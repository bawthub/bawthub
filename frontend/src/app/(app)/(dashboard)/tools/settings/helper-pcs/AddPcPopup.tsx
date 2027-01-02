"use client";

import { X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { failureText } from "@/lib/apiClient";
import { Button } from "@/lib/ui/Button";
import { PopupShell } from "@/lib/ui/PopupShell";
import LimitFields from "./LimitFields";
import { startingLimit } from "./helperPcWords";
import type { FoundPc, HelperLimits, useHelperPcs } from "./useHelperPcs";

const HINT = "text-caption text-[var(--text-secondary)]";
const FIELD = "mt-1.5 block min-h-11 rounded-lg border border-white/15 bg-black/20 px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]";

/** Add a PC: enter the code it shows, then see which computer that is and how much of it to use. */
export default function AddPcPopup({ find, pair, onClose }: Pick<ReturnType<typeof useHelperPcs>, "find" | "pair"> & { onClose: () => void }) {
  const title = useId(), about = useId();
  const [code, setCode] = useState("");
  const [pc, setPc] = useState<FoundPc | null>(null);
  const [name, setName] = useState("");
  const [limits, setLimits] = useState<HelperLimits>({ suites: ["focused"], memory_limit_mb: null, only_when_idle: false });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const shown = `${code.slice(0, 3)} ${code.slice(3)}`.trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed("");
    try {
      if (pc) {
        await pair(code, { name, ...limits });
        onClose();
        return;
      }
      const found = await find(code);
      setPc(found);
      setName(found.name);
      setLimits((old) => ({ ...old, memory_limit_mb: startingLimit(found.memory_mb), only_when_idle: found.knows_idle }));
    } catch (error) {
      setFailed(failureText(error) ?? "That didn't work. Try again.");
    }
    setBusy(false);
  };
  return (
    <PopupShell labelledBy={title} describedBy={about} presentation="form" keyboardViewport onClose={onClose} closeDisabled={busy}>
      <header className="flex items-start gap-3 border-b border-white/10 py-3 pl-4 pr-2 sm:pl-6">
        <div className="min-w-0 flex-1">
          <h2 id={title} className="break-words text-title font-semibold">{pc ? `Pair ${pc.name}?` : "Add a PC"}</h2>
          <p id={about} className={HINT}>{pc ? [pc.system, `Code ${shown}`].filter(Boolean).join(" · ") : "Pair with a one-time code"}</p>
        </div>
        <button type="button" aria-label="Close" disabled={busy} onClick={onClose} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-white/10"><X aria-hidden="true" className="size-4" /></button>
      </header>
      <form onSubmit={submit} className="flex min-h-0 flex-col text-body">
        <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
          {pc ? <>
            <label className="mb-4 block font-semibold">Name
              <input className={`${FIELD} w-full font-normal`} value={name} maxLength={64} disabled={busy} onChange={(event) => setName(event.target.value)} />
            </label>
            <LimitFields name={pc.name} memory={pc.memory_mb} knowsIdle={pc.knows_idle} limits={limits} disabled={busy}
              onChange={(patch) => setLimits((old) => ({ ...old, ...patch }))} />
            <p className={`mt-2 ${HINT}`}>Check the computer name before pairing. This PC will receive project code. New work starts off.</p>
          </> : <>
            <p>On the other computer, start <b>Docker</b>. Open the BawtHub installer and choose <b>Help another computer</b>. When it asks, enter the address you use to open BawtHub. Then enter the code it shows here.</p>
            <p className={`mt-2 ${HINT}`}>An address with “localhost” only works on the computer BawtHub runs on.</p>
            <p className={`mt-2 ${HINT}`}>Windows, Mac or Linux. No virtual machine to set up and no second BawtHub install.</p>
            <label className="mt-4 block">Enter the code from that computer
              <input autoFocus className={`${FIELD} w-44 font-mono text-title tracking-widest`} inputMode="numeric" autoComplete="off" value={shown} disabled={busy}
                onChange={(event) => { setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setFailed(""); }} />
            </label>
            <p className={`mt-1.5 ${HINT}`}>A code works for 10 minutes.</p>
          </>}
          {failed && <p role="alert" className="mt-3 text-amber-200">{failed}</p>}
        </div>
        <footer className="flex flex-wrap justify-end gap-2.5 border-t border-white/10 px-4 py-3 sm:px-6">
          <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={busy || (pc ? !name.trim() || !limits.suites.length : code.length < 6)}>{pc ? "Pair PC" : "Find PC"}</Button>
        </footer>
      </form>
    </PopupShell>
  );
}
