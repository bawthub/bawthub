"use client";

import { Check, Copy, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import SectionHeader from "../_components/SectionHeader";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { requestApi } from "../../approvals/_lib/types";
import { updateCommands, updateHeadline, upgradePanel, type UpdatesView, type UpdateChannel } from "./updatesView";

/**
 * Settings › Updates (TASK-2532): the installed release, the newest one on
 * this install's channel, its notes, the packaged skills, and the command to
 * update. The server checks the release feed; this page never polls, and
 * refreshes on app resync.
 *
 * TASK-2924: where the installer set up its host update runner, the owner can
 * start the update here; the runner runs the installer on the host and its
 * status shows here again after the update restarts BawtHub.
 */

const UPDATES_API = "/api/system/updates";
const KEY = ["system-updates"];

function errorText(err: unknown) {
  return err instanceof Error ? err.message : "Something went wrong.";
}

function CopyLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-lg border border-white/10 bg-black/30 p-2">
      <code className="min-w-0 flex-1 break-all font-mono text-caption text-white/80">{command}</code>
      <button
        type="button"
        aria-label="Copy command"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/60 hover:bg-white/10 hover:text-white"
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <h2 className="mb-2 text-body font-semibold text-[var(--text-primary)]">{title}</h2>
      {children}
    </section>
  );
}

const TONE = { update: "text-emerald-300", ok: "text-emerald-300", warn: "text-amber-300" } as const;

/**
 * TASK-2924: the owner starts an update; the host update runner does it. The
 * offer previews what an update interrupts and asks once more before starting.
 */
function UpgradeCard({ view, busy, onUpgrade }: { view: UpdatesView; busy: boolean; onUpgrade: (version: string) => void }) {
  const panel = upgradePanel(view);
  const [confirming, setConfirming] = useState<string | null>(null);
  if (panel.kind === "unavailable") return null;
  if (panel.kind === "in_progress") {
    return (
      <Card title="Update">
        <p role="status" className="flex items-start gap-2 text-body text-sky-200">
          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
          <span>{panel.text}</span>
        </p>
      </Card>
    );
  }
  const offer = view.canManage ? panel.offer : null;
  if (!offer && !panel.result) return null;
  return (
    <Card title="Update">
      {panel.result ? (
        <div className="mb-2">
          <p className={clsx("text-body", TONE[panel.result.tone])}>{panel.result.text}</p>
          {panel.result.log ? (
            <p className="mt-1 break-all text-caption text-white/45">Update log on the BawtHub computer: {panel.result.log}</p>
          ) : null}
        </div>
      ) : null}
      {offer ? (
        <>
          <p className="mb-2 text-caption text-white/60">
            Updating to {offer} restarts every BawtHub service, so chat, voice and bots are unavailable for a few
            minutes. Your data, settings and custom images are kept. If the new version doesn&apos;t start, BawtHub
            goes back to the version you have.
          </p>
          {confirming === offer ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => { setConfirming(null); onUpgrade(offer); }}
                className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-emerald-600 px-3 text-caption font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                Update now
              </button>
              <button
                type="button"
                onClick={() => setConfirming(null)}
                className="min-h-9 rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(offer)}
              className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 text-caption font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Update to {offer}
            </button>
          )}
        </>
      ) : null}
    </Card>
  );
}

export default function UpdatesPage() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => requestApi<UpdatesView>(UPDATES_API) });
  const view = query.data;
  const [busy, setBusy] = useState<"check" | "channel" | "upgrade" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? (query.error ? errorText(query.error) : null);

  // The server's scheduled check marks release_updates when its result moves.
  useLiveRefresh(() => { void query.refetch(); }, { stateTopics: ["release_updates"] });

  const act = async (kind: "check" | "channel" | "upgrade", init: RequestInit, path: string) => {
    setBusy(kind);
    setActionError(null);
    try {
      client.setQueryData(KEY, await requestApi<UpdatesView>(path, init));
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const checkNow = () => act("check", { method: "POST" }, `${UPDATES_API}/check`);
  const setChannel = (channel: UpdateChannel) =>
    act("channel", { method: "PUT", body: JSON.stringify({ channel }) }, `${UPDATES_API}/channel`);
  const upgrade = (version: string) =>
    act("upgrade", { method: "POST", body: JSON.stringify({ version }) }, `${UPDATES_API}/upgrade`);

  const headline = view ? updateHeadline(view) : null;
  const latest = view?.latest ?? null;
  const commands = view ? updateCommands(view) : [];

  return (
    <div className="flex flex-col gap-3">
      <SectionHeader
        title="Updates"
        description="Which BawtHub release this installation runs, what's new, and how to update."
        rightSlot={view?.canManage ? (
          <button
            type="button"
            onClick={checkNow}
            disabled={busy !== null}
            className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10 disabled:opacity-50"
          >
            {busy === "check" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Check now
          </button>
        ) : null}
      />

      {error ? <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{error}</p> : null}
      {query.isPending ? <p className="text-caption text-white/50">Checking…</p> : null}

      {view && headline ? (
        <>
          <Card title="Version">
            <p className={clsx("text-body", headline.tone === "update" ? "text-emerald-300" : headline.tone === "warn" ? "text-amber-300" : "text-white/80")}>
              {headline.text}
            </p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption">
              <dt className="text-white/50">Installed</dt>
              <dd className="text-white/85">{view.installed ?? "unknown"}</dd>
              <dt className="text-white/50">Latest</dt>
              <dd className="text-white/85">{latest?.version ?? "—"}</dd>
              <dt className="text-white/50">Checked</dt>
              <dd className="text-white/85">{new Date(view.checkedAt).toLocaleString()}</dd>
            </dl>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-caption">
              <span className="text-white/50">Channel</span>
              {(["stable", "preview"] as const).map((channel) => (
                <button
                  key={channel}
                  type="button"
                  disabled={!view.canManage || busy !== null}
                  aria-pressed={view.channel === channel}
                  onClick={() => { if (channel !== view.channel) void setChannel(channel); }}
                  className={clsx(
                    "min-h-9 rounded-lg border px-3",
                    view.channel === channel ? "border-sky-400/50 bg-sky-500/15 text-sky-200" : "border-white/10 text-white/60",
                    view.canManage ? "hover:bg-white/10" : "cursor-default",
                  )}
                >
                  {channel === "stable" ? "Stable" : "Preview"}
                </button>
              ))}
              {busy === "channel" ? <Loader2 className="h-4 w-4 animate-spin text-white/50" /> : null}
            </div>
            <p className="mt-1 text-caption text-white/45">
              {view.channel === "preview" ? "Previews arrive first and may change before they're stable." : "Stable releases only."}
              {view.canManage ? "" : " Only the owner can change this."}
            </p>
          </Card>

          <UpgradeCard view={view} busy={busy !== null} onUpgrade={(v) => { void upgrade(v); }} />

          {latest ? (
            <Card title={`What's new in ${latest.version}`}>
              {latest.notes.trim()
                ? <CoreMarkdown content={latest.notes} className="markdown-body chat-markdown chat-compact text-caption text-white/75 leading-relaxed" />
                : <p className="text-caption text-white/50">This release has no notes.</p>}
              <a href={latest.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-caption text-sky-300 hover:underline">
                Release page <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </Card>
          ) : null}

          <Card title={view.upgrade?.available ? "Update from a terminal" : "How to update"}>
            {commands.length ? (
              <>
                <p className="mb-2 text-caption text-white/60">
                  Run this on the computer BawtHub is installed on. It downloads the signed release, checks it and
                  restarts BawtHub on the new version; your data and settings stay.
                </p>
                {commands.map((c) => (
                  <div key={c.label} className="mb-2">
                    <p className="mb-1 text-caption text-white/50">{c.label}</p>
                    <CopyLine command={c.command} />
                  </div>
                ))}
              </>
            ) : (
              <p className="mb-2 text-caption text-white/60">
                The update command appears here when a newer release is available for this installation.
              </p>
            )}
            {view.upgrade?.available ? null : (
              <p className="text-caption text-white/45">
                This installation has no update runner, so updating happens on its computer. Running the install
                command again adds one where the computer supports it.
              </p>
            )}
          </Card>

          <Card title="Packaged skills">
            <p className="mb-2 text-caption text-white/60">
              The skills bots use ship inside the app and agent bridge images, so updating BawtHub updates them. A
              skill you added or customized here isn&apos;t replaced.
            </p>
            {view.skills ? (
              <ul className="flex flex-col gap-1 text-caption">
                <li className="flex flex-wrap gap-x-2">
                  <span className="text-white/50">App</span>
                  <span className="text-white/85">{view.skills.app ? `${view.skills.app.skills.length} skills · ${view.skills.app.revision.slice(0, 7)}` : "not reported"}</span>
                </li>
                {view.skills.bridges.map((b) => (
                  <li key={b.slot} className="flex flex-wrap gap-x-2">
                    <span className="text-white/50">Bridge {b.slot}{b.backend ? ` (${b.backend})` : ""}</span>
                    <span className="text-white/85">{b.bundle ? `${b.bundle.skills.length} skills · ${b.bundle.revision.slice(0, 7)}` : "not reported"}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-caption text-white/50">The backend didn&apos;t report its skill bundles.</p>}
          </Card>
        </>
      ) : null}
    </div>
  );
}
