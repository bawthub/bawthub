import { useState } from "react";
import clsx from "clsx";
import { Check, Copy, Download, Link2, Paperclip, Pencil, Trash2, UserPlus, Users, X } from "lucide-react";
import { Badge, Button, Input } from "@/lib/ui";
import { formatFullTimestamp, formatRelativeTime } from "@/app/(app)/(dashboard)/tools/_lib/dates";
import { keepApi, type KeepItem, type KeepNote } from "../api";

const section = "text-caption font-medium uppercase tracking-[0.14em] text-white/35";

function Item({ item, nested = false }: { item: KeepItem; nested?: boolean }) {
  return <>
    <li className={clsx("flex min-h-9 items-start gap-2.5 py-1.5", nested && "pl-7")}>
      <span aria-hidden className={clsx("mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border", item.checked ? "border-emerald-300/50 bg-emerald-400/15 text-emerald-200" : "border-white/25")}>{item.checked && <Check className="h-3 w-3" />}</span>
      <span className={clsx("min-w-0 break-words text-body", item.checked ? "text-white/40 line-through" : "text-[var(--text-primary)]")}>{item.text}<span className="sr-only">{item.checked ? " (checked)" : ""}</span></span>
    </li>
    {item.children.map((child, i) => <Item key={i} item={child} nested />)}
  </>;
}

export default function KeepNoteDetail({ integrationId, note, linkedToImport, busy, onEdit, onDuplicate, onDelete, onShare, onUnshare }: {
  integrationId: string; note: KeepNote; linkedToImport: boolean; busy: string | null;
  onEdit: () => void; onDuplicate: () => void; onDelete: () => void;
  onShare: (emails: string[]) => void; onUnshare: (name: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [email, setEmail] = useState("");
  const open = note.items.flatMap((i) => [i, ...i.children]).filter((i) => !i.checked).length;
  const people = note.collaborators.filter((c) => !c.deleted);

  return <article className="space-y-5">
    <header className="space-y-2">
      <h3 className="break-words text-reading font-semibold text-white">{note.title || <span className="text-white/40">Untitled</span>}</h3>
      <div className="flex flex-wrap items-center gap-1.5 text-caption text-white/40">
        <Badge tone="stale">{note.type === "list" ? `Checklist · ${open}/${note.item_count} open` : "Text note"}</Badge>
        {people.length > 1 && <Badge tone="info" icon={<Users className="h-3 w-3" />}>Shared</Badge>}
        {linkedToImport && <Badge tone="neutral" icon={<Link2 className="h-3 w-3" />}>Task import source</Badge>}
        {note.trashed && <Badge tone="warn">In trash</Badge>}
        <span title={formatFullTimestamp(note.update_time)}>Edited {formatRelativeTime(note.update_time)}</span>
        <span aria-hidden>·</span>
        <span title={formatFullTimestamp(note.create_time)}>Created {formatRelativeTime(note.create_time)}</span>
      </div>
    </header>

    {note.type === "list"
      ? note.items.length ? <ul className="rounded-xl border border-white/[0.08] bg-black/10 px-3 py-1.5">{note.items.map((item, i) => <Item key={i} item={item} />)}</ul>
        : <p className="text-body text-white/40">Empty checklist.</p>
      : <p className="whitespace-pre-wrap break-words rounded-xl border border-white/[0.08] bg-black/10 p-3 text-body leading-relaxed text-[var(--text-primary)]">{note.text || <span className="text-white/40">No text.</span>}</p>}

    {note.attachments.length > 0 && <section className="space-y-2">
      <h4 className={section}>Attachments</h4>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {note.attachments.map((att) => {
          const image = att.mime_types.find((m) => /^image\/(png|jpeg|gif|webp)$/.test(m));
          const mime = image ?? att.mime_types[0];
          if (!mime) return null;
          const url = keepApi.attachmentUrl(integrationId, note.id, att.id, mime);
          return <a key={att.id} href={url} target="_blank" rel="noreferrer" className="group relative flex aspect-video items-center justify-center overflow-hidden rounded-xl border border-white/[0.08] bg-black/20 text-caption text-white/50 hover:border-white/20">
            {image ? <img src={url} alt="Keep attachment" loading="lazy" className="h-full w-full object-cover" /> : <span className="inline-flex items-center gap-1.5"><Paperclip className="h-3.5 w-3.5" />{mime}</span>}
            <span className="absolute bottom-1.5 right-1.5 grid h-7 w-7 place-items-center rounded-md bg-slate-950/80 opacity-0 transition group-hover:opacity-100"><Download className="h-3.5 w-3.5" /></span>
          </a>;
        })}
      </div>
    </section>}

    <section className="space-y-2">
      <h4 className={section}>Collaborators</h4>
      <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08]">
        {people.map((c) => <li key={c.name} className="flex min-h-11 items-center gap-2 px-3">
          <span className="min-w-0 flex-1 truncate text-caption text-[var(--text-primary)]">{c.email || (c.kind === "family" ? "Google Family" : "Unknown member")}</span>
          <span className="text-caption uppercase tracking-wide text-white/35">{c.role === "OWNER" ? "Owner" : c.kind === "group" ? "Group" : "Editor"}</span>
          {c.role !== "OWNER" && !note.trashed && <button type="button" onClick={() => onUnshare(c.name)} disabled={!!busy} aria-label={`Remove ${c.email}`}
            className="grid h-8 w-8 place-items-center rounded-md text-white/35 hover:bg-red-500/10 hover:text-red-200 disabled:opacity-40"><X className="h-3.5 w-3.5" /></button>}
        </li>)}
      </ul>
      {!note.trashed && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (email.trim()) { onShare(email.split(/[\s,;]+/).filter(Boolean)); setEmail(""); } }}>
        <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Add people by email" inputMode="email" autoComplete="off" aria-label="Collaborator email" className="min-w-0 flex-1 text-reading sm:text-body" />
        <Button type="submit" variant="secondary" size="md" loading={busy === "share"} disabled={!!busy || !email.trim()}><UserPlus className="h-3.5 w-3.5" />Share</Button>
      </form>}
    </section>

    <footer className="space-y-3 border-t border-white/[0.08] pt-4">
      {linkedToImport && <p className="text-caption text-white/40">This list feeds task import, so editing and deleting are locked here to keep the import working.</p>}
      {note.trashed && <p className="text-caption text-white/40">Trashed notes are read-only. Google deletes them automatically; restore from Keep itself.</p>}
      {confirming
        ? <div role="alertdialog" aria-label="Confirm delete" className="flex flex-col gap-2 rounded-xl border border-red-400/25 bg-red-500/[0.07] p-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-caption text-red-100">Permanently delete “{note.title || "Untitled"}”? This skips Keep’s trash, can’t be undone, and removes access for collaborators.</p>
          <div className="flex gap-2"><Button variant="ghost" size="md" onClick={() => setConfirming(false)}>Cancel</Button><Button variant="danger" size="md" loading={busy === "delete"} onClick={onDelete}>Delete forever</Button></div>
        </div>
        : <div className="flex flex-wrap gap-2">
          {!note.trashed && <Button variant="secondary" size="md" onClick={onEdit} disabled={!!busy || linkedToImport}><Pencil className="h-3.5 w-3.5" />Edit</Button>}
          <Button variant="secondary" size="md" onClick={onDuplicate} disabled={!!busy}><Copy className="h-3.5 w-3.5" />Duplicate</Button>
          <Button variant="danger" size="md" className="sm:ml-auto" onClick={() => setConfirming(true)} disabled={!!busy || linkedToImport}><Trash2 className="h-3.5 w-3.5" />Delete</Button>
        </div>}
    </footer>
  </article>;
}
