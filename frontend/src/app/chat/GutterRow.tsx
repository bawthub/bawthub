import { BotAvatar } from "@/lib/bots/BotAvatar";
import { useIsOpsApprover } from "./OpsApproverBadge";
import type { BotColorPalette } from "./botColors";
import type { MessageAuthor } from "./messageAuthor";

/**
 * One row of the turn, bound to the avatar gutter. THE single place that decides
 * how any item (thought cloud, text bubble, tool run, attachments, footer) binds
 * to the bot avatar: the avatar is drawn once, on the first row; every following
 * row gets an equal-width spacer so the whole turn stays left-aligned to one
 * gutter. This is why subsequent thought clouds read as emanating from the same
 * avatar instead of floating detached (continuation-gutter pattern).
 *
 * Wide chats only (`wide-chat`, globals.css): in a narrow pane or on a phone the
 * gutter is hidden and the avatar lives in the author header above the bubble,
 * so rows are full-width and not indented.
 */
export function GutterRow({
  showAvatar,
  author,
  isSelf,
  palette,
  align = "start",
  kind,
  children,
}: {
  showAvatar: boolean;
  author: MessageAuthor;
  isSelf: boolean;
  palette: BotColorPalette | null;
  align?: "start" | "center";
  /** What the row holds, so globals.css can hang the author tab on a bubble
   *  right after it and close up a work rail with nothing in it (TASK-4259). */
  kind?: "author" | "work" | "bubble";
  children: React.ReactNode;
}) {
  const opsApprover = useIsOpsApprover(author.entityType === "bot" ? author.entityId : null);
  return (
    <div data-turn-row={kind} data-avatar-row={(showAvatar && !!palette) || undefined} className={`flex ${align === "center" ? "items-center" : "items-start"} gap-3 ${isSelf ? "flex-row-reverse" : "flex-row"}`}>
      <div className="hidden w-10 shrink-0 wide-chat:block">
        {showAvatar && palette && (
          <BotAvatar
            size="lg"
            avatar={author.avatar}
            avatarRender={author.avatarRender}
            entityType={author.entityType ?? "unknown"}
            palette={palette}
            opsApprover={opsApprover}
          />
        )}
      </div>
      <div className={`min-w-0 flex-1 ${isSelf ? "text-right" : "text-left"}`}>{children}</div>
    </div>
  );
}
