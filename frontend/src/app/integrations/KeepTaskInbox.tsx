import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Link2, Loader2, RefreshCw } from "lucide-react";
import clsx from "clsx";
import Link from "@/lib/AppLink";
import { Badge, Button } from "@/lib/ui";
import { integrationsApi } from "./api";

type Note = Awaited<ReturnType<typeof integrationsApi.listKeepNotes>>["notes"][number];
type Preview = Awaited<ReturnType<typeof integrationsApi.keepPreview>>;

const section = "text-caption font-medium uppercase tracking-[0.14em] text-white/35";
const ITEM_STATE: Record<string, { label: string; tone: "stale" | "info" | "good" }> = {
  baseline_on_select: { label: "Skipped when linked", tone: "stale" },
  baselined: { label: "Skipped", tone: "stale" },
  new: { label: "New", tone: "info" },
  imported: { label: "Imported", tone: "good" },
};
export const KEEP_SOURCE_KEY = ["keep-import-source"] as const;

/**
 * Keep → BawtHub task import. One checklist feeds tasks: items present when
 * the list is linked are skipped; anything added later imports on demand as
 * an unassigned task. Reads are side-effect free, so they load eagerly.
 */
export default function KeepTaskInbox({ integrationId }: { integrationId: string }) {
  const qc = useQueryClient();
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState<{ noteName: string; noteTitle: string } | null>(null);
  const [lists, setLists] = useState<Note[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"choose" | "import" | "preview" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadPreview = useCallback(async (name: string) => {
    setBusy("preview");
    try { setPreview(await integrationsApi.keepPreview(name)); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not read that list."); }
    finally { setBusy(null); }
  }, []);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const current = (await integrationsApi.keepSource()).source;
      setSource(current);
      if (current) { setChosen(current.noteName); await loadPreview(current.noteName); return; }
      const found = (await integrationsApi.listKeepNotes(integrationId)).notes.filter((n) => n.type === "list");
      setLists(found);
      if (found.length === 1) { setChosen(found[0].name); await loadPreview(found[0].name); }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load Keep lists."); }
    finally { setLoading(false); }
  }, [integrationId, loadPreview]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const choose = async () => {
    if (!chosen) return;
    setBusy("choose"); setError(null); setNotice(null);
    try {
      const result = await integrationsApi.selectKeepSource(chosen);
      setNotice(`Linked. ${result.baselined} existing item${result.baselined === 1 ? "" : "s"} skipped; only new items become tasks.`);
      await qc.invalidateQueries({ queryKey: KEEP_SOURCE_KEY });
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not link that list."); }
    finally { setBusy(null); }
  };

  const runImport = async () => {
    if (!source) return;
    setBusy("import"); setError(null); setNotice(null);
    try {
      const result = await integrationsApi.syncKeepSource();
      setNotice(result.created ? `Created ${result.created} task${result.created === 1 ? "" : "s"}.` : "Nothing new on the list.");
      await loadPreview(source.noteName);
    } catch (e) { setError(e instanceof Error ? e.message : "Import failed."); }
    finally { setBusy(null); }
  };

  const newCount = preview?.items.filter((i) => i.state === "new").length ?? 0;

  return <div className="space-y-5">
    <section className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-body font-semibold text-white">{source ? <span className="inline-flex items-center gap-1.5"><Link2 className="h-3.5 w-3.5 text-cyan-300" />{source.noteTitle || "Linked list"}</span> : "No list linked"}</p>
        <p className="mt-0.5 text-caption text-white/40">{source
          ? "New unchecked items import as unassigned tasks. Manual only — no bot is dispatched."
          : "Link the checklist your voice assistant adds to. Items already on it are skipped."}</p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button variant="icon" size="lg" onClick={() => void load()} disabled={loading || !!busy} aria-label="Refresh"><RefreshCw className={clsx("h-3.5 w-3.5", loading && "animate-spin")} /></Button>
        {source
          ? <Button variant="accent" size="md" onClick={() => void runImport()} loading={busy === "import"} disabled={!!busy || newCount === 0}>{newCount ? `Import ${newCount} new` : "Nothing new"}</Button>
          : <Button variant="accent" size="md" onClick={() => void choose()} loading={busy === "choose"} disabled={!!busy || !chosen}>Link list</Button>}
      </div>
    </section>

    {(notice || error) && <p role={error ? "alert" : "status"} className={error ? "text-caption text-red-200" : "text-caption text-emerald-200"}>{error || notice}</p>}
    {loading && !preview && <div className="flex min-h-24 items-center justify-center gap-2 text-caption text-white/40"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading lists…</div>}

    {!source && !loading && <section className="space-y-2">
      <h3 className={section}>Checklists</h3>
      {lists.length === 0
        ? <p className="rounded-xl border border-dashed border-white/10 p-4 text-caption text-white/40">No checklists in Keep yet. Create one in the Notes tab, or say “Hey Google, add milk to my shopping list”.</p>
        : <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.025]" role="radiogroup" aria-label="Checklist to link">
          {lists.map((note) => <button key={note.name} type="button" role="radio" aria-checked={chosen === note.name} onClick={() => { setChosen(note.name); void loadPreview(note.name); }}
            className={clsx("flex min-h-11 w-full items-center gap-2.5 px-3 text-left transition", chosen === note.name ? "bg-cyan-400/[0.08]" : "hover:bg-white/[0.03]")}>
            <span className={clsx("grid h-4 w-4 shrink-0 place-items-center rounded-full border", chosen === note.name ? "border-cyan-300" : "border-white/30")}>{chosen === note.name && <span className="h-2 w-2 rounded-full bg-cyan-300" />}</span>
            <span className="min-w-0 flex-1 truncate text-caption font-medium text-white/85">{note.title || "Untitled list"}</span>
            <span className="text-caption tabular-nums text-white/35">{note.unchecked_count} open</span>
          </button>)}
        </div>}
    </section>}

    {preview && chosen === preview.name && <section className="space-y-2">
      <h3 className={section}>{source ? "Items" : `Preview · ${preview.title || "Untitled"}`}</h3>
      {preview.items.length === 0
        ? <p className="rounded-xl border border-dashed border-white/10 p-4 text-caption text-white/40">No unchecked items.</p>
        : <ul className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.025]">
          {preview.items.map((entry, index) => {
            const meta = ITEM_STATE[entry.state] ?? { label: entry.state, tone: "stale" as const };
            return <li key={`${index}-${entry.text}`} className="flex min-h-11 items-center gap-3 px-3 py-1.5">
              <span className="min-w-0 flex-1 break-words text-caption text-white/85">{entry.text}</span>
              {entry.task
                ? <Link href={`/tasks/tasks/${entry.task}`} className="shrink-0 rounded-md"><Badge tone="good" icon={<CheckCircle2 className="h-3 w-3" />}>{entry.task}</Badge></Link>
                : <Badge tone={meta.tone}>{meta.label}</Badge>}
            </li>;
          })}
        </ul>}
      <p className="text-caption text-white/30">Identical texts count once; editing an item’s text makes it a new item.</p>
    </section>}
  </div>;
}
