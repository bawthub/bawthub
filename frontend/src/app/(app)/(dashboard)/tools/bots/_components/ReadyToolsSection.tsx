"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Pencil, RotateCcw } from "lucide-react";
import type { BotReadyTools, ReadyTool } from "@/app/tools/readyTools/api";
import { indexCatalog, KIND_LABEL, number, plural, rowText, shownUnder, silentServer, toggleChange, tokensOf, usable } from "@/app/tools/readyTools/model";
import { DefaultToolsPicker } from "@/app/tools/readyTools/DefaultToolsPicker";
import { AddToolsButton, RemoveToolButton, ROW_BUTTON, ToolRow, ToolRows } from "@/app/tools/readyTools/ReadyToolRows";
import { ToolPicker } from "@/app/tools/readyTools/ToolPicker";
import { useBotReadyTools, useBotReadyToolWrites, useSharedLists, useToolCatalog } from "@/app/tools/readyTools/useReadyTools";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import { notify } from "@/lib/notifications/notify";
import { tagChipClassName } from "@/lib/botTagColors";
import { Button } from "@/lib/ui";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { busyClick } from "@/lib/pressFeedback";
import { TagEditDialog } from "../../bot-tags/_components/TagEditDialog";
import { TAG_INSTRUCTIONS_QUERY_KEY } from "../../bot-tags/_components/tagInstructions";
import { ContextFold } from "../../settings/context/_components/ContextSection";
import { SettingSwitch } from "../../settings/context/_components/ContextSettingEditor";
import { errorText } from "../../skills/_components/PaneMessage";
import { currentTagChips } from "../_lib/tagChips";

type OnTagRenamed = (from: string, to: string) => void;

const compact = (n: number) => n < 1000 ? String(n) : `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;

/**
 * The tools a bot has in every message without looking them up (TASK-4141):
 * its own picks, then what its tags and the default for its kind give it. A
 * pick or a switch here is for this bot only and saves at once; a tag or a
 * default is edited in its own dialog, because it reaches other bots too.
 */
export function ReadyToolsSection({ slug, name, number: at, active, user, onTagRenamed }: {
  slug: string; name: string; number: number;
  /** Its view is showing. The tool list asks every server, so it isn't read before. */
  active: boolean;
  user: string;
  onTagRenamed: OnTagRenamed;
}) {
  const bot = useBotReadyTools(slug);
  const readOnly = !useIsAdmin();
  const catalog = useToolCatalog(active && bot.data?.supported ? { kind: "bot", slug } : null);
  const index = useMemo(() => indexCatalog(catalog.data), [catalog.data]);
  const listed = bot.data ? readyNames(bot.data) : [];
  const ready = usable(listed, catalog.data, index);
  const silent = listed.filter((tool) => silentServer(tool, catalog.data)).length;
  const tokens = tokensOf(ready, index);

  const end = bot.isPending ? "Loading…"
    : bot.error ? <span className="text-red-300">Unavailable</span>
    : !bot.data.supported ? "Not used"
    : <>
        {silent > 0 && <span className="text-amber-200">{silent} not answering</span>}
        <span className={silent > 0 ? "@max-[526px]:hidden" : undefined}>{silent > 0 && " · "}{ready.length} ready</span>
        {tokens > 0 && <span className="@max-[526px]:hidden"> · ≈{compact(tokens)} tokens in every message</span>}
      </>;

  return (
    <ContextFold id="ready-tools" number={at} title={`Tools always ready for ${name}`} end={end}>
      <div className="space-y-3 px-[var(--pad)] py-3">
        {bot.isPending ? <p className="text-caption text-white/60">Loading its tools…</p>
          : bot.error ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 text-caption text-red-300">
              Its tools didn’t load: {errorText(bot.error)}
              <button type="button" className={ROW_BUTTON} onClick={(event) => busyClick(event, () => bot.refetch())}>Try again</button>
            </p>
          ) : !bot.data.supported ? (
            <p className="text-body text-white/70">
              {bot.data.reason}{bot.data.kind === "chat" && !readOnly ? " Switch on Tools under “Chat bots only” and save to choose its tools." : ""}
            </p>
          ) : <ReadyToolsBody key={slug} bot={bot.data} name={name} user={user} readOnly={readOnly} onTagRenamed={onTagRenamed} />}
      </div>
    </ContextFold>
  );
}

const readyNames = (bot: BotReadyTools) => bot.tools.filter((t) => t.on && !bot.left_out.includes(t.name)).map((t) => t.name);

function Group({ title, count, edit, children }: {
  title: ReactNode; count: number; edit?: { label: string; text: string; onClick: () => void }; children: ReactNode;
}) {
  return (
    <div className="space-y-1 border-t border-white/[0.06] pt-2.5">
      <div className="flex min-h-8 items-center gap-2 text-body font-semibold text-white/90">
        {title}
        <span className="font-normal tabular-nums text-white/60">{count}</span>
        {edit && (
          <button type="button" aria-label={edit.label} onClick={edit.onClick}
            className="ml-auto inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-caption text-cyan-200 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 @[40rem]:min-h-8 pointer-coarse:min-h-11">
            <Pencil className="h-3 w-3" aria-hidden />{edit.text}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

const MARK = {
  bot: "rounded-[2px] bg-emerald-300",
  global: "rotate-45 rounded-[2px] bg-cyan-300",
  builtIn: "rounded-full border-[1.5px] border-slate-400",
};
const Mark = ({ kind }: { kind: keyof typeof MARK }) => <span aria-hidden className={`inline-block h-2 w-2 shrink-0 ${MARK[kind]}`} />;

const OnOff = ({ on }: { on: boolean }) => <span className="shrink-0 text-caption text-white/75">{on ? "On" : "Off"}</span>;

function ReadyToolsBody({ bot, name, user, readOnly, onTagRenamed }: {
  bot: BotReadyTools; name: string; user: string;
  /** Just the lists, for someone who isn't an admin. */
  readOnly: boolean;
  onTagRenamed: OnTagRenamed;
}) {
  const slug = bot.bot;
  const client = useQueryClient();
  const catalog = useToolCatalog({ kind: "bot", slug });
  const lists = useSharedLists();
  const tags = useBotTagCatalog();
  const { change, reset } = useBotReadyToolWrites(slug);
  const [open, setOpen] = useState<"add" | "default" | { tag: string } | null>(null);
  const [showAll, setShowAll] = useState(false);
  // A row switched here stays in view on a narrow pane, whichever way it went.
  const [touched, setTouched] = useState<readonly string[]>([]);
  // Changes that didn't save, until the next one. Each is told on its own row.
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const index = useMemo(() => indexCatalog(catalog.data), [catalog.data]);

  const ready = readyNames(bot);
  const unusable = ready.length - usable(ready, catalog.data, index).length;
  // The bot's saved tags, from the catalog so a rename or a new assignment shows here too.
  const saved = (tags.data ?? []).filter((tag) => tag.used_by.some((use) => use.bot === slug)).map((tag) => tag.slug);
  const giving = bot.tools.flatMap((tool) => tool.sources).filter((s) => s.startsWith("tag:")).map((s) => s.slice(4));
  const chips = bot.local_model ? [] : currentTagChips([...new Set([...saved, ...giving])], tags.data)
    .filter((chip) => chip.kind === "role" || giving.includes(chip.slug));
  const under = (list: string) => bot.tools.filter((tool) => shownUnder(tool) === list);

  const set = (tool: string, on: boolean) => {
    if (reset.isError) reset.reset();
    setRefused({});
    change.mutateAsync(toggleChange(bot, tool, on))
      .catch((error: unknown) => setRefused((was) => ({ ...was, [tool]: errorText(error) })));
  };
  const describe = (tool: ReadyTool) => rowText(tool, name, catalog.data, index);
  const inOrder = (list: ReadyTool[]) => list.map((tool) => ({ tool, text: describe(tool), silent: !!silentServer(tool.name, catalog.data) }))
    .sort((a, b) => Number(b.silent) - Number(a.silent) || a.text.title.localeCompare(b.text.title));
  const switches = (list: ReadyTool[], folded = false) => (
    <ToolRows>
      {inOrder(list).map(({ tool, text }) => (
        <ToolRow key={tool.name} name={tool.name} text={text} error={refused[tool.name]} on={tool.on} narrow={!folded || text.problem || touched.includes(tool.name)}>
          {readOnly ? <OnOff on={tool.on} /> : <SettingSwitch bare label={`${text.title} for ${name}`} on={tool.on}
            onChange={(on) => { setTouched((t) => t.includes(tool.name) ? t : [...t, tool.name]); set(tool.name, on); }} />}
        </ToolRow>
      ))}
    </ToolRows>
  );

  const failed = reset.error ? errorText(reset.error) : Object.values(refused).at(-1);
  // A reset, or a tool that was never added, has no row to say it on.
  const failedHere = reset.error ? failed : Object.entries(refused).find(([name]) => !bot.tools.some((tool) => tool.name === name))?.[1];
  const own = under("bot");
  const defaults = under("default");
  const inFold = defaults.filter((tool) => !describe(tool).problem && !touched.includes(tool.name)).length;
  const warnings = [...new Set(ready.flatMap((tool) => index.get(tool)?.server.warning ?? []))];
  const editing = typeof open === "object" && open ? open.tag : null;
  const editedTag = editing ? tags.data?.find((tag) => tag.slug === editing) : undefined;
  const from = (tool: string) => {
    const listed = bot.tools.find((t) => t.name === tool);
    const list = listed ? shownUnder(listed) : "bot";
    if (!listed || list === "bot") return null;
    if (!listed.on) return `Off for ${name}`;
    return list === "default" ? "From the default list" : `From the ${chips.find((c) => `tag:${c.slug}` === list)?.name ?? list.slice(4)} tag`;
  };

  return (<>
    <p className="max-w-[75ch] text-caption text-white/65">
      {name} has these tools ready in every message. It can still use any other tool, but has to look it up first.
    </p>
    <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 text-caption text-white/65">
      <span className="tabular-nums"><b className="font-semibold text-white/90">{ready.length}</b> of {bot.max} tools{unusable > 0 && <span className="text-amber-200"> · {unusable} can’t be used now</span>}</span>
      {catalog.data && <span className="tabular-nums"><b className="font-semibold text-white/90">≈{number(tokensOf(ready, index))}</b> tokens in every message</span>}
      {bot.changed && !readOnly && (
        <button type="button" disabled={reset.isPending} title={`Clear what was added or switched off for ${name}`}
          onClick={() => { setTouched([]); setRefused({}); reset.mutate(); }}
          className="inline-flex min-h-11 items-center gap-1.5 text-emerald-200 transition hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 @[40rem]:min-h-8 pointer-coarse:min-h-11">
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />Reset {name}
        </button>
      )}
    </div>
    {failedHere && <p role="alert" className="text-caption text-red-300">That didn’t save: {failedHere}</p>}
    {bot.left_out.length > 0 && (
      <p role="alert" className="text-caption text-amber-200">
        {plural(bot.left_out.length, "tool")} over the limit of {bot.max}, so {bot.left_out.length === 1 ? "it isn’t" : "they aren’t"} ready: {bot.left_out
          .map((tool) => index.get(tool)?.tool.title ?? bot.tools.find((t) => t.name === tool)?.title ?? tool).join(", ")}.
      </p>
    )}
    {warnings.map((text) => <p key={text} className="text-caption text-amber-200">{text}</p>)}
    {catalog.error && (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-caption text-amber-200">
        Couldn’t check which of these tools are answering.
        <button type="button" className={ROW_BUTTON} disabled={catalog.isFetching} onClick={() => void catalog.refetch()}>Try again</button>
      </p>
    )}

    <Group title={<><Mark kind="bot" /><span className="min-w-0 truncate">Added for {name}</span></>} count={own.length}>
      {own.length > 0 ? (
        <ToolRows>
          {inOrder(own).map(({ tool, text }) => (
            <ToolRow key={tool.name} name={tool.name} text={text} error={refused[tool.name]}>
              {!readOnly && <RemoveToolButton title={text.title} onClick={() => set(tool.name, false)} />}
            </ToolRow>
          ))}
        </ToolRows>
      ) : <p className="pb-1 text-caption text-white/65">Nothing yet. Tools added here are only for {name}.</p>}
      {!readOnly && <AddToolsButton onClick={() => setOpen("add")} />}
    </Group>

    {bot.local_model ? (<>
      <p className="border-t border-white/[0.06] pt-2.5 text-caption text-white/65">
        {name} runs a local model, so tags and the usual default list don’t apply. Only tools added here{defaults.length ? " or switched on below" : ""} stay ready.
      </p>
      {defaults.length > 0 && switches(defaults)}
    </>) : (<>
      {chips.map((chip) => {
        const tools = under(`tag:${chip.slug}`);
        const count = chip.catalog?.used_by.length ?? 0;
        return (
          <Group key={chip.slug} count={tools.length}
            title={<><span className="shrink-0">From tag</span><span className={`inline-flex min-h-6 min-w-0 items-center rounded-full border px-2.5 text-caption font-medium ${tagChipClassName(chip.slug, chip.catalog)}`}><span className="truncate">{chip.name}</span></span></>}
            edit={!readOnly && chip.kind === "role" && chip.catalog ? { label: `Edit the ${chip.name} tag`, text: "Edit tag", onClick: () => setOpen({ tag: chip.slug }) } : undefined}>
            {tools.length ? switches(tools) : (
              <p className="pb-1 text-caption text-white/65">
                {giving.includes(chip.slug) ? "Everything on this tag’s list is shown under another list here."
                  : readOnly ? "This tag adds no tools yet." : `This tag adds no tools yet. Edit it to give ${count > 1 ? `all ${count} bots` : "every bot"} with it the same ones.`}
              </p>
            )}
          </Group>
        );
      })}
      <Group title={<><Mark kind={lists.data?.defaults[bot.kind].changed ? "global" : "builtIn"} /><span>Default for all {KIND_LABEL[bot.kind]}</span></>} count={defaults.length}
        edit={readOnly ? undefined : { label: `Edit the default list for ${KIND_LABEL[bot.kind]}`, text: "Edit default", onClick: () => setOpen("default") }}>
        {defaults.length ? switches(defaults, !showAll) : <p className="pb-1 text-caption text-white/65">The default list is empty.</p>}
        {(inFold > 0 || showAll) && (
          <button type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)} className={`${ROW_BUTTON} @[56rem]:hidden`}>
            <ChevronDown aria-hidden className={`h-3.5 w-3.5 transition-transform ${showAll ? "rotate-180" : ""}`} />
            {showAll ? "Hide the list" : inFold === defaults.length ? `Show all ${inFold}` : `Show the other ${inFold}`}
          </button>
        )}
      </Group>
    </>)}
    <p className="border-t border-white/[0.06] pt-2 text-caption text-white/60">
      {!readOnly && `Changes save now and start with ${name}’s next message. `}A longer list costs more every message. Tools that need your approval still ask.
    </p>

    {open === "add" && (
      <ToolPicker target={{ kind: "bot", slug }} title={`Tools always ready for ${name}`} heading={`${name} looks these up most`} pickedWord="ready"
        tally={<span className="tabular-nums">{ready.length} of {bot.max} tools · ≈{number(tokensOf(ready, index))} tokens in every message</span>}
        footer={<>
          <span role="status" className={`min-w-0 flex-1 text-caption ${failed ? "text-red-300" : ready.length >= bot.max ? "text-amber-200" : "text-white/60"}`}>
            {failed ? `That didn’t save: ${failed}`
              : ready.length >= bot.max ? "That’s the most a bot can have. Take one off to add another."
              : "Each tick saves now"}
          </span>
          <Button size="md" variant="primary" className="min-h-11" onClick={() => setOpen(null)}>Done</Button>
        </>}
        picked={ready} full={ready.length >= bot.max} noteFor={from} onToggle={set} onClose={() => setOpen(null)} />
    )}
    {open === "default" && (
      <DefaultToolsPicker kind={bot.kind} saved={bot.tools.filter((t) => t.sources.includes("default")).map((t) => t.name)} onClose={() => setOpen(null)} />
    )}
    {editing && editedTag && (
      <TagEditDialog tag={editedTag} focus="tools" selectedUser={user} onClose={() => setOpen(null)}
        onSaved={(done) => { setOpen(null); notify.success(done); }}
        onChanged={async (to) => {
          // The dialog follows a rename, so it finds the tag again once the catalog has it.
          await Promise.all([tags.invalidate(), client.invalidateQueries({ queryKey: TAG_INSTRUCTIONS_QUERY_KEY })]);
          if (to !== editing) { setOpen({ tag: to }); onTagRenamed(editing, to); }
        }} />
    )}
  </>);
}
