import { PopupShell } from "@/lib/ui/PopupShell";
/**
 * TASK-705: dual-mode modal for creating a task ↔ conversation association.
 *
 *   mode="attach-session"   — from task detail. User picks a bot, then a
 *                             session; server attaches (source=MANUAL).
 *   mode="link-turn"        — from a chat turn overflow. Caller already knows
 *                             {sessionId, triggerMessageId, botId}; user only
 *                             picks a task from a search list. Fires linkTurn
 *                             (source=MANUAL).
 *
 * The modal is deliberately narrow — it never persists from typed text alone
 * (guarded by an explicit Confirm button) and never infers a task from a
 * TASK-N reference; the user must select an entry from the picker.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { parseInitiator, sessionLabel as sharedSessionLabel } from "@/app/chat/threads/sessionLabel";
import { Loader2, Search, X } from "lucide-react";
import { useAppStore } from "@/app/useAppStore";
import { useBots } from "@/lib/useBots";
import { BotSelect } from "@/app/chat/BotSelect";
import { type AgentTask } from "@/app/tasks/api";
import {
  useAttachTaskConversation,
  useLinkTaskTurn,
} from "@/app/tasks/taskContext/useTaskConversationContext";

const POPUP = "rounded-2xl border border-white/15 bg-slate-900/95 backdrop-blur shadow-2xl";
const LABEL = "text-caption font-semibold uppercase tracking-[0.14em] text-white/60";
const INPUT =
  "w-full rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-label text-white/90 placeholder-white/25 focus-visible:border-cyan-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/40";
const PRIMARY_BUTTON =
  "inline-flex items-center gap-1.5 rounded-lg border border-cyan-300/40 bg-cyan-500/20 px-3 py-1.5 text-caption font-semibold text-cyan-100 transition hover:border-cyan-300/60 hover:bg-cyan-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-40";
const SECONDARY_BUTTON =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-caption text-white/70 transition hover:border-white/30 hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40";

interface RawSession {
  id: string;
  bot_id: string;
  status: string;
  first_user_message?: string | null;
  started_at?: string | null;
  last_activity_at?: string | null;
  first_message_text?: string | null;
  initiated_by?: unknown;
  session_metadata?: { title?: string | null; title_source?: string | null } | null;
}

interface AttachSessionModeProps {
  mode: "attach-session";
  taskRef: string;
  onClose: () => void;
}

interface LinkTurnModeProps {
  mode: "link-turn";
  sessionId: string;
  botId: string;
  triggerMessageId: string;
  turnId?: string | null;
  onClose: () => void;
  /** Suggested task ref pre-filled in the search box. */
  initialTaskRef?: string | null;
}

type Props = AttachSessionModeProps | LinkTurnModeProps;

function shortSession(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function sessionLabel(session: RawSession): string {
  return sharedSessionLabel({
    title: session.session_metadata?.title,
    titleSource: session.session_metadata?.title_source,
    firstMessageText: session.first_message_text ?? session.first_user_message,
    initiatedBy: parseInitiator(session.initiated_by),
    startedAt: session.started_at,
  });
}

// ── attach-session mode ────────────────────────────────────────────
function AttachSessionModal({ taskRef, onClose }: AttachSessionModeProps) {
  const { bots } = useBots();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const [botSlug, setBotSlug] = useState<string>("");
  const sessionQuery = useQuery({
    queryKey: ["attach-task-sessions", botSlug, selectedUser],
    enabled: Boolean(botSlug && selectedUser),
    queryFn: async (): Promise<RawSession[]> => {
      const params = new URLSearchParams({ bot_id: botSlug, user: selectedUser, limit: "100" });
      const res = await fetch(`/api/chat/sessions?${params}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`sessions list failed (${res.status})`);
      return ((await res.json()) as { sessions?: RawSession[] }).sessions ?? [];
    },
  });
  const sessions = botSlug && selectedUser ? sessionQuery.data ?? [] : [];
  const loadError = sessionQuery.error?.message ?? null;
  const loading = Boolean(botSlug && selectedUser && sessionQuery.isPending);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const mutation = useAttachTaskConversation(taskRef);

  function submit() {
    if (!selectedSessionId || !botSlug) return;
    mutation.mutate(
      { sessionId: selectedSessionId, botId: botSlug, source: "MANUAL" },
      {
        onSuccess: () => onClose(),
      },
    );
  }

  return (
    <PopupShell label="Attach a conversation" onClose={onClose} closeDisabled={mutation.isPending}
      overlayClassName="bg-slate-950/70" panelClassName={`${POPUP} p-4`}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-label font-semibold text-white/90">
            Attach a conversation to {taskRef}
          </h2>
          <button type="button" onClick={onClose} disabled={mutation.isPending} className={SECONDARY_BUTTON} aria-label="Close">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mb-3 flex flex-col gap-1">
          <span className={LABEL}>Bot</span>
          <BotSelect
            bots={bots}
            value={botSlug}
            onChange={(slug) => {
              setBotSlug(slug);
              setSelectedSessionId(null);
            }}
            placeholder="Choose a bot…"
            ariaLabel="Bot"
            groupByKind
            size="md"
            className="w-full justify-between"
          />
        </div>

        <div className="mb-3 flex flex-col gap-1">
          <label className={LABEL}>Session</label>
          <div className="max-h-[280px] overflow-y-auto rounded-lg border border-white/10 bg-white/[0.02]">
            {!botSlug && (
              <p className="px-3 py-6 text-center text-caption italic text-white/40">
                Pick a bot to list their conversations.
              </p>
            )}
            {botSlug && loading && (
              <p className="flex items-center justify-center gap-1 px-3 py-6 text-caption text-white/50">
                <Loader2 className="h-3 w-3 animate-spin" /> Loading…
              </p>
            )}
            {botSlug && !loading && loadError && (
              <p className="px-3 py-6 text-center text-caption text-rose-200">
                Failed to load sessions: {loadError}
              </p>
            )}
            {botSlug && !loading && !loadError && sessions.length === 0 && (
              <p className="px-3 py-6 text-center text-caption italic text-white/40">
                No conversations for this bot yet.
              </p>
            )}
            {sessions.map((session) => {
              const isSelected = session.id === selectedSessionId;
              return (
                <button
                  type="button"
                  key={session.id}
                  onClick={() => setSelectedSessionId(session.id)}
                  className={`block w-full border-t border-white/[0.06] px-3 py-2 text-left text-caption first:border-t-0 ${
                    isSelected
                      ? "bg-cyan-500/[0.16] text-cyan-100"
                      : "text-white/80 hover:bg-white/[0.05]"
                  }`}
                >
                  <span className="block truncate font-medium">{sessionLabel(session)}</span>
                  <span className="mt-0.5 block font-mono text-caption text-white/40">
                    {shortSession(session.id)} · {session.status}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {mutation.error && (
          <p className="mb-2 text-caption text-rose-200">
            Failed to attach: {(mutation.error as Error).message}
          </p>
        )}

        <div className="flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} disabled={mutation.isPending} className={SECONDARY_BUTTON}>Cancel</button>
          <button
            type="button"
            onClick={submit}
            disabled={!selectedSessionId || mutation.isPending}
            className={PRIMARY_BUTTON}
          >
            {mutation.isPending && <Loader2 className="h-3 w-3 animate-spin" />} Attach
          </button>
        </div>
    </PopupShell>
  );
}

// ── link-turn mode ─────────────────────────────────────────────────
function LinkTurnModal({
  sessionId,
  botId,
  triggerMessageId,
  turnId,
  initialTaskRef,
  onClose,
}: LinkTurnModeProps) {
  const [query, setQuery] = useState(initialTaskRef?.trim() ?? "");
  const trimmed = query.trim();
  const searchQuery = useQuery({
    queryKey: ["link-task-search", trimmed],
    enabled: trimmed.length >= 2,
    queryFn: async (): Promise<AgentTask[]> => {
      const params = new URLSearchParams({ q: trimmed, limit: "12" });
      const res = await fetch(`/api/tasks/tasks?${params}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`search failed (${res.status})`);
      return ((await res.json()) as { tasks?: AgentTask[] }).tasks ?? [];
    },
  });
  const results = trimmed.length >= 2 ? searchQuery.data ?? [] : [];
  const loading = trimmed.length >= 2 && searchQuery.isPending;
  const searchError = trimmed.length >= 2 ? searchQuery.error?.message ?? null : null;
  const [selectedTaskRef, setSelectedTaskRef] = useState<string | null>(
    initialTaskRef?.trim() || null,
  );
  // TASK-705 al fix F1: useLinkTaskTurn no longer takes taskRef at construction
  // — the picker selection travels in mutation VARS at click time, so a
  // selection change (or a stale ref) between construction and confirm can't
  // corrupt the write. Cross-mode consistency with the auto-link path.
  const mutation = useLinkTaskTurn();

  const hasResults = results.length > 0;
  const currentSelection = results.find((r) => r.shortId === selectedTaskRef) ?? null;

  function submit() {
    // Capture the ref value AT CLICK TIME — snap it into a local so a race
    // with picker state changes (e.g., the search debounce clearing results
    // mid-click) can't shift it out from under mutate.
    const targetTaskRef = selectedTaskRef;
    if (!targetTaskRef) return;
    mutation.mutate(
      {
        taskRef: targetTaskRef,
        sessionId,
        triggerMessageId,
        botId,
        turnId: turnId ?? null,
        source: "MANUAL",
      },
      { onSuccess: () => onClose() },
    );
  }

  return (
    <PopupShell label="Link this turn to a task" onClose={onClose} closeDisabled={mutation.isPending}
      overlayClassName="bg-slate-950/70" panelClassName={`${POPUP} p-4`}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-label font-semibold text-white/90">Link this turn to a task</h2>
          <button type="button" onClick={onClose} disabled={mutation.isPending} className={SECONDARY_BUTTON} aria-label="Close">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mb-3 flex flex-col gap-1">
          <label htmlFor="link-modal-search" className={LABEL}>Find a task</label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" />
            <input
              id="link-modal-search"
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelectedTaskRef(null);
              }}
              placeholder="TASK-42 or keyword…"
              className={`${INPUT} pl-8`}
              autoFocus
            />
          </div>
          <span className="text-caption text-white/40">
            Never persists from typed text — pick an entry below.
          </span>
        </div>

        <div className="mb-3 flex flex-col gap-1">
          <label className={LABEL}>Matches</label>
          <div className="max-h-[240px] overflow-y-auto rounded-lg border border-white/10 bg-white/[0.02]">
            {trimmed.length < 2 && (
              <p className="px-3 py-6 text-center text-caption italic text-white/40">
                Type at least 2 characters.
              </p>
            )}
            {trimmed.length >= 2 && loading && (
              <p className="flex items-center justify-center gap-1 px-3 py-6 text-caption text-white/50">
                <Loader2 className="h-3 w-3 animate-spin" /> Searching…
              </p>
            )}
            {trimmed.length >= 2 && !loading && searchError && (
              <p className="px-3 py-6 text-center text-caption text-rose-200">
                Search failed: {searchError}
              </p>
            )}
            {trimmed.length >= 2 && !loading && !searchError && !hasResults && (
              <p className="px-3 py-6 text-center text-caption italic text-white/40">
                No matches.
              </p>
            )}
            {results.map((task) => {
              const isSelected = task.shortId === selectedTaskRef;
              return (
                <button
                  type="button"
                  key={task.id}
                  onClick={() => setSelectedTaskRef(task.shortId)}
                  className={`block w-full border-t border-white/[0.06] px-3 py-2 text-left first:border-t-0 ${
                    isSelected
                      ? "bg-cyan-500/[0.16] text-cyan-100"
                      : "text-white/80 hover:bg-white/[0.05]"
                  }`}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="font-mono text-caption font-semibold uppercase tracking-wider text-cyan-200">
                      {task.shortId}
                    </span>
                    <span className="truncate text-caption">{task.title}</span>
                  </span>
                  {task.status && (
                    <span className="mt-0.5 block text-caption uppercase tracking-wider text-white/40">
                      {task.status.toLowerCase()}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {mutation.error && (
          <p className="mb-2 text-caption text-rose-200">
            Failed to link: {(mutation.error as Error).message}
          </p>
        )}

        <div className="flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} disabled={mutation.isPending} className={SECONDARY_BUTTON}>Cancel</button>
          <button
            type="button"
            onClick={submit}
            disabled={!currentSelection || mutation.isPending}
            className={PRIMARY_BUTTON}
          >
            {mutation.isPending && <Loader2 className="h-3 w-3 animate-spin" />} Link
            {currentSelection ? ` to ${currentSelection.shortId}` : ""}
          </button>
        </div>
    </PopupShell>
  );
}

export function LinkToTaskModal(props: Props) {
  if (props.mode === "attach-session") return <AttachSessionModal {...props} />;
  return <LinkTurnModal {...props} />;
}

export default LinkToTaskModal;
