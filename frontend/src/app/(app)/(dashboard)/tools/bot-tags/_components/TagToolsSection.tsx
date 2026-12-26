import { useMemo, useState } from "react";
import type { BotTag } from "@/app/tools/api";
import type { ListTarget, SharedLists } from "@/app/tools/readyTools/api";
import { defaultForTag, flip, indexCatalog, longestList, number, plural, rowText, silentServer, tokensOf } from "@/app/tools/readyTools/model";
import { AddToolsButton, RemoveToolButton, ROW_BUTTON, ToolRow, ToolRows } from "@/app/tools/readyTools/ReadyToolRows";
import { ToolPicker } from "@/app/tools/readyTools/ToolPicker";
import { useToolCatalog } from "@/app/tools/readyTools/useReadyTools";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { Button } from "@/lib/ui";
import { useBots } from "@/lib/useBots";
import { splitRetired } from "./builtinTagCopy";

/** The tools every bot with a tag has ready (TASK-4141). A draft: the dialog's Save writes it. */
export function TagToolsSection({ slug, name, usedBy, lists, error, onRetry, tools, disabled, onChange }: {
  /** Null while the tag is being made. */
  slug: string | null;
  name: string;
  usedBy: BotTag["used_by"];
  lists: SharedLists | undefined;
  error: Error | null;
  onRetry: () => void;
  tools: readonly string[];
  disabled: boolean;
  onChange: (tools: string[]) => void;
}) {
  const [picking, setPicking] = useState(false);
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();
  // A new tag has no connected servers yet, so it starts from what every bot can have.
  const target: ListTarget = slug ? { kind: "tag", slug } : { kind: "default", slug: "claude" };
  const catalog = useToolCatalog(target);
  const index = useMemo(() => indexCatalog(catalog.data), [catalog.data]);
  const live = splitRetired(usedBy).live;

  if (error) {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-body text-red-200">
        This tag’s tools didn’t load: {error.message}
        <button type="button" className={ROW_BUTTON} onClick={onRetry}>Try again</button>
      </p>
    );
  }
  if (!lists) return <p className="text-body text-white/60">Loading its tools…</p>;

  const longest = longestList({ kind: "tag", slug: slug ?? "" }, tools, lists, bots);
  const full = Math.max(longest.count, tools.length) >= lists.max;
  const rows = tools.map((tool) => ({ tool, text: rowText({ name: tool }, "these bots", catalog.data, index), silent: !!silentServer(tool, catalog.data) }))
    .sort((a, b) => Number(b.silent) - Number(a.silent) || a.text.title.localeCompare(b.text.title));

  return (
    <div className="@container space-y-2">
      <p className="text-caption text-white/60">Every bot with this tag gets these, on top of the default list.</p>
      {live.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {live.map((use) => {
            const bot = bots.find((b) => b.slug === use.bot);
            return <BotChip key={use.bot} name={bot?.name ?? use.bot} palette={getPalette(colors, bot?.color)} avatar={bot?.avatar}
              avatarRender={bot?.avatar_render} uppercase={false} />;
          })}
        </div>
      )}
      {rows.length ? (
        <ToolRows>
          {rows.map(({ tool, text }) => (
            <ToolRow key={tool} name={tool} text={text}>
              <RemoveToolButton title={text.title} disabled={disabled} onClick={() => onChange(flip(tools, tool))} />
            </ToolRow>
          ))}
        </ToolRows>
      ) : <p className="text-caption text-white/65">None yet.</p>}
      <AddToolsButton disabled={disabled} onClick={() => setPicking(true)} />
      {picking && (
        <ToolPicker target={target} title={`Tools for the ${name} tag`} heading={`${name} bots look these up most`} pickedWord="picked"
          tally={<>{live.length ? `The ${plural(live.length, "bot")} with this tag` : "Bots with this tag"} get{live.length === 1 ? "s" : ""} these on top of the default list. <span className="tabular-nums">{plural(tools.length, "tool")} · ≈{number(tokensOf(tools, index))} tokens more in every message.</span></>}
          footer={<>
            <span role="status" className={`min-w-0 flex-1 text-caption ${full ? "text-amber-200" : "text-white/60"}`}>
              {full ? `${longest.bot?.name ?? "A bot with this tag"} now has ${Math.max(longest.count, tools.length)} tools, the most a bot can have` : "Saved with the tag, when you press Save there"}
            </span>
            <Button variant="primary" className="min-h-11" onClick={() => setPicking(false)}>Done</Button>
          </>}
          picked={tools} locked={defaultForTag(slug ?? "", lists, bots)} full={full}
          onToggle={(tool) => onChange(flip(tools, tool))} onClose={() => setPicking(false)} />
      )}
    </div>
  );
}
