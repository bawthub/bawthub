import { ArrowRight, ChevronDown, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toolsApi } from "@/app/tools/api";
import Link from "@/lib/AppLink";
import { Notice } from "@/lib/ui/Notice";
import { Switch } from "@/lib/ui/Switch";
import { useIsAdmin } from "@/lib/useIsAdmin";
import {
  groupSummary, nightWord, reasonClause, retryWord, statusDot, statusView, updateGroups, whenLabel,
  type ChangeKind, type CompanionMemoryData,
} from "../_lib/companionMemory";
import type { useCompanionMemory } from "../_lib/useCompanionMemory";
import { Btn, panel, textLink, textToggle } from "./memoryUi";

const DOT = { ok: "bg-emerald-400", warn: "bg-amber-400", bad: "bg-red-400", off: "bg-slate-500" };
/** A first update can save dozens, which would push the memories themselves far down a phone. */
const FOLD = 5;
const CHANGE: Record<ChangeKind, string> = {
  New: "bg-emerald-400/[0.14] text-emerald-200", Changed: "bg-cyan-400/[0.14] text-cyan-200", Forgotten: "bg-slate-400/[0.18] text-slate-300",
};

export function ChangeTag({ kind, children }: { kind: ChangeKind; children?: ReactNode }) {
  return <span className={`shrink-0 rounded-md px-1.5 py-px text-caption font-semibold ${CHANGE[kind]}`}>{kind}{children}</span>;
}

/** Whether the bot's memory is on, what its last nightly update did, and what to do when one didn't work. */
export default function MemoryStatus({ botId, botName, data, now, show, onOpen }: {
  botId: string;
  botName: string;
  data: CompanionMemoryData;
  now: number;
  show: ReturnType<typeof useCompanionMemory>["show"];
  /** Show one memory in the list. */
  onOpen: (id: string) => void;
}) {
  const { status, memories } = data;
  const isAdmin = useIsAdmin();
  const [busy, setBusy] = useState<"switch" | "update" | "apply" | "discard" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // An update that was asked for shows as running until the server says how it is going.
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [past, setPast] = useState(false);
  /** The update whose changes are all shown. */
  const [unfolded, setUnfolded] = useState<string | null>(null);

  const real = statusView(status);
  const starting = startedAt === data.rev && real !== "updating" && real !== "off";
  const view = starting ? "updating" : real;
  const groups = updateGroups(status.updates);
  const earlier = view === "normal" ? groups.slice(1) : view === "off" || view === "first" || view === "none" ? [] : groups;
  const { problem } = status;
  const kept = memories.filter((m) => m.status !== "retired").length;

  const run = async (what: NonNullable<typeof busy>, make: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await make();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };
  const setOn = (on: boolean) => void run("switch", async () => show({ status: (await toolsApi.switchCompanionMemory(botId, on)).status }));
  const update = () => void run("update", async () => {
    if ((await toolsApi.startCompanionUpdate(botId)).started) setStartedAt(data.rev);
  });
  const settle = (choice: "apply" | "discard") => void run(choice, async () => {
    const answer = await toolsApi.settleCompanionUpdate(botId, problem!.update_id, choice);
    show({ memories: answer.moments, status: answer.status });
  });

  // "Last night's" only while that is still what happened last.
  const lastNight = nightWord(problem?.tried_at ?? problem?.since, now) === "last night";
  const which = lastNight ? "Last night’s update" : "The last update";
  const failedAt = problem?.tried_at ? whenLabel(problem.tried_at, now).replace(/^Today, /, "") : "";
  const failure = `${failedAt ? `${/^\d/.test(failedAt) ? `At ${failedAt}` : failedAt}, ` : ""}${reasonClause(problem?.detail ?? null)}.`;
  const retry = retryWord(problem?.retry_at, now);

  const next = (label: string, line: ReactNode, tone: "accent" | "neutral", disabled = false) => (
    <div className="mt-2.5 flex items-center justify-between gap-2.5 border-t border-white/[0.08] pt-2.5">
      <p className="text-caption text-white/60">{line}</p>
      <Btn tone={tone} onClick={update} busy={busy === "update"} disabled={disabled || busy !== null} className="min-h-10 shrink-0 @xl:min-h-8">
        {busy === "update" ? null : <RefreshCw className="h-3 w-3" aria-hidden />}{label}
      </Btn>
    </div>
  );
  /** The way to the bot's model, or what to do for someone who can't change it. */
  const modelLink = (label: string, otherwise: string) => isAdmin ? (
    <Link href={`/bots?bot=${encodeURIComponent(botId)}&tab=model`} className={textLink}>
      {label} <ArrowRight className="h-3 w-3" aria-hidden />
    </Link>
  ) : <p className="mt-1 text-caption text-white/60">{otherwise}</p>;
  const saved = <>Last saved<br /><span className="text-white/85">{status.last_saved_at ? whenLabel(status.last_saved_at, now) : "Nothing yet"}</span></>;

  let body: ReactNode;
  if (view === "off") {
    const last = groups[0]?.at ?? status.last_saved_at;
    body = (
      <>
        <p className="mt-1 text-label text-white/70">
          {botName} isn’t saving anything from your chats{kept ? ` and doesn’t use the ${kept === 1 ? "memory" : `${kept} memories`} here` : ""}.
          {" "}Chats you have while it’s off won’t be read later.
          {isAdmin ? null : " Only an admin can turn it on."}
        </p>
        {last ? <p className="mt-2 text-caption text-white/50">Last update {whenLabel(last, now)}</p> : null}
      </>
    );
  } else if (view === "cannot") {
    body = <Box tone="warn" title={`${botName} can’t update its memory`} after={modelLink("Choose a model", "Only an admin can choose another model.")}>{status.cannot_update_reason}</Box>;
  } else if (view === "first") {
    const { day, days } = status.first_update!;
    body = (
      <Box tone="run" title={`First update: reading the last ${days} days`} after={
        <div role="progressbar" aria-label="First update" aria-valuenow={day} aria-valuemin={0} aria-valuemax={days}
          className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/12">
          <div className="h-full rounded-full bg-cyan-400" style={{ width: `${(day / days) * 100}%` }} />
        </div>
      }>
        Day {day} of {days}. It goes one day at a time, so memories appear as it gets there.
      </Box>
    );
  } else if (view === "updating") {
    const n = status.waiting.messages;
    body = (
      <Box tone="run" title={starting ? "Starting…" : n ? `Reading ${n} new message${n === 1 ? "" : "s"}…` : "Reading your new messages…"}>
        Usually under a minute. You can leave this page.
      </Box>
    );
  } else if (view === "held") {
    const held = problem!.held!;
    const changes: { kind: ChangeKind; text: string }[] = [
      ...held.add.map((c) => ({ kind: "New" as const, text: c.what })),
      ...held.revise.map((c) => ({ kind: "Changed" as const, text: c.what })),
      ...held.drop.map((c) => ({ kind: "Forgotten" as const, text: c.before })),
    ];
    body = (
      <>
        <Box tone="warn" title={`${which} is on hold`} after={
          <>
            <ul className="mt-1.5 text-white">{changes.map((c, i) => <Change key={i} kind={c.kind} text={c.text} />)}</ul>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Btn tone="accent" className="min-h-10 @xl:min-h-8" onClick={() => settle("apply")} busy={busy === "apply"} disabled={busy !== null}>Apply these</Btn>
              <Btn className="min-h-10 @xl:min-h-8" onClick={() => settle("discard")} busy={busy === "discard"} disabled={busy !== null}>Discard</Btn>
            </div>
          </>
        }>
          It wanted to change or forget {held.touched} of {held.of} memories. That’s more than a quarter, so nothing was changed.
        </Box>
        <p className="mt-2 text-caption text-white/60">If you do nothing, {botName} starts over {retry}.</p>
      </>
    );
  } else if (view === "put-aside") {
    body = (
      <>
        <Box tone="warn" title={`${which} was put aside`}>
          {failure} No memories were changed, and {botName} starts over {retry}.
        </Box>
        {next("Try now", saved, "neutral")}
      </>
    );
  } else if (view === "missed") {
    body = (
      <>
        <Box tone="warn" title={`${which} didn’t finish`}>
          {failure} {botName} tries again {retry} and picks up where it stopped, so nothing is lost.
        </Box>
        {next("Try now", saved, "neutral")}
      </>
    );
  } else if (view === "missed-nights") {
    const n = status.waiting.messages;
    body = (
      <>
        <Box tone="bad" title={`No update for ${problem!.nights} nights`} after={modelLink(`Check ${botName}’s model`, `If it keeps failing, ask an admin to check ${botName}’s model.`)}>
          {failure}{n ? ` ${n} message${n === 1 ? " is" : "s are"} waiting, and ${botName} reads ${n === 1 ? "it" : "them"} once it works.` : ""}
        </Box>
        {next("Try now", saved, "accent")}
      </>
    );
  } else if (view === "none") {
    const n = status.waiting.from_you;
    body = (
      <>
        <p className="mt-3 text-label text-white/85">No update yet. The first one runs the night after you chat.</p>
        {n ? next("Update now", `You’ve sent ${n} message${n === 1 ? "" : "s"}.`, "accent") : null}
      </>
    );
  } else {
    const last = groups[0];
    const n = status.waiting.from_you;
    const changes = last.changes.map((c) => ({ ...c, memory: memories.find((m) => m.id === c.id) })).filter((c) => c.memory);
    const all = unfolded === last.id;
    body = (
      <>
        <div className="mt-3">
          <p className="text-caption text-white/60">Last update</p>
          <p className="text-label text-white">
            <span className="font-semibold">{whenLabel(last.at, now)}</span>{" "}
            <span className="text-white/60">· {last.read} message{last.read === 1 ? "" : "s"} read</span>
          </p>
        </div>
        {last.discarded ? <p className="mt-1.5 text-label text-white/85">You discarded this one. No memories changed.</p>
          : changes.length ? (
            <>
              <ul className="mt-1.5">
                {(all ? changes : changes.slice(0, FOLD)).map((c) => <Change key={c.id} kind={c.kind} text={c.memory!.what} onOpen={() => onOpen(c.id)} />)}
              </ul>
              {changes.length > FOLD ? <Fold open={all} onToggle={() => setUnfolded(all ? null : last.id)}>{all ? "Show fewer" : `Show all ${changes.length}`}</Fold> : null}
            </>
          ) : <p className="mt-1.5 text-label text-white/85">{last.changes.length ? "You’ve since deleted what it saved." : "Nothing worth keeping."}</p>}
        {next("Update now", <>Next: tonight, about 3 AM<br />{n ? `You’ve sent ${n} message${n === 1 ? "" : "s"} since.` : "No new messages since."}</>, "accent", n === 0)}
      </>
    );
  }

  return (
    <section aria-label="Memory status" className={panel}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 text-body font-semibold text-white">
          <span aria-hidden className={`h-[9px] w-[9px] shrink-0 rounded-full ${DOT[statusDot(view)]}`} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{botName}’s memory is {status.on ? "on" : "off"}</span>
        </h2>
        {isAdmin ? <Switch label={`Memory for ${botName}`} on={status.on} onChange={setOn} disabled={busy !== null} /> : null}
      </div>
      {view === "off" || view === "cannot" ? null : (
        <p className="mt-1 text-label text-white/70">{botName} goes over the day’s chats at about 3 AM and keeps what matters.</p>
      )}
      {body}
      {error ? <Notice tone="error" size="sm" className="mt-2">{error}</Notice> : null}
      {earlier.length ? (
        <>
          <Fold open={past} onToggle={() => setPast(!past)}>Earlier updates</Fold>
          {past ? (
            <ul className="text-caption">
              {earlier.map((g) => (
                <li key={g.id} className="flex justify-between gap-3 border-t border-white/[0.06] py-[5px]">
                  <span className="shrink-0 tabular-nums text-white/60">{whenLabel(g.at, now)}</span>
                  <span className="text-right text-white/85">{groupSummary(g)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function Fold({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={`${textToggle} mt-1`}>
      <ChevronDown className={`h-3.5 w-3.5 ${open ? "rotate-180" : ""}`} aria-hidden /> {children}
    </button>
  );
}

const BOX = {
  warn: "border-amber-400/30 bg-amber-400/[0.07] text-amber-200",
  bad: "border-red-400/35 bg-red-400/[0.08] text-red-200",
  run: "border-cyan-400/[0.28] bg-cyan-400/[0.06] text-cyan-200",
};

function Box({ tone, title, children, after }: { tone: keyof typeof BOX; title: string; children: ReactNode; after?: ReactNode }) {
  const Icon = tone === "run" ? Loader2 : TriangleAlert;
  return (
    <div role={tone === "bad" ? "alert" : "status"} className={`mt-2.5 rounded-xl border px-3 py-2.5 ${BOX[tone]}`}>
      <p className="flex items-start gap-2 text-label font-semibold">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone === "run" ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden /> {title}
      </p>
      <p className="mt-1 text-caption text-white/80 [overflow-wrap:anywhere]">{children}</p>
      {after}
    </div>
  );
}

function Change({ kind, text, onOpen }: { kind: ChangeKind; text: string; onOpen?: () => void }) {
  const row = "-mx-1.5 flex w-[calc(100%+12px)] items-baseline gap-2 rounded-lg px-1.5 py-2 text-left text-label leading-[1.35]";
  const inside = (
    <>
      <span className="grid w-[74px] shrink-0 text-center"><ChangeTag kind={kind} /></span>
      <span className="line-clamp-2 min-w-0 flex-1 text-white/90">{text}</span>
    </>
  );
  return (
    <li className="border-t border-white/[0.06] first:border-t-0">
      {onOpen
        ? <button type="button" onClick={onOpen} title={text} className={`${row} min-h-11 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300 @xl:min-h-0`}>{inside}</button>
        : <div className={row} title={text}>{inside}</div>}
    </li>
  );
}
