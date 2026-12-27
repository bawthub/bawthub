import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Check, IndentDecrease, IndentIncrease, ListChecks, Plus, StickyNote, X } from "lucide-react";
import { Button, Input, Textarea, Notice } from "@/lib/ui";
import type { KeepDraft, KeepItem, KeepNote } from "../api";

/** Flat editing rows; `indent` maps to Keep's single allowed nesting level. */
interface Row { key: number; text: string; checked: boolean; indent: boolean }

let seq = 0;
const row = (text = "", checked = false, indent = false): Row => ({ key: ++seq, text, checked, indent });

function toRows(items: KeepItem[]): Row[] {
  return items.flatMap((item) => [row(item.text, item.checked), ...item.children.map((c) => row(c.text, c.checked, true))]);
}

export function rowsToItems(rows: Array<Pick<Row, "text" | "checked" | "indent">>): KeepItem[] {
  const items: KeepItem[] = [];
  for (const r of rows) {
    const text = r.text.trim();
    if (!text) continue;
    const item = { text, checked: r.checked, children: [] as KeepItem[] };
    const parent = items[items.length - 1];
    if (r.indent && parent) parent.children.push(item);
    else items.push(item);
  }
  return items;
}

const label = "grid gap-1 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]";

export default function KeepNoteEditor({ original, saving, onSave, onEdited, onCancel }: {
  original?: KeepNote; saving: boolean; onSave: (draft: KeepDraft) => void; onCancel: () => void;
  /** Whether anything differs from what the editor opened with. */
  onEdited: (edited: boolean) => void;
}) {
  const [kind, setKind] = useState<"list" | "text">(original?.type ?? "list");
  const [title, setTitle] = useState(original?.title ?? "");
  const [text, setText] = useState(original?.text ?? "");
  const [rows, setRows] = useState<Row[]>(() => original?.type === "list" && original.items.length ? toRows(original.items) : [row()]);
  const [collaborators, setCollaborators] = useState("");
  const inputs = useRef(new Map<number, HTMLInputElement>());
  const replacing = !!original;
  const content = JSON.stringify([kind, title, text, collaborators, rows.map((r) => [r.text, r.checked, r.indent])]);
  const [opened] = useState(content);
  const edited = content !== opened;
  useEffect(() => { onEdited(edited); return () => onEdited(false); }, [edited, onEdited]);

  const update = (key: number, patch: Partial<Row>) => setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const insertAfter = (index: number, indent: boolean) => {
    const next = row("", false, indent);
    setRows((cur) => [...cur.slice(0, index + 1), next, ...cur.slice(index + 1)]);
    window.setTimeout(() => inputs.current.get(next.key)?.focus(), 0);
  };
  const removeRow = (index: number) => setRows((cur) => {
    const out = cur.filter((_, i) => i !== index);
    if (out[0]?.indent) out[0] = { ...out[0], indent: false };
    return out.length ? out : [row()];
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const emails = collaborators.split(/[\s,;]+/).map((e) => e.trim()).filter(Boolean);
    onSave(kind === "text"
      ? { title, text, ...(emails.length ? { collaborators: emails } : {}) }
      : { title, items: rowsToItems(rows), ...(emails.length ? { collaborators: emails } : {}) });
  };

  const hasContent = kind === "text" ? !!(title.trim() || text.trim()) : rowsToItems(rows).length > 0;

  return <form onSubmit={submit} className="space-y-4">
    {replacing && <Notice tone="warning" size="sm">Google’s Keep API can’t edit notes in place. Saving creates the edited version as a new note, re-adds collaborators, then deletes the original.
        Labels, color, pin, reminders{original.attachments.length ? <>, and <strong className="text-amber-100">{original.attachments.length} attachment{original.attachments.length === 1 ? "" : "s"}</strong></> : ""} can’t be carried over.
        Voice-assistant lists (like “My shopping list”) lose their Assistant link if replaced.</Notice>}

    <div className="grid grid-cols-2 gap-1 rounded-xl bg-black/15 p-1 sm:w-72" role="radiogroup" aria-label="Note type">
      {(["list", "text"] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
        className={clsx("inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2 text-caption font-medium transition", kind === k ? "bg-white/8 text-[var(--text-primary)]" : "text-[var(--text-muted)] hover:text-white")}>
        {k === "list" ? <ListChecks className="h-3.5 w-3.5" /> : <StickyNote className="h-3.5 w-3.5" />}{k === "list" ? "Checklist" : "Text note"}
      </button>)}
    </div>

    <label className={label}>Title<Input value={title} maxLength={999} onChange={(e) => setTitle(e.target.value)} placeholder="Untitled" className="text-reading normal-case tracking-normal sm:text-body" /></label>

    {kind === "text"
      ? <label className={label}>Note<Textarea autoGrow minRows={6} maxRows={20} maxLength={19999} value={text} onChange={(e) => setText(e.target.value)} className="text-reading normal-case tracking-normal sm:text-body" /></label>
      : <div>
        <p className={label}>Items</p>
        <ul className="mt-1 divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-[var(--border-default)] bg-black/10">
          {rows.map((r, index) => <li key={r.key} className={clsx("flex min-h-11 items-center gap-1.5 px-2", r.indent && "pl-8")}>
            <button type="button" role="checkbox" aria-checked={r.checked} aria-label={r.checked ? "Mark unchecked" : "Mark checked"} onClick={() => update(r.key, { checked: !r.checked })}
              className={clsx("grid h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 place-items-center rounded-md", "hover:bg-white/[0.06]")}>
              <span className={clsx("grid h-4 w-4 place-items-center rounded border", r.checked ? "border-emerald-300/60 bg-emerald-400/20 text-emerald-200" : "border-white/30")}>{r.checked && <Check className="h-3 w-3" />}</span>
            </button>
            <input ref={(el) => { if (el) inputs.current.set(r.key, el); else inputs.current.delete(r.key); }} value={r.text} maxLength={999}
              onChange={(e) => update(r.key, { text: e.target.value })} placeholder={index === 0 ? "List item" : ""} aria-label={`Item ${index + 1}`}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); insertAfter(index, r.indent); }
                else if (e.key === "Tab" && index > 0) { e.preventDefault(); update(r.key, { indent: !e.shiftKey }); }
                else if (e.key === "Backspace" && !r.text && rows.length > 1) { e.preventDefault(); removeRow(index); window.setTimeout(() => inputs.current.get(rows[Math.max(0, index - 1)].key)?.focus(), 0); }
              }}
              className={clsx("min-h-10 min-w-0 flex-1 bg-transparent text-reading text-[var(--text-primary)] outline-none placeholder:text-white/25 sm:text-body", r.checked && "text-white/45 line-through")} />
            <button type="button" disabled={index === 0} onClick={() => update(r.key, { indent: !r.indent })} aria-label={r.indent ? "Outdent item" : "Indent item"} title={r.indent ? "Outdent" : "Indent (Tab)"}
              className="grid h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-10 shrink-0 place-items-center rounded-md text-white/35 hover:bg-white/[0.06] hover:text-white disabled:opacity-0">
              {r.indent ? <IndentDecrease className="h-3.5 w-3.5" /> : <IndentIncrease className="h-3.5 w-3.5" />}
            </button>
            <button type="button" onClick={() => removeRow(index)} aria-label="Remove item" className="grid h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-10 shrink-0 place-items-center rounded-md text-white/35 hover:bg-red-500/10 hover:text-red-200"><X className="h-3.5 w-3.5" /></button>
          </li>)}
        </ul>
        <button type="button" onClick={() => insertAfter(rows.length - 1, false)} className="mt-2 inline-flex min-h-9 pointer-coarse:min-h-11 items-center gap-1.5 rounded-lg px-2 text-caption text-cyan-100/80 hover:bg-cyan-400/10"><Plus className="h-3.5 w-3.5" />Add item</button>
        <p className="mt-1 text-caption text-[var(--text-muted)]">Enter adds an item · Tab indents (one level) · Backspace on an empty item removes it</p>
      </div>}

    {!replacing && <label className={label}>Share with (optional)<Input value={collaborators} onChange={(e) => setCollaborators(e.target.value)} placeholder="email@example.com, …" type="text" inputMode="email" autoComplete="off" className="text-reading normal-case tracking-normal sm:text-body" /></label>}

    <div className="flex flex-col-reverse gap-2 border-t border-white/[0.08] pt-4 sm:flex-row sm:justify-end">
      <Button type="button" variant="ghost" size="lg" onClick={onCancel} disabled={saving}>Cancel</Button>
      <Button type="submit" variant="primary" size="lg" loading={saving} disabled={saving || !hasContent}>{replacing ? "Save as replacement" : "Create in Keep"}</Button>
    </div>
  </form>;
}
