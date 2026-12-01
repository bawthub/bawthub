import { BotAvatar, type BotAvatarProps } from "./BotAvatar";
import { accentStyle, type BotColorPalette } from "./botColors";
import type { MessageAuthor } from "./messageAuthor";
import { useIsOpsApprover } from "./OpsApproverBadge";

interface MessageAuthorHeaderProps {
  author: MessageAuthor;
  palette: BotColorPalette | null;
  /** Mobile assistant bubbles include the avatar inline because the desktop
   *  gutter is hidden below sm. User bubbles already keep their avatar column. */
  showMobileAvatar?: boolean;
  mobileAvatarSize?: BotAvatarProps["size"];
  className?: string;
}

export function MessageAuthorHeader({
  author,
  palette,
  showMobileAvatar = false,
  mobileAvatarSize = "sm",
  className = "",
}: MessageAuthorHeaderProps) {
  const unknown = author.status === "unknown";
  const entityType = author.entityType ?? "unknown";
  const opsApprover = useIsOpsApprover(entityType === "bot" ? author.entityId : null);
  return (
    <div
      className={`flex min-w-0 items-center gap-1.5 text-caption font-semibold tracking-wide sm:text-label ${className}`}
      style={accentStyle(palette)}
    >
      {showMobileAvatar && (
        // Hide the whole avatar, gold ring included: BotAvatar's className
        // styles only the bubble inside the ring.
        <span className="sm:hidden">
          <BotAvatar
            size={mobileAvatarSize}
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
      <span className="truncate">{author.displayName}</span>
      {unknown && (
        <span className="shrink-0 rounded-full border border-white/15 bg-white/[0.06] px-1.5 py-0.5 text-caption font-medium uppercase tracking-wider text-white/55">
          unknown
        </span>
      )}
    </div>
  );
}
