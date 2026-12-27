"use client";

/** Conversation picker backed by durable session metadata. */

import { PopupShell } from "@/lib/ui/PopupShell";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Lock, Plus, Search, X } from "lucide-react";
import { usePathname, useRouter } from "@/lib/routing";
import ThreadBotPicker from "./ThreadBotPicker";
import ThreadCard from "./ThreadCard";
import { groupThreads, listedThreads } from "./threads/threadPresentation";
import { useThreadSearch } from "./threads/useThreadSearch";
import { threadScopeKey, useThreadStore, type ThreadMeta } from "./threads/useThreadStore";
import { useSelectedThread } from "./threads/useSelectedThread";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { notify } from "@/lib/notifications/notify";
import LoadError from "@/app/(app)/(dashboard)/tools/_components/LoadError";

const EMPTY_THREADS: ThreadMeta[] = [];

export interface ThreadSwitcherProps {
  open: boolean;
  onClose: () => void;
  selectedBot: string;
  /** Bot to browse when opened externally (for example from the bot bar). */
  initialBot?: string | null;
  selectedUser: string | null;
  /** Starts a new conversation through the normal `/new` send path. */
  onNewThread: () => void;
}

function ThreadSwitcher({
  open,
  onClose,
  selectedBot,
  initialBot,
  selectedUser,
  onNewThread,
}: ThreadSwitcherProps) {
  const router = useRouter();
  const pathname = usePathname();
  const selectedThread = useSelectedThread();
  const [viewBotOverride, setViewBotOverride] = useState<string | null>(null);
  const [botPickerOpen, setBotPickerOpen] = useState(false);
  const viewBot = viewBotOverride ?? initialBot ?? selectedBot;
  const scopeKey = threadScopeKey(viewBot, selectedUser);
  const storeThreads = useThreadStore((state) => state.threadsByBot[scopeKey]) ?? EMPTY_THREADS;
  const threads = useMemo(() => listedThreads(storeThreads, selectedThread), [storeThreads, selectedThread]);
  const loading = useThreadStore((state) => !!state.loadingBots[scopeKey] || (!state.loadedBots[scopeKey] && !state.failedBots[scopeKey]));
  const failed = useThreadStore((state) => !!state.failedBots[scopeKey]);
  const hydrateThreads = useThreadStore((state) => state.hydrateThreads);
  const renameThread = useThreadStore((state) => state.renameThread);
  const deleteThread = useThreadStore((state) => state.deleteThread);
  const createPrivateThread = useThreadStore((state) => state.createPrivateThread);

  const [query, setQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stepNo = useRef(0);
  /** Whether the open step's change is on its way; its card takes no edits until the answer. */
  const [saving, setSaving] = useState(false);

  /** Opens a card's rename or remove step, or neither; the last refusal goes with the step it was about. */
  const showStep = useCallback((step: "rename" | "remove" | null, thread?: ThreadMeta) => {
    stepNo.current += 1;
    setSaving(false);
    setRenamingId(step === "rename" && thread ? thread.id : null);
    setDeletingId(step === "remove" && thread ? thread.id : null);
    setActionError(null);
  }, []);

  /** Sends a step's change once. A refusal shows here while its step is open, else as a notice. */
  const saveStep = useCallback(async (save: () => Promise<boolean>, refused: string, title: string) => {
    if (saving) return false;
    const step = stepNo.current;
    setSaving(true);
    setActionError(null);
    const ok = await save();
    if (stepNo.current === step) {
      setSaving(false);
      if (ok) showStep(null);
      else setActionError(`${refused} — try again.`);
    } else if (!ok) notify.error(`“${title}” is unchanged.`, { title: refused, source: "chat" });
    return ok;
  }, [saving, showStep]);

  const closePicker = useCallback(() => {
    setQuery("");
    setViewBotOverride(null);
    setBotPickerOpen(false);
    showStep(null);
    onClose();
  }, [onClose, showStep]);

  const visibleThreads = useThreadSearch({
    enabled: open, botId: viewBot, userId: selectedUser, query, threads,
  });
  const groups = useMemo(() => groupThreads(visibleThreads), [visibleThreads]);
  const totalMessages = useMemo(
    () => threads.reduce((sum, thread) => sum + thread.messageCount, 0),
    [threads],
  );

  useEffect(() => {
    if (!open) return;
    void hydrateThreads(viewBot, selectedUser, { force: true, init: failureShownByCaller() });
  }, [open, viewBot, selectedUser, hydrateThreads]);

  // Escape and Back leave a rename or delete confirmation, then the bot menu, before the picker.
  useOverlayEscape(open && botPickerOpen, () => setBotPickerOpen(false));
  useOverlayEscape(open && !!(renamingId || deletingId), () => showStep(null));

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = listRef.current?.querySelectorAll<HTMLButtonElement>("[data-thread-row]");
    if (!rows?.length) return;
    event.preventDefault();
    const items = Array.from(rows);
    const index = items.findIndex((item) => item === document.activeElement);
    const next = event.key === "ArrowDown"
      ? items[Math.min(items.length - 1, Math.max(0, index + 1))]
      : items[Math.max(0, index < 0 ? 0 : index - 1)];
    next?.focus();
  }

  const switchTo = useCallback((thread: ThreadMeta) => {
    closePicker();
    const target = thread.status === "active"
      ? `/chat/${encodeURIComponent(viewBot)}`
      : `/chat/${encodeURIComponent(viewBot)}/${encodeURIComponent(thread.id)}`;
    if (pathname !== target) router.push(target, { scroll: false });
  }, [viewBot, pathname, router, closePicker]);

  const commitRename = useCallback(async () => {
    if (!renamingId || !renameDraft.trim()) return;
    const title = threads.find((thread) => thread.id === renamingId)?.title ?? "Conversation";
    // A refused name stays in its box, to send again.
    await saveStep(() => renameThread(viewBot, selectedUser, renamingId, renameDraft), "Rename failed", title);
  }, [renamingId, renameDraft, renameThread, viewBot, selectedUser, threads, saveStep]);

  const removeThread = useCallback(async (thread: ThreadMeta) => {
    const ok = await saveStep(() => deleteThread(viewBot, selectedUser, thread.id, failureShownByCaller()), "Remove failed", thread.title);
    if (ok && selectedThread === thread.id) {
      router.push(`/chat/${encodeURIComponent(viewBot)}`, { scroll: false });
    }
  }, [deleteThread, viewBot, selectedUser, selectedThread, router, saveStep]);

  const handlePrimaryAction = useCallback(() => {
    closePicker();
    if (viewBot !== selectedBot) {
      router.push(`/chat/${encodeURIComponent(viewBot)}`, { scroll: false });
      return;
    }
    // The shared /new send path owns the route handoff for every entry point.
    onNewThread();
  }, [onNewThread, router, selectedBot, viewBot, closePicker]);

  const [privatePending, setPrivatePending] = useState(false);
  const startPrivate = useCallback(async () => {
    if (privatePending) return;
    setActionError(null);
    setPrivatePending(true);
    const thread = await createPrivateThread(viewBot, selectedUser).finally(() => setPrivatePending(false));
    if (!thread) {
      setActionError("Couldn't start a private conversation.");
      return;
    }
    closePicker();
    router.push(`/chat/${encodeURIComponent(viewBot)}/${encodeURIComponent(thread.id)}`, { scroll: false });
  }, [privatePending, createPrivateThread, viewBot, selectedUser, closePicker, router]);

  if (!open) return null;

  return (
    <PopupShell labelledBy="conversation-picker-title" onClose={closePicker} presentation="sheet"
      onKeyDown={onKeyDown}
      overlayClassName="bg-black/65 backdrop-blur-sm" panelClassName="floating-glass-surface">
        <header className="border-b border-white/10 px-3 py-2.5 sm:px-4">
          <div className="flex min-h-11 items-center gap-1.5">
            <ThreadBotPicker
              botId={viewBot}
              open={botPickerOpen}
              onToggle={() => setBotPickerOpen((value) => !value)}
              onSelect={(botId) => {
                setViewBotOverride(botId === selectedBot ? null : botId);
                setBotPickerOpen(false);
                setQuery("");
                showStep(null);
              }}
            />
            <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
              <h2 id="conversation-picker-title" className="shrink-0 text-body font-semibold text-white/92">Conversations</h2>
              <p className="hidden truncate text-caption tabular-nums text-white/42 min-[430px]:block">
                {threads.length === 0 && (loading || failed)
                  ? (loading ? "Loading…" : "")
                  : `${threads.length} · ${totalMessages} msgs`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                closePicker();
                router.push(`/chat/${encodeURIComponent(viewBot)}/threads`, { scroll: false });
              }}
              aria-label="View all conversations"
              className="flex h-11 w-10 shrink-0 items-center justify-center rounded-lg text-violet-200 hover:bg-white/8 focus:outline-none focus:ring-2 focus:ring-violet-300/50 sm:w-auto sm:px-2"
            >
              <ArrowUpRight size={16} />
              <span className="hidden text-caption font-medium sm:inline">View all</span>
            </button>
            <button type="button" onClick={closePicker} aria-label="Close conversations" title="Close (Esc)" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white/90 focus:outline-none focus:ring-2 focus:ring-white/40">
              <X size={18} />
            </button>
          </div>

          <div className="mt-1.5 flex gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Search conversations</span>
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/35" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search conversations…"
                className="h-11 w-full rounded-xl border border-white/12 bg-black/15 pl-9 pr-3 text-reading text-white/90 outline-none placeholder:text-white/28 focus:border-violet-300/40 focus:ring-2 focus:ring-violet-400/15 sm:text-body"
              />
            </label>
            <button type="button" onClick={handlePrimaryAction} aria-label={viewBot === selectedBot ? "New conversation" : "Open bot chat"} className="flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-violet-400/15 px-3 text-body font-medium text-violet-100 hover:bg-violet-400/25 focus:outline-none focus:ring-2 focus:ring-violet-300/50 sm:px-4">
              {viewBot === selectedBot ? <Plus size={16} /> : <ArrowUpRight size={16} />}
              <span>{viewBot === selectedBot ? "New" : "Open bot"}</span>
            </button>
            {viewBot === selectedBot ? (
              <button type="button" onClick={() => void startPrivate()} disabled={privatePending} aria-label="New private conversation" title="New private conversation: not kept in your history" className="flex disabled:opacity-50 min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-white/8 px-3 text-body font-medium text-slate-100 hover:bg-white/14 focus:outline-none focus:ring-2 focus:ring-violet-300/50">
                <Lock size={15} />
                <span>Private</span>
              </button>
            ) : null}
          </div>
        </header>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2 sm:px-3">
          <LoadError what="Conversations" className="mb-2" load={{
            error: failed, data: threads.length || undefined, isFetching: loading,
            refetch: () => hydrateThreads(viewBot, selectedUser, { force: true, init: failureShownByCaller() }),
          }} />
          {threads.length === 0 ? (failed ? null :
            <div className="px-4 py-12 text-center text-body text-white/45">
              {loading ? "Loading conversations…" : "No conversations yet."}
            </div>
          ) : groups.length === 0 ? (
            <div className="px-4 py-12 text-center">
              <p className="text-body text-white/60">No conversations match “{query}”.</p>
              <button type="button" onClick={() => setQuery("")} className="mt-3 min-h-11 rounded-lg px-3 text-body text-violet-200 hover:bg-white/8 focus:outline-none focus:ring-2 focus:ring-violet-300/50">Clear search</button>
            </div>
          ) : (
            <div className="space-y-2">
              {groups.map((group) => (
                <section key={group.label} aria-labelledby={`thread-group-${group.label.replaceAll(" ", "-")}`}>
                  <div className="mb-0.5 flex items-center gap-2 px-1">
                    <h3 id={`thread-group-${group.label.replaceAll(" ", "-")}`} className="text-caption font-semibold uppercase tracking-[0.12em] text-white/42">{group.label}</h3>
                    <span className="text-caption tabular-nums text-white/25">{group.threads.length}</span>
                    <div className="h-px flex-1 bg-white/8" />
                  </div>
                  <div className="space-y-1">
                    {group.threads.map((thread) => {
                      const browsingCurrentBot = viewBot === selectedBot;
                      const selected = browsingCurrentBot && (
                        thread.id === selectedThread || (thread.status === "active" && !selectedThread)
                      );
                      return (
                        <ThreadCard
                          key={thread.id}
                          thread={thread}
                          selected={selected}
                          renaming={renamingId === thread.id}
                          renameDraft={renameDraft}
                          deleting={deletingId === thread.id}
                          saving={saving}
                          onSelect={() => switchTo(thread)}
                          onStartRename={() => {
                            showStep("rename", thread);
                            setRenameDraft(thread.title);
                          }}
                          onRenameDraftChange={setRenameDraft}
                          onCommitRename={() => void commitRename()}
                          onCancelRename={() => showStep(null)}
                          onStartDelete={() => showStep("remove", thread)}
                          onConfirmDelete={() => void removeThread(thread)}
                          onCancelDelete={() => showStep(null)}
                        />
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        {actionError ? <div role="alert" className="border-t border-red-300/10 bg-red-400/5 px-4 py-2 text-caption text-red-200">{actionError}</div> : null}
    </PopupShell>
  );
}

export default React.memo(ThreadSwitcher);
