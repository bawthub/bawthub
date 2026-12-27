"use client";

/**
 * What a Playground row can do (TASK-4484). A full-width list keeps Reply,
 * Approve and Archive on the row; a narrower one keeps Reply and folds the
 * other two into the three-dot menu with the rest.
 */
import { useRef, useState, type KeyboardEvent } from "react";
import { Archive, ArchiveRestore, Mail, MailOpen, MessageSquareShare, MoreHorizontal, Reply, RotateCcw, ThumbsUp, Trash2, type LucideIcon } from "lucide-react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import type { PlaygroundArtifact } from "./api";
import { useApproval, useArtifactReply } from "./ArtifactReplyButtons";
import type { RowAction } from "./PlaygroundRow";

const ICON_BUTTON = "flex size-11 shrink-0 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white @[620px]:h-9 @[620px]:w-[34px]";
/** On the row only when the list is wide enough for every column. */
const WIDE_ONLY = "hidden @[1000px]:flex";

type Props = { item: PlaygroundArtifact; archived: boolean; onAct: (action: RowAction) => void };
type Reply = NonNullable<ReturnType<typeof useArtifactReply>>;

/** With its bot gone there is nobody to reply to or tell about an approval. */
export function RowActions(props: Props) {
  const reply = useArtifactReply(props.item);
  return reply ? <BotRowActions {...props} reply={reply} /> : <Actions {...props} />;
}

function BotRowActions({ reply, ...props }: Props & { reply: Reply }) {
  return <Actions {...props} reply={reply} approval={useApproval(props.item, reply.bot)} />;
}

function Actions({ item, archived, onAct, reply, approval }: Props & { reply?: Reply; approval?: ReturnType<typeof useApproval> }) {
  const more = useRef<HTMLButtonElement>(null);
  const archive = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<"closed" | "rest" | "all">("closed");
  const unread = item.status === "unopened";
  const approve = approval?.approved ? undefined : approval;

  const archiving = { Icon: archived ? ArchiveRestore : Archive, label: archived ? "Move to Inbox" : "Archive",
    run: () => onAct(archived ? "unarchive" : "archive") };
  const entries: { Icon: LucideIcon; label: string; run: (button: HTMLButtonElement) => void; danger?: boolean }[] = [
    ...(menu === "all" && approve ? [{ Icon: ThumbsUp, label: approve.word, run: approve.press }] : []),
    ...(menu === "all" ? [archiving] : []),
    ...(reply ? [{ Icon: MessageSquareShare, label: "Reply in chat", run: reply.replyInChat }] : []),
    { Icon: unread ? MailOpen : Mail, label: unread ? "Mark read" : "Mark unread", run: () => onAct(unread ? "read" : "unread") },
    { Icon: Trash2, label: "Delete", run: () => onAct("trash"), danger: true },
  ];

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (event.key === "Tab") setMenu("closed");
    if (next === undefined) return;
    event.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  };

  return (
    <>
      {reply && (
        <button type="button" onClick={(event) => reply.quickReply(event.currentTarget)} aria-expanded={reply.replying} data-bot-slug={reply.bot.slug}
          className={ICON_BUTTON} aria-label={reply.quickReplyLabel} title="Quick reply">
          <Reply className="h-4 w-4" aria-hidden />
        </button>
      )}
      {approve ? (
        <button type="button" onClick={(event) => approve.press(event.currentTarget)} aria-disabled={approve.inert} aria-haspopup="dialog" aria-expanded={approve.open}
          className={`${ICON_BUTTON} ${WIDE_ONLY} ${approve.step === "busy" ? "opacity-60" : ""}`} aria-label={approve.label} title={approve.word}
          data-testid="playground-approve" data-approval={approve.step}>
          <ThumbsUp className="h-4 w-4" aria-hidden />
        </button>
      ) : reply && <span className={`${WIDE_ONLY} w-[34px]`} />}
      <button ref={archive} type="button" onClick={archiving.run} className={`${ICON_BUTTON} ${WIDE_ONLY}`}
        aria-label={archived ? `Move ${item.title} to Inbox` : `Archive ${item.title}`} title={archiving.label}>
        <archiving.Icon className="h-4 w-4" aria-hidden />
      </button>
      <button ref={more} type="button" aria-haspopup="menu" aria-expanded={menu !== "closed"} aria-label={`More actions for ${item.title}`} title="More"
        // The menu holds whatever the row has no room for right now.
        onClick={() => setMenu(menu !== "closed" ? "closed" : archive.current?.offsetParent ? "rest" : "all")}
        className={`${ICON_BUTTON} ${menu !== "closed" ? "bg-white/10 text-white" : ""}`}>
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </button>
      <AnchoredPopover open={menu !== "closed"} onClose={() => setMenu("closed")} anchorRef={more} align="right" initialFocusRef={first} shieldOutsideClicks
        className="floating-glass-surface w-[190px] rounded-xl border p-1 text-white/90 shadow-xl">
        <div role="menu" aria-label={`Actions for ${item.title}`} onKeyDown={onMenuKey}>
          {entries.map(({ Icon, label, run, danger }, index) => (
            <button key={label} ref={index === 0 ? first : undefined} type="button" role="menuitem"
              onClick={() => { setMenu("closed"); const button = more.current!; button.focus({ preventScroll: true }); run(button); }}
              className={`flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-body hover:bg-white/10 ${danger ? "text-red-200" : "text-white/85"}`}>
              <Icon className="h-4 w-4 shrink-0" aria-hidden />{label}
            </button>
          ))}
        </div>
      </AnchoredPopover>
      {approval?.popup}
      {reply?.popover}
    </>
  );
}

export function TrashActions({ item, confirming, onAct, onAskDelete, onCancelDelete, onDelete }: {
  item: PlaygroundArtifact;
  confirming: boolean;
  onAct: (action: RowAction) => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  if (confirming) {
    return (
      <span className="flex items-center gap-1 pr-1" role="group" aria-label="Confirm delete forever">
        <span className="whitespace-nowrap px-1 text-caption text-red-200">Delete forever?</span>
        <button type="button" onClick={onDelete} className="touch-hit h-8 rounded-lg border border-red-300/40 bg-red-500/15 px-2 text-caption text-red-100 hover:bg-red-500/25">
          Delete
        </button>
        <button type="button" onClick={onCancelDelete} className="touch-hit h-8 rounded-lg border border-white/10 px-2 text-caption text-white/70 hover:bg-white/10">
          Cancel
        </button>
      </span>
    );
  }
  return (
    <>
      <button type="button" onClick={() => onAct("restore")} className={ICON_BUTTON} aria-label={`Restore ${item.title}`} title="Restore">
        <RotateCcw className="h-4 w-4" aria-hidden />
      </button>
      <button type="button" onClick={onAskDelete} className={`${ICON_BUTTON} hover:text-red-200`} aria-label={`Delete ${item.title} forever`} title="Delete forever">
        <Trash2 className="h-4 w-4" aria-hidden />
      </button>
    </>
  );
}
