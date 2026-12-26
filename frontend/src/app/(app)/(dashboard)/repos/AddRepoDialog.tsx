"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { useEffect, useMemo, useState } from "react";
import { PopupShell, Notice } from "@/lib/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderGit2,
  Loader2,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  addRepo,
  cloneRepo,
  removeRepo,
  useRepoBrowse,
  type TrackedRepoWithSummary,
} from "./api";

export default function AddRepoDialog({
  open,
  repos,
  onClose,
  onAdded,
}: {
  open: boolean;
  repos: TrackedRepoWithSummary[];
  onClose: () => void;
  onAdded: (repoId: string) => void;
}) {
  const [currentPath, setCurrentPath] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"clone" | "browse">(repos.length ? "browse" : "clone");
  const [url, setUrl] = useState("");
  const [folderName, setFolderName] = useState("");
  const [branch, setBranch] = useState("");
  const browse = useRepoBrowse(currentPath, open);
  const qc = useQueryClient();

  useEffect(() => {
    if (!open) {
      queueMicrotask(() => {
        setCurrentPath("");
        setDisplayName("");
        setError(null);
        setBusy(false);
        setTab(repos.length ? "browse" : "clone");
        setUrl("");
        setFolderName("");
        setBranch("");
      });
    }
  }, [open, repos.length]);

  useEffect(() => {
    if (!browse.data?.isGitRepo) return;
    const suggested = currentPath.split("/").filter(Boolean).at(-1) ?? "repository";
    queueMicrotask(() => setDisplayName(suggested));
  }, [browse.data?.isGitRepo, currentPath]);

  const trackedByPath = useMemo(
    () => new Map(repos.map((repo) => [repo.path, repo])),
    [repos],
  );
  const trackedPaths = useMemo(() => new Set(trackedByPath.keys()), [trackedByPath]);
  const trackedRepo = trackedByPath.get(currentPath);
  const breadcrumbs = currentPath.split("/").filter(Boolean);

  async function submitClone() {
    if (busy || !url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await cloneRepo({
        url: url.trim(),
        ...(folderName.trim() ? { name: folderName.trim() } : {}),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
      });
      await qc.invalidateQueries({ queryKey: ["repos"] });
      onAdded(result.repo.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clone repository.");
      // A completed clone may need manual tracking after a mount/DB failure.
      await qc.invalidateQueries({ queryKey: ["repos", "browse"] });
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (busy || !browse.data?.isGitRepo || !displayName.trim() || trackedRepo) return;
    setBusy(true);
    setError(null);
    try {
      const result = await addRepo(displayName.trim(), currentPath);
      await qc.invalidateQueries({ queryKey: ["repos"] });
      onAdded(result.repo.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add repository");
    } finally {
      setBusy(false);
    }
  }

  async function untrack() {
    if (busy || !trackedRepo) return;
    const confirmed = await confirmAction({
      title: `Stop tracking ${trackedRepo.name}?`,
      description: "This only removes it from BawtHub; no files will be changed or deleted.",
      confirmLabel: "Stop tracking",
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      await removeRepo(trackedRepo.id);
      await qc.invalidateQueries({ queryKey: ["repos"] });
      setDisplayName(currentPath.split("/").filter(Boolean).at(-1) ?? "repository");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to untrack repository");
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <PopupShell onClose={onClose} closeDisabled={busy} labelledBy="add-repo-title"
      overlayClassName="bg-slate-950/80 backdrop-blur-sm"
      dataAttribute="add-repo"
    >
        <header className="flex shrink-0 items-center gap-3 border-b border-white/[0.08] px-4 py-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-400/12 text-sky-300">
            <FolderGit2 className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="add-repo-title" className="text-reading font-semibold text-white/95">Add repository</h2>
            <p className="mt-0.5 text-caption text-white/60">Clone into the workspace or track an existing folder</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close add repository dialog"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-white/45 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-white/[0.08] p-3" role="group" aria-label="Repository source">
          {(["clone", "browse"] as const).map((source) => (
            <button
              key={source}
              type="button"
              aria-pressed={tab === source}
              disabled={busy}
              onClick={() => { setTab(source); setError(null); }}
              className={`min-h-11 min-w-0 rounded-lg px-2 text-body font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-40 ${tab === source ? "bg-sky-400/15 text-sky-200" : "text-white/65 hover:bg-white/[0.06]"}`}
            >
              {source === "clone" ? "Clone from URL" : "Browse folders"}
            </button>
          ))}
        </div>

        {tab === "clone" ? (
          <form className="min-h-0 overflow-y-auto p-4" aria-busy={busy} onSubmit={(event) => { event.preventDefault(); void submitClone(); }}>
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              <label className="block space-y-2 text-body text-white/75">
                <span>Repository URL <span aria-hidden="true">*</span></span>
                <input
                  required autoFocus maxLength={2048} autoComplete="off" autoCapitalize="none" spellCheck={false}
                  name="url" value={url} onChange={(event) => setUrl(event.target.value)}
                  aria-describedby="clone-url-help"
                  className="min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-slate-950/60 px-3 text-base text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
                  placeholder="https://github.com/owner/repository.git"
                />
              </label>
              <p id="clone-url-help" className="text-body text-white/65">Use an HTTPS or Git SSH URL without embedded credentials or tokens.</p>
              <label className="block space-y-2 text-body text-white/75">
                <span>Folder name <span className="text-white/60">(optional)</span></span>
                <input name="name" maxLength={255} value={folderName} onChange={(event) => setFolderName(event.target.value)} autoCapitalize="none" spellCheck={false}
                  className="min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-slate-950/60 px-3 text-base text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300" />
              </label>
              <label className="block space-y-2 text-body text-white/75">
                <span>Branch <span className="text-white/60">(optional)</span></span>
                <input name="branch" maxLength={255} value={branch} onChange={(event) => setBranch(event.target.value)} autoCapitalize="none" spellCheck={false}
                  className="min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-slate-950/60 px-3 text-base text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300" />
              </label>
              <p className="text-body text-white/65">Leave optional fields blank to use the repository name and default branch. The clone is added to BawtHub automatically.</p>
              <button type="submit" disabled={busy || !url.trim()}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-sky-500/85 px-4 text-body font-medium text-white hover:bg-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-40">
                {busy && <Loader2 className="h-4 w-4 motion-safe:animate-spin" />}
                {busy ? "Cloning repository…" : "Clone and add repository"}
              </button>
            </fieldset>
            {busy && <p role="status" className="mt-3 text-body text-white/75">Cloning in the workspace. This can take a few minutes. Keep this dialog open.</p>}
            {error && <p role="alert" className="mt-3 break-words text-body text-rose-200">{error}</p>}
            {!busy && (
              <div className="mt-3 space-y-2 text-body text-white/70">
                <p>GitHub not connected? Connect or reconnect GitHub in provider settings before cloning private repositories.</p>
                <a href="/settings/models" className="inline-flex min-h-11 items-center rounded-lg px-2 text-sky-200 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300">Open provider connections</a>
                {error && <button type="button" onClick={() => { setTab("browse"); setCurrentPath(""); setError(null); }}
                  className="flex min-h-11 w-full items-center justify-center rounded-lg border border-white/15 px-3 text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300">
                  Browse folders to recover an existing clone
                </button>}
              </div>
            )}
          </form>
        ) : (
        <fieldset disabled={busy} className="contents">
        <nav className="flex min-h-12 shrink-0 items-center gap-1 overflow-x-auto border-b border-white/[0.07] bg-slate-950/35 px-3 py-2 text-caption" aria-label="Repository path">
          <button
            type="button"
            onClick={() => setCurrentPath("")}
            className="min-h-11 shrink-0 rounded-md px-2 py-1.5 text-white/50 hover:bg-white/[0.06] hover:text-white"
          >
            /repos
          </button>
          {breadcrumbs.map((part, index) => {
            const target = breadcrumbs.slice(0, index + 1).join("/");
            return (
              <span key={target} className="flex shrink-0 items-center gap-1">
                <ChevronRight className="h-3.5 w-3.5 text-white/20" />
                <button
                  type="button"
                  onClick={() => setCurrentPath(target)}
                  className="min-h-11 rounded-md px-2 py-1.5 text-white/60 hover:bg-white/[0.06] hover:text-white"
                >
                  {part}
                </button>
              </span>
            );
          })}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {browse.isLoading && (
            <div className="flex items-center justify-center gap-2 py-16 text-body text-white/40">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading directories…
            </div>
          )}
          {browse.error && (
            <Notice tone="error">
              {browse.error instanceof Error ? browse.error.message : "Failed to browse directories"}
            </Notice>
          )}
          {browse.data && (
            <div className="space-y-1.5">
              {browse.data.parentPath != null && (
                <button
                  type="button"
                  onClick={() => setCurrentPath(browse.data?.parentPath ?? "")}
                  className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-transparent px-3 text-left text-white/55 transition-colors hover:border-white/[0.08] hover:bg-white/[0.04] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span className="text-body font-medium">Parent folder</span>
                </button>
              )}
              {browse.data.entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => setCurrentPath(entry.path)}
                  className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-white/[0.06] bg-slate-950/25 px-3 text-left transition-colors hover:border-sky-400/25 hover:bg-sky-950/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
                >
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${entry.isGitRepo ? "bg-sky-400/12 text-sky-300" : "bg-white/[0.05] text-white/40"}`}>
                    {entry.isGitRepo ? <FolderGit2 className="h-4 w-4" /> : <Folder className="h-4 w-4" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-white/85">{entry.name}</span>
                    <span className="mt-0.5 block truncate text-caption text-white/30">/repos/{entry.path}</span>
                  </span>
                  {entry.isGitRepo && (
                    <span className={`rounded-full px-2 py-1 text-caption font-medium ${trackedPaths.has(entry.path) ? "bg-white/[0.06] text-white/35" : "bg-emerald-400/10 text-emerald-200/80"}`}>
                      {trackedPaths.has(entry.path) ? "Tracked" : "Git repo"}
                    </span>
                  )}
                  <ChevronRight className="h-4 w-4 shrink-0 text-white/25" />
                </button>
              ))}
              {browse.data.entries.length === 0 && !browse.data.isGitRepo && (
                <div className="py-12 text-center text-body text-white/35">No subdirectories here</div>
              )}
            </div>
          )}
        </div>

        <footer className="shrink-0 border-t border-white/[0.08] bg-slate-950/35 p-3 sm:p-4">
          {browse.data?.isGitRepo ? (
            trackedRepo ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="text-body font-medium text-white/85">{trackedRepo.name} is tracked</div>
                  <div className="mt-0.5 text-caption text-white/40">Untracking removes only the BawtHub entry. Repository files are never changed.</div>
                </div>
                <button
                  type="button"
                  onClick={() => void untrack()}
                  disabled={busy}
                  className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-rose-400/25 bg-rose-400/10 px-4 text-body font-medium text-rose-200 transition-colors hover:border-rose-300/45 hover:bg-rose-400/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  Untrack repository
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <label className="min-w-0 flex-1 space-y-1 text-caption text-white/55">
                  <span>Display name</span>
                  <input
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    className="min-h-11 w-full rounded-lg border border-white/10 bg-slate-950/60 px-3 text-reading text-white/90 outline-none focus:border-sky-400/50 focus:ring-2 focus:ring-sky-400/15 sm:text-body"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={busy || !displayName.trim()}
                  className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-sky-500/85 px-4 text-body font-medium text-white transition-colors hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  Add this repository
                </button>
              </div>
            )
          ) : (
            <div className="text-caption text-white/40">Choose a folder marked “Git repo” to add it.</div>
          )}
          {error && <div className="mt-2 text-caption text-rose-300">{error}</div>}
        </footer>
        </fieldset>
        )}
    </PopupShell>
  );
}
