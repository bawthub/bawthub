"use client";

import { useId, useState } from "react";
import type { TaskImageEdit } from "@/app/tasks/taskImageEdit";
import { MAX_IMAGE_CAPTION, type ImageGroupKey, type ImageLabel, type ImageLabelChange } from "@/lib/taskImageLabels";
import { EditorDialog } from "@/lib/ui/EditorDialog";
import { useKeepTextWhenDeleted } from "@/lib/unsavedText";

const CATEGORIES: { key: ImageGroupKey; label: string }[] = [
  { key: "requirement", label: "Requirement" },
  { key: "result", label: "Result" },
  { key: "history", label: "History" },
  { key: "unsorted", label: "Unsorted" },
];

const BUTTON = "min-h-11 rounded-lg border px-3 text-body transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:opacity-50";
const NEUTRAL = `${BUTTON} border-white/15 text-white/80 hover:bg-white/10`;
const DANGER = `${BUTTON} border-red-400/40 text-red-200 hover:bg-red-500/15`;
const FIELD = "mt-1 block min-h-11 w-full rounded-lg border border-white/15 bg-slate-950 px-3 text-base text-white focus-visible:outline-2 focus-visible:outline-sky-300";

export default function TaskAttachmentEditor({ url, label, onEdit, onClose }: {
  url: string;
  label?: ImageLabel;
  onEdit: (edit: TaskImageEdit) => boolean | Promise<boolean>;
  onClose: () => void;
}) {
  const formId = useId();
  const [role, setRole] = useState<ImageGroupKey | null>(null);
  const [caption, setCaption] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentRole = label?.role ?? "unsorted";
  const currentCaption = label?.caption ?? "";

  // Untouched fields track live props and are never sent back with another change.
  const change: ImageLabelChange = {};
  if (role !== null && role !== currentRole) change.role = role === "unsorted" ? null : role;
  if (caption !== null && caption.trim() !== currentCaption) change.caption = caption.trim() || null;
  const changed = change.role !== undefined || change.caption !== undefined;
  useKeepTextWhenDeleted(change.caption ?? "");

  async function submit(edit: TaskImageEdit) {
    if (saving) return;
    setSaving(true);
    setError(null);
    const saved = await Promise.resolve().then(() => onEdit(edit)).catch(() => false);
    setSaving(false);
    if (saved) onClose();
    else setError(edit.remove ? "Couldn't remove this attachment. Try again." : "Couldn't save this attachment. Try again.");
  }

  return (
    <EditorDialog
      label={confirmRemove ? "Remove attachment" : "Edit attachment"}
      size="compact"
      onClose={onClose}
      closeDisabled={saving}
      header={<>
        <img src={url} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
        <h2 className="text-base font-semibold">{confirmRemove ? "Remove attachment?" : "Edit attachment"}</h2>
      </>}
      footer={confirmRemove ? <>
        <button type="button" className={NEUTRAL} disabled={saving} onClick={() => { setConfirmRemove(false); setError(null); }}>Back</button>
        <button type="button" className={`${DANGER} ml-auto`} disabled={saving} onClick={() => void submit({ remove: [url] })}>
          {saving ? "Removing…" : "Remove from task"}
        </button>
      </> : <>
        <button type="button" className={DANGER} disabled={saving} onClick={() => { setConfirmRemove(true); setError(null); }}>Remove…</button>
        <button type="button" className={`${NEUTRAL} ml-auto`} disabled={saving} onClick={onClose}>Cancel</button>
        <button type="submit" form={formId} className={`${BUTTON} border-sky-400/40 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30`} disabled={saving || !changed}>
          {saving ? "Saving…" : "Save"}
        </button>
      </>}
    >
      {confirmRemove ? (
        <p className="text-body text-white/80">This removes the image from this task only. Other attachments stay as they are.</p>
      ) : (
        <form id={formId} className="w-[min(26rem,75vw)] max-w-full" onSubmit={(event) => {
          event.preventDefault();
          if (changed) void submit({ labels: { [url]: change } });
        }}>
          <fieldset disabled={saving} className="space-y-4">
            <label className="block text-body font-medium">
              Category
              <select value={role ?? currentRole} onChange={(event) => setRole(event.target.value as ImageGroupKey)} className={FIELD}>
                {CATEGORIES.map(({ key, label: name }) => <option key={key} value={key}>{name}</option>)}
              </select>
            </label>
            <label className="block text-body font-medium">
              Caption
              <input type="text" value={caption ?? currentCaption} maxLength={MAX_IMAGE_CAPTION} onChange={(event) => setCaption(event.target.value)} className={FIELD} />
            </label>
          </fieldset>
        </form>
      )}
      {error && <p role="alert" className="mt-3 text-body text-red-200">{error}</p>}
    </EditorDialog>
  );
}
