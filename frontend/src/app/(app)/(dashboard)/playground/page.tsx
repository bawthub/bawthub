"use client";

/**
 * Media → Playground (TASK-2190; mailbox model TASK-2195): an inbox of the
 * artifacts bots send the user, like mail. Unread rows are bold; opening one
 * marks it read and keeps it. Archive hides a row from the Inbox, Delete
 * moves it to Trash (Undo toast), and Trash restores or deletes forever
 * after a confirmation. Trash empties itself after the configured days.
 * Search covers title, note and sender; the bot filter narrows any view.
 */
import { confirmAction } from "@/lib/ui/confirmAction";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Loader2, MailOpen, RotateCcw, Search, Trash2 } from "lucide-react";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { Notice, Select } from "@/lib/ui";
import { ViewTabPanel } from "@/lib/ui/ViewTabs";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import {
  listPlayground,
  trashDaysLeft,
  type PlaygroundArtifact,
  type PlaygroundView,
} from "./api";
import { useNavigate } from "react-router-dom";
import { withArtifactPopup } from "@/lib/artifactPopupUrl";
import { openArtifactPopup } from "@/lib/openArtifactPopup";
import { useSearchParams } from "@/lib/routing";
import { PLAYGROUND_PATH, playgroundArtifactIdFrom } from "@/lib/playgroundPath";
import { useMailbox } from "./mailbox";
import { ListHeader, Row, type RowAction } from "./PlaygroundRow";
import { usePlaygroundLive } from "./usePlaygroundLive";
import RetryButton from "../tasks/_components/RetryButton";

const VIEW_LABEL: Record<PlaygroundView, string> = { inbox: "Inbox", archive: "Archive", trash: "Trash" };
const EMPTY: Record<PlaygroundView, string> = {
  inbox: "Nothing here. Bots can send you artifacts.",
  archive: "Nothing archived.",
  trash: "Trash is empty.",
};

/** Debounce typing so each keystroke isn't a request. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const handle = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(handle);
  }, [value, ms]);
  return settled;
}

export default function PlaygroundPage() {
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const botColors = useBotColors();
  const { act, destroy, batch } = useMailbox();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<PlaygroundView>("inbox");
  const [sender, setSender] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  const [confirming, setConfirming] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["playground", "page", view, q, sender],
    queryFn: ({ signal }) => listPlayground(signal, { view, q, sender, selection: true }),
  });
  const inbox = useQuery({
    queryKey: ["playground", "page", "inbox", "", null],
    queryFn: ({ signal }) => listPlayground(signal, { view: "inbox", selection: true }),
  });
  usePlaygroundLive();
  const unread = inbox.data?.unread ?? inbox.data?.items.filter((item) => item.status === "unopened").length ?? null;
  const matches = list.data?.matching_ids;
  const ready = !!matches?.length && q === search.trim() && !saving && !list.isError;
  const selecting = selected.size > 0;
  const select = (ids: Set<string>) => { setSelected(ids); setConfirming(null); };
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    select(next);
  };
  const apply = async (action: RowAction | "delete") => {
    if (!ready || !selecting) return;
    if (action === "delete" && !(await confirmAction({
      title: selected.size === 1 ? "Delete this item forever?" : `Delete ${selected.size} items forever?`,
      description: "This can't be undone.",
      confirmLabel: "Delete forever",
    }))) return;
    setSaving(true);
    try { await batch(view, [...selected], action); }
    finally { select(new Set()); setSaving(false); }
  };

  const byBot = useMemo(() => new Map(bots.map((bot) => [bot.slug, bot])), [bots]);
  const nameOf = useCallback((slug: string) => byBot.get(slug)?.name ?? slug, [byBot]);
  const rows = useMemo(() => {
    const items = list.data?.items ?? [];
    return sender ? items.filter((item) => item.sender_bot_id === sender) : items;
  }, [list.data, sender]);
  const trashDays = list.data?.trash_days ?? 30;

  // Beside a pinned chat, an item covers this page and leaves the chat in view.
  const open = (item: PlaygroundArtifact) => openArtifactPopup(item.id, document.querySelector("[data-lead-pane]"));

  // TASK-3034: /media/playground?open=<id> (playground_send's receipt link)
  // opens that artifact straight away; closing it leaves the plain page.
  const navigate = useNavigate();
  const linkedId = playgroundArtifactIdFrom(useSearchParams());
  useEffect(() => {
    if (!linkedId) return;
    navigate({ pathname: PLAYGROUND_PATH, search: withArtifactPopup("", linkedId) },
      { replace: true, state: { artifactPopup: { beside: true } } });
  }, [linkedId, navigate]);

  // The views sit in the page header row under the section bar (TASK-2168).
  useToolsPageControls(PLAYGROUND_PATH, {
    choices: [{
      label: "Playground views", view: true, panelIdBase: "playground-view", value: view,
      options: (Object.keys(VIEW_LABEL) as PlaygroundView[]).map((key) => ({
        value: key, label: VIEW_LABEL[key], count: key === "inbox" && unread ? unread : null,
      })),
      onChange: (next) => {
        if (next in VIEW_LABEL && next !== view) { setView(next as PlaygroundView); select(new Set()); }
      },
    }],
  });

  return (
    <div className="@container flex min-h-0 flex-col gap-3 pb-6" data-testid="playground-page">
      <ViewTabPanel idBase="playground-view" value={view}>
        <div className="overflow-hidden rounded-xl border border-white/8">
          <div className="flex items-center gap-1 border-b border-white/8 px-2 py-2 text-caption text-white/85">
            <button type="button" className="min-h-11 shrink-0 rounded-lg px-1 disabled:opacity-40 btn-raised btn-edged" disabled={!ready}
              onClick={() => select(new Set(matches))} title={`Select all ${matches?.length ?? 0} matching items`}>Select all</button>
            {selecting ? <>
              <span role="status" className="min-w-0 flex-1 tabular-nums">{saving ? "Saving…" : `${selected.size} selected`}</span>
              <button type="button" className="min-h-11 px-2 hover:bg-white/10" disabled={saving} onClick={() => select(new Set())}>Cancel</button>
            </> : <>
            <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-white/10 bg-black/20 px-2">
              <Search className="h-4 w-4 shrink-0 text-white/45" aria-hidden />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={`Search ${VIEW_LABEL[view]}`}
                aria-label="Search title, note and sender"
                className="h-9 min-w-0 flex-1 bg-transparent text-body text-white placeholder:text-white/35 focus:outline-none"
              />
            </label>
            <label className="block min-w-0 max-w-[40%]">
              <span className="sr-only">Filter by bot</span>
              <Select value={sender ?? ""} onChange={(slug) => setSender(slug || null)} align="end" menuMinWidth={180}
                triggerClassName="touch-hit h-9 min-h-0! py-0" options={[
                  { value: "", label: "All bots" },
                  ...(list.data?.senders ?? []).map((slug) => ({ value: slug, label: nameOf(slug), icon: botIcon(slug) })),
                ]} />
            </label>
            </>}
          </div>
          {selecting && (
            <div className="flex gap-1 border-b border-white/8 bg-sky-400/5 p-1" role="group" aria-label="Selected items">
              {(view === "trash" ? [
                ["restore", RotateCcw, "Restore"], ["delete", Trash2, "Delete forever"],
              ] as const : [
                ["read", MailOpen, "Mark read"],
                view === "archive" ? ["unarchive", ArchiveRestore, "Move to Inbox"] as const : ["archive", Archive, "Archive"] as const,
                ["trash", Trash2, "Delete"],
              ] as const).map(([action, Icon, label]) => (
                <button key={action} type="button" disabled={!ready} onClick={() => void apply(action)}
                  className={`flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-caption hover:bg-white/10 disabled:opacity-50 @md:flex-row ${Icon === Trash2 ? "text-red-200" : "text-white/90"}`}>
                  <Icon className="size-4" />{label}
                </button>
              ))}
            </div>
          )}
          {view === "trash" && (
            <div className="border-b border-white/8 px-3 py-1.5 text-caption text-white/50">
              Items in Trash are deleted forever after {trashDays} days.
            </div>
          )}
          {list.isLoading ? (
            <div className="flex items-center gap-2 px-3 py-6 text-body text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
          ) : list.isError ? (
            <Notice tone="error" className="m-2" action={<RetryButton onRetry={() => void list.refetch()} retrying={list.isFetching} />}>Playground is unavailable right now.</Notice>
          ) : rows.length === 0 ? (
            <div className="px-3 py-8 text-center text-body text-white/45">{q || sender ? "No matches." : EMPTY[view]}</div>
          ) : (
            <>
            <ListHeader />
            <ul className="divide-y divide-white/5" data-testid="playground-list">
              {rows.map((item) => (
                <Row
                  key={item.id}
                  item={item}
                  view={view}
                  bot={byBot.get(item.sender_bot_id)}
                  name={nameOf(item.sender_bot_id)}
                  botName={nameOf}
                  palette={getPalette(botColors, byBot.get(item.sender_bot_id)?.color)}
                  busy={saving}
                  selecting={selecting}
                  selected={selected.has(item.id)}
                  onToggle={ready ? () => toggle(item.id) : undefined}
                  daysLeft={trashDaysLeft(item, trashDays)}
                  confirming={confirming === item.id}
                  onOpen={() => open(item)}
                  onAct={(action) => void act(item, action)}
                  onAskDelete={() => setConfirming(item.id)}
                  onCancelDelete={() => setConfirming(null)}
                  onDelete={() => { setConfirming(null); void destroy(item); }}
                />
              ))}
            </ul>
            </>
          )}
        </div>
      </ViewTabPanel>
    </div>
  );
}
