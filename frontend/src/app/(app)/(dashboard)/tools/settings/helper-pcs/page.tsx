"use client";

import clsx from "clsx";
import { ChevronDown, Laptop, LockKeyhole, Monitor, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { failureText } from "@/lib/apiClient";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import { Button } from "@/lib/ui/Button";
import { Switch } from "@/lib/ui/Switch";
import { useNow } from "@/lib/useNow";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import AddPcPopup from "./AddPcPopup";
import HelperPcDetails from "./HelperPcDetails";
import { activity, canRun } from "./helperPcWords";
import { useHelperPcs, type HelperPatch, type HelperPc } from "./useHelperPcs";

/**
 * Settings > Helper PCs (TASK-4948): the other computers that run code tests,
 * each with its own switch. A row opens downward to what is running there and
 * its limits. Narrow is one column; the columns start at 746px of room.
 */

const COLUMNS = "@min-[746px]:grid-cols-[minmax(150px,1fr)_minmax(140px,1fr)_minmax(230px,1.7fr)_85px_44px]";
const TONE = { busy: "text-emerald-300", warn: "text-amber-200", calm: "text-[var(--text-primary)]" };
const SUB = "text-caption text-[var(--text-secondary)]";

function PcRow({ pc, now, isAdmin, save, remove }: {
  pc: HelperPc; now: number; isAdmin: boolean; save: (patch: HelperPatch) => Promise<void>; remove: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  /** Closing keeps what was changed but not saved. */
  const [opened, setOpened] = useState(false);
  if (open && !opened) setOpened(true);
  /** The side of the switch being saved. */
  const [turning, setTurning] = useState<boolean | null>(null);
  const [failed, setFailed] = useState("");
  const more = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const turn = async (enabled: boolean) => {
    setTurning(enabled);
    setFailed("");
    try { await save({ enabled }); }
    catch (error) { setFailed(`${pc.name} is still ${enabled ? "off" : "on"}. ${failureText(error) ?? ""}`.trim()); }
    setTurning(null);
  };
  const doing = activity(pc, now);
  const [what, how] = canRun(pc);
  const Icon = /mac|laptop|darwin/i.test(`${pc.system} ${pc.name}`) ? Laptop : Monitor;
  return (
    <li className={clsx("rounded-xl border bg-white/[0.03] p-3", open ? "border-cyan-300/30" : "border-white/10")}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open || event.defaultPrevented) return;
        setOpen(false);
        more.current?.focus();
      }}>
      {/* The arrow is the control; the rest of the row is a bigger place to press. */}
      <div className={`grid cursor-pointer grid-cols-[minmax(0,1fr)_auto_44px] items-center gap-x-1.5 gap-y-1.5 @min-[746px]:min-h-[72px] @min-[746px]:gap-x-3.5 ${COLUMNS}`}
        onClick={(event) => { if (!(event.target as Element).closest("[data-switch]")) setOpen(!open); }}>
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon aria-hidden="true" className="size-[22px] shrink-0 text-cyan-200" />
          <div className="min-w-0"><h2 className="break-words font-semibold">{pc.name}</h2>{pc.system && <span className={`block break-words ${SUB}`}>{pc.system}</span>}</div>
        </div>
        <div className="col-span-3 row-start-2 min-w-0 text-caption @min-[746px]:col-span-1 @min-[746px]:row-start-auto @min-[746px]:text-body">
          <span className="@min-[746px]:hidden">Can run: </span>{what}
          <span className={`ml-1.5 @min-[746px]:ml-0 @min-[746px]:block ${SUB}`}>{how}</span>
        </div>
        <div aria-live="polite" className="col-span-3 row-start-3 min-w-0 border-t border-white/10 pt-1.5 @min-[746px]:col-span-1 @min-[746px]:row-start-auto @min-[746px]:border-0 @min-[746px]:pt-0">
          <strong className={`flex items-center gap-2 font-medium ${TONE[doing.tone]}`}><span aria-hidden="true" className="size-[7px] shrink-0 rounded-full bg-current" />{doing.title}</strong>
          <span className={`block break-words ${SUB}`}>{doing.sub}</span>
        </div>
        <div data-switch className="col-start-2 row-start-1 flex min-h-11 cursor-default flex-col items-center justify-center @min-[746px]:col-start-auto @min-[746px]:row-start-auto">
          <span className={`@min-[746px]:hidden ${SUB}`}>New work</span>
          {isAdmin
            ? <Switch words label={`New work on ${pc.name}`} on={turning ?? pc.enabled} disabled={turning !== null} onChange={turn} />
            : <span>{pc.enabled ? "On" : "Off"}</span>}
        </div>
        <button ref={more} type="button" aria-label={`${pc.name} details${isAdmin ? " and limits" : ""}`} aria-expanded={open} aria-controls={panel}
          className="col-start-3 row-start-1 grid size-11 place-items-center rounded-lg hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] @min-[746px]:col-start-auto @min-[746px]:row-start-auto">
          <ChevronDown aria-hidden="true" className={clsx("size-[18px] transition-transform", open && "rotate-180 text-cyan-200")} />
        </button>
      </div>
      {failed && <p role="alert" className="mt-2 text-caption text-amber-200">{failed}</p>}
      <div id={panel} hidden={!open} className="mt-3 border-t border-white/10">
        {opened && <HelperPcDetails pc={pc} now={now} isAdmin={isAdmin} onSave={save} onRemove={remove} />}
      </div>
    </li>
  );
}

export default function HelperPcsPage() {
  const { query, helpers, save, remove, find, pair } = useHelperPcs();
  const [adding, setAdding] = useState(false);
  const isAdmin = useIsAdmin();
  const now = useNow(helpers.some((pc) => pc.running.length > 0 || pc.answering === false));
  return (
    <div className="@container mx-auto max-w-[1180px] text-body text-[var(--text-primary)]">
      <SectionHeader title="Helper PCs"
        description="Helpers run automated code tests in Docker. Turning a PC off lets its current run finish. If no helper can take a job, it runs on your main computer."
        rightSlot={isAdmin && <Button variant="primary" size="lg" onClick={() => setAdding(true)}><Plus aria-hidden="true" className="size-4" /> Add a PC</Button>} />
      {adding && <AddPcPopup find={find} pair={pair} onClose={() => setAdding(false)} />}
      {!isAdmin && <p className={`mb-3 ${SUB}`}>{ADMIN_ONLY_NOTE}</p>}
      <LoadError what="Helper PCs" load={query} className="mb-3" />
      {query.isPending && <p role="status" className={SUB}>Loading helper PCs…</p>}
      {helpers.length > 0 && <>
        <div aria-hidden="true" className={`hidden gap-x-3.5 px-3 pb-2 @min-[746px]:grid ${COLUMNS} ${SUB}`}>
          <span>Computer</span><span>Can run</span><span>Activity</span><span className="text-center">New work</span>
        </div>
        <ul aria-label="Helper computers" className="space-y-2">
          {helpers.map((pc) => <PcRow key={pc.id} pc={pc} now={now} isAdmin={isAdmin} save={(patch) => save(pc.id, patch)} remove={() => remove(pc.id)} />)}
        </ul>
      </>}
      {query.data && !helpers.length && (
        <p className="rounded-xl border border-white/10 bg-white/[0.03] p-4">No helper PCs yet. Add a computer you trust to run code tests for your projects.</p>
      )}
      <p className={`mt-4 flex max-w-[76ch] gap-2 ${SUB}`}>
        <LockKeyhole aria-hidden="true" className="mt-0.5 size-[15px] shrink-0" />
        Helpers receive a copy of the code they test. Adding a PC doesn&apos;t give bots a login or access to your personal files.
      </p>
    </div>
  );
}
