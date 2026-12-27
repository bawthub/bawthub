"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { useState, type FormEvent } from "react";
import { ChevronDown, GitBranch, Plus } from "lucide-react";
import clsx from "clsx";
import type { SkillChanges, SkillSource, SourceCheck } from "@/app/tools/skills/api";
import { useSkillSources, useSkillSourceWrites } from "@/app/tools/skills/useSkills";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { PaneLoadError, PaneMessage, errorText } from "./PaneMessage";

const short = (revision: string | null) => (revision ? revision.slice(0, 7) : "—");
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Header count by kind: Git repositories and signed release (archive) sources. */
export function sourceSummary(list: Pick<SkillSource, "kind">[]): string {
  const git = list.filter((source) => source.kind === "git").length;
  const releases = list.length - git;
  const parts = [git && plural(git, "Git source"), releases && plural(releases, "release source")].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No sources";
}
const BUTTON = "min-h-9 rounded-lg border border-white/10 px-3 text-label text-white/80 hover:bg-white/[0.06] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";
const INPUT = "min-h-9 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-body text-white placeholder:text-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";

/** Added/changed/removed skill names from a check, update or rollback. */
function ChangeList({ changes }: { changes: SkillChanges }) {
  const parts = ([
    ["added", "text-emerald-200/85"], ["changed", "text-sky-200/85"], ["removed", "text-rose-200/85"],
  ] as const).filter(([key]) => changes[key].length);
  if (!parts.length) return <p className="text-caption text-white/50">No skill changes.</p>;
  return (
    <ul className="space-y-0.5 text-caption">
      {parts.map(([key, tone]) => (
        <li key={key} className={tone}><span className="capitalize">{key}</span>: {changes[key].join(", ")}</li>
      ))}
    </ul>
  );
}

function SourceRow({ source, readOnly, writes }: { source: SkillSource; readOnly: boolean; writes: ReturnType<typeof useSkillSourceWrites> }) {
  const [check, setCheck] = useState<SourceCheck | null>(null);
  const [result, setResult] = useState<SkillChanges | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = [writes.check, writes.update, writes.rollback, writes.remove].some((m) => m.isPending && m.variables === source.id);
  const run = async <T,>(action: () => Promise<T>, done: (value: T) => void) => {
    setProblem(null);
    try { done(await action()); } catch (error) { setProblem(errorText(error)); }
  };
  const pending = check && check.latest_revision !== source.active_revision ? check : null;
  const where = [source.ref, source.subdir].filter(Boolean).join(" · ");
  return (
    <li className="space-y-2 border-t border-white/[0.06] px-4 py-3 first:border-t-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-body font-medium text-white/90">
            {source.label}
            {source.builtin && <span className="ml-2 rounded bg-white/[0.06] px-1.5 py-0.5 text-caption text-white/60">Default</span>}
            {source.pending && (
              <span className="ml-2 rounded bg-amber-400/15 px-1.5 py-0.5 text-caption text-amber-200"
                title="Saved but not loaded into the skill store yet. The store retries on restart or the next source change.">Not applied yet</span>
            )}
            {source.update_available && <span className="ml-2 rounded bg-sky-400/15 px-1.5 py-0.5 text-caption text-sky-200">Update available</span>}
          </p>
          <p className="truncate text-caption text-white/50" title={source.url}>{source.url}{where && ` (${where})`}</p>
          <p className="text-caption text-white/50">
            {source.skills.length} skill{source.skills.length === 1 ? "" : "s"} at <code className="text-white/70">{short(source.active_revision)}</code>
            {source.pending && <> · revision in use by the store: <code className="text-white/70">{source.effective_revision ? short(source.effective_revision) : "none"}</code></>}
            {source.shadowed.length > 0 && ` · ${source.shadowed.length} overridden`}
          </p>
        </div>
        {!readOnly && <div className="flex flex-wrap gap-2">
          <button type="button" className={BUTTON} disabled={busy}
            onClick={() => run(() => writes.check.mutateAsync(source.id), (value) => { setCheck(value); setResult(null); })}>
            {writes.check.isPending && writes.check.variables === source.id ? "Checking…" : "Check"}
          </button>
          {source.previous_revision && (
            <button type="button" className={BUTTON} disabled={busy}
              onClick={() => run(() => writes.rollback.mutateAsync(source.id), (value) => { setCheck(null); setResult(value.changes); })}>
              Roll back to {short(source.previous_revision)}
            </button>
          )}
          {!source.builtin && (
            <button type="button" className={clsx(BUTTON, "text-rose-200/85")} disabled={busy}
              onClick={async () => {
                if (!(await confirmAction({
                  title: `Remove ${source.label} from the skill store?`,
                  description: "Existing assignments stay.",
                  confirmLabel: "Remove source",
                }))) return;
                void run(() => writes.remove.mutateAsync(source.id), () => undefined);
              }}>
              Remove
            </button>
          )}
        </div>}
      </div>
      {source.last_error && !problem && <p className="text-caption text-amber-200/80">Last refresh failed: {source.last_error}</p>}
      {problem && <p role="alert" className="text-caption text-rose-200/85">{problem}</p>}
      {check && !pending && <p className="text-caption text-white/50">Up to date at {short(check.latest_revision)}.</p>}
      {pending && (
        <div className="space-y-2 rounded-lg bg-white/[0.03] p-3">
          <p className="text-caption text-white/70">{short(pending.active_revision)} → {short(pending.latest_revision)}</p>
          <ChangeList changes={pending.changes} />
          {pending.collisions.length > 0 && (
            <p className="text-caption text-rose-200/85">Another source already provides {pending.collisions.join(", ")}; resolve that before updating.</p>
          )}
          <button type="button" className={BUTTON} disabled={busy || pending.collisions.length > 0}
            onClick={() => run(() => writes.update.mutateAsync({ id: source.id, revision: pending.latest_revision }), (value) => { setCheck(null); setResult(value.changes); })}>
            {writes.update.isPending && writes.update.variables?.id === source.id ? "Updating…" : `Update to ${short(pending.latest_revision)}`}
          </button>
        </div>
      )}
      {result && (
        <div className="space-y-1">
          <ChangeList changes={result} />
          <p className="text-caption text-white/50">Stored revision updated. Bots use imported skills only if this deployment is configured to load them.</p>
        </div>
      )}
    </li>
  );
}

function AddSource({ writes, onDone }: { writes: ReturnType<typeof useSkillSourceWrites>; onDone: () => void }) {
  const [form, setForm] = useState({ label: "", url: "", ref: "", subdir: "", github: false });
  const [problem, setProblem] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (value: string | boolean) => setForm((prev) => ({ ...prev, [key]: value }));
  // Added from this form; leaving the page with something typed asks first.
  useSaveSection({ dirty: [form.label, form.url, form.ref, form.subdir].some((text) => text.trim()), discard: onDone });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      await writes.add.mutateAsync({
        label: form.label.trim(), url: form.url.trim(), ref: form.ref.trim() || null,
        subdir: form.subdir.trim() || null, credential: form.github ? "github" : "none",
      });
      onDone();
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <form onSubmit={submit} className="grid gap-2 border-t border-white/[0.06] px-4 py-3 @[32rem]:grid-cols-2">
      <input className={INPUT} required placeholder="Name" aria-label="Source name" value={form.label} onChange={(e) => set("label")(e.target.value)} />
      <input className={INPUT} required placeholder="https://github.com/org/skills.git" aria-label="Git URL" value={form.url} onChange={(e) => set("url")(e.target.value)} />
      <input className={INPUT} placeholder="Branch or tag (default branch)" aria-label="Branch or tag" value={form.ref} onChange={(e) => set("ref")(e.target.value)} />
      <input className={INPUT} placeholder="Folder with skills (repo root)" aria-label="Skills folder" value={form.subdir} onChange={(e) => set("subdir")(e.target.value)} />
      <label className="flex min-h-9 items-center gap-2 text-label text-white/70 @[32rem]:col-span-2">
        <input type="checkbox" checked={form.github} onChange={(e) => set("github")(e.target.checked)} />
        Private GitHub repo: use the connected GitHub account
      </label>
      {problem && <p role="alert" className="text-caption text-rose-200/85 @[32rem]:col-span-2">{problem}</p>}
      <div className="flex gap-2 @[32rem]:col-span-2">
        <button type="submit" className={BUTTON} disabled={writes.add.isPending}>{writes.add.isPending ? "Fetching…" : "Add source"}</button>
        <button type="button" className={BUTTON} onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

/** Where the skills come from: Git sources, each updated on its own, plus the built-in bundle. */
export function SkillSources() {
  const isAdmin = useIsAdmin();
  const sources = useSkillSources();
  const writes = useSkillSourceWrites();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const list = sources.data?.sources ?? [];
  const updates = list.filter((source) => source.update_available).length;
  return (
    <section aria-label="Skill sources" className="mb-3 rounded-xl border border-white/[0.07] bg-white/[0.02]">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center gap-2 px-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
        <GitBranch className="h-4 w-4 text-white/50" aria-hidden />
        <span className="text-body font-medium text-white/85">Sources</span>
        <span className="text-caption text-white/50">
          {sources.data ? sourceSummary(list) : sources.error ? "Couldn't load" : "…"}
          {updates > 0 && ` · ${updates} update${updates === 1 ? "" : "s"} available`}
        </span>
        <ChevronDown className={clsx("ml-auto h-4 w-4 text-white/50 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div className="border-t border-white/[0.06]">
          {sources.error && <PaneLoadError what="Can't load sources" query={sources} />}
          {!sources.error && !sources.isLoading && !list.length && (
            <PaneMessage>No Git sources yet.{isAdmin && " Add one to manage its revisions here."}</PaneMessage>
          )}
          <ul>{list.map((source) => <SourceRow key={source.id} source={source} readOnly={!isAdmin} writes={writes} />)}</ul>
          {sources.data?.pending_removals?.map((gone) => (
            <p key={gone.id} className="border-t border-white/[0.06] px-4 py-2 text-caption text-amber-200">
              Removed {gone.id}, but {gone.skills.length} of its skill{gone.skills.length === 1 ? " is" : "s are"} still loaded in the skill store until restart or the next source change.
            </p>
          ))}
          {sources.data && sources.data.bundled.length > 0 && (
            <p className="border-t border-white/[0.06] px-4 py-2 text-caption text-white/50">
              Built-in bundle: {sources.data.bundled.length} skill{sources.data.bundled.length === 1 ? "" : "s"} no source overrides.
            </p>
          )}
          {!isAdmin ? null : adding ? <AddSource writes={writes} onDone={() => setAdding(false)} /> : (
            <div className="border-t border-white/[0.06] px-4 py-2">
              <button type="button" className={clsx(BUTTON, "inline-flex items-center gap-1.5")} onClick={() => setAdding(true)}>
                <Plus className="h-4 w-4" aria-hidden /> Add Git source
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
