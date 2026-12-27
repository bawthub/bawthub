"use client";

import { useEffect, useMemo, useState } from "react";
import { X, Check } from "lucide-react";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { feedbackApi, feedbackWhere, onPage, type FeedbackItem, type FeedbackStatus } from "@/lib/feedback";
import { clipVoteImageUrl } from "../avatar/clipReview/clipShot";
import { useFeedbackStore } from "./feedbackStore";

/**
 * TASK-3646: the feedback list (approved mockup r3). Chips filter it: This
 * clip (avatar), This page, All. Items about where you are come first. Tick =
 * done, hidden unless Show done; a bot's fix ticks it with a note (TASK-4007).
 */
export interface FeedbackClip {
  modelPath: string;
  clipId: string;
  label: string;
}

type Filter = "clip" | "page" | "all";

const CLIP_KIND = "avatar_clip";

function isClipItem(i: FeedbackItem, clip: FeedbackClip | null | undefined): boolean {
  return !!clip && i.subjectKind === CLIP_KIND && i.subjectScope === clip.modelPath && i.subjectId === clip.clipId;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function FeedbackList({ page, clip, onLoop }: {
  page: string;
  clip?: FeedbackClip | null;
  /** Loop an avatar clip an item is about; the caller returns whether it could. */
  onLoop?: (clipId: string) => void;
}) {
  const items = useFeedbackStore((s) => s.items);
  const error = useFeedbackStore((s) => s.error);
  const load = useFeedbackStore((s) => s.load);
  useEffect(() => { load(); }, [load]);

  const [showDone, setShowDone] = useState(false);
  const [picked, setPicked] = useState<Filter | null>(null);

  const all = useMemo(() => items ?? [], [items]);
  const visible = useMemo(() => (showDone ? all : all.filter((i) => i.status !== "done")), [all, showDone]);
  const counts = useMemo(() => ({
    clip: visible.filter((i) => isClipItem(i, clip)).length,
    page: visible.filter((i) => onPage(i, page)).length,
    all: visible.length,
  }), [visible, clip, page]);
  // Opens on the narrowest view that has something: this clip, else this page, else all.
  const filter: Filter = picked ?? (clip && counts.clip ? "clip" : counts.page || !counts.all ? "page" : "all");

  const shown = useMemo(() => {
    if (filter === "clip") return visible.filter((i) => isClipItem(i, clip));
    if (filter === "page") return visible.filter((i) => onPage(i, page));
    return visible;
  }, [filter, visible, clip, page]);
  // What you're looking at comes first: the playing clip, else this page.
  const here = (i: FeedbackItem) => (clip ? isClipItem(i, clip) : onPage(i, page));
  const first = filter === "all" || filter === "page" ? shown.filter(here) : [];
  const rest = first.length ? shown.filter((i) => !here(i)) : shown;
  const hereLabel = clip ? `${clip.label} · playing now` : "This page";

  const chip = (f: Filter, label: string, n: number) => (
    <button key={f} type="button" aria-pressed={filter === f} onClick={() => setPicked(f)}
      className={`min-h-8 rounded-full border px-3 text-caption transition ${filter === f
        ? "border-cyan-300/50 bg-cyan-500/15 text-cyan-100"
        : "border-white/15 text-white/75 hover:bg-white/5"}`}>
      {items ? `${label} · ${n}` : label}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-col gap-2" data-testid="feedback-list">
      <div className="flex flex-wrap items-center gap-1.5">
        {clip && chip("clip", "This clip", counts.clip)}
        {chip("page", "This page", counts.page)}
        {chip("all", "All", counts.all)}
        <button type="button" aria-pressed={showDone} onClick={() => setShowDone((v) => !v)}
          className={`ml-auto min-h-8 rounded-full border px-3 text-caption transition ${showDone ? "border-cyan-300/50 bg-cyan-500/15 text-cyan-100" : "border-white/15 text-white/75 hover:bg-white/5"}`}>
          Show done
        </button>
      </div>
      {error && <div className="text-caption text-red-300">{error}</div>}
      {items === null && !error && <div className="text-caption text-white/50">Loading…</div>}
      {items !== null && !error && shown.length === 0 && <div className="py-3 text-caption text-white/50">Nothing here.</div>}
      {first.length > 0 && <Section label={hereLabel} />}
      {first.map((i) => <Row key={i.id} item={i} current={!!clip} onLoop={onLoop} />)}
      {first.length > 0 && rest.length > 0 && <Section label="Everything else, newest first" />}
      {rest.map((i) => <Row key={i.id} item={i} current={isClipItem(i, clip)} onLoop={onLoop} />)}
    </div>
  );
}

function Section({ label }: { label: string }) {
  return <div className="mt-1 px-0.5 text-caption uppercase tracking-wide text-white/45">{label}</div>;
}

function Row({ item, current, onLoop }: { item: FeedbackItem; current: boolean; onLoop?: (clipId: string) => void }) {
  const put = useFeedbackStore((s) => s.put);
  const drop = useFeedbackStore((s) => s.drop);
  const [busy, setBusy] = useState(false);
  const done = item.status === "done";
  const thumb = clipVoteImageUrl(item.imageAssetId);
  const rating = item.rating === "down" ? "👎 " : item.rating === "up" ? "👍 " : "";
  const text = item.text || item.subjectLabel || "(screenshot)";

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { notifyRequestFailure(e, "Couldn't save"); } finally { setBusy(false); }
  };
  const setStatus = (s: FeedbackStatus) => run(async () => put(await feedbackApi.setStatus(item.id, s)));
  const remove = () => run(async () => { await feedbackApi.remove(item.id); drop(item.id); });

  return (
    <div className={`flex items-start gap-2 rounded-xl border bg-black/30 p-2 ${current ? "border-cyan-300/45" : "border-white/10"}`}>
      <button type="button" role="checkbox" aria-checked={done} aria-label={done ? "Mark not done" : "Mark done"}
        disabled={busy} onClick={() => void setStatus(done ? "open" : "done")}
        className="-m-1.5 flex h-8 w-8 flex-none items-center justify-center">
        <span className={`flex h-4 w-4 items-center justify-center rounded border-[1.5px] ${done ? "border-cyan-400 bg-cyan-400 text-slate-900" : "border-white/35"}`}>
          {done && <Check className="h-3 w-3" strokeWidth={3} />}
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <div className={`break-words text-body ${done ? "text-white/45 line-through" : "text-white"}`}>
          {rating}{text}
        </div>
        <div className="mt-0.5 text-caption text-white/45">
          {feedbackWhere(item)}
          {onLoop && item.subjectKind === CLIP_KIND && item.subjectId && (
            <> · <button type="button" className="underline hover:text-white" onClick={() => onLoop(item.subjectId!)}>Loop</button></>
          )}
          {" · "}{when(item.createdAt)}{done ? " · done" : ""}
        </div>
        {item.fixNote && (
          <div className="mt-1.5 rounded-md bg-white/5 px-2 py-1 text-caption text-white/55">
            {item.fixedBy ? `${item.fixedBy}: ` : ""}{item.fixNote}
          </div>
        )}
      </div>
      {thumb && (
        <a href={thumb} target="_blank" rel="noreferrer" className="flex-none">
          <img src={thumb} alt="" className="h-11 w-11 rounded-md object-cover" />
        </a>
      )}
      <button type="button" aria-label="Delete" disabled={busy} onClick={() => void remove()}
        className="-m-1 flex h-8 w-8 flex-none items-center justify-center text-white/45 hover:text-white">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
