"use client";

/**
 * TASK-2195: the artifact a bot sent with `playground_send`, as a card in the
 * chat. It shows a preview (which doesn't mark it read) and its unread/read
 * state; a click opens the viewer over the chat pane and marks it read.
 * Closing keeps it. A trashed or deleted artifact says so. State comes from
 * the server, so it is right live and after a reload.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gift, Loader2 } from "lucide-react";
import { useBots } from "@/lib/useBots";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import {
  folderOf,
  kindLabel,
  modifiedAgo,
  openArtifact,
  PlaygroundOpenError,
  revisionOf,
  revisionSrc,
  type OpenedArtifact,
} from "@/app/(app)/(dashboard)/playground/api";
import { useMailbox } from "@/app/(app)/(dashboard)/playground/mailbox";
import { PlaygroundViewer } from "@/app/(app)/(dashboard)/playground/PlaygroundViewer";
import { ArtifactReplyButtons } from "@/app/(app)/(dashboard)/playground/ArtifactReplyButtons";
import { useAppStyledHtml } from "@/app/(app)/(dashboard)/playground/useAppStyledHtml";
import type { ToolActivityCall } from "./activity/agentActivity";
import {
  fetchArtifactMeta,
  fetchPreviewText,
  firstLines,
  playgroundReceipt,
  previewable,
  previewPath,
  type PlaygroundReceipt,
} from "./playgroundCard";

const metaKey = (id: string) => ["playground-card", id] as const;

export default function PlaygroundArtifactCard({ call }: { call: ToolActivityCall }) {
  const receipt = playgroundReceipt(call);
  return receipt ? <ArtifactCard receipt={receipt} /> : null;
}

function ArtifactCard({ receipt }: { receipt: PlaygroundReceipt }) {
  const { bots } = useBots();
  const { act, refresh } = useMailbox();
  const meta = useQuery({
    queryKey: metaKey(receipt.id),
    queryFn: ({ signal }) => fetchArtifactMeta(receipt.id, signal),
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });
  // TASK-2625: follow revisions and state moves from any client. Only this
  // card's key, so a chat full of cards doesn't refetch each other's queries.
  const queryClient = useQueryClient();
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: metaKey(receipt.id) }); }, {
    windowEvents: ["app:turn-complete", "notifications:refresh"],
    stateTopics: ["playground"],
  });
  const [opened, setOpened] = useState<OpenedArtifact | null>(null);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(true);
  const root = useRef<HTMLDivElement>(null);
  // Cover the pane this chat lives in (pinned chat or route page), not the dashboard half.
  const ownPane = useCallback(
    () => root.current?.closest<HTMLElement>("[data-chat-pane], .workspace-chat-pane, .workspace-route-pane") ?? null,
    [],
  );
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const folder = meta.data ? folderOf(meta.data) : meta.isLoading ? null : "missing";
  const live = folder === "inbox" || folder === "archive";
  const unread = live && meta.data?.status === "unopened";
  const senderSlug = meta.data?.sender_bot_id ?? receipt.senderBotId ?? "";
  const sender = bots.find((bot) => bot.slug === senderSlug)?.name ?? senderSlug;
  // TASK-3487: any bot can revise it; name the last one when it isn't the sender.
  const reviserSlug = meta.data?.revised_by_bot_id ?? "";
  const reviser = reviserSlug && reviserSlug !== senderSlug
    ? bots.find((bot) => bot.slug === reviserSlug)?.name ?? reviserSlug : "";
  const title = meta.data?.title ?? receipt.title;
  // Current metadata wins once loaded: a revision can change the kind or clear the note.
  const note = meta.data ? meta.data.note : receipt.note;
  const kind = meta.data?.kind ?? receipt.kind;
  const revision = meta.data ? revisionOf(meta.data) : 1;

  const open = async () => {
    if (!live || opening || opened) return;
    setNotice(null);
    setOpening(true);
    try {
      const result = await openArtifact(receipt.id);
      if (mounted.current) setOpened(result);
    } catch (error) {
      const code = error instanceof PlaygroundOpenError ? error.code : "unavailable";
      if (code === "unavailable") setNotice("Couldn't open it. Try again.");
    } finally {
      if (mounted.current) setOpening(false);
      refresh();
    }
  };

  const onClosed = useCallback(() => {
    setOpened(null);
    refresh();
  }, [refresh]);

  const statusText = folder === null ? "Checking…"
    : folder === "trash" ? "In Trash"
    : folder === "deleted" ? "Deleted"
    : folder === "missing" ? "Unavailable"
    : `${unread ? "Unread" : "Read"}${folder === "archive" ? " · Archived" : ""}`;

  return (
    <div ref={root} className="px-2.5 pb-2" data-testid="playground-chat-card" data-folder={folder ?? "loading"} data-unread={unread || undefined}>
      <button
        type="button"
        onClick={(event) => { event.stopPropagation(); void open(); }}
        disabled={!live || opening}
        aria-label={live ? `Open ${title}` : `${title}: ${statusText}`}
        className={`flex w-full max-w-[420px] flex-col overflow-hidden rounded-xl border text-left transition-colors focus:outline-none focus:ring-2 focus:ring-pink-300/50 ${
          live ? "cursor-pointer border-pink-300/30 bg-pink-400/[0.06] hover:border-pink-300/60" : "cursor-default border-white/10 bg-white/[0.03]"
        }`}
      >
        {live && previewable(kind) && <Preview key={`${kind}:${revision}`} id={receipt.id} kind={kind} revision={revision} />}
        <div className="flex items-start gap-2.5 px-3 py-2.5">
          <Gift className={`mt-0.5 h-4 w-4 shrink-0 ${live ? "text-pink-300" : "text-white/35"}`} aria-hidden />
          <div className="min-w-0 flex-1">
            <div className={`truncate text-body ${unread ? "font-semibold text-white" : live ? "text-white/90" : "text-white/60"}`}>{title}</div>
            <div className="truncate text-caption text-white/55">
              {sender ? `${sender} · ` : ""}{kindLabel(kind)}
              {meta.data?.updated_at ? ` · ${modifiedAgo(meta.data)}${reviser ? ` by ${reviser}` : ""}` : ""}
            </div>
            {note && <div className="mt-0.5 line-clamp-2 text-caption text-white/65">{note}</div>}
            <div className={`mt-1 text-caption ${unread ? "text-sky-300" : "text-white/45"}`}>
              {opening ? <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />Opening…</span> : statusText}
            </div>
            {notice && <div role="status" className="mt-1 text-caption text-amber-200">{notice}</div>}
          </div>
        </div>
      </button>
      {live && meta.data && <ArtifactReplyButtons artifact={meta.data} variant="links" className="mt-0.5" />}
      {folder === "trash" && (
        <button type="button" onClick={(event) => { event.stopPropagation(); void act({ id: receipt.id, title }, "restore"); }}
          className="mt-1 text-caption text-pink-200/85 underline-offset-2 hover:underline">
          Restore from Trash
        </button>
      )}
      {opened && <PlaygroundViewer opened={opened} senderName={sender} onClosed={onClosed} anchor={ownPane} />}
    </div>
  );
}

/** Never marks it read; the server serves previews until it is deleted forever. */
function Preview({ id, kind, revision }: { id: string; kind: PlaygroundReceipt["kind"]; revision: number }) {
  // Keyed by revision: a revised artifact (TASK-2625) previews its latest content.
  const text = useQuery({
    queryKey: ["playground-card-preview", id, revision],
    queryFn: ({ signal }) => fetchPreviewText(id, signal),
    enabled: kind !== "image",
    staleTime: Infinity,
  });
  const [broken, setBroken] = useState(false);
  const html = useAppStyledHtml(kind === "html" ? text.data : null);
  const frame = "pointer-events-none h-[140px] w-full overflow-hidden border-b border-white/10 bg-black/30";

  if (kind === "image") {
    if (broken) return null;
    return (
      <div className={frame}>
        <img src={revisionSrc(previewPath(id), revision)} alt="" className="h-full w-full object-cover" loading="lazy"
          draggable={false} onError={() => setBroken(true)} />
      </div>
    );
  }
  if (!text.data) return null;
  if (kind === "html") {
    if (!html) return null;
    // Scaled-down, non-interactive render: no scripts, no same-origin access.
    return (
      <div className={`${frame} relative bg-white`} aria-hidden>
        <iframe
          title=""
          sandbox=""
          srcDoc={html}
          tabIndex={-1}
          className="absolute left-0 top-0 origin-top-left border-0"
          style={{ width: "400%", height: "400%", transform: "scale(0.25)" }}
        />
      </div>
    );
  }
  return (
    <pre className={`${frame} whitespace-pre-wrap break-words px-3 py-2 font-mono text-caption text-white/70`}>
      {firstLines(text.data)}
    </pre>
  );
}
