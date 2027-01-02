import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, EditorDialog, Notice } from "@/lib/ui";
import SchemaParametersEditor, { ParameterValues, SchemaField } from "./SchemaParametersEditor";
import {
  buildJobPatch, createDraft, intervalSchema, JobSaveError, parseField, saveJobConfiguration,
  type JobConfigurationValue, type JobPatch,
} from "./jobConfigurationDraft";

const EFFECTS_HELP = "Enabling resumes after the configured interval. Changing the interval schedules the next run from the save time. Parameter changes apply to the next run, not a run already in progress.";

/**
 * `actions` share the edit button's row, right-aligned on wider screens (TASK-1406).
 * `readOnly` drops the edit button, for someone who can't change jobs.
 */
export default function JobConfiguration({ job, actions, readOnly = false }: { job: JobConfigurationValue; actions?: ReactNode; readOnly?: boolean }) {
  // Keep the edit baseline stable during background polling; cancel/reopen picks up fresh data.
  const [editing, setEditing] = useState<JobConfigurationValue | null>(null);
  const [saved, setSaved] = useState(false);
  const closeEditor = () => setEditing(null);
  return (
    <section className="mt-4 min-w-0 space-y-3 border-t border-[var(--border-default)] pt-4" aria-label="Job configuration">
      {job.configuration_error ? (
        <Notice tone="error" live={false}>
          Configuration error: {job.configuration_error}
        </Notice>
      ) : null}
      {job.parameter_schema ? (
        <>
          <h4 className="text-body font-semibold text-[var(--text-primary)]">Effective parameters</h4>
          {job.parameters ? <ParameterValues values={job.parameters} /> : (
            <p className="text-body text-[var(--text-secondary)]">No validated parameters available.{readOnly ? "" : " You can pause or change cadence independently, or edit individual parameters to repair the configuration."}</p>
          )}
        </>
      ) : (
        <p className="text-body text-[var(--text-secondary)]">
          No per-job parameters yet.{readOnly ? "" : " This job keeps its legacy configuration and behavior; only enablement and cadence can be edited here."}
        </p>
      )}
      {saved ? <p role="status" className="text-body text-emerald-200">Job settings saved. Changes apply to future runs.</p> : null}
      <div className="flex flex-wrap gap-2 sm:justify-end">
        {readOnly ? null : <Button data-edit-job variant="secondary" size="md" className="min-h-11 flex-1 sm:flex-none"
          onClick={() => { setSaved(false); setEditing(structuredClone(job)); }} aria-haspopup="dialog" aria-expanded={!!editing}>
          Edit job settings
        </Button>}
        {actions}
      </div>
      {editing ? <JobConfigurationForm job={editing} onCancel={closeEditor} onSaved={() => { closeEditor(); setSaved(true); }} /> : null}
    </section>
  );
}

function JobConfigurationForm({ job, onCancel, onSaved }: {
  job: JobConfigurationValue;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const saving = useRef(false);
  const dismissalOrigin = useRef<HTMLElement | null>(null);
  const id = useId();
  const [draft, setDraft] = useState(() => createDraft(job));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Local containment for this editor; reuse the shared shell's portal, Escape
  // stack and trigger-focus return without changing other overlay consumers.
  useEffect(() => {
    const dialog = formRef.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const containTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented) return;
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]'))
        .filter((element) => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[hidden], [inert]")
          && getComputedStyle(element).display !== "none" && getComputedStyle(element).visibility !== "hidden");
      const first = controls[0], last = controls.at(-1);
      if (!first || (event.shiftKey ? document.activeElement === first : document.activeElement === last)
        || document.activeElement === dialog) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
        if (!first) dialog.focus();
      }
    };
    dialog.addEventListener("keydown", containTab);
    return () => dialog.removeEventListener("keydown", containTab);
  }, []);
  useEffect(() => {
    if (confirmDiscard) document.getElementById(`${id}-keep-editing`)?.focus();
  }, [confirmDiscard, id]);
  const mutation = useMutation({
    mutationFn: (patch: JobPatch) => saveJobConfiguration(job.id, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings-automation", "jobs"] });
      onSaved();
    },
    onError: (error) => {
      saving.current = false;
      if (error instanceof JobSaveError) setErrors(error.fields);
    },
  });
  // Focus after the failure has rendered: onError runs before the mutation's
  // error state commits, so a frame queued there could find no error message.
  useEffect(() => {
    if (!mutation.isError) return;
    const target = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?? formRef.current?.querySelector<HTMLElement>('[data-save-error]');
    target?.focus();
  }, [mutation.isError, mutation.error]);
  const clearError = (key: string) => {
    setErrors((current) => { const next = { ...current }; delete next[key]; return next; });
    mutation.reset();
  };
  const validateField = (key: string, raw: string) => {
    const schema = key === "interval_minutes" ? intervalSchema : job.parameter_schema?.properties?.[key.slice("parameters.".length)];
    if (!schema) return;
    const parsed = parseField(schema, raw);
    setErrors((current) => {
      const next = { ...current };
      if (parsed.error) next[key] = parsed.error;
      else delete next[key];
      return next;
    });
  };
  const candidate = buildJobPatch(job, draft);
  const hasChanges = Object.keys(candidate.patch).length > 0 || Object.keys(candidate.errors).length > 0;
  const resumeEditing = () => {
    setConfirmDiscard(false);
    if (dismissalOrigin.current?.isConnected) dismissalOrigin.current.focus();
  };
  const discardDraft = () => { if (!saving.current) onCancel(); };
  const requestClose = () => {
    if (saving.current) return;
    if (confirmDiscard) { resumeEditing(); return; }
    if (hasChanges) {
      dismissalOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setConfirmDiscard(true);
    } else onCancel();
  };
  return (
    <EditorDialog label={`Edit job settings: ${job.id}`} size={job.parameter_schema ? "editor" : "form"}
      onClose={requestClose} closeDisabled={mutation.isPending}
      header={<>
        <div className="min-w-0 flex-1">
          <h2 className="text-title font-semibold text-[var(--text-primary)]">Edit job settings</h2>
          <p className="break-words text-body text-[var(--text-secondary)]">{job.id}</p>
        </div>
        <Button type="button" variant="secondary" size="lg" className="min-h-11 min-w-11 shrink-0"
          aria-label="Close job settings" disabled={mutation.isPending} onClick={requestClose}>Close</Button>
      </>}
      footer={confirmDiscard ? <>
        <p id={`${id}-discard`} role="alert" className="w-full text-body text-amber-200">Discard unsaved job settings?</p>
        <Button id={`${id}-keep-editing`} type="button" variant="secondary" size="lg" className="min-h-11"
          onClick={resumeEditing}>Keep editing</Button>
        <Button type="button" variant="danger" size="lg" className="min-h-11" onClick={discardDraft}>Discard changes</Button>
      </> : <>
        <Button type="submit" form={id} variant="primary" size="lg" className="min-h-11"
          disabled={mutation.isPending || (!hasChanges && !Object.keys(errors).length)}>
          {mutation.isPending ? "Saving…" : "Save changes"}
        </Button>
        <Button type="button" variant="secondary" size="lg" className="min-h-11" disabled={mutation.isPending} onClick={discardDraft}>Cancel</Button>
      </>}>
    <form id={id} ref={formRef} noValidate aria-label="Edit job settings" aria-busy={mutation.isPending} className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving.current || confirmDiscard) return;
        const result = buildJobPatch(job, draft);
        setErrors(result.errors);
        if (Object.keys(result.errors).length) {
          requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
          return;
        }
        if (Object.keys(result.patch).length) {
          saving.current = true;
          mutation.mutate(result.patch);
        }
      }}>
      <p className="text-body leading-relaxed text-[var(--text-secondary)]">{EFFECTS_HELP}</p>
      <label htmlFor={`${id}-enabled`} className="flex min-h-11 cursor-pointer items-center gap-3 text-reading text-[var(--text-primary)]">
        <input id={`${id}-enabled`} name="enabled" type="checkbox" checked={draft.enabled} disabled={mutation.isPending} autoFocus
          aria-invalid={!!errors.enabled} aria-describedby={errors.enabled ? `${id}-enabled-error` : undefined}
          className="h-5 w-5 accent-cyan-400 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-300"
          onChange={(event) => { setDraft({ ...draft, enabled: event.target.checked }); clearError("enabled"); }} />
        Enabled
      </label>
      {errors.enabled ? <p id={`${id}-enabled-error`} role="alert" className="text-body text-red-200">{errors.enabled}</p> : null}
      <SchemaField name="interval_minutes" schema={intervalSchema} value={draft.interval} error={errors.interval_minutes} required disabled={mutation.isPending}
        onChange={(interval) => { setDraft({ ...draft, interval }); clearError("interval_minutes"); }}
        onBlur={() => validateField("interval_minutes", draft.interval)} />
      {job.parameter_schema ? (
        <fieldset disabled={mutation.isPending} className="min-w-0 space-y-3">
          <legend className="mb-3 text-body font-semibold text-[var(--text-primary)]">Parameters</legend>
          {!job.parameters ? <p className="text-body text-amber-200">Stored values are unvalidated; missing values show default previews. Only parameters you change are submitted. Pausing or changing cadence does not repair or replace parameters.</p> : null}
          <SchemaParametersEditor schema={job.parameter_schema} values={draft.parameters} errors={errors} disabled={mutation.isPending}
            onChange={(key, value) => {
              setDraft({ ...draft, parameters: { ...draft.parameters, [key]: value } });
              clearError(`parameters.${key}`);
            }}
            onBlur={(key) => validateField(`parameters.${key}`, draft.parameters[key] ?? "")} />
        </fieldset>
      ) : null}
      {mutation.isError ? <Notice tone="error" tabIndex={-1} data-save-error className="focus:outline-2 focus:outline-red-300">
        {mutation.error.message || "Could not save job settings."}
      </Notice> : null}
    </form>
    </EditorDialog>
  );
}
