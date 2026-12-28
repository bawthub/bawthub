import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ListChecks, Loader2, Paperclip, Plus, RefreshCw, Search, StickyNote, Users } from "lucide-react";
import { Button, FormSheet, Input, useCloseEditor } from "@/lib/ui";
import LoadError from "@/app/(app)/(dashboard)/tools/_components/LoadError";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import { formatRelativeTime } from "@/lib/dates";
import { busyClick } from "@/lib/pressFeedback";
import { keepApi, type KeepDraft, type KeepNote, type KeepWriteResult } from "../api";
import KeepNoteDetail from "./KeepNoteDetail";
import KeepNoteEditor from "./KeepNoteEditor";

export type KeepFilter = "all" | "list" | "text" | "trash";
type Filter = KeepFilter;
type View = { mode: "view"; id: string } | { mode: "create"; from?: KeepNote } | { mode: "edit"; note: KeepNote } | null;
export type Notify = (tone: "success" | "error", text: string) => void;

export const KEEP_FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "All" }, { key: "list", label: "Checklists" }, { key: "text", label: "Notes" }, { key: "trash", label: "Trash" },
];
const WARNINGS: Record<string, string> = {
  collaborators_not_added: "Note created, but adding collaborators failed.",
  collaborators_not_copied: "Replacement created, but collaborators couldn’t be re-added — the original was kept so nothing is lost.",
  original_not_deleted: "Replacement created, but the original couldn’t be deleted. Delete it manually.",
};

/**
 * Keep notes. With `filter`/`onFilterChange` the page owns the filter (the
 * integration page shows it in the header row, TASK-2168) and the in-panel
 * filter tabs are omitted.
 */
export default function KeepNotesPanel({ integrationId, notify, filter: ownerFilter, onFilterChange }: {
  integrationId: string; notify: Notify;
  filter?: KeepFilter; onFilterChange?: (filter: KeepFilter) => void;
}) {
  const qc = useQueryClient();
  const [localFilter, setLocalFilter] = useState<Filter>("all");
  const controlled = ownerFilter !== undefined && onFilterChange !== undefined;
  const filter = controlled ? ownerFilter : localFilter;
  const setFilter = controlled ? onFilterChange : setLocalFilter;
  const [search, setSearch] = useState("");
  const [view, setView] = useState<View>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Closing the sheet from the editor goes back to the note; its X closes the note too.
  const [edited, setEdited] = useState(false);
  const closeTo = useRef<View>(null);
  const editing = view?.mode === "create" || view?.mode === "edit";
  const closeEditor = useCloseEditor(editing && edited, () => { setEdited(false); setView(closeTo.current); });
  const close = (to: View) => { closeTo.current = to; closeEditor(); };
  const trashed = filter === "trash";
  const key = ["keep-notes", integrationId, trashed] as const;
  const query = useQuery({ queryKey: key, queryFn: () => keepApi.list(integrationId, trashed), staleTime: 30_000 });

  const notes = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (query.data ?? []).filter((n) => (filter === "list" || filter === "text" ? n.type === filter : true)
      && (!needle || n.title.toLowerCase().includes(needle) || n.text.toLowerCase().includes(needle)
        || n.items.some((i) => i.text.toLowerCase().includes(needle) || i.children.some((c) => c.text.toLowerCase().includes(needle)))));
  }, [query.data, filter, search]);
  const selected = view?.mode === "view" ? query.data?.find((n) => n.id === view.id) ?? null : null;

  const upsert = (note: KeepNote, removeId?: string) => qc.setQueryData<KeepNote[]>(["keep-notes", integrationId, false], (cur) =>
    [note, ...(cur ?? []).filter((n) => n.id !== note.id && n.id !== removeId)]);
  const run = async (kind: string, fn: () => Promise<void>) => {
    setBusy(kind);
    try { await fn(); return true; } catch (e) { notify("error", e instanceof Error ? e.message : "Keep request failed."); return false; } finally { setBusy(null); }
  };
  const afterWrite = (result: KeepWriteResult, success: string, removeId?: string) => {
    upsert(result.note, result.original_deleted === false ? undefined : removeId);
    if (filter === "trash") setFilter("all");
    setView({ mode: "view", id: result.note.id });
    notify(result.warning ? "error" : "success", result.warning ? WARNINGS[result.warning] ?? success : success);
  };
  const save = (draft: KeepDraft) => run("save", async () => {
    if (view?.mode === "edit") afterWrite(await keepApi.replace(integrationId, view.note.id, draft), "Saved. The original was replaced.", view.note.id);
    else afterWrite(await keepApi.create(integrationId, draft), "Created in Keep.");
  });

  const list = <div className="min-w-0 space-y-2">
    <div className="flex gap-2">
      <label className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search notes" aria-label="Search notes" className="w-full pl-8 text-reading sm:text-body" /></label>
      <Button variant="icon" size="lg" onClick={(event) => busyClick(event, () => query.refetch())} aria-label="Refresh notes" title="Refresh"><RefreshCw className={clsx("h-3.5 w-3.5", query.isFetching && "animate-spin")} /></Button>
    </div>
    {!controlled && <ViewTabs label="Filter notes" idBase="keep-notes-filter" items={KEEP_FILTERS} value={filter} panel={false}
      onChange={(next) => { setFilter(next); if (view?.mode === "view") setView(null); }} />}
    <LoadError what="Notes" load={query} />
    {query.isPending ? <div className="flex min-h-32 items-center justify-center gap-2 text-caption text-white/40"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading notes…</div>
      : !query.data ? null
      : notes.length === 0 ? <p className="rounded-xl border border-dashed border-white/10 p-6 text-center text-caption text-white/40">{search ? "No matches." : trashed ? "Trash is empty." : "No notes yet."}</p>
      : <ul className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.025]">
        {notes.map((n) => {
          const active = selected?.id === n.id || (view?.mode === "edit" && view.note.id === n.id);
          return <li key={n.id}><button type="button" onClick={() => setView({ mode: "view", id: n.id })} aria-current={active || undefined}
            className={clsx("flex min-h-12 w-full items-center gap-2.5 px-3 py-2 text-left transition", active ? "bg-cyan-400/[0.08]" : "hover:bg-white/[0.03]")}>
            <span className={clsx("grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-white/10 bg-black/20", n.type === "list" ? "text-cyan-200/80" : "text-amber-200/80")}>
              {n.type === "list" ? <ListChecks className="h-3.5 w-3.5" /> : <StickyNote className="h-3.5 w-3.5" />}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-caption font-medium text-white/85">{n.title || <span className="text-white/40">Untitled</span>}</span>
              <span className="block truncate text-caption text-white/35">{n.type === "list" ? `${n.unchecked_count} of ${n.item_count} open` : n.text.slice(0, 80) || "Empty"}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-caption text-white/30">
              {n.collaborators.filter((c) => !c.deleted).length > 1 && <Users className="h-3 w-3" aria-label="Shared" />}
              {n.attachments.length > 0 && <Paperclip className="h-3 w-3" aria-label="Has attachments" />}
              {formatRelativeTime(n.update_time)}
            </span>
          </button></li>;
        })}
      </ul>}
    <p className="px-1 text-caption text-white/25">{query.data ? `${query.data.length} ${trashed ? "trashed" : "active"} notes` : ""}</p>
  </div>;

  const pane = editing
    ? <KeepNoteEditor key={view.mode === "edit" ? `edit-${view.note.id}` : `new-${view.from?.id ?? ""}`} original={view.mode === "edit" ? view.note : undefined}
      saving={busy === "save"} onSave={save} onEdited={setEdited} onCancel={() => close(view.mode === "edit" ? { mode: "view", id: view.note.id } : null)} />
    : selected ? <KeepNoteDetail integrationId={integrationId} note={selected} busy={busy}
      onEdit={() => setView({ mode: "edit", note: selected })}
      onDuplicate={() => run("save", async () => afterWrite(await keepApi.create(integrationId,
        selected.type === "list" ? { title: selected.title ? `${selected.title} (copy)` : "", items: selected.items } : { title: selected.title ? `${selected.title} (copy)` : "", text: selected.text }), "Duplicated."))}
      onDelete={() => run("delete", async () => {
        await keepApi.remove(integrationId, selected.id);
        qc.setQueryData<KeepNote[]>(key, (cur) => (cur ?? []).filter((n) => n.id !== selected.id));
        setView(null); notify("success", "Deleted permanently.");
      })}
      onShare={(emails) => run("share", async () => { const r = await keepApi.share(integrationId, selected.id, emails); upsert(r.note); notify("success", "Shared."); })}
      onUnshare={(name) => run("unshare", async () => { const r = await keepApi.unshare(integrationId, selected.id, [name]); upsert(r.note); notify("success", "Collaborator removed."); })} />
    : null;

  const sheetTitle = view?.mode === "create" ? "New note" : view?.mode === "edit" ? "Edit note" : "Keep note";
  const sheetDescription = view?.mode === "edit" ? "Google can’t edit in place — saving creates the edited copy, then deletes the original."
    : view?.mode === "create" ? "Creates a checklist or text note in Google Keep." : "Google Keep";

  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-3">
      <p className="text-caption text-white/40">Browse, create, share, download attachments, and delete Keep notes.</p>
      <Button variant="accent" size="md" className="shrink-0" onClick={() => setView({ mode: "create" })}><Plus className="h-3.5 w-3.5" />New note</Button>
    </div>
    {list}
    {pane ? <FormSheet title={sheetTitle} description={sheetDescription} onClose={() => { if (busy !== "save") close(null); }}
      icon={<span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/10 bg-black/20"><StickyNote className="h-4 w-4 text-amber-200" /></span>}>
      {pane}
    </FormSheet> : null}
  </div>;
}
