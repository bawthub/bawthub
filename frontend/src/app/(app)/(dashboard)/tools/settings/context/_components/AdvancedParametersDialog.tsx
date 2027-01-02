"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button, EditorDialog, useCloseEditor } from "@/lib/ui";
import { formatContextValue, objectProblem, storedObject, type ContextKeyMeta, type ResolvedSetting } from "../_lib/contextModel";

/** Every field of an object setting, as JSON. The page shows only its everyday field. */
export default function AdvancedParametersDialog({ title, meta, setting, registryDefault, busy, error, onSave, onClose }: {
  title: string;
  meta: ContextKeyMeta;
  setting: ResolvedSetting | undefined;
  registryDefault: unknown;
  busy: boolean;
  error: string | null;
  /** Resolves true once saved. */
  onSave: (value: unknown) => Promise<boolean>;
  onClose: () => void;
}) {
  const [initial] = useState(() => JSON.stringify(storedObject(setting), null, 2));
  const [draft, setDraft] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);

  const close = useCloseEditor(draft !== initial, onClose);

  const submit = async () => {
    if (draft === initial) return onClose();
    let next: unknown;
    try {
      next = JSON.parse(draft);
    } catch {
      return setProblem("This isn't valid JSON. Check the quotes, commas and brackets.");
    }
    const invalid = objectProblem(meta, next);
    if (invalid) return setProblem(invalid);
    if (await onSave(next)) onClose();
  };

  const message = problem ?? error;
  return (
    <EditorDialog label={title} size="form" onClose={close} closeDisabled={busy}
      header={<>
        <h2 className="min-w-0 flex-1 text-body font-semibold text-white">{title}</h2>
        <button type="button" aria-label="Close" onClick={close} disabled={busy}
          className="flex h-11 w-11 items-center justify-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white">
          <X className="h-4 w-4" />
        </button>
      </>}
      footer={<div className="ml-auto flex gap-2">
        <Button variant="secondary" size="lg" onClick={close} disabled={busy}>Cancel</Button>
        <Button variant="primary" size="lg" onClick={() => void submit()} loading={busy}>Save</Button>
      </div>}
    >
      <div className="w-[calc(100vw-4rem)] max-w-full space-y-3">
        <p className="text-body text-white/75">
          Changing the minimum message count on the page keeps everything here. Anything you leave out uses its built-in default.
        </p>
        <textarea aria-label="Job parameters as JSON" spellCheck={false} value={draft} disabled={busy}
          rows={Math.min(Math.max(draft.split("\n").length, 6), 16)}
          onChange={(e) => { setDraft(e.target.value); setProblem(null); }}
          className="w-full resize-y rounded-lg border border-white/15 bg-slate-800/80 px-3 py-2 font-mono text-body text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300" />
        {message ? <p role="alert" className="text-body text-red-300">{message}</p> : null}
        {registryDefault && typeof registryDefault === "object" ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption text-white/65">
            <dt className="col-span-2 font-medium text-white/80">Built-in defaults</dt>
            {Object.entries(registryDefault).map(([name, value]) => (
              <div key={name} className="contents"><dt className="font-mono">{name}</dt><dd className="font-mono">{value === null ? "not set" : formatContextValue(value)}</dd></div>
            ))}
          </dl>
        ) : null}
      </div>
    </EditorDialog>
  );
}
