import { useContext } from "react";
import { GitBranch } from "lucide-react";
import { SideRowContext } from "./sideChat/sideChatContext";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { accentStyle, type BotColorPalette } from "./botColors";
import type { MessageAuthor } from "./messageAuthor";
import { NarratorOnlyContext } from "./narrator/narratorLine";
import { useIsOpsApprover } from "./OpsApproverBadge";

interface MessageAuthorHeaderProps {
  author: MessageAuthor;
  palette: BotColorPalette | null;
  /** Show the avatar beside the name while the chat is too narrow for its side
   *  column (`wide-chat`, globals.css). */
  showCompactAvatar?: boolean;
  /** A user message: phones keep its side column too (`own-column`). */
  ownColumn?: boolean;
  className?: string;
}

export function MessageAuthorHeader({
  author,
  palette,
  showCompactAvatar = false,
  ownColumn = false,
  className = "",
}: MessageAuthorHeaderProps) {
  const isSide = useContext(SideRowContext);
  const narratorOnly = useContext(NarratorOnlyContext);
  const unknown = author.status === "unknown";
  const entityType = author.entityType ?? "unknown";
  const opsApprover = useIsOpsApprover(entityType === "bot" ? author.entityId : null);
  return (
    <div
      data-side-chat={isSide ? "" : undefined}
      className={`flex min-w-0 items-center gap-1.5 text-caption font-semibold tracking-wide wide-chat:text-label ${className}`}
      style={accentStyle(palette)}
    >
      {showCompactAvatar && (
        // Hide the whole avatar, gold ring included: BotAvatar's className
        // styles only the bubble inside the ring.
        <span className={`shrink-0 ${ownColumn ? "own-column:hidden" : "wide-chat:hidden"}`}>
          <BotAvatar
            size="lg"
            avatar={author.avatar}
            avatarRender={author.avatarRender}
            entityType={entityType}
            palette={palette}
            variant="rail"
            opsApprover={opsApprover}
          />
        </span>
      )}
      {/* TASK-1647: the grant shows once, on the avatar. No seal by the name. */}
      {narratorOnly ? (
        // One item, so the note stays after the name where the tab runs right to left.
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{author.displayName}</span>
          <span className="shrink-0 whitespace-nowrap font-medium normal-case tracking-normal text-violet-200">· to OpenAI Narrator only</span>
        </span>
      ) : <span className="truncate">{author.displayName}</span>}
      {unknown && (
        <span className="shrink-0 rounded-full border border-white/15 bg-white/[0.06] px-1.5 py-0.5 text-caption font-medium uppercase tracking-wider text-white/55">
          unknown
        </span>
      )}
      {isSide && (
        // The negative margin keeps the tab the same height as Main's.
        <span className="-my-1 inline-flex shrink-0 items-center gap-1 rounded-full border border-violet-400/30 bg-violet-500/15 px-1.5 text-caption font-medium normal-case tracking-normal text-violet-200">
          <GitBranch aria-hidden="true" className="h-3 w-3 shrink-0" />
          Side chat
        </span>
      )}
    </div>
  );
}
