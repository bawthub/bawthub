"use client";

import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { Button, Notice } from "@/lib/ui";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { asSentence } from "@/lib/asSentence";
import { SettingSwitch } from "../../settings/context/_components/ContextSettingEditor";
import { ContextFold } from "../../settings/context/_components/ContextSection";
import { ToggleButton } from "./ToggleButton";
import { WorkingMemoryItemCard } from "./WorkingMemoryItemCard";
import { useWorkingMemory } from "../_lib/useWorkingMemory";
import { WORKING_MEMORY_VIEWS, groupByView, type WorkingMemoryView } from "../_lib/workingMemory";

const EMPTY_TEXT: Record<WorkingMemoryView, string> = {
  active: "No planned or active items.",
  blocked: "Nothing blocked.",
  archived: "No done or cancelled items.",
  removed: "Nothing removed.",
};

function firstNonEmptyView(groups: Record<WorkingMemoryView, unknown[]>, purgedCount: number): WorkingMemoryView {
  const found = WORKING_MEMORY_VIEWS.find(({ value }) =>
    groups[value].length > 0 || (value === "removed" && purgedCount > 0));
  return found?.value ?? "active";
}

/**
 * the user's owner view of one bot's working memory (llm-bawt TASK-1281 slice 3).
 * Item edits and the opt-in save immediately; they are not part of the bot
 * profile form's Save. A bot that isn't opted in stays readable and editable,
 * so items can be cleaned up after disabling it.
 *
 * Mounted in the bot editor and in chat's Working memory dialog (TASK-1333);
 * each host passes the user it already has in context. With `number` it is one
 * of the editor's numbered folds; the dialog has its own frame.
 */
export function WorkingMemorySection({ botId, user, number }: { botId: string; user: string | null; number?: number }) {
  const userId = user?.trim() ?? ""; // UserGate guarantees one; empty = nothing loads
  const botIcon = useBotIcon();
  const memory = useWorkingMemory(botId, userId);
  // null = automatic: the first view with anything in it, until the user picks one.
  const [picked, setView] = useState<WorkingMemoryView | null>(null);
  const groups = useMemo(() => groupByView(memory.list?.items ?? []), [memory.list]);
  const purged = memory.list?.purged ?? [];
  const view = picked ?? firstNonEmptyView(groups, purged.length);

  const folded = number !== undefined;
  const countOf = (value: WorkingMemoryView) => groups[value].length + (value === "removed" ? purged.length : 0);
  const refresh = (
    <Button variant="icon" size="sm" title="Refresh" aria-label="Refresh working memory" className={folded ? "h-11 w-11" : undefined}
      onClick={() => void memory.reload()} disabled={memory.loading}>
      <RefreshCw className={`h-3.5 w-3.5 ${memory.loading ? "animate-spin" : ""}`} />
    </Button>
  );
  // Whether the bot has one at all is an admin's setting; the items are the user's own.
  const isAdmin = useIsAdmin();
  const optIn ="Per-bot opt-in (working_memory_enabled): the bot's working_memory_* tools, prompt section and change notice";
  const body = (
    <>
      {memory.enabledError && (
        <Notice tone="error" size="sm">
          {memory.enabledError}
        </Notice>
      )}
      {memory.enabled === false && !memory.refusal && (
        <p className="text-caption text-white/35">
          Off: the bot has no working-memory tools, section or notice. Existing items stay editable here.
          A change to the section reaches a live session at its next /new or after a manual /compact.
        </p>
      )}

      {memory.refusal ? (
        <Notice tone="warning" size="sm">
          {memory.refusal.code === "protected_bot"
            ? `Working memory is refused for ${botId}: ${asSentence(memory.refusal.message)}`
            : `Working memory unavailable: ${memory.refusal.message}`}
        </Notice>
      ) : (
        <>
          {!folded && (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Working memory views">
              {WORKING_MEMORY_VIEWS.map((option) => (
                <ToggleButton
                  key={option.value}
                  label={`${option.label} ${countOf(option.value)}`}
                  active={view === option.value}
                  onClick={() => setView(option.value)}
                />
              ))}
            </div>
          )}

          {memory.list === null && memory.loading ? (
            <p className="text-caption text-white/40">Loading…</p>
          ) : (
            <>
              {groups[view].length === 0 && !(view === "removed" && purged.length > 0) && (
                <p className="text-caption text-white/40">{EMPTY_TEXT[view]}</p>
              )}
              <ul className={folded ? "divide-y divide-white/[0.08]" : "space-y-1.5"}>
                {groups[view].map((item) => (
                  <WorkingMemoryItemCard
                    key={`${item.id}:${item.removed_at ? "removed" : "live"}`}
                    item={item}
                    flat={folded}
                    onUpdate={memory.update}
                    onAccept={memory.accept}
                    onRemove={memory.remove}
                  />
                ))}
              </ul>
              {view === "removed" && purged.length > 0 && (
                <div className="space-y-0.5 text-caption text-white/35">
                  <p className="uppercase tracking-[0.12em]">Purged (text erased)</p>
                  {purged.map((entry) => (
                    <p key={entry.id} className="font-mono">
                      {entry.id.slice(0, 8)} · {new Date(entry.purged_at).toLocaleString()}
                    </p>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );

  if (folded) {
    const status = memory.refusal ? "Unavailable" : memory.list && memory.enabled !== null
      ? `${memory.enabled ? "On" : "Off"} · ${countOf("active")} active` : memory.loading ? "Loading…" : "";
    return (
      <ContextFold number={number} title="Working memory" defaultOpen
        end={<>
          <span className="mr-3 @max-[526px]:hidden">{userId}{memory.list ? ` · v${memory.list.version}` : ""}</span>
          {status}
        </>}>
        <div className="flex flex-wrap items-center gap-x-3 px-[var(--pad)] py-1.5">
          {!memory.refusal && (
            <div role="group" aria-label="Working memory views"
              className="flex min-w-0 flex-1 flex-wrap gap-1 @max-[526px]:grid @max-[526px]:basis-full @max-[526px]:grid-cols-2">
              {WORKING_MEMORY_VIEWS.map((option) => (
                <button key={option.value} type="button" aria-pressed={view === option.value} onClick={() => setView(option.value)}
                  className={`min-h-11 rounded-lg px-2.5 text-left text-label tabular-nums transition hover:bg-white/[0.055] hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 ${view === option.value ? "bg-cyan-400/10 text-cyan-200" : "text-white/75"}`}>
                  {option.label} {countOf(option.value)}
                </button>
              ))}
            </div>
          )}
          <div className="ml-auto flex items-center gap-2.5">
            {isAdmin && <SettingSwitch label="Working memory" title={optIn} on={memory.enabled === true}
              disabled={memory.enabled === null || memory.savingEnabled} onChange={(on) => void memory.setEnabled(on)} />}
            {refresh}
          </div>
        </div>
        <div className="space-y-2.5 px-[var(--pad)] pb-2 empty:hidden">{body}</div>
      </ContextFold>
    );
  }

  return (
    <section className="rounded-lg border border-white/10 bg-black/20 p-2 space-y-2.5" aria-label="Working memory">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-caption uppercase tracking-[0.14em] text-white/35">Working memory</p>
        <span className="text-caption text-white/45">
          {botIcon(botId)} {botId} · {userId}
          {memory.list ? ` · v${memory.list.version}` : ""}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          {isAdmin ? <ToggleButton
            label={memory.enabled ? "Enabled" : "Disabled"}
            active={memory.enabled === true}
            disabled={memory.enabled === null || memory.savingEnabled}
            onClick={() => void memory.setEnabled(!memory.enabled)}
            title={optIn}
          /> : memory.enabled !== null && <span className="text-caption text-white/60">{memory.enabled ? "On" : "Off"}</span>}
          {refresh}
        </div>
      </div>
      {body}
    </section>
  );
}
