"use client";

import { useDeferredValue, useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Copy, Download, File, RefreshCw, Trash2, Upload } from "lucide-react";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { useAppStore } from "@/lib/useAppStore";
import { copyToClipboard } from "@/lib/clipboard";
import { useMediaCaption } from "@/lib/mediaCaptions";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { Button } from "@/lib/ui/Button";
import { Notice } from "@/lib/ui/Notice";
import RetryButton from "../../tasks/_components/RetryButton";
import { addPictures, PICTURE_TYPES, uploadSummary } from "./addPictures";
import MediaDialog from "./MediaDialog";
import { PAGE_SCROLL_LIST_PROPS, STICKY_ROW_TOP } from "../../repos/pageScroll";
import { dateOptions, dateRange } from "./mediaDates";
import { assetUrl, browseMedia, canDelete, deleteMedia, inLibrary, shareUrl, sourceLabel, type MediaAsset } from "./api";
import { applyMediaChange, noteMediaChange, parseMediaChange, type LiveMediaPage, type MediaChange } from "./mediaLive";
import { formatBytes } from "@/lib/format";
import { onAppEvent } from "@/lib/appEvents";
import { notify } from "@/lib/notifications/notify";

const PAGE_SIZE = 48;

const control = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-white/10 px-2 text-caption text-white/80 hover:bg-white/10 disabled:opacity-40 focus-visible:outline focus-visible:outline-sky-300";
const field = "min-h-9 min-w-0 rounded-md border border-white/15 bg-slate-900 px-2 text-body text-white focus-visible:outline focus-visible:outline-sky-300";

function Thumbnail({ asset, large = false }: { asset: MediaAsset; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  const caption = useMediaCaption(asset.asset_id, asset.caption ?? undefined);
  return asset.kind === "image" && !failed
    ? <img src={assetUrl(asset, large ? "preview" : "thumb")} alt={caption || asset.filename || "Stored image"} loading={large ? "eager" : "lazy"}
        onError={() => setFailed(true)} className={large ? "max-h-[65dvh] w-full object-contain" : "h-full w-full object-contain"} />
    : <span className="flex h-full min-h-10 items-center justify-center gap-2 text-white/50"><File size={large ? 40 : 22} />{large && (failed ? "Preview unavailable" : asset.mime_type)}</span>;
}

/** The thumbnail and text of one grid or list entry; both open the viewer. */
function AssetEntry({ asset, view, onOpen }: { asset: MediaAsset; view: "grid" | "list"; onOpen: () => void }) {
  const name = asset.filename || asset.asset_id;
  const label = useMediaCaption(asset.asset_id, asset.caption ?? undefined) || name;
  return <>
    <button type="button" onClick={onOpen} aria-label={`Preview ${label}`}
      className={view === "grid" ? "block h-28 w-full bg-black/20 focus-visible:outline focus-visible:outline-sky-300" : "h-10 w-10 shrink-0 rounded bg-black/20 focus-visible:outline focus-visible:outline-sky-300"}><Thumbnail asset={asset} /></button>
    <button type="button" onClick={onOpen} className={view === "grid" ? "block w-full min-w-0 px-1.5 pt-1 text-left" : "min-w-0 flex-1 text-left"} title={name}>
      <span className="block truncate text-caption text-white/90">{label}</span>
      <span className="block truncate text-caption text-white/50">{formatBytes(asset.size_bytes)} · {asset.width && asset.height ? `${asset.width}×${asset.height}` : asset.mime_type}</span>
      <span className="block truncate text-caption text-white/40">{new Date(asset.created_at).toLocaleDateString()} · {sourceLabel(asset)}</span>
    </button>
  </>;
}

function Description({ asset }: { asset: MediaAsset }) {
  const caption = useMediaCaption(asset.asset_id, asset.caption ?? undefined);
  return caption ? <p className="break-words text-body text-white/90">{caption}</p> : null;
}

/** The ancestor that scrolls `element` and is scrolled down, or null at the top. */
function scrolledAncestor(element: HTMLElement | null): HTMLElement | null {
  let el = element;
  while (el && el.scrollTop <= 1) el = el.parentElement;
  return el;
}

export default function MediaPage() {
  const user = useAppStore((state) => state.selectedUser);
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const q = useDeferredValue(search.trim());
  const [filters, setFilters] = useState({ kind: "", source: "", offset: 0 });
  const [dates, setDates] = useState({ choice: "all", from: "", to: "" });
  // Fixed at mount: quick picks and the month list stay stable while the page is open.
  const [today] = useState(() => new Date());
  const range = dateRange(dates.choice, dates.from, dates.to, today);
  const pickDates = (next: Partial<typeof dates>) => { setDates((d) => ({ ...d, ...next })); setFilters((f) => ({ ...f, offset: 0 })); };
  const [view, setView] = useState<"grid" | "list">("grid");
  const [preview, setPreview] = useState<MediaAsset | null>(null);
  /** Set while the viewer steps onto another page: which end of it to land on, and the page it left. */
  const [pending, setPending] = useState<{ edge: "first" | "last"; from: number } | null>(null);
  const [stepFailed, setStepFailed] = useState(false);
  const [copyResult, setCopyResult] = useState<{ id: string; ok: boolean } | null>(null);
  /** The copy answer for the file that is open now, never another one's. */
  const viewerCopy = copyResult && copyResult.id === preview?.asset_id ? (copyResult.ok ? "copied" : "failed") : null;
  const openId = useRef<string | undefined>(undefined);
  useEffect(() => { openId.current = preview?.asset_id; }, [preview]);
  const [deleting, setDeleting] = useState<MediaAsset | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState("");
  const [uploaded, setUploaded] = useState<{ summary: string; errors: string[] } | null>(null);
  const root = useRef<HTMLElement>(null);
  const shownFilters = { ...filters, q, ...range };
  const queryKey = ["media-library", shownFilters];
  const recentChanges = useRef<MediaChange[]>([]);
  const mayInsert = () => !preview && !deleting && !scrolledAncestor(root.current);
  const query = useQuery<LiveMediaPage>({
    queryKey,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(filters.offset) });
      if (q) params.set("q", q);
      if (filters.kind) params.set("kind", filters.kind);
      if (filters.source) params.set("source", filters.source);
      if (range.since) params.set("since", range.since);
      if (range.until) params.set("until", range.until);
      // A change that landed while this read was in flight is newer: keep it.
      return recentChanges.current.reduce<LiveMediaPage>(
        (page, change) => applyMediaChange(page, change, shownFilters, mayInsert()), await browseMedia(params, signal));
    },
    placeholderData: keepPreviousData,
    // Only the page being shown is patched live, so opening any page reads it.
    staleTime: 0,
    refetchOnWindowFocus: true, // app:resync (bindQueryFocusToResync)
  });
  const data = query.data;
  useEffect(() => onAppEvent("app:media-library-changed", (detail) => {
    const change = parseMediaChange(detail);
    if (!change || !noteMediaChange(recentChanges.current, change)) return;
    client.setQueryData<LiveMediaPage>(queryKey, (page) => page && applyMediaChange(page, change, shownFilters, mayInsert()));
    const id = change.item.asset_id;
    // This window's own delete reports itself (`remove`).
    if (change.change !== "removed" || (busy && deleting?.asset_id === id)) return;
    if (preview?.asset_id !== id && deleting?.asset_id !== id) return;
    if (preview?.asset_id === id) { setPreview(null); setPending(null); }
    if (deleting?.asset_id === id) setDeleting(null);
    notify.info(`${change.item.filename || id} was deleted`); // seen however far down the page is
  }));
  const waiting = data?.waiting?.length ?? 0;
  const showWaiting = () => {
    scrolledAncestor(root.current)?.scrollTo({ top: 0 });
    if (filters.offset) setFilters({ ...filters, offset: 0 });
    else void query.refetch();
  };
  // Deletes emptied this page: show the one before it, or read the first again.
  const emptied = Boolean(data && !data.items.length && !query.isFetching);
  if (emptied && filters.offset) setFilters({ ...filters, offset: Math.max(0, filters.offset - PAGE_SIZE) });
  const refill = emptied && !filters.offset && (data?.total ?? 0) > 0;
  const { refetch } = query;
  useEffect(() => { if (refill) void refetch(); }, [refill, refetch]);
  // Viewer stepping follows the grid: same filters, same order, crossing page boundaries.
  const items = data?.items ?? [];
  const previewIndex = preview ? items.findIndex((item) => item.asset_id === preview.asset_id) : -1;
  const absoluteIndex = previewIndex >= 0 ? filters.offset + previewIndex : -1;
  const canPrev = absoluteIndex > 0 && !pending;
  const canNext = absoluteIndex >= 0 && absoluteIndex < (data?.total ?? 0) - 1 && !pending;
  const step = (delta: 1 | -1) => {
    if (delta < 0 ? !canPrev : !canNext) return;
    setStepFailed(false); setCopyResult(null);
    const target = previewIndex + delta;
    if (target >= 0 && target < items.length) { setPreview(items[target]); return; }
    setPending({ edge: delta > 0 ? "first" : "last", from: filters.offset });
    setFilters((f) => ({ ...f, offset: delta > 0 ? f.offset + items.length : Math.max(0, f.offset - PAGE_SIZE) }));
  };
  // The new page arrived: land on its first/last item (state adjusted during render),
  // or beside the open one when added or deleted files shifted it onto this page too.
  if (pending && !query.isPlaceholderData && data?.items.length) {
    const beside = previewIndex >= 0 ? data.items[previewIndex + (pending.edge === "first" ? 1 : -1)] : undefined;
    setPreview(beside ?? (pending.edge === "first" ? data.items[0] : data.items[data.items.length - 1]));
    setPending(null);
  } else if (pending && query.isError && !query.isFetching) {
    // It didn't arrive: back to the page the open picture is on, where Next or Previous tries again.
    setFilters({ ...filters, offset: pending.from });
    setPending(null);
    setStepFailed(true);
  } else if (pending && emptied) {
    // Nothing there any more (files were deleted): stay on the open picture; its page rereads the count.
    setFilters({ ...filters, offset: pending.from });
    setPending(null);
  }
  const show = (asset: MediaAsset | null) => { setPreview(asset); setPending(null); setStepFailed(false); setCopyResult(null); };
  useBackClosesViewer(Boolean(preview));
  const open = Boolean(preview) && !deleting;
  useEffect(() => {
    if (!open) return;
    const stepRef = { current: step };
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable='true'], video, audio")) return;
      if (event.key === "ArrowLeft") { event.preventDefault(); stepRef.current(-1); }
      else if (event.key === "ArrowRight") { event.preventDefault(); stepRef.current(1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const copy = async (asset: MediaAsset) => {
    const ok = await copyToClipboard(shareUrl(asset, window.location.origin));
    // Notifications sit under an open file on a wide screen, so there its own button answers.
    // The copy can finish after another file was opened: then a notification names the one it was for.
    if (openId.current === asset.asset_id) { setCopyResult({ id: asset.asset_id, ok }); return; }
    if (ok) notify.success(`Link copied: ${asset.filename || asset.asset_id}`);
    else notify.error("Couldn't copy the link. Open the file and select its link instead.");
  };
  useEffect(() => {
    if (!copyResult?.ok) return;
    const timer = setTimeout(() => setCopyResult(null), 2000);
    return () => clearTimeout(timer);
  }, [copyResult]);
  const upload = async (files: File[]) => {
    if (!files.length || uploading) return;
    setUploaded(null);
    const { added, errors } = await addPictures(files, user, (number, file) =>
      setUploading(files.length > 1 ? `Uploading ${number} of ${files.length}: ${file.name}` : `Uploading ${file.name}`));
    if (added) {
      // Back to the unfiltered first page, where the new pictures are.
      setSearch(""); setFilters({ kind: "", source: "", offset: 0 }); setDates({ choice: "all", from: "", to: "" });
      await client.invalidateQueries({ queryKey: ["media-library"] });
    }
    setUploaded({ summary: uploadSummary(added, errors.length), errors });
    setUploading("");
  };
  const askDelete = (asset: MediaAsset) => { setDeleteError(""); setDeleting(asset); };
  const remove = async () => {
    if (!deleting || busy) return;
    setBusy(true); setDeleteError("");
    try {
      await deleteMedia(deleting, user);
      if (preview?.asset_id === deleting.asset_id) show(null);
      notify.success(`Deleted ${deleting.filename || deleting.asset_id}`);
      setDeleting(null);
      await client.invalidateQueries({ queryKey: ["media-library"] });
    } catch (error) { setDeleteError(error instanceof Error ? error.message : "Delete failed"); }
    finally { setBusy(false); }
  };
  const actions = (asset: MediaAsset) => <>
    <button type="button" className={control} aria-label={`Copy link for ${asset.filename || asset.asset_id}`} title="Copy share link" onClick={() => void copy(asset)}>{preview?.asset_id === asset.asset_id && viewerCopy === "copied" ? <Check size={14} className="text-emerald-300" /> : <Copy size={14} />}</button>
    <a className={control} href={`${assetUrl(asset)}?download=1`} download={asset.filename || ""} aria-label={`Download ${asset.filename || asset.asset_id}`} title="Download"><Download size={14} /></a>
    <button type="button" className={`${control} text-rose-300`} disabled={!canDelete(asset, user)}
      aria-label={`Delete ${asset.filename || asset.asset_id}`} title={canDelete(asset, user) ? "Delete asset" : `Owned by ${asset.owner_user_id || "another user"}`}
      onClick={() => askDelete(asset)}><Trash2 size={14} /></button>
  </>;

  useToolsPageControls("/media/saved", {
    search: { label: "Search media", value: search, onChange: (value) => { setSearch(value); setFilters((f) => ({ ...f, offset: 0 })); } },
    choices: [
      { label: "Media view", value: view, segmented: true, onChange: (value) => setView(value as "grid" | "list"),
        options: [{ value: "grid", label: "Grid" }, { value: "list", label: "List" }] },
      { label: "Media type", value: filters.kind || "all", onChange: (value) => setFilters((f) => ({ ...f, kind: value === "all" ? "" : value, offset: 0 })),
        options: [{ value: "all", label: "All types" }, { value: "image", label: "Images" }, { value: "file", label: "Files / audio / video" }] },
      { label: "Media source", value: filters.source || "all", onChange: (value) => setFilters((f) => ({ ...f, source: value === "all" ? "" : value, offset: 0 })),
        options: [{ value: "all", label: "All sources" }, { value: "chat_upload", label: "Uploads" },
          { value: "tool_generated", label: "Generated" }, { value: "agent_attachment", label: "Agent attachments" }] },
      { label: "Date", value: dates.choice, onChange: (value) => pickDates({ choice: value }), options: dateOptions(today), menuMinWidth: 200 },
    ],
    count: data ? `${data.total.toLocaleString()} assets` : undefined,
    actions: [{ label: "Refresh media", Icon: RefreshCw, disabled: query.isFetching, busy: query.isFetching, onClick: () => void query.refetch() }],
  });

  return <main ref={root} className="mx-auto w-full max-w-7xl space-y-2 px-2 pb-6 sm:px-4">
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h1 className="text-title font-semibold text-white/90">Saved media</h1>
      <p className="min-w-0 flex-1 text-caption text-white/55">{data ? `${data.total.toLocaleString()} assets · ${formatBytes(data.total_bytes)} originals` : "Garage media library"}</p>
      <input ref={picker} type="file" multiple accept={PICTURE_TYPES.join(",")} className="hidden" aria-label="Pictures to upload"
        onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; void upload(files); }} />
      <Button variant="secondary" className="min-h-11" disabled={Boolean(uploading)} onClick={() => picker.current?.click()}>
        <Upload size={16} aria-hidden />{uploading ? "Uploading…" : "Upload"}
      </Button>
    </header>
    <p className="text-caption text-white/45">Registered media, newest first. Previews share one asset; totals exclude image variants.</p>
    {dates.choice === "custom" && <div className="flex flex-wrap items-center gap-2 text-caption text-white/65">
      <label className="flex items-center gap-1.5">From<input type="date" value={dates.from} max={dates.to || undefined} onChange={(event) => pickDates({ from: event.target.value })} className={field} /></label>
      <label className="flex items-center gap-1.5">To<input type="date" value={dates.to} min={dates.from || undefined} onChange={(event) => pickDates({ to: event.target.value })} className={field} /></label>
      {(dates.from || dates.to) && <button type="button" className={control} onClick={() => pickDates({ from: "", to: "" })}>Clear dates</button>}
    </div>}
    {uploading && <p role="status" className="break-words text-caption text-sky-200">{uploading}</p>}
    {uploaded && <div role={uploaded.errors.length ? "alert" : "status"} className="flex items-start gap-2 text-caption">
      <div className="min-w-0 flex-1 space-y-1 break-words">
        <p className="text-sky-200">{uploaded.summary}</p>
        {uploaded.errors.length > 0 && <ul className="space-y-1 text-rose-300">{uploaded.errors.map((message, index) => <li key={index}>{message}</li>)}</ul>}
      </div>
      <button type="button" onClick={() => setUploaded(null)} className={control}>Dismiss</button>
    </div>}
    {query.isError && <Notice tone="error" title="Couldn't load your media" action={<RetryButton onRetry={() => void query.refetch()} retrying={query.isFetching} />}>{query.error.message}</Notice>}
    {query.isPending && <p role="status" className="py-6 text-body text-white/60">Loading media…</p>}
    {!query.isError && data?.items.length === 0 && <p className="py-6 text-body text-white/60">No media matches these filters.</p>}
    <div {...PAGE_SCROLL_LIST_PROPS}>
    {/* No height of its own, so it never moves the list; sticky under the menu, so it shows however far down the page is. */}
    <div role="status" className={`sticky ${STICKY_ROW_TOP} z-10 flex h-0 justify-center`}>
      {waiting > 0 && <Button className="mt-2 h-11 shrink-0 rounded-full border border-white/15 bg-slate-900 px-4 text-white shadow-lg shadow-black/40" loading={query.isFetching} onClick={showWaiting}>
        {waiting} new
      </Button>}
    </div>
    <div className={view === "grid" ? "grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6" : "divide-y divide-white/10 rounded-lg border border-white/10"}>
      {data?.items.map((asset) => <article key={asset.asset_id} className={view === "grid" ? "min-w-0 overflow-hidden rounded-lg border border-white/10 bg-slate-900/40" : "flex min-w-0 items-center gap-2 px-1.5 py-1"}>
        <AssetEntry asset={asset} view={view} onOpen={() => show(asset)} />
        <div className={view === "grid" ? "flex justify-end gap-1 p-1" : "flex shrink-0 gap-1"}>{actions(asset)}</div>
      </article>)}
    </div>
    </div>
    {data && <footer className="flex items-center justify-between gap-2 text-caption text-white/60">
      <button className={control} disabled={!filters.offset || query.isFetching} onClick={() => setFilters({ ...filters, offset: Math.max(0, filters.offset - PAGE_SIZE) })}>Previous</button>
      <span>{data.total ? `${filters.offset + 1}–${filters.offset + data.items.length} / ${data.total}` : "0 assets"}</span>
      <button className={control} disabled={filters.offset + data.items.length >= data.total || query.isFetching} onClick={() => setFilters({ ...filters, offset: filters.offset + data.items.length })}>Next</button>
    </footer>}
    {preview && !deleting && <MediaDialog title={preview.filename || preview.asset_id} onClose={() => show(null)}>
      <div className="space-y-3 p-3">
        <div className="relative"
          onTouchStart={(event) => { const t = event.touches[0]; swipeStart.current = { x: t.clientX, y: t.clientY }; }}
          onTouchEnd={(event) => {
            const start = swipeStart.current; swipeStart.current = null;
            const t = event.changedTouches[0];
            if (!start) return;
            const dx = t.clientX - start.x, dy = t.clientY - start.y;
            if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
          }}>
          {preview.kind === "image" ? <Thumbnail key={preview.asset_id} asset={preview} large />
            : preview.mime_type.startsWith("audio/") ? <audio key={preview.asset_id} controls src={assetUrl(preview)} className="w-full" />
            : preview.mime_type.startsWith("video/") ? <video key={preview.asset_id} controls src={assetUrl(preview)} className="max-h-[65dvh] w-full" />
            : <Thumbnail key={preview.asset_id} asset={preview} large />}
        </div>
        <Description asset={preview} />
        {data && data.total > 1 && <div className="flex items-center justify-between gap-2 text-caption text-white/60">
          <button type="button" className={control} disabled={!canPrev} onClick={() => step(-1)} aria-label="Previous item"><ChevronLeft size={16} />Previous</button>
          <span>{pending ? "Loading…" : absoluteIndex >= 0 ? `${absoluteIndex + 1} / ${data.total}` : ""}</span>
          <button type="button" className={control} disabled={!canNext} onClick={() => step(1)} aria-label="Next item">Next<ChevronRight size={16} /></button>
        </div>}
        {stepFailed && <p role="alert" className="text-caption text-rose-300">Couldn&apos;t load more. Try again.</p>}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption text-white/65">
          <dt>Type / size</dt><dd>{preview.mime_type} · {formatBytes(preview.size_bytes)}</dd>
          <dt>Created</dt><dd>{new Date(preview.created_at).toLocaleString()}</dd>
          <dt>Owner / source</dt><dd>{preview.owner_user_id || "Unowned"} · {sourceLabel(preview)}</dd>
          <dt>Asset ID</dt><dd className="break-all font-mono">{preview.asset_id}</dd>
          {preview.storage_key && !inLibrary(preview) && <><dt>Named slot</dt><dd className="break-all">{preview.storage_key}</dd></>}
        </dl>
        <input readOnly aria-label="Share link" value={shareUrl(preview, window.location.origin)} onFocus={(event) => event.target.select()} className={`${field} w-full text-caption`} />
        <div className="flex items-center justify-end gap-2">
          <p role="status" className={`min-w-0 flex-1 text-caption ${viewerCopy === "failed" ? "text-rose-300" : "text-emerald-300"}`}>
            {viewerCopy === "copied" ? "Link copied" : viewerCopy === "failed" ? "Couldn't copy. Select the link above instead." : ""}</p>
          {actions(preview)}
        </div>
      </div>
    </MediaDialog>}
    {deleting && <MediaDialog title="Delete media?" onClose={() => { if (!busy) setDeleting(null); }}>
      <div className="space-y-3 p-4 text-body">
        <p className="break-words font-medium">{deleting.filename || deleting.asset_id}</p>
        <p className="text-white/65">Permanently delete this asset and its previews from storage. Existing chat attachments and copied links will stop working. This cannot be undone.</p>
        {deleteError && <p role="alert" className="text-rose-300">{deleteError}</p>}
        <div className="flex justify-end gap-2"><button className={control} disabled={busy} onClick={() => setDeleting(null)}>Cancel</button>
          <button className={`${control} border-rose-400/40 bg-rose-400/15 text-rose-200`} disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete permanently"}</button></div>
      </div>
    </MediaDialog>}
  </main>;
}
