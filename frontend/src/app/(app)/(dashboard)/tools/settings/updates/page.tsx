"use client";

import { failureText } from "@/lib/apiClient";
import { SwitchTrack } from "@/lib/ui/Switch";
import type { UpdateChannel } from "@/lib/wire/settings";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import clsx from "clsx";
import { BackupKeyPanel } from "@/app/backupKey/BackupKeyPanel";
import { BACKUP_KEY_ANCHOR, useBackupKey } from "@/app/backupKey/useBackupKey";
import { useAdminCheck } from "@/lib/useIsAdmin";
import AwayFromHomeLink from "../_components/AwayFromHomeLink";
import AddressServiceNote from "../_components/AddressServiceNote";
import PhoneAccessSetup from "../_components/PhoneAccessSetup";
import SectionHeader from "../_components/SectionHeader";
import LoadError from "../../_components/LoadError";
import { BELOW_NAV, useHashScroll } from "../../_components/useHashScroll";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { CopyLine } from "@/lib/ui/CopyLine";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { requestApi } from "@/lib/opsApi";
import {
  addressPanel, labelProblem, liveCallWarning, phoneAddress, updateCommands, updateHeadline, upgradePanel, type UpdatesView,
} from "./updatesView";
import { UPDATES_API, UPDATES_KEY, useUpdatesView } from "./useUpdatesView";

/**
 * Settings › Updates (TASK-2532): the installed release, the newest one on
 * this install's channel, its notes, the packaged skills, and the command to
 * update. The server checks the release feed at most once a day; opening this
 * page never does, and it refreshes on app resync.
 *
 * TASK-2924: where the installer set up its host update runner, the owner can
 * start the update here; the runner runs the installer on the host and its
 * status shows here again after the update restarts BawtHub.
 */

function errorText(err: unknown) {
  return failureText(err) ?? "Something went wrong.";
}

function Card({ title, id, ref, children }: { title: string; id?: string; ref?: Ref<HTMLElement>; children: ReactNode }) {
  return (
    <section id={id} ref={ref} className={clsx("rounded-xl border border-white/10 bg-white/[0.03] p-3", id && BELOW_NAV)}>
      <h2 className="mb-2 text-body font-semibold text-[var(--text-primary)]">{title}</h2>
      {children}
    </section>
  );
}

const TONE = { update: "text-emerald-300", ok: "text-emerald-300", warn: "text-amber-300" } as const;

type NameCheck = { label: string; available: boolean; name: string | null; reason: string | null };
const REASON_TEXT: Record<string, string> = {
  invalid: "That name can't be used.",
  reserved: "That name is reserved.",
  blocked: "That name can't be used.",
  taken: "That name is taken.",
  unavailable: "Couldn't check right now; try again.",
};

/**
 * TASK-3040: the address people open this install at, with Copy, and for the
 * owner of a managed name, a rename the host runner carries out. The old
 * address keeps redirecting to the new one.
 */
function AddressCard({ view, busy, onRename }: { view: UpdatesView; busy: boolean; onRename: (label: string) => void }) {
  const panel = addressPanel(view, window.location.origin);
  const suffix = view.address?.suffix ?? "";
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState("");
  const [check, setCheck] = useState<NameCheck | null>(null);
  const [confirming, setConfirming] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useSaveSection({ dirty: editing && !!label, discard: () => { setEditing(false); setLabel(""); } });
  if (!panel.origin) return null;

  const problem = labelProblem(label);
  const same = label === view.address?.label;
  const ready = !!label && !problem && !same && check?.label === label && check.available;
  const type = (raw: string) => {
    const next = raw.trim().toLowerCase();
    setLabel(next);
    setConfirming(false);
    if (timer.current) clearTimeout(timer.current);
    if (!next || labelProblem(next) || next === view.address?.label) return;
    // Checked once typing pauses, against the name service via this server.
    timer.current = setTimeout(() => {
      void requestApi<NameCheck>(`/api/system/address/name?label=${encodeURIComponent(next)}`)
        .then(setCheck, () => setCheck({ label: next, available: false, name: null, reason: "unavailable" }));
    }, 400);
  };
  const hint = !label ? null
    : problem ? problem
    : same ? "That is this computer's name now."
    : check?.label !== label ? "Checking…"
    : check.available ? `${check.name ?? label} is free.`
    : REASON_TEXT[check.reason ?? "unavailable"] ?? REASON_TEXT.unavailable;

  return (
    <Card title="Address">
      <p className="mb-1 text-caption text-white/60">
        {panel.thisComputerOnly
          ? "This address works only on the computer BawtHub is installed on."
          : "Open BawtHub at this address on any device on your network."}
      </p>
      <CopyLine command={panel.origin} label="Copy address" large />
      {panel.thisComputerOnly ? (
        <div className="mt-3"><PhoneAccessSetup /></div>
      ) : null}
      {view.address?.managed && /^\.bawthub\.net(:|$)/.test(suffix) ? (
        <p className="mt-2 text-caption text-white/60"><AddressServiceNote /></p>
      ) : null}
      {phoneAddress(view, window.location.origin) ? <AwayFromHomeLink /> : null}
      {panel.renaming ? (
        <p role="status" className="mt-2 flex items-start gap-2 text-body text-sky-200">
          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />
          <span>Changing the address. BawtHub restarts its secure connection, which takes a minute or two.</span>
        </p>
      ) : null}
      {panel.result ? (
        <div className="mt-2">
          <p className={clsx("text-body", TONE[panel.result.tone])}>{panel.result.text}</p>
          {panel.result.next ? (
            <a href={panel.result.next} className="mt-1 inline-flex items-center gap-1 text-caption text-sky-300 hover:underline">
              Open the new address <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : null}
        </div>
      ) : null}
      {view.address?.managed && view.address.renameNeedsSignIn && !panel.renaming ? (
        <p className="mt-2 text-caption text-white/50">
          To rename it here, turn on sign-in first. Or run <code className="font-mono">bash deploy/install.sh configure --name NEW</code> on
          the BawtHub computer; the old address keeps forwarding.
        </p>
      ) : null}
      {panel.canRename && !editing ? (
        <button
          type="button"
          onClick={() => { setEditing(true); setLabel(""); setCheck(null); }}
          className="mt-2 min-h-9 pointer-coarse:min-h-11 rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10"
        >
          Rename
        </button>
      ) : null}
      {panel.canRename && editing ? (
        <div className="mt-3 flex flex-col gap-2">
          <label className="text-caption text-white/60" htmlFor="address-label">New name</label>
          <div className="flex min-w-0 items-center rounded-lg border border-white/15 bg-black/30 px-2 focus-within:border-sky-400/60">
            <span className="text-caption text-white/40">https://</span>
            <input
              id="address-label"
              value={label}
              onChange={(e) => type(e.target.value)}
              placeholder={view.address?.label ?? "name"}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={30}
              className="min-h-9 pointer-coarse:min-h-11 min-w-[4rem] flex-1 bg-transparent text-body text-white outline-none"
            />
            <span className="truncate text-caption text-white/40">{suffix}</span>
          </div>
          {hint ? <p className={clsx("text-caption", ready ? "text-emerald-300" : "text-white/55")}>{hint}</p> : null}
          {confirming ? (
            <>
              <p className="text-caption text-amber-200/90">
                The old address keeps forwarding to the new one. Passkeys are tied to an address, so after the
                change, sign in at the new address and add your passkey again.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy || !ready}
                  onClick={() => { setConfirming(false); setEditing(false); onRename(label); }}
                  className="min-h-9 pointer-coarse:min-h-11 rounded-lg bg-emerald-600 px-3 text-caption font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  Change to {label}{suffix}
                </button>
                <button type="button" onClick={() => setConfirming(false)} className="min-h-9 pointer-coarse:min-h-11 rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10">
                  Back
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !ready}
                onClick={() => setConfirming(true)}
                className="min-h-9 pointer-coarse:min-h-11 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 text-caption font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
              >
                Rename
              </button>
              <button type="button" onClick={() => setEditing(false)} className="min-h-9 pointer-coarse:min-h-11 rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10">
                Cancel
              </button>
            </div>
          )}
        </div>
      ) : null}
    </Card>
  );
}

/**
 * TASK-2924: the owner starts an update; the host update runner does it. The
 * offer previews what an update interrupts and asks once more before starting.
 */
function UpgradeCard({ view, busy, onAsk, onUpgrade }: {
  view: UpdatesView; busy: boolean; onAsk: () => void; onUpgrade: (version: string) => void;
}) {
  const panel = upgradePanel(view);
  const callWarning = liveCallWarning(view.liveCalls);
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
            minutes. Your data, settings and custom images are kept. BawtHub saves a copy of your data first: the last
            two copies from before an update are kept on this computer. If the new version doesn&apos;t start,
            BawtHub goes back to the version you have.
          </p>
          {confirming === offer && callWarning ? (
            <p role="alert" className="mb-2 text-body text-amber-200">{callWarning}</p>
          ) : null}
          {confirming === offer ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => { setConfirming(null); onUpgrade(offer); }}
                className="inline-flex min-h-9 pointer-coarse:min-h-11 items-center gap-2 rounded-lg bg-emerald-600 px-3 text-caption font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                Update now
              </button>
              <button
                type="button"
                onClick={() => setConfirming(null)}
                className="min-h-9 pointer-coarse:min-h-11 rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => { setConfirming(offer); onAsk(); }}
              className="inline-flex min-h-9 pointer-coarse:min-h-11 items-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 text-caption font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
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

/** TASK-3945: the daily check's off switch. The whole row is the control. */
function AutoCheckRow({ on, canManage, busy, onChange }: { on: boolean; canManage: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-describedby="auto-check-help"
      aria-label="Check for updates automatically"
      disabled={!canManage || busy}
      onClick={() => onChange(!on)}
      className="group mt-3 flex min-h-11 w-full items-center justify-between gap-4 border-t border-white/10 pt-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 disabled:cursor-default"
    >
      <span className="min-w-0">
        <span className="block text-body text-white/85">Check for updates automatically</span>
        <span id="auto-check-help" className="mt-0.5 block text-caption text-white/55">
          {on
            ? "Asks GitHub once a day for a new version. If there is one, you get a notice in the bell."
            : "Off. BawtHub asks GitHub only when you press Check now or start an update."}
          {canManage ? "" : " Only the owner can change this."}
        </span>
      </span>
      <span className={clsx("flex shrink-0 items-center gap-2.5 text-caption text-white/70 group-enabled:group-hover:text-white", !canManage && "opacity-50")}>
        <span>{on ? "On" : "Off"}</span>
        <SwitchTrack on={on} />
      </span>
    </button>
  );
}

/** TASK-5096: saving the file that opens this install's backups, now or again. `settled`: nothing above it is still loading. */
function RecoveryFileCard({ settled }: { settled: boolean }) {
  const { isAdmin, checked } = useAdminCheck();
  const query = useBackupKey(isAdmin && checked);
  const section = useHashScroll(BACKUP_KEY_ANCHOR, settled && !query.isPending);
  if (!isAdmin || !checked) return null;
  return (
    <Card title="Recovery file" id={BACKUP_KEY_ANCHOR} ref={section}>
      <LoadError what="Recovery file details" kept="details" load={query} className="mb-3" />
      {query.isPending ? <p className="text-caption text-white/50">Checking…</p> : null}
      {query.data ? <BackupKeyPanel status={query.data} /> : null}
    </Card>
  );
}

export default function UpdatesPage() {
  const client = useQueryClient();
  const query = useUpdatesView();
  const view = query.data;
  const [busy, setBusy] = useState<"check" | "channel" | "auto" | "upgrade" | "rename" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const act = async (kind: "check" | "channel" | "auto" | "upgrade" | "rename", init: RequestInit, path: string) => {
    setBusy(kind);
    setActionError(null);
    try {
      client.setQueryData(UPDATES_KEY, await requestApi<UpdatesView>(path, init));
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const checkNow = () => act("check", { method: "POST" }, `${UPDATES_API}/check`);
  const setChannel = (channel: UpdateChannel) =>
    act("channel", { method: "PUT", body: JSON.stringify({ channel }) }, `${UPDATES_API}/channel`);
  const setAutoCheck = (enabled: boolean) =>
    act("auto", { method: "PUT", body: JSON.stringify({ enabled }) }, `${UPDATES_API}/auto-check`);
  const upgrade = (version: string) =>
    act("upgrade", { method: "POST", body: JSON.stringify({ version }) }, `${UPDATES_API}/upgrade`);
  const rename = (label: string) =>
    act("rename", { method: "POST", body: JSON.stringify({ label }) }, "/api/system/address/rename");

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
            className="inline-flex min-h-9 pointer-coarse:min-h-11 items-center gap-2 rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10 disabled:opacity-50"
          >
            {busy === "check" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Check now
          </button>
        ) : null}
      />

      <LoadError what="Update details" kept="details" load={query}>{query.error ? errorText(query.error) : null}</LoadError>
      {actionError ? <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{actionError}</p> : null}
      {query.isPending ? <p className="text-caption text-white/50">Checking…</p> : null}

      {view && headline ? (
        <>
          <AddressCard view={view} busy={busy !== null} onRename={(label) => { void rename(label); }} />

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
              <dd className="text-white/85">{view.checkedAt ? new Date(view.checkedAt).toLocaleString() : "Never"}</dd>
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
                    "min-h-9 pointer-coarse:min-h-11 rounded-lg border px-3",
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
            <AutoCheckRow on={view.autoCheck} canManage={view.canManage} busy={busy !== null} onChange={(on) => { void setAutoCheck(on); }} />
          </Card>

          <UpgradeCard view={view} busy={busy !== null} onAsk={() => { void query.refetch(); }} onUpgrade={(v) => { void upgrade(v); }} />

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

      <RecoveryFileCard settled={!query.isPending} />
    </div>
  );
}
