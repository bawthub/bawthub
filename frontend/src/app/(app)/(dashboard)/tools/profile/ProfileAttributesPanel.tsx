"use client";

import { ChevronDown, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import JsonTree from "@/app/tools/JsonTree";
import { busyClick } from "@/lib/pressFeedback";
import type { ProfileAttributesResponse } from "@/app/tools/api";
import { Textarea, Notice } from "@/lib/ui";
import { useBots, type BotRecord } from "@/lib/useBots";
import { groupUserAttributes, runAttributeDelete } from "./profileHelpers";

type ProfileAttribute = ProfileAttributesResponse["attributes"][number];
type SortMode = "updated" | "category" | "key" | "confidence";

interface NewAttributeInput {
  category: string;
  key: string;
  value: unknown;
  confidence: number;
}

interface ProfileAttributesPanelProps {
  attributes: ProfileAttribute[];
  saving: boolean;
  /** Just the attributes: no Add, Edit or Delete. */
  readOnly?: boolean;
  onAdd: (input: NewAttributeInput) => void | Promise<void>;
  onUpdate: (id: number, value: unknown) => void | Promise<void>;
  onDelete: (id: number) => void | Promise<void>;
}

function stringifyValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function parseValue(value: string): unknown {
  const trimmed = value.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed);
  return value;
}

export function UserProfileAttributesPanel(props: ProfileAttributesPanelProps) {
  const { bots } = useBots({ includeInactive: true });
  return <ProfileAttributesPanel {...props} bots={bots} />;
}

export default function ProfileAttributesPanel({
  bots,
  attributes,
  saving,
  readOnly = false,
  onAdd,
  onUpdate,
  onDelete,
}: ProfileAttributesPanelProps & { bots?: readonly BotRecord[] }) {
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("updated");
  const [addOpen, setAddOpen] = useState(false);
  const [category, setCategory] = useState("fact");
  const [keyName, setKeyName] = useState("");
  const [value, setValue] = useState("");
  const [confidence, setConfidence] = useState("1.0");
  const [formError, setFormError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editValue, setEditValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const visibleAttributes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? attributes.filter((attribute) =>
          [attribute.category, attribute.key, attribute.source, stringifyValue(attribute.value)]
            .filter(Boolean)
            .some((entry) => String(entry).toLowerCase().includes(needle)),
        )
      : [...attributes];
    return filtered.sort((left, right) => {
      if (sortMode === "category") return left.category.localeCompare(right.category) || left.key.localeCompare(right.key);
      if (sortMode === "key") return left.key.localeCompare(right.key);
      if (sortMode === "confidence") return (right.confidence ?? 0) - (left.confidence ?? 0);
      return String(right.updated_at ?? "").localeCompare(String(left.updated_at ?? ""));
    });
  }, [attributes, query, sortMode]);

  const items = bots
    ? groupUserAttributes(visibleAttributes, bots).flatMap((group) => [group, ...group.rows])
    : visibleAttributes;
  const AttributeHeading = bots ? "h4" : "h3";

  const submitNew = async () => {
    if (!keyName.trim()) {
      setFormError("Key is required.");
      return;
    }
    try {
      const parsedConfidence = Number(confidence);
      if (!Number.isFinite(parsedConfidence) || parsedConfidence < 0 || parsedConfidence > 1) {
        throw new Error("Confidence must be between 0 and 1.");
      }
      await onAdd({
        category: category.trim() || "fact",
        key: keyName.trim(),
        value: parseValue(value),
        confidence: parsedConfidence,
      });
      setKeyName("");
      setValue("");
      setFormError(null);
      setAddOpen(false);
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "Could not save attribute.");
    }
  };

  const submitEdit = async (id: number) => {
    try {
      await onUpdate(id, parseValue(editValue));
      setEditingId(null);
      setEditValue("");
      setFormError(null);
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "Could not update attribute.");
    }
  };

  return (
    <section className="tools-emphasis-panel overflow-hidden rounded-2xl border border-white/10 bg-black/20">
      <div className="@container border-b border-white/10 p-4 @sm:p-5">
        <div className="flex flex-col gap-3 @[60rem]:flex-row @[60rem]:items-center">
          <div className="min-w-0 flex-1">
            <h2 className="text-reading font-semibold text-white">Attributes</h2>
            <p className="mt-0.5 text-body text-white/45">{attributes.length} structured facts and preferences</p>
          </div>
          <div className="grid grid-cols-1 gap-2 @sm:grid-cols-[minmax(0,1fr)_auto] @[30rem]:grid-cols-[minmax(0,1fr)_160px_auto] @[60rem]:w-[620px]">
            <label className="relative block @sm:col-span-2 @[30rem]:col-span-1">
              <span className="sr-only">Search attributes</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/35" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search attributes"
                className="h-11 w-full rounded-xl border border-white/12 bg-white/[0.045] pl-9 pr-3 text-reading text-white placeholder:text-white/28 focus:border-cyan-300/45 focus:outline-none focus:ring-2 focus:ring-cyan-300/25"
              />
            </label>
            <label className="relative block">
              <span className="sr-only">Sort attributes</span>
              <select
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as SortMode)}
                className="h-11 w-full appearance-none rounded-xl border border-white/12 bg-slate-950/60 px-3 pr-8 text-body text-white/75 focus:border-cyan-300/45 focus:outline-none focus:ring-2 focus:ring-cyan-300/25"
              >
                <option value="updated">Recently updated</option>
                <option value="category">Category</option>
                <option value="key">Key</option>
                <option value="confidence">Confidence</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-white/35" />
            </label>
            {!readOnly && <button
              type="button"
              onClick={() => setAddOpen((current) => !current)}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-violet-300/25 bg-violet-400/12 px-3 text-body font-semibold text-violet-100 hover:bg-violet-400/20 focus:outline-none focus:ring-2 focus:ring-violet-300/60"
            >
              {addOpen ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {addOpen ? "Cancel" : "Add attribute"}
            </button>}
          </div>
        </div>
      </div>

      {addOpen && (
        <div className="border-b border-white/10 bg-white/[0.025] p-4 @sm:p-5">
          <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-body font-medium text-white/70">Category</span>
              <input value={category} onChange={(event) => setCategory(event.target.value)} className="h-11 w-full rounded-xl border border-white/12 bg-slate-950/45 px-3 text-reading text-white focus:border-cyan-300/45 focus:outline-none focus:ring-2 focus:ring-cyan-300/25" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-body font-medium text-white/70">Key</span>
              <input value={keyName} onChange={(event) => setKeyName(event.target.value)} className="h-11 w-full rounded-xl border border-white/12 bg-slate-950/45 px-3 text-reading text-white focus:border-cyan-300/45 focus:outline-none focus:ring-2 focus:ring-cyan-300/25" />
            </label>
            <label className="block @sm:col-span-2">
              <span className="mb-1.5 block text-body font-medium text-white/70">Value</span>
              <Textarea autoGrow minRows={3} maxRows={8} value={value} onChange={(event) => setValue(event.target.value)} placeholder="Text, JSON object, or JSON array" className="!rounded-xl !border-white/12 !bg-slate-950/45 !text-reading font-mono" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-body font-medium text-white/70">Confidence</span>
              <input type="number" min="0" max="1" step="0.05" value={confidence} onChange={(event) => setConfidence(event.target.value)} className="h-11 w-full rounded-xl border border-white/12 bg-slate-950/45 px-3 text-reading text-white focus:border-cyan-300/45 focus:outline-none focus:ring-2 focus:ring-cyan-300/25" />
            </label>
            <div className="flex items-end">
              <button type="button" onClick={() => void submitNew()} disabled={saving} className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-cyan-300/30 bg-cyan-400/15 px-4 text-body font-semibold text-cyan-100 hover:bg-cyan-400/22 focus:outline-none focus:ring-2 focus:ring-cyan-300/60 disabled:opacity-45 @sm:w-auto">
                Save attribute
              </button>
            </div>
          </div>
        </div>
      )}

      {formError && <Notice tone="error" className="mx-4 mt-4 @sm:mx-5">{formError}</Notice>}

      <div className="grid grid-cols-1 gap-3 p-4 @sm:p-5 xl:grid-cols-2">
        {items.map((attribute) => {
          if ("rows" in attribute) {
            return <h3 key={attribute.key} className="col-span-full pt-2 text-reading font-semibold text-white [overflow-wrap:anywhere] first:pt-0">{attribute.label}</h3>;
          }
          const id = attribute.id;
          const editing = editingId === id;
          const confirming = confirmDeleteId === id;
          return (
            <article key={id ?? `${attribute.category}:${attribute.key}`} className="min-w-0 rounded-2xl border border-white/10 bg-white/[0.035] p-4">
              <div className="flex min-w-0 items-start gap-3">
                <div className="min-w-0 flex-1">
                  <span className="inline-flex rounded-full border border-white/10 bg-white/[0.06] px-2 py-0.5 text-caption font-semibold uppercase tracking-wide text-white/50">{attribute.category}</span>
                  <AttributeHeading className="mt-2 break-words text-reading font-semibold text-white/88">{attribute.key}</AttributeHeading>
                </div>
                {typeof id === "number" && !editing && !readOnly && (
                  <div className="flex shrink-0 gap-2">
                    <button type="button" onClick={() => { setEditingId(id); setEditValue(stringifyValue(attribute.value)); setConfirmDeleteId(null); }} className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 text-white/50 hover:bg-white/8 hover:text-white focus:outline-none focus:ring-2 focus:ring-cyan-300/60" aria-label={`Edit ${attribute.key}`}><Pencil className="h-4 w-4" /></button>
                    <button type="button" onClick={(event) => busyClick(event, () => { setConfirmDeleteId(confirming ? null : id); return confirming && runAttributeDelete(onDelete, id, setFormError); })} className={`flex h-11 min-w-11 items-center justify-center rounded-xl border px-3 text-body font-medium focus:outline-none focus:ring-2 focus:ring-red-300/60 ${confirming ? "border-red-300/40 bg-red-500/20 text-red-100" : "border-white/10 text-white/50 hover:bg-red-500/12 hover:text-red-200"}`} aria-label={confirming ? `Confirm delete ${attribute.key}` : `Delete ${attribute.key}`}>
                      <Trash2 className="h-4 w-4" />{confirming && <span className="ml-2">Confirm</span>}
                    </button>
                  </div>
                )}
              </div>
              {editing && typeof id === "number" ? (
                <div className="mt-3 space-y-3">
                  <Textarea autoGrow minRows={4} maxRows={10} value={editValue} onChange={(event) => setEditValue(event.target.value)} className="!rounded-xl !border-white/12 !bg-slate-950/45 !text-reading font-mono" />
                  <div className="flex gap-2">
                    <button type="button" onClick={() => void submitEdit(id)} disabled={saving} className="min-h-11 rounded-xl border border-cyan-300/30 bg-cyan-400/15 px-4 text-body font-semibold text-cyan-100 disabled:opacity-45">Save</button>
                    <button type="button" onClick={() => { setEditingId(null); setEditValue(""); }} className="min-h-11 rounded-xl border border-white/10 px-4 text-body text-white/65 hover:bg-white/8">Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 max-h-40 overflow-y-auto rounded-xl border border-white/8 bg-slate-950/35 p-3 text-body text-white/72">
                  <JsonTree value={attribute.value} collapsed={1} />
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-caption text-white/38">
                <span>Confidence {attribute.confidence ?? "—"}</span>
                <span>{attribute.source || "unknown source"}</span>
                {attribute.updated_at && <span>{new Date(attribute.updated_at).toLocaleDateString()}</span>}
              </div>
            </article>
          );
        })}
        {!visibleAttributes.length && <p className="p-6 text-center text-body text-white/45 xl:col-span-2">{attributes.length ? "No attributes match that search." : "No attributes yet."}</p>}
      </div>
    </section>
  );
}
