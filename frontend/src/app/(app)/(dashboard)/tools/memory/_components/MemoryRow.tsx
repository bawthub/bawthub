import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Bell, BellOff, CalendarDays, ChevronDown, Loader2, MessageSquare, Pencil, RotateCcw, Trash2, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { toolsApi, type CompanionMoment } from "@/app/tools/api";
import { SessionBackLink } from "@/lib/SessionBackLink";
import { comesUp, dayLabel, KIND_LABELS, nightWord, whenLabel, whyForgotten, type ChangeKind, type MemoryTab } from "../_lib/companionMemory";
import { companionKeys } from "../_lib/memoryKeys";
import { ChangeTag } from "./MemoryStatus";
import { Btn, HighlightText, textLink, textToggle } from "./memoryUi";

export type RowAction =
  | "edit" | "cancel" | "save" | "messages" | "old" | "revert" | "mute" | "unmute" | "forget" | "restore"
  | "ask" | "keep" | "delete" | "undo";

/** What is open or unsaved on one row. */
export interface RowState {
  /** The wording being typed, the one it started from, and where the row was then: it stays there until it is saved. */
  draft?: { text: string; from: string; tab: MemoryTab; inMind: boolean };
  open?: "messages" | "old";
  /** Asking before a delete for good. */
  ask?: boolean;
  busy?: boolean;
  error?: string;
  /** The button that takes the keyboard when it next appears. */
  focus?: RowAction;
}

const MOVED: Record<MemoryTab, (bot: string, from: MemoryTab) => string> = {
  muted: (bot) => `Muted. ${bot} still knows it but won’t bring it up.`,
  retired: () => "Forgotten. It’s in the Forgotten list if you want it back.",
  active: (bot, from) => (from === "retired" ? `Restored. ${bot} remembers it again.` : `Unmuted. ${bot} can bring it up again.`),
};

/** On a phone an action is its icon over its word, without the pill. */
const ACTION = "@max-xl:min-h-[46px] @max-xl:min-w-[52px] @max-xl:flex-col @max-xl:gap-[3px] @max-xl:border-transparent @max-xl:bg-transparent @max-xl:px-1.5 @max-xl:py-1 @xl:min-h-8";
const PLAIN = "min-h-11 @xl:min-h-8";

export default function MemoryRow({ memory: m, botId, botName, now, query, state, movedFrom, tag, hit, onType, onAct }: {
  memory: CompanionMoment;
  botId: string;
  botName: string;
  now: number;
  query: string;
  state: RowState;
  /** Set while its last move can be undone. */
  movedFrom?: MemoryTab;
  tag: { kind: ChangeKind; when: string } | null;
  hit: boolean;
  onType: (text: string) => void;
  onAct: (action: RowAction) => void;
}) {
  const { draft, open, ask, busy, error, focus } = state;
  const problem = error ? <p role="alert" className="mt-1.5 text-caption text-red-300">{error}</p> : null;
  const box = "rounded-xl border px-3 py-2.5";

  if (movedFrom) return (
    <li className={`${box} border-white/[0.07] bg-white/[0.015]`}>
      <div className="flex items-center gap-3">
        <span role="status" className="min-w-0 flex-1 text-label text-white/75">{MOVED[m.status](botName, movedFrom)}</span>
        <Btn autoFocus className={PLAIN} busy={busy} onClick={() => onAct("undo")}>Undo</Btn>
      </div>
      {problem}
    </li>
  );

  const forgotten = m.status === "retired";
  const due = comesUp(m, now);
  const old = forgotten ? undefined : m.old_versions.at(-1);
  const reworded = m.old_versions.some((v) => v.by === "user");
  const action = (what: RowAction, Icon: LucideIcon, label: string) => (
    <Btn className={ACTION} disabled={busy} autoFocus={focus === what} onClick={() => onAct(what)}>
      <Icon className="h-4 w-4 @xl:h-3 @xl:w-3" aria-hidden />{label}
    </Btn>
  );
  const toggle = (what: "messages" | "old", Icon: LucideIcon, label: string) => (
    <button type="button" aria-expanded={open === what} onClick={() => onAct(what)} className={`${textToggle} -ml-1.5 px-1.5 @xl:ml-0 @xl:first:-ml-1.5`}>
      <Icon className="h-3 w-3" aria-hidden />{label}
      <ChevronDown className={`h-3 w-3 ${open === what ? "rotate-180" : ""}`} aria-hidden />
    </button>
  );

  return (
    <li data-memory={m.id} tabIndex={-1}
      className={`${box} outline-none transition-colors duration-200 motion-reduce:transition-none ${hit ? "border-cyan-300/55 bg-cyan-400/[0.05]" : "border-white/[0.07] bg-white/[0.015] hover:border-white/[0.13]"}`}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-caption">
        {m.kind ? <span className="rounded-full border border-white/[0.14] px-2 leading-5 text-white/75">{KIND_LABELS[m.kind]}</span> : null}
        <span className="tabular-nums text-white/55">{dayLabel(m.told_at, now)}</span>
        {tag ? <ChangeTag kind={tag.kind}> {tag.when}</ChangeTag> : null}
        {due ? <Meta icon={CalendarDays}>{due}</Meta> : null}
        {m.user_edited && !forgotten ? <Meta icon={Pencil}>{reworded ? "Edited" : "Kept"} by you. The nightly update leaves it alone.</Meta> : null}
      </div>

      {draft ? (
        <div className="mt-2">
          <textarea
            value={draft.text} onChange={(e) => onType(e.target.value)} rows={3} maxLength={500} aria-label="Memory wording" autoFocus
            onKeyDown={(e) => {
              if (e.key !== "Escape" || busy) return;
              e.stopPropagation();
              onAct("cancel");
            }}
            className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-body text-white outline-none focus:border-cyan-300/40"
          />
          {problem}
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
            {forgotten ? <p role="status" className="text-caption text-amber-200">This was forgotten while you were editing. Saving brings it back.</p>
              : <p className="text-caption text-white/60">Once you edit a memory, the nightly update won’t change or forget it.</p>}
            <div className="flex gap-1.5">
              <Btn tone="accent" className={PLAIN} busy={busy} disabled={!draft.text.trim()} onClick={() => onAct("save")}>Save</Btn>
              <Btn className={PLAIN} disabled={busy} onClick={() => onAct("cancel")}>Cancel</Btn>
            </div>
          </div>
        </div>
      ) : (
        <>
          <p className="mt-1.5 max-w-[100ch] text-body text-white/90 [overflow-wrap:anywhere]"><HighlightText text={m.what} query={query} /></p>
          {forgotten ? <p className="mt-[3px] text-caption text-white/60">{whyForgotten(m, botName, now)}</p> : null}
          {problem}
          {ask ? (
            <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
              <span className="flex-1 text-caption text-red-200 @xl:flex-none">This can’t be undone.</span>
              <Btn tone="danger" className={PLAIN} busy={busy} onClick={() => onAct("delete")}>Delete for good</Btn>
              <Btn className={PLAIN} disabled={busy} autoFocus={focus === "keep"} onClick={() => onAct("keep")}>Keep</Btn>
            </div>
          ) : (
            <div className="mt-1 flex items-end justify-between gap-x-3 gap-y-1 @xl:flex-wrap @xl:items-center">
              <div className="flex flex-col items-start self-center @max-xl:[&>button+button]:-mt-2 @xl:flex-row @xl:flex-wrap @xl:items-center @xl:gap-x-1">
                {m.source_count
                  ? toggle("messages", MessageSquare, `${m.source_count} message${m.source_count === 1 ? "" : "s"}`)
                  : <span className="text-caption text-white/50">Saved before messages were linked</span>}
                {old ? toggle("old", RotateCcw, "Old wording") : null}
              </div>
              <div className="-mr-1.5 flex shrink-0 flex-wrap items-center justify-end gap-0.5 @xl:mr-0 @xl:gap-1.5">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-white/50" aria-label="Saving" /> : null}
                {forgotten ? (
                  <>{action("restore", RotateCcw, "Restore")}{action("ask", Trash2, "Delete for good")}</>
                ) : (
                  <>
                    {action("edit", Pencil, "Edit")}
                    {m.status === "muted" ? action("unmute", Bell, "Unmute") : action("mute", BellOff, "Mute")}
                    {action("forget", Trash2, "Forget")}
                  </>
                )}
              </div>
            </div>
          )}
          {open === "messages" && m.source_count ? <Messages memory={m} botId={botId} botName={botName} now={now} /> : null}
          {open === "old" && old ? (
            <div className={QUOTE}>
              <p className="text-caption text-white/50">
                Until {nightWord(old.until, now).replace(/^on /, "")}{old.told_at ? `, from ${lower(dayLabel(old.told_at, now))}` : ""}
              </p>
              <p className="text-label text-white/80 [overflow-wrap:anywhere]">{old.what}</p>
              <Btn className={`${PLAIN} mt-2`} disabled={busy} onClick={() => onAct("revert")}><RotateCcw className="h-3 w-3" aria-hidden />Use this wording</Btn>
            </div>
          ) : null}
        </>
      )}
    </li>
  );
}

const QUOTE = "mt-2 max-w-[78ch] border-l-2 border-cyan-300/35 py-0.5 pl-3";
const lower = (day: string) => day.replace(/^(Today|Yesterday)$/, (word) => word.toLowerCase());

function Meta({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return <span className="inline-flex items-center gap-1.5 text-slate-300"><Icon className="h-3 w-3 shrink-0" aria-hidden />{children}</span>;
}

/** What was said that a memory came from. */
function Messages({ memory, botId, botName, now }: { memory: CompanionMoment; botId: string; botName: string; now: number }) {
  const query = useQuery({
    queryKey: companionKeys.sources(botId, memory.id, memory.source_count),
    queryFn: () => toolsApi.getCompanionSources(botId, memory.id),
    staleTime: Infinity,
  });
  if (query.isPending) return <p className={`${QUOTE} flex items-center gap-1.5 text-caption text-white/50`}><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading…</p>;
  if (query.error) return (
    <div className={QUOTE}>
      <p role="alert" className="text-caption text-red-300">{query.error.message || "Couldn’t load the messages."}</p>
      <Btn className={`${PLAIN} mt-1.5`} onClick={() => void query.refetch()} busy={query.isFetching}>Try again</Btn>
    </div>
  );
  const { messages } = query.data;
  if (!messages.length) return <p className={`${QUOTE} text-caption text-white/60`}>These messages are no longer in your chat history.</p>;
  return (
    <div className={QUOTE}>
      <ul className="flex flex-col gap-2">
        {messages.map((said) => (
          <li key={said.id}>
            <p className="text-caption">
              <b className={`font-semibold ${said.role === "user" ? "text-white/85" : "text-cyan-200"}`}>{said.role === "user" ? "You" : botName}</b>{" "}
              <span className="tabular-nums text-white/50">{whenLabel(said.timestamp, now)}</span>
            </p>
            <p className="whitespace-pre-wrap text-label leading-[1.45] text-white/80 [overflow-wrap:anywhere]">{said.content}</p>
          </li>
        ))}
      </ul>
      <SessionBackLink botId={botId} sessionId={messages[0].session_id} messageId={messages[0].id} className={textLink}>
        Open in chat <ArrowRight className="h-3 w-3" aria-hidden />
      </SessionBackLink>
    </div>
  );
}
