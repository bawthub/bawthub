import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useBotBySlug } from "@/lib/useBots";
import type { BotColorMap } from "../botColors";
import { cancelQueuedMessage } from "../cancelQueuedDelivery";
import { MessageAttachments } from "../MessageAttachments";
import { messageAuthorPalette, type MessageAuthor } from "../messageAuthor";
import type { Message, MessageAttachment } from "../messageTypes";
import { QueuedButton, QueuedButtons, QueuedButtonSpace } from "../QueuedButtons";
import { useFoldedLine } from "../QueuedMessageFold";
import { sendQueuedDeliveryNow } from "../sendQueuedDeliveryNow";
import { withoutSenderEnvelope } from "../threads/sessionLabel";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { hasAttachment, useQueuedFolds } from "../turns/queuedRuns";
import { queuedLabel, queueTiming } from "../turns/queuedWaitReason";
import { useSendNowClick } from "../turns/sendNowClicks";
import { isSystemNotice } from "../turns/systemNotice";
import { useCachedLiveOpsJobs } from "../../system/useLiveOpsJobs";
import { holdingJobForBot, operationLabel } from "../../system/liveOpsJobs";
import type { DockedMessage } from "./dockedMessages";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-400";
const HINT = "text-[#bcc9db]";
const ACCENT = "text-cyan-200";

/** Rows shown before the list scrolls. */
const ROWS_SHOWN = 4;
/** One row at each layout: one line; buttons below; timing on a line of its own. */
const rowHeight = (width: number) => width < 346 ? 122 : width < 651 ? 96 : 56;

const isSystem = (message: Message) => message.author?.entityType === "system" || message.author?.entityId === "system";

/** `whole` wraps a long name instead of cutting it. */
function Sender({ message, colorMap, whole = false }: { message: Message; colorMap: BotColorMap; whole?: boolean }) {
  const author: MessageAuthor | null | undefined = message.author;
  if (isSystem(message)) return <span className="font-semibold text-white/80">System</span>;
  return <BotChip name={author?.displayName || "Unknown"} palette={messageAuthorPalette(author, colorMap)}
    avatar={author?.avatar} avatarRender={author?.avatarRender} size="inline" variant="plain" truncateName={!whole} className={whole ? "min-w-0 [overflow-wrap:anywhere]" : ""} title={author?.displayName ?? undefined} />;
}

const notice = (message: Message) => isSystemNotice(message) ? message.content : null;
const senderBotId = ({ author }: Message) => author?.entityType === "bot" ? author.entityId : null;

function Snippet({ message }: { message: Message }) {
  const { line } = useFoldedLine(message.content, senderBotId(message), notice(message));
  return <>{line || (hasAttachment(message) ? "Attachment" : "Message")}</>;
}

/** The height of the list: up to four rows, and never so much that the chat or
 *  the composer has to go. Set when it opens, so rows that leave or arrive
 *  move nothing under a finger; a row opened in full may use all the room. */
function useListRoom(root: React.RefObject<HTMLElement | null>, list: React.RefObject<HTMLElement | null>, open: boolean) {
  const [size, setSize] = useState({ row: 56, room: 105 });
  useLayoutEffect(() => {
    const pane = root.current?.closest<HTMLElement>(".chat-history-pane");
    const stack = root.current?.closest<HTMLElement>("[data-composer-stack]");
    if (!open || !root.current || !pane || !stack) return;
    const measure = () => {
      const rest = stack.offsetHeight - (list.current?.offsetHeight ?? 0);
      const chat = Math.min(160, pane.clientHeight * 0.25);
      const room = Math.floor(Math.max(105, Math.min(pane.clientHeight - rest - chat, pane.clientHeight * 0.44)));
      const row = rowHeight(root.current?.offsetWidth ?? 0);
      setSize((last) => last.row === row && last.room === room ? last : { row, room });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(stack);
    return () => observer.disconnect();
  }, [root, list, open]);
  return size;
}

/**
 * TASK-5029: messages from other bots and the system that wait for this bot,
 * joined to the top of the chat bar like changed files and history. The bar
 * says how many and what comes next; it opens in place and never by itself.
 * The user's own waiting messages stay in the chat.
 *
 * Last in the composer's `navigation`: its root must stay the panel's previous
 * sibling, whose square top edge keys off `+`.
 */
export default function QueueDock({ botId, rows, colorMap, busy, onOpenLightbox }: {
  botId: string;
  rows: DockedMessage[];
  colorMap: BotColorMap;
  /** The bot is on a turn. */
  busy: boolean;
  onOpenLightbox?: (attachments: MessageAttachment[], index: number) => void;
}) {
  /** Null while closed, else how many waited as it opened. */
  const [openedWith, setOpenedWith] = useState<number | null>(null);
  const open = openedWith !== null;
  const id = useId();
  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const { row, room } = useListRoom(root, list, open);
  const anyFull = useQueuedFolds((store) => rows.some(({ message }) => store.open[message.id!]));
  const focusBar = () => bar.current?.focus({ preventScroll: true });
  useOverlayEscape(open, () => { setOpenedWith(null); focusBar(); }, { within: root });
  // One that waited here is folded in the chat too, once its turn starts (TASK-4268).
  useEffect(() => {
    for (const { message } of rows) if (!hasAttachment(message)) useQueuedFolds.getState().waited(message.id!);
  }, [rows]);

  if (!open && !rows.length) return null;
  const height = Math.min(1 + row * Math.min(ROWS_SHOWN, Math.max(1, openedWith ?? 0)), room);
  const label = `${rows.length} queued message${rows.length === 1 ? "" : "s"}`;
  const first = rows[0]?.message;
  return (
    <section ref={root} data-queue-dock="" data-open={open ? "" : undefined} aria-label="Queued messages"
      className="floating-glass-surface @container/queue relative w-full min-w-0 overflow-hidden rounded-t-xl border border-b-0 text-body text-[#edf4ff] [[data-changed-files-dock]+&]:rounded-t-none [[data-changed-files-dock]+&]:border-t-white/[0.125] [[data-chat-navigator]+&]:rounded-t-none [[data-chat-navigator]+&]:border-t-white/[0.125]">
      {open && (
        <div ref={list} id={id} style={{ minHeight: height, maxHeight: anyFull ? room : height }}
          className="overflow-y-auto overscroll-contain border-b border-white/[0.12] px-1.5 [overflow-anchor:none] [scrollbar-width:thin] [scrollbar-color:#8296aa88_transparent]">
          {rows.map((item) => <QueueRow key={item.message.id} botId={botId} {...item} colorMap={colorMap} busy={busy}
            list={list} focusBar={focusBar} onOpenLightbox={onOpenLightbox} />)}
          {!rows.length && <p className={`flex min-h-14 items-center justify-center ${HINT}`}>No messages waiting.</p>}
        </div>
      )}
      <button ref={bar} type="button" aria-expanded={open} aria-controls={open ? id : undefined} title={label}
        aria-label={open ? `${label}. Close queue` : label}
        onClick={() => setOpenedWith(open ? null : rows.length)}
        className={`flex h-[46px] w-full min-w-0 touch-manipulation items-center gap-[7px] px-[9px] text-left transition-colors hover:bg-white/[0.07] motion-reduce:transition-none @min-[481px]/queue:gap-2.5 @min-[481px]/queue:px-3 ${FOCUS}`}>
        <strong className={`flex shrink-0 items-center self-stretch border-r border-white/[0.12] pr-[9px] font-semibold tabular-nums @min-[481px]/queue:pr-3 ${ACCENT}`}>
          {rows.length} queued
        </strong>
        {!open && first && <span className="flex min-w-0 max-w-[45%] shrink-0 items-center text-label"><Sender message={first} colorMap={colorMap} /></span>}
        <span className={`min-w-0 flex-1 truncate text-label @min-[481px]/queue:text-body ${HINT}`}>
          {open || !first ? "Close queue" : <Snippet message={first} />}
        </span>
        <ChevronUp size={17} aria-hidden="true" className={`shrink-0 ${HINT} ${open ? "rotate-180" : ""}`} />
      </button>
    </section>
  );
}

const STEERING_WHY = "Already on its way into the running reply";

function QueueRow({ botId, message, entry, colorMap, busy, list, focusBar, onOpenLightbox }: DockedMessage & {
  botId: string;
  colorMap: BotColorMap;
  busy: boolean;
  list: React.RefObject<HTMLDivElement | null>;
  /** This row's buttons can go away with it; the keyboard stays in the dock. */
  focusBar: () => void;
  onOpenLightbox?: (attachments: MessageAttachment[], index: number) => void;
}) {
  const messageId = message.id!;
  const { deliveryId, waitReason, steering } = entry;
  const full = useQueuedFolds((store) => !!store.open[messageId]);
  const row = useRef<HTMLElement>(null);
  const { bot } = useBotBySlug(botId);
  const jobs = useCachedLiveOpsJobs();
  const job = waitReason?.kind === "system_hold" && waitReason.gate === "quiesce" ? holdingJobForBot(jobs, botId, bot?.agent_backend) : null;
  const operation = job ? operationLabel(job) : undefined;
  const refusal = useOrdinaryQueuedDeliveries((store) => store.steerRefusals[messageId]);
  const click = useSendNowClick(messageId);

  // One the reader opens shows from its start.
  const opening = useRef(false);
  useLayoutEffect(() => {
    if (!opening.current || !row.current || !list.current) return;
    opening.current = false;
    list.current.scrollBy({ top: Math.max(0, row.current.getBoundingClientRect().top - list.current.getBoundingClientRect().top), behavior: "instant" });
  }, [full, list]);
  const toggle = () => { opening.current = !full; useQueuedFolds.getState().setOpen(messageId, !full); };

  // Once the running turn has it, it waits for the step like any other.
  const isSending = click?.state === "sending" && !steering;
  const isCancelling = entry.state === "cancelling";
  const free = !isSending && !isCancelling;
  // Past a hold only the user's own message may go (TASK-4824).
  const canSendNow = waitReason?.kind !== "system_hold";
  return (
    <article ref={row} data-queue-row={messageId}
      className={`px-[5px] pt-px pb-1 [&+&]:border-t [&+&]:border-white/[0.12] ${full ? "" : "@min-[651px]/queue:flex @min-[651px]/queue:min-h-14 @min-[651px]/queue:flex-wrap @min-[651px]/queue:items-center @min-[651px]/queue:gap-2.5 @min-[651px]/queue:px-1.5 @min-[651px]/queue:py-0"}`}>
      <button type="button" aria-expanded={full} onClick={toggle}
        className={`flex min-h-11 w-full min-w-0 flex-1 touch-manipulation gap-x-1.5 rounded-md text-left leading-[1.4] transition-colors hover:bg-white/[0.07] motion-reduce:transition-none @min-[651px]/queue:gap-x-2.5 ${full ? "flex-wrap items-center py-[5px] @min-[651px]/queue:flex-nowrap @min-[651px]/queue:items-baseline" : "items-center py-[3px]"} ${FOCUS}`}>
        <span className={`flex min-w-0 items-center text-label @min-[651px]/queue:min-w-[92px] @min-[651px]/queue:max-w-[45%] ${full ? "flex-1 @min-[651px]/queue:flex-none" : "max-w-[55%] shrink-0"}`}><Sender message={message} colorMap={colorMap} whole={full} /></span>
        <span className={full
          ? "order-3 min-w-0 basis-full whitespace-pre-wrap [overflow-wrap:anywhere] @min-[651px]/queue:order-none @min-[651px]/queue:flex-1 @min-[651px]/queue:basis-0"
          : "min-w-0 flex-1 truncate"}>
          {full ? notice(message) ?? withoutSenderEnvelope(message.content, senderBotId(message)) : <Snippet message={message} />}
        </span>
        <ChevronDown size={14} aria-hidden="true" className={`shrink-0 ${HINT} ${full ? "ml-auto rotate-180" : ""}`} />
      </button>
      {full && <MessageAttachments message={message} onOpenLightbox={onOpenLightbox} />}
      <div className="flex min-h-[46px] shrink-0 items-center justify-end gap-2 @max-[346px]/queue:flex-wrap @min-[651px]/queue:min-w-[344px]">
        <span role="status" title={queuedLabel(waitReason, bot?.name || botId, operation, refusal)}
          className={`mr-auto min-w-0 flex-1 text-label font-medium leading-4 @max-[346px]/queue:basis-full @min-[651px]/queue:max-w-[118px] ${ACCENT}`}>
          {isCancelling ? "Cancelling…" : isSending ? "Sending…" : queueTiming(waitReason, { steering: !!steering, busy, operation })}
        </span>
        <QueuedButtons>
          <QueuedButton label="Hide" hint="Hide until you refresh. It's still delivered." disabled={!free}
            onClick={() => { focusBar(); useOrdinaryQueuedDeliveries.getState().hide([messageId]); }} />
          <QueuedButton label="Cancel delivery" short="Cancel" hint={steering ? `Cancel delivery: ${STEERING_WHY}` : undefined} disabled={!free || steering}
            onClick={() => { focusBar(); void cancelQueuedMessage(messageId, deliveryId); }} />
          {canSendNow
            ? <QueuedButton tone="strong" label="Send now" hint={steering ? `Send now: ${STEERING_WHY}` : undefined} disabled={!free || steering}
                onClick={() => { focusBar(); void sendQueuedDeliveryNow(messageId, botId, deliveryId); }} />
            : <QueuedButtonSpace label="Send now" />}
        </QueuedButtons>
      </div>
      {click?.state === "refused" && <p role="alert" className="pb-1 text-label text-rose-300 @min-[651px]/queue:basis-full">{click.text}</p>}
    </article>
  );
}
