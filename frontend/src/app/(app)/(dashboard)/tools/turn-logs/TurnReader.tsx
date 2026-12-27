import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, Layers, MessageSquareText, Trash2, User, type LucideIcon } from "lucide-react";
import { Notice } from "@/lib/ui/Notice";
import { useIsAdmin } from "@/lib/useIsAdmin";
import LoadingState from "@/app/(app)/(dashboard)/tools/_components/LoadingState";
import { formatFullTimestamp } from "@/lib/dates";
import type { TurnLogDetailResponse, TurnLogListResponse } from "@/app/tools/api";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { Badge } from "@/lib/ui";
import TurnEgressRequests from "./TurnEgressRequests";
import TurnRawViewer from "./TurnRawViewer";
import TurnRequestMessages from "./TurnRequestMessages";
import TurnStatusBadge from "./TurnStatusBadge";
import TurnToolCalls from "./TurnToolCalls";
import { contextBlocks, requestMessages,toolCountLabel, turnContextSections, turnPrompt, turnState, type TurnLogMessage } from "./turnLogMessages";

const ACTION = "inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] border px-3 text-caption font-medium transition active:scale-[0.98] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 disabled:opacity-45 disabled:active:scale-100";
const PLAIN_ACTION = `${ACTION} border-white/[0.13] bg-white/[0.03] text-slate-200 hover:bg-white/[0.07]`;

const CARD_TONES = {
  ask: ["border-cyan-300/[0.27] bg-cyan-400/[0.055]", "text-cyan-200"],
  context: ["border-violet-300/[0.23] bg-violet-400/[0.047]", "text-violet-200"],
  reply: ["border-emerald-300/[0.22] bg-emerald-400/[0.043]", "text-emerald-200"],
  fault: ["border-rose-400/[0.33] bg-rose-500/[0.047]", "text-rose-300"],
};

function TurnCard({ title, Icon, tone, children }: {
  title: string; Icon: LucideIcon; tone: keyof typeof CARD_TONES; children: ReactNode;
}) {
  const [frame, ink] = CARD_TONES[tone];
  return <section className={`mb-2.5 rounded-[13px] border px-3.5 py-[13px] @[39rem]:mb-3 @[39rem]:rounded-2xl @[39rem]:px-[19px] @[39rem]:py-[15px] ${frame}`}>
    <h2 className={`mb-2 flex items-center gap-2 text-body font-semibold ${ink}`}>
      <Icon className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />{title}
    </h2>
    {children}
  </section>;
}

const plainText = "max-w-[80ch] whitespace-pre-wrap text-reading leading-relaxed text-slate-100";

function ResponseCard({ detail }: { detail: TurnLogDetailResponse }) {
  const state = turnState(detail.status);
  const reply = typeof detail.response === "string" ? detail.response
    : detail.response == null ? "" : JSON.stringify(detail.response, null, 2);
  const error = detail.error_text?.trim() ?? "";
  const failed = state === "failed" || !!error;
  const showReply = !!reply.trim() && reply.trim() !== error;
  return <TurnCard title="Response" Icon={MessageSquareText} tone={failed ? "fault" : "reply"}>
    {failed ? <p className={`${plainText} ${showReply ? "mb-3" : ""}`}>{error || "The turn failed. No error message was saved."}</p> : null}
    {failed && showReply ? <h3 className="mb-1 text-caption font-medium text-rose-200">Saved before it failed</h3> : null}
    {showReply ? (typeof detail.response === "string"
      ? <RichMarkdown content={reply} className="markdown-body chat-markdown max-w-[80ch]" />
      : <pre className="whitespace-pre-wrap text-body text-slate-100">{reply}</pre>)
      : failed ? null
      : <p className={plainText}>{state === "running" ? "Still running. No reply yet." : "This turn finished without a reply."}</p>}
  </TurnCard>;
}

/** A section of the context note: "- " lines as a list, everything else as written. */
function ContextText({ body }: { body: string }) {
  return contextBlocks(body).map((block, index) => "items" in block
    ? <ul key={index} className="list-disc space-y-0.5 pl-[1.1em] marker:text-violet-200/60">
      {block.items.map((item, position) => <li key={position} className="whitespace-pre-wrap">{item}</li>)}
    </ul>
    : <p key={index} className="whitespace-pre-wrap">{block.text}</p>);
}

function TurnCards({ detail, messages }: { detail: TurnLogDetailResponse; messages: TurnLogMessage[] }) {
  const isAdmin = useIsAdmin();
  const prompt = turnPrompt(detail.user_prompt, messages);
  const note = messages.find((message) => message.isTurnContext);
  return <>
    <TurnCard title="User prompt" Icon={User} tone="ask">
      <p className={plainText}>{prompt || "No prompt was saved for this turn."}</p>
    </TurnCard>
    {note ? <TurnCard title="Context for this turn" Icon={Layers} tone="context">
      <dl>
        {turnContextSections(note.content).map(({ title, body }, index) => <div key={index}
          className="border-violet-200/[0.09] py-2 last:pb-0 [&+&]:border-t @[39rem]:grid @[39rem]:grid-cols-[10rem_minmax(0,1fr)] @[39rem]:items-baseline @[39rem]:gap-3.5">
          <dt className="mb-0.5 text-caption font-medium text-violet-200/85 @[39rem]:mb-0">{title}</dt>
          <dd className="max-w-[72ch] space-y-1.5 text-body leading-relaxed text-violet-50"><ContextText body={body} /></dd>
        </div>)}
      </dl>
    </TurnCard> : <p className="mx-1 mb-4 mt-1 text-caption text-slate-300/90">
      {!isAdmin ? "Only an admin can see the full request."
        : messages.length ? "No context note for this turn." : "The request wasn't saved, so its context can't be shown."}
    </p>}
    <ResponseCard detail={detail} />
  </>;
}

/** One turn to read: what was asked, what the bot was told, what it answered, then the raw record. */
export default function TurnReader({ turn, detail, loading, error, onBack, onWipe }: {
  /** The selected row from the list, so the bar is filled in while the detail loads. */
  turn: TurnLogListResponse["turns"][number] | null;
  detail: TurnLogDetailResponse | null;
  loading: boolean;
  error: string | null;
  /** Set when the list is hidden behind the reader. */
  onBack?: () => void;
  /** Left out for someone who isn't an admin: they can't wipe a turn. */
  onWipe?: (turnId: string) => void;
}) {
  const isAdmin = useIsAdmin();
  const flowRef = useRef<HTMLDivElement>(null);
  const rawRef = useRef<HTMLDivElement>(null);
  const [atRaw, setAtRaw] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const backRef = useRef<HTMLButtonElement>(null);
  const hasBack = !!onBack;
  // The list that had focus is hidden while reading, so focus moves here.
  useEffect(() => { if (hasBack) backRef.current?.focus({ preventScroll: true }); }, [hasBack]);

  const rawOffset = () => rawRef.current!.getBoundingClientRect().top - flowRef.current!.getBoundingClientRect().top;
  const updateJump = () => setAtRaw(!!rawRef.current && !!flowRef.current && rawOffset() <= 28);
  const jump = () => {
    if (!flowRef.current || !rawRef.current) return;
    flowRef.current.scrollTop = atRaw ? 0 : flowRef.current.scrollTop + rawOffset() - 16;
    updateJump();
  };

  // Another turn starts at its top, with the jump pointing down again.
  const [jumpTurn, setJumpTurn] = useState(detail);
  if (jumpTurn !== detail) { setJumpTurn(detail); setAtRaw(false); }
  const messages = useMemo(() => requestMessages(detail?.request), [detail]);

  const status = detail?.status ?? turn?.status;
  const model = detail?.model || turn?.model || "unknown model";
  const createdAt = detail?.created_at || turn?.created_at || "";
  const tools = detail?.tool_calls?.length ?? turn?.tool_call_count ?? 0;
  const animation = detail?.animation ?? turn?.animation;

  return <article aria-label="Selected turn" data-testid="turn-reader"
    className="@container flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-[14px] border border-white/[0.09] bg-slate-950/50 [overflow-wrap:anywhere]">
    <header className="flex flex-none flex-col gap-2 border-b border-white/[0.08] bg-white/[0.012] px-3 py-2.5 @[39rem]:flex-row @[39rem]:items-center @[39rem]:gap-3 @[39rem]:px-4">
      {turn || detail ? <div data-testid="turn-detail-summary" className="min-w-0 flex-1 space-y-1 text-caption">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums text-slate-200">
          <TurnStatusBadge status={status} />
          <time dateTime={createdAt || undefined}>{formatFullTimestamp(createdAt)}</time>
          {tools > 0 ? <span>· {toolCountLabel(tools)}</span> : null}
          {animation ? <Badge tone="neutral">▶ {animation}</Badge> : null}
        </div>
        <div className="text-slate-300/90">{model}</div>
      </div> : <p className="min-w-0 flex-1 text-body text-white/70">No turn selected</p>}
      <div className="flex items-center gap-2">
        {onBack ? <button ref={backRef} type="button" onClick={onBack} className={`${PLAIN_ACTION} mr-auto`}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />Turns
        </button> : null}
        <button type="button" onClick={jump} disabled={!detail} className={PLAIN_ACTION}>
          {atRaw ? <>Top<ArrowUp className="h-4 w-4" aria-hidden="true" /></> : <>Raw detail<ArrowDown className="h-4 w-4" aria-hidden="true" /></>}
        </button>
        {onWipe ? <button type="button" disabled={!detail || turnState(status) === "running"} onClick={() => detail && onWipe(detail.id)}
          className={`${ACTION} border-red-400/25 bg-red-500/[0.055] text-red-200 hover:bg-red-500/[0.14]`}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Wipe
        </button> : null}
      </div>
    </header>
    {/* A size container, so Raw detail can fill the view and the jump always lands on it. */}
    <div key={turn?.id ?? detail?.id} ref={flowRef} onScroll={updateJump}
      tabIndex={0} aria-label="Turn content" data-testid="turn-detail-scroll" data-turn-reader-flow=""
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2.5 [container-type:size] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 @[39rem]:p-4">
      <div className="mx-auto max-w-[68rem]">
        {error ? <div className="mb-3"><Notice tone="error" title="Turn problem">{error}</Notice></div> : null}
        {loading && !detail ? <LoadingState label="Loading turn" /> : null}
        {!loading && !detail && !error ? <p className="text-body text-white/70">Select a turn to read it.</p> : null}
        {detail ? <>
          <TurnCards detail={detail} messages={messages} />
          <div ref={rawRef} data-testid="turn-raw-detail" className="mt-4 min-h-[100cqh] space-y-3 border-t border-white/[0.13] pt-3 @[39rem]:mt-5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-title font-semibold text-white/95">Raw detail</h2>
                <p className="text-caption text-slate-300/90">{detail.id}</p>
              </div>
              <button type="button" onClick={() => setViewerOpen(true)} className={PLAIN_ACTION}>View JSON</button>
            </div>
            {isAdmin && <TurnRequestMessages messages={messages} />}
            <TurnToolCalls detail={detail} />
            {isAdmin && <TurnEgressRequests detail={detail} />}
          </div>
        </> : null}
      </div>
    </div>
    {viewerOpen && detail ? <TurnRawViewer detail={detail} title={`${detail.id} • ${model}`} onClose={() => setViewerOpen(false)} /> : null}
  </article>;
}
