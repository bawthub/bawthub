"use client";

/**
 * Bots → Playground (TASK-2190; mailbox model TASK-2195): an inbox of the
 * artifacts bots send the user, like mail. Unread rows are bold; opening one
 * marks it read and keeps it. Archive hides a row from the Inbox, Delete
 * moves it to Trash (Undo toast), and Trash restores or deletes forever
 * after a confirmation. Trash empties itself after the configured days.
 * Search covers title, note and sender; the bot filter narrows any view.
 */
import { confirmAction } from "@/lib/ui/confirmAction";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Archive, ArchiveRestore, FileAudio, FileCode2, FileImage, FileText, FileVideo, Loader2, Mail, MailOpen,
  Paperclip, RotateCcw, Search, Trash2,
} from "lucide-react";
import { BotPickerAvatar } from "@/lib/bots/BotAvatar";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { notify } from "@/lib/notifications/notify";
import { useBots, type BotRecord } from "@/lib/useBots";
import { Select } from "@/lib/ui";
import { ViewTabPanel } from "@/lib/ui/ViewTabs";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import {
  PlaygroundOpenError,
  kindLabel,
  listPlayground,
  openArtifact,
  modifiedAgo,
  revisionOf,
  trashDaysLeft,
  type OpenedArtifact,
  type PlaygroundArtifact,
  type PlaygroundKind,
  type PlaygroundView,
} from "./api";
import { useRouter, useSearchParams } from "@/lib/routing";
import { PLAYGROUND_PATH, playgroundArtifactIdFrom } from "@/lib/playgroundPath";
import { ArtifactReplyButtons } from "./ArtifactReplyButtons";
import { useMailbox } from "./mailbox";
import { PlaygroundViewer } from "./PlaygroundViewer";
import { usePlaygroundLive } from "./usePlaygroundLive";
import { serverErrorAlreadyShown } from "@/lib/requestError";

const KIND_ICON: Record<PlaygroundKind, typeof FileText> = {
  image: FileImage, video: FileVideo, audio: FileAudio, pdf: FileText,
  html: FileCode2, markdown: FileText, text: FileText, file: Paperclip,
};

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
  const { act, destroy, refresh, batch } = useMailbox();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<PlaygroundView>("inbox");
  const [sender, setSender] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  const [opening, setOpening] = useState<string | null>(null);
  const [opened, setOpened] = useState<OpenedArtifact | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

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

  const openId = async (id: string, linked = false) => {
    // A link swaps whatever is open for the artifact it names.
    if (opening || (opened && !linked)) return;
    setOpening(id);
    try {
      const result = await openArtifact(id);
      if (mountedRef.current) setOpened(result);
    } catch (error) {
      if (!(error instanceof PlaygroundOpenError)) {
        if (!serverErrorAlreadyShown(error)) notify.error("Couldn't open it. Try again.");
      }
      // A row the user can see says why; a link can name one that's gone.
      else if (linked) notify.info("That artifact is in Trash or was deleted.");
      if (linked && mountedRef.current) router.replace(PLAYGROUND_PATH);
    } finally {
      if (mountedRef.current) setOpening(null);
      refresh();
    }
  };
  const open = (item: PlaygroundArtifact) => openId(item.id);

  // TASK-3034: /bots/playground?open=<id> (playground_send's receipt link)
  // opens that artifact straight away; closing it leaves the plain page.
  const searchParams = useSearchParams();
  const router = useRouter();
  const linkedId = playgroundArtifactIdFrom(searchParams);
  const linkedHandled = useRef<string | null>(null);
  useEffect(() => {
    // Clearing the link (close or a gone artifact) re-arms it for the next one.
    if (!linkedId) { linkedHandled.current = null; return; }
    // An open already loading finishes first; the link is taken after it.
    if (linkedHandled.current === linkedId || opening) return;
    linkedHandled.current = linkedId;
    void openId(linkedId, true);
    // openId reads current state; run once per linked id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedId, opening]);

  const onClosed = () => {
    setOpened(null);
    refresh();
    if (linkedId) router.replace(PLAYGROUND_PATH);
  };

  // The views sit in the page header row under the section bar (TASK-2168).
  useToolsPageControls("/bots/playground", {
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
    <div className="flex min-h-0 flex-col gap-3 pb-6" data-testid="playground-page">
      <ViewTabPanel idBase="playground-view" value={view}>
        <div className="overflow-hidden rounded-xl border border-white/8">
          <div className="flex items-center gap-1 border-b border-white/8 px-2 py-2 text-caption text-white/85">
            <button type="button" className="min-h-11 shrink-0 rounded-lg px-1 hover:bg-white/10 disabled:opacity-40" disabled={!ready}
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
            <div className="px-3 py-6 text-body text-red-200/80">Playground is unavailable right now.</div>
          ) : rows.length === 0 ? (
            <div className="px-3 py-8 text-center text-body text-white/45">{q || sender ? "No matches." : EMPTY[view]}</div>
          ) : (
            <ul className="divide-y divide-white/5" data-testid="playground-list">
              {rows.map((item) => (
                <Row
                  key={item.id}
                  item={item}
                  view={view}
                  bot={byBot.get(item.sender_bot_id)}
                  name={nameOf(item.sender_bot_id)}
                  palette={getPalette(botColors, byBot.get(item.sender_bot_id)?.color)}
                  busy={opening === item.id || saving}
                  selecting={selecting}
                  selected={selected.has(item.id)}
                  onToggle={ready ? () => toggle(item.id) : undefined}
                  daysLeft={trashDaysLeft(item, trashDays)}
                  confirming={confirming === item.id}
                  onOpen={() => void open(item)}
                  onAct={(action) => void act(item, action)}
                  onAskDelete={() => setConfirming(item.id)}
                  onCancelDelete={() => setConfirming(null)}
                  onDelete={() => { setConfirming(null); void destroy(item); }}
                />
              ))}
            </ul>
          )}
        </div>
      </ViewTabPanel>

      {opened && (
        <PlaygroundViewer key={opened.artifact.id} opened={opened} senderName={nameOf(opened.artifact.sender_bot_id)} onClosed={onClosed} />
      )}
    </div>
  );
}

type RowAction = "read" | "unread" | "archive" | "unarchive" | "trash" | "restore";

function Row({ item, view, bot, name, palette, busy, daysLeft, confirming, onOpen, onAct, onAskDelete, onCancelDelete, onDelete, selecting, selected, onToggle }: {
  selecting: boolean;
  selected: boolean;
  onToggle?: () => void;
  item: PlaygroundArtifact;
  view: PlaygroundView;
  bot: BotRecord | undefined;
  name: string;
  palette: ReturnType<typeof getPalette>;
  busy: boolean;
  daysLeft: number | null;
  confirming: boolean;
  onOpen: () => void;
  onAct: (action: RowAction) => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}) {
  const Icon = KIND_ICON[item.kind] ?? Paperclip;
  const unread = item.status === "unopened";
  const iconButton = "touch-hit flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white";
  return (
    <li className={`flex flex-wrap items-center gap-x-1 pr-1.5 @md:flex-nowrap ${unread ? "bg-white/[0.035]" : ""}`} data-testid="playground-row" data-unread={unread || undefined}>
      <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-white/10">
        <input type="checkbox" className="size-4 accent-sky-400" checked={selected} disabled={!onToggle}
          aria-label={`Select ${item.title}`} onChange={onToggle} />
      </label>
      <button
        type="button"
        onClick={selecting ? onToggle : onOpen}
        disabled={busy || (selecting ? !onToggle : view === "trash")}
        title={!selecting && view === "trash" ? "Restore it to open" : undefined}
        className="flex min-h-14 min-w-0 flex-1 items-center gap-1 py-2 text-left disabled:cursor-default @md:gap-3"
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${unread ? "bg-sky-400" : "bg-transparent"}`} aria-label={unread ? "Unread" : undefined} />
        <span className="flex shrink-0">
          <BotPickerAvatar avatar={bot?.avatar} avatarRender={bot?.avatar_render} palette={palette} size="sm" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`truncate text-body ${unread ? "font-semibold text-white" : "text-white/75"}`}>{name}</span>
            <span className="ml-auto shrink-0 text-caption text-white/45" data-testid="playground-row-time">
              {busy ? <Loader2 className="inline h-3 w-3 animate-spin" /> : daysLeft !== null ? `${daysLeft}d left` : modifiedAgo(item)}
            </span>
          </span>
          <span className={`block truncate text-body ${unread ? "font-semibold text-white" : "text-white/70"}`}>{item.title}</span>
          <span className="flex items-center gap-1.5 text-caption text-white/45">
            <Icon className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate">
              {kindLabel(item.kind)}{revisionOf(item) > 1 ? ` · v${revisionOf(item)}` : ""}{item.note ? ` · ${item.note}` : ""}
            </span>
          </span>
        </span>
      </button>
      {selecting ? null : view === "trash" ? (
        confirming ? (
          <span className="flex shrink-0 items-center gap-1" role="group" aria-label="Confirm delete forever">
            <span className="hidden text-caption text-red-200 sm:inline">Delete forever?</span>
            <button type="button" onClick={onDelete} className="touch-hit h-8 rounded-lg border border-red-300/40 bg-red-500/15 px-2 text-caption text-red-100 hover:bg-red-500/25">
              Delete
            </button>
            <button type="button" onClick={onCancelDelete} className="touch-hit h-8 rounded-lg border border-white/10 px-2 text-caption text-white/70 hover:bg-white/10">
              Cancel
            </button>
          </span>
        ) : (
          <>
            <button type="button" onClick={() => onAct("restore")} className={iconButton} aria-label={`Restore ${item.title}`} title="Restore">
              <RotateCcw className="h-4 w-4" />
            </button>
            <button type="button" onClick={onAskDelete} className={`${iconButton} hover:text-red-200`} aria-label={`Delete ${item.title} forever`} title="Delete forever">
              <Trash2 className="h-4 w-4" />
            </button>
          </>
        )
      ) : (
        // Six actions leave a phone-width title ~10 characters, so below md
        // they drop to their own line under the text (TASK-3493). Viewport
        // breakpoint: no size container wraps this list.
        <span className="-mt-2 mb-1 flex w-full shrink-0 items-center justify-end gap-1 @md:my-0 @md:w-auto">
          <ArtifactReplyButtons artifact={item} variant="icons" />
          <button type="button" onClick={() => onAct(unread ? "read" : "unread")} className={iconButton}
            aria-label={unread ? `Mark ${item.title} read` : `Mark ${item.title} unread`} title={unread ? "Mark read" : "Mark unread"}>
            {unread ? <MailOpen className="h-4 w-4" /> : <Mail className="h-4 w-4" />}
          </button>
          <button type="button" onClick={() => onAct(view === "archive" ? "unarchive" : "archive")} className={iconButton}
            aria-label={view === "archive" ? `Move ${item.title} to Inbox` : `Archive ${item.title}`} title={view === "archive" ? "Move to Inbox" : "Archive"}>
            {view === "archive" ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
          </button>
          <button type="button" onClick={() => onAct("trash")} className={iconButton} aria-label={`Delete ${item.title}`} title="Delete">
            <Trash2 className="h-4 w-4" />
          </button>
        </span>
      )}
    </li>
  );
}

