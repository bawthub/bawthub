"use client";

import { useEffect, useState } from "react";
import { Eraser, Trash2 } from "lucide-react";
import { PopupShell } from "@/lib/ui/PopupShell";
import {
  confirmPurge, purgeRefusal, startPreviewObservation,
  type BotPurgePreview, type PreviewObservation, type PurgeReceipt, type PurgeRefusal, type PurgeScope,
} from "../_lib/purgePreview";

const button = "min-h-11 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-body text-white/90 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-50";
const danger = "inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-lg border border-red-400/40 bg-red-500/25 px-3 py-2 text-body font-medium text-red-100 hover:bg-red-500/35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-300 disabled:cursor-not-allowed disabled:opacity-50";

const GROUPS = [
  { key: "deleted", label: "Will be deleted", note: "Removed together in one step. If anything here changes before you confirm, nothing is deleted and the preview refreshes." },
  { key: "retained", label: "Kept", note: "Records left in place, such as audit history and messages exchanged with other bots." },
  { key: "unknown", label: "Not checked", note: "Stores this preview can't count, such as media files, backups and other services. They are not touched. Not checked never means zero." },
] as const;

export function PurgePreviewReport({ preview }: { preview: BotPurgePreview }) {
  return (
    <div className="min-w-0 space-y-5">
      <p className="text-reading leading-relaxed text-white/80 [overflow-wrap:anywhere]">
        {preview.scope === "delete_profile_and_purge_data"
          ? <>Deletes the bot <code>{preview.slug}</code>, its tags and the data below. This can't be undone.</>
          : <>Deletes the data below and keeps the bot <code>{preview.slug}</code>. This can't be undone.</>}
        {" "}Counts can overlap, so don&apos;t add them up.
      </p>
      {preview.storage_ownership.status !== "observed_unique" && (
        <p role="note" className="rounded-xl border border-amber-300/30 bg-amber-400/10 p-3 text-body leading-relaxed text-amber-100">
          This bot&apos;s message storage can&apos;t be tied to it alone ({preview.storage_ownership.status.replaceAll("_", " ")}). {preview.storage_ownership.reason}
        </p>
      )}
      {GROUPS.map((group) => {
        const rows = preview.inventory.filter((row) => row.disposition === group.key);
        return (
          <section key={group.key} aria-label={group.label} className="min-w-0 space-y-2">
            <h3 className="text-reading font-semibold text-white">{group.label}</h3>
            <p className="text-body leading-relaxed text-white/70">{group.note}</p>
            {rows.length === 0 && <p className="text-body text-white/60">Nothing in this group.</p>}
            {rows.length > 0 && (
              <ul className="min-w-0 divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-white/[0.03]">
                {rows.map((row) => (
                  <li key={row.key} aria-label={row.key} className="min-w-0 px-3 py-2">
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <span className="min-w-0 break-words font-mono text-body text-white/90">{row.key}</span>
                      <span className="shrink-0 font-mono text-body tabular-nums text-white">{row.count === null ? "Unknown" : row.count.toLocaleString()}</span>
                    </div>
                    <p className="mt-0.5 text-caption leading-relaxed text-white/55">{row.reason}</p>
                    {row.observed_storage_count !== undefined && <p className="mt-0.5 text-caption text-amber-100">{row.observed_storage_count.toLocaleString()} rows share this storage key and are left alone.</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      <details className="min-w-0 rounded-xl border border-white/10 p-3 text-body text-white/80">
        <summary className="min-h-11 cursor-pointer py-2 font-medium text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">Details and limits</summary>
        <ul className="mt-2 list-disc space-y-2 pl-5 text-body leading-relaxed text-white/75">{preview.limitations.map((note, index) => <li key={index}>{note}</li>)}</ul>
        <dl className="mt-3 space-y-2">
          <Meta label="Manifest digest" value={preview.manifest_digest} />
          <Meta label="Scope version" value={preview.scope_version} />
          <Meta label="Storage identity" value={preview.storage_id} />
        </dl>
      </details>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt className="text-white/60">{label}</dt><dd className="mt-0.5 break-all font-mono text-white/85">{value}</dd></div>;
}

/** Parent keys this control by selected slug, so target switching unmounts any
 * open observation, aborts its request and cannot resurrect it when switching back. */
export function BotPurgePreviewControl({ slug, onDeleted }: { slug: string; onDeleted: (receipt: PurgeReceipt) => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button
      type="button"
      disabled={!slug}
      onClick={() => setOpen(true)}
      className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 py-1 text-caption font-medium text-red-300/70 hover:bg-red-500/20 hover:text-red-200 disabled:opacity-50"
    >
      <Trash2 className="h-3.5 w-3.5" />
      Delete and purge data…
    </button>
    {open && <BotPurgePreviewDialog slug={slug} onClose={() => setOpen(false)} onDone={onDeleted} />}
  </>;
}

/** What each action is called; keeping the bot must never read like deleting it. */
const COPY = {
  delete_profile_and_purge_data: {
    title: () => "Delete and purge data", subtitle: (slug: string) => slug,
    confirm: (slug: string) => `Delete ${slug} and its data`, working: "Deleting…", Icon: Trash2,
  },
  purge_data: {
    title: (slug: string) => `Purge ${slug}'s data`, subtitle: () => "The bot itself and its tags stay.",
    confirm: (slug: string) => `Purge ${slug}'s data, keep the bot`, working: "Purging…", Icon: Eraser,
  },
} as const;

export function BotPurgePreviewDialog({ slug, scope = "delete_profile_and_purge_data", onClose, onDone }: {
  slug: string; scope?: PurgeScope; onClose: () => void; onDone: (receipt: PurgeReceipt) => void;
}) {
  const copy = COPY[scope];
  const [observation, setObservation] = useState<PreviewObservation | null>(null);
  const [revision, setRevision] = useState(0);
  const [executing, setExecuting] = useState(false);
  const [refusal, setRefusal] = useState<PurgeRefusal | null>(null);
  useEffect(() => startPreviewObservation(slug, setObservation, scope), [slug, scope, revision]);
  const current = observation?.slug === slug.trim().toLowerCase() ? observation : null;
  const loading = !current || current.phase === "loading";
  const refresh = () => { setObservation(null); setRevision((v) => v + 1); };

  const confirm = async (preview: BotPurgePreview) => {
    setExecuting(true);
    setRefusal(null);
    let receipt: PurgeReceipt;
    try {
      receipt = await confirmPurge(preview);
    } catch (error) {
      const why = purgeRefusal(error, scope);
      setRefusal(why);
      // A stale preview is replaced so the next confirm uses what is there now.
      if (why.code === "stale_preview") refresh();
      setExecuting(false);
      return;
    }
    // Committed: page bookkeeping after this point can't turn into a refusal.
    setExecuting(false);
    onClose();
    onDone(receipt);
  };

  return (
    <PopupShell onClose={onClose} closeDisabled={executing} label={copy.title(slug)}
      overlayClassName="bg-slate-950/80 backdrop-blur-sm"
      panelClassName="min-w-0" dataAttribute="bot-purge-preview">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 p-4">
          <div className="min-w-0"><h2 className="break-words text-title font-semibold text-white">{copy.title(slug)}</h2><p className={scope === "purge_data" ? "mt-1 text-body text-white/70" : "mt-1 break-all font-mono text-body text-white/70"}>{copy.subtitle(slug)}</p></div>
          <button type="button" onClick={onClose} disabled={executing} className={button} autoFocus>Cancel</button>
        </header>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4" aria-busy={loading}>
          {loading && <p role="status" className="text-reading text-white/80">Checking what would be deleted…</p>}
          {current?.phase === "error" && <p role="alert" className="rounded-xl border border-amber-300/30 bg-amber-400/10 p-3 text-reading leading-relaxed text-amber-100">{current.message}</p>}
          {current?.phase === "ready" && <PurgePreviewReport preview={current.preview} />}
        </div>
        <footer className="shrink-0 space-y-3 border-t border-white/10 p-4">
          {refusal && (
            <p role="alert" className="rounded-xl border border-red-300/30 bg-red-500/10 p-3 text-body leading-relaxed text-red-100">
              {refusal.code !== "stale_preview" ? refusal.message
                : `The bot's data changed. Nothing was deleted.${current?.phase === "ready" ? " Review the updated counts before confirming again." : ""}`}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={loading || executing} onClick={() => { setRefusal(null); refresh(); }}>Refresh preview</button>
            <button
              type="button"
              className={danger}
              disabled={current?.phase !== "ready" || executing}
              onClick={() => { if (current?.phase === "ready") void confirm(current.preview); }}
            >
              <copy.Icon className="h-4 w-4 shrink-0" />
              {/* The whole ID stays readable: two bots can differ only at the end. */}
              <span className="min-w-0 text-left [overflow-wrap:anywhere]">{executing ? copy.working : copy.confirm(slug)}</span>
            </button>
          </div>
        </footer>
    </PopupShell>
  );
}
