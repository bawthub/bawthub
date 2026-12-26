"use client";

import { AlertTriangle, CircleHelp, Clock3, GitMerge, Pencil, Tag, Users } from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import type { WorkRow } from "@/lib/repoWork";
import { useBots } from "@/lib/useBots";
import { rowStatus } from "./filters";

const STATUS_LOOK: Record<string, { Icon: typeof Pencil; className: string }> = {
  Editing: { Icon: Pencil, className: "text-[#75e7b6]" },
  "Not committed": { Icon: Pencil, className: "text-[#a9cfff]" },
  Unmerged: { Icon: Clock3, className: "text-[#a9cfff]" },
  "Not pushed": { Icon: Clock3, className: "text-[#a9cfff]" },
  "Needs owner": { Icon: AlertTriangle, className: "text-[#fcd68a]" },
  "Shared edits": { Icon: Users, className: "text-[#fcd68a]" },
  "Checking owner": { Icon: CircleHelp, className: "text-white/65" },
  "Owner not checked": { Icon: CircleHelp, className: "text-white/65" },
  Merged: { Icon: GitMerge, className: "text-[#c9aeff]" },
  Released: { Icon: Tag, className: "text-[#7fe2de]" },
};

/** Lines no recorded turn matches. It says nothing about who made them. */
export const unexplainedText = ({ unexplained }: Pick<WorkRow, "unexplained">) =>
  unexplained === 1 ? "1 file has edits with no known owner" : `${unexplained.toLocaleString()} files have edits with no known owner`;

export function WorkStatus({ row, className = "" }: { row: WorkRow; className?: string }) {
  const label = rowStatus(row);
  const { Icon, className: tone } = STATUS_LOOK[label];
  return (
    <span className={`inline-flex items-center gap-1.5 text-caption font-medium ${tone} ${className}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />{label}
    </span>
  );
}

/** Who is proven to have done the work. A commit author who is not a bot shows as a plain name. */
export function WorkOwners({ row, max = 1 }: { row: Pick<WorkRow, "bots">; max?: number }) {
  const { bots } = useBots();
  const colors = useBotColors();
  if (!row.bots.length) return <span className="text-caption text-white/60">Unknown</span>;
  const rest = row.bots.length - max;
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1" title={row.bots.join(", ")}>
      {row.bots.slice(0, max).map((name) => {
        const bot = bots.find((item) => item.slug === name);
        return bot
          ? <BotChip key={name} name={bot.name} palette={getPalette(colors, bot.color)} avatar={bot.avatar}
            avatarRender={bot.avatar_render} size="xs" variant="plain" uppercase={false} truncateName className="min-w-0" />
          : <span key={name} className="min-w-0 truncate text-caption text-white/80">{name}</span>;
      })}
      {rest > 0 && <span className="shrink-0 text-caption text-white/60">+{rest}</span>}
    </span>
  );
}
