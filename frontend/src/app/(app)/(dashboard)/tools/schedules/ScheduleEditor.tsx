import { mayDiscard } from "@/lib/ui/confirmAction";
import { useRef, useState } from "react";
import { X } from "lucide-react";
import { BotSelect } from "@/lib/bots/BotSelect";
import ScheduleOverlay from "./ScheduleOverlay";
import { useQueryClient } from "@tanstack/react-query";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useAppStore } from "@/lib/useAppStore";
import { useModels } from "@/lib/useModels";
import { ModelSelect } from "@/app/models/ModelSelect";
import { copiedPrompt, newerRevision, SCHEDULE_CHANGED, scheduleFieldChanged, scheduleMutation, schedulesKey, type PromptSchedule, type ScheduleInput } from "./api";
import { initialTiming } from "./timing";
import TimingFields, { useTimingPreview } from "./TimingFields";
import { AutoRouteTarget } from "@/app/tools/routing/AutoRouteTarget";
import { useRoutingModels } from "@/app/tools/routing/useRouting";
import { randomUuid } from "@/lib/randomUuid";

export interface ScheduleSeed { prompt?: string; bot_id?: string; requested_model?: string | null; user?: string }
export default function ScheduleEditor({ user, schedule: liveSchedule, duplicate = false, seed, onClose, onSaved }: {
  user: string; schedule?: PromptSchedule; duplicate?: boolean; seed?: ScheduleSeed; onClose: () => void; onSaved: (schedule: PromptSchedule) => void;
}) {
  // Freeze the revision and definition that seeded the draft. Background SSE/refetches must not upgrade expected_revision underneath unsaved edits.
  const [schedule] = useState(liveSchedule);
  // Moves only after a refused save told the user about the newer version.
  const expectedRevision = useRef(schedule?.revision ?? 0);
  const { bots, isLoading: botsLoading } = useBots();
  const { models, isLoading: modelsLoading } = useModels();
  const routingCatalog = useRoutingModels("schedule");
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => ({
    name: schedule ? `${schedule.name}${duplicate ? " (copy)" : ""}`.slice(0, 120) : "",
    description: schedule?.description ?? "", prompt: schedule && duplicate ? copiedPrompt(schedule) : schedule?.prompt ?? seed?.prompt ?? "",
    bot_id: schedule?.bot_id ?? seed?.bot_id ?? "", requested_model: schedule?.requested_model ?? seed?.requested_model ?? null,
    target_mode: schedule?.target_mode ?? "specific" as "specific" | "auto",
    candidate_bot_ids: schedule?.candidate_bot_ids ?? null as string[] | null,
    clear_context: schedule?.clear_context ?? true, augment_memory: schedule?.augment_memory ?? true,
    enabled: duplicate ? false : schedule?.enabled ?? true,
    missed_policy: schedule?.missed_policy ?? "run_latest", misfire_grace_seconds: schedule?.misfire_grace_seconds ?? 3600,
  }));
  const [timing, setTiming] = useState(() => initialTiming(schedule));
  const initial = useRef(JSON.stringify([form, timing]));
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // Reuse a key across transport failure/retry of the exact same create intent.
  const createIntent = useRef<{ payload: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const preview = useTimingPreview(user, timing);
  const bot = bots.find((item) => item.slug === form.bot_id);
  const update = <K extends keyof typeof form>(field: K, value: (typeof form)[K]) => setForm((current) => ({ ...current, [field]: value }));
  const autoTarget = form.target_mode === "auto";
  // A chat bot runs it as a normal turn in the current chat, so the context and memory choices don't apply (TASK-2817).
  const chatBot = !autoTarget && bot && !isAgentBot(bot) ? bot : null;
  const targetValid = autoTarget ? form.candidate_bot_ids === null || form.candidate_bot_ids.length > 0 : !!form.bot_id;
  const canSave = !!user && !!form.name.trim() && !!form.prompt.trim() && targetValid && !preview.loading && !preview.error && !!preview.timing && !!preview.result?.occurrences.length && !busy;
  const close = async () => {
    if (busy) return;
    if (!(await mayDiscard(initial.current !== JSON.stringify([form, timing]), {
      title: "Discard this schedule draft?",
      description: seed ? "Your original chat draft is unchanged." : "Your changes won’t be saved.",
    }))) return;
    onClose();
  };
  async function save(enabled: boolean) {
    if (!canSave || inFlight.current || !preview.timing) return;
    inFlight.current = true; setBusy(true); setError(null);
    const payload: ScheduleInput = { ...form, name: form.name.trim(), timing: preview.timing, enabled,
      bot_id: autoTarget ? null : form.bot_id, candidate_bot_ids: autoTarget ? form.candidate_bot_ids : null,
      ...(duplicate && schedule?.for_user ? { for_user: true } : {}) };
    try {
      let saved: PromptSchedule;
      if (schedule && !duplicate) {
        // Send only changed fields. Metadata-only edits remain legal during a running occurrence.
        const originalTiming = JSON.stringify(initialTiming(schedule));
        const patch: Record<string, unknown> = { expected_revision: expectedRevision.current };
        for (const [key, value] of Object.entries(payload)) {
          if (key === "timing") { if (JSON.stringify(timing) !== originalTiming) patch.timing = value; }
          else if (scheduleFieldChanged(schedule, key as keyof ScheduleInput, value)) patch[key] = value;
        }
        saved = await scheduleMutation<PromptSchedule>(user, `/${encodeURIComponent(schedule.id)}`, patch, "PATCH");
      } else {
        const serialized = JSON.stringify(payload);
        if (createIntent.current?.payload !== serialized) createIntent.current = { payload: serialized, key: randomUuid() };
        saved = await scheduleMutation<PromptSchedule>(user, "", { ...payload, idempotency_key: createIntent.current.key });
      }
      void queryClient.invalidateQueries({ queryKey: schedulesKey(user) });
      if (useAppStore.getState().selectedUser === user) onSaved(saved);
    } catch (cause) {
      const newer = schedule && !duplicate ? await newerRevision(user, schedule.id, expectedRevision.current, cause) : null;
      if (newer !== null) expectedRevision.current = newer;
      setError(newer !== null ? SCHEDULE_CHANGED : cause instanceof Error ? cause.message : String(cause));
    }
    finally { inFlight.current = false; setBusy(false); }
  }
  const title = duplicate ? "Duplicate schedule" : schedule ? "Edit schedule" : "Create schedule";
  return <ScheduleOverlay title={title} onClose={close}><form className="schedule-editor" onSubmit={(event) => { event.preventDefault(); void save(form.enabled); }}>
    <header className="schedule-editor-header flex items-center gap-3">
      <div className="flex-1 min-w-0"><h1 className="text-heading font-semibold">{duplicate ? "Duplicate schedule" : schedule ? "Edit schedule" : "Create schedule"}</h1><p className="text-body text-white/60">Owner: {user}{chatBot ? ` · Runs in your current chat with ${chatBot.name}.` : (autoTarget || bot) && " · Runs in an automation conversation, not your active chat."}</p></div>
      <button type="button" className="schedule-button" aria-label="Close editor" onClick={close} disabled={busy}><X size={18} /></button>
    </header>
    <div className="schedule-editor-body space-y-4">
    {duplicate && <p className="rounded-lg border border-amber-300/20 p-3 text-amber-100">This is an unsaved copy, paused by default. Review its timing before saving.{schedule?.ring && " The copy sends a notification instead of calling. For another call, ask the bot for one."}</p>}
    {seed && <p className="text-body text-white/60">Copied text only. Chat attachments are not scheduled. Your original chat draft stays unchanged.</p>}
    <fieldset disabled={busy} className="grid min-w-0 gap-5 lg:grid-cols-2">
      <div className="space-y-5 min-w-0">
        <section className="schedule-panel space-y-4" aria-labelledby="schedule-what">
          <h2 id="schedule-what" className="text-title font-semibold">What</h2>
          <label className="schedule-label">Name *<input required autoFocus maxLength={120} value={form.name} onChange={(e) => update("name", e.target.value)} /></label>
          <label className="schedule-label">Description<textarea maxLength={2000} rows={2} value={form.description} onChange={(e) => update("description", e.target.value)} /><span className="text-body text-white/60">For your reference; not included in the prompt.</span></label>
          <label className="schedule-label">Prompt *<textarea required rows={8} maxLength={100000} value={form.prompt} onChange={(e) => update("prompt", e.target.value)} placeholder="What should the bot do?" /></label>
          <fieldset className="space-y-3"><legend className="mb-2">Target *</legend>
            <div className="flex flex-wrap gap-3">{([["specific", "Specific bot"], ["auto", "Automatic · oldest first"]] as const).map(([value, label]) => <label key={value} className="schedule-check min-h-11"><input type="radio" name="schedule-target" checked={form.target_mode === value} onChange={() => setForm((current) => ({ ...current, target_mode: value, requested_model: null }))} />{label}</label>)}</div>
            {autoTarget ? <AutoRouteTarget user={user} candidates={form.candidate_bot_ids} onChange={(value) => update("candidate_bot_ids", value)} model={form.requested_model} disabled={busy} />
              : <BotSelect bots={bots} value={form.bot_id} disabled={botsLoading || busy} onChange={(slug) => { update("bot_id", slug); update("requested_model", null); }} groupByKind size="md" className="self-start min-h-11" ariaLabel="Target bot" placeholder={form.bot_id || "Select a bot"} />}
          </fieldset>
          {!botsLoading && !bots.length && <p role="alert" className="schedule-error">No bot catalog is available. Refresh or try again later.</p>}
          <div className="space-y-2"><p id="schedule-model-label">Model</p>
            <p className="text-body text-white/60">{form.requested_model ? "Explicit model for this schedule" : "Uses the selected bot’s default at run time"}</p>
            <ModelSelect value={form.requested_model ?? ""} onChange={(model) => update("requested_model", model || null)} models={autoTarget ? routingCatalog.models : models} agentBackend={autoTarget ? "claude-code" : bot?.agent_backend} placeholder="Bot default at run time" disabled={(autoTarget ? routingCatalog.isPending || routingCatalog.isError : modelsLoading || !form.bot_id) || busy} footerNote="Overrides this schedule only. The bot's saved default is not changed." />
            {form.requested_model && <button type="button" className="min-h-11 text-body text-cyan-200 underline" onClick={() => update("requested_model", null)}>Use bot default</button>}
            {autoTarget && routingCatalog.error && <p role="alert" className="schedule-error">Could not load model routes: {routingCatalog.error.message}</p>}
            <p className="text-body text-white/60">Choose a model to override the default for this schedule only. The server verifies bot and model support before saving and dispatch.</p>
          </div>
        </section>
        <section className="schedule-panel space-y-3" aria-labelledby="schedule-context">
          <h2 id="schedule-context" className="text-title font-semibold">Context</h2>
          <label className={`schedule-check${chatBot ? " opacity-50" : ""}`}><input type="checkbox" disabled={!!chatBot} checked={!chatBot && form.clear_context} onChange={(e) => update("clear_context", e.target.checked)} />Start each run with fresh conversation context.</label>
          <p className="text-body text-white/60">{chatBot ? `Only for agent bots. ${chatBot.name} sees your current chat and its memories.` : "On: a fresh, non-active automation thread for every run. Off: reuse this schedule’s own thread for the selected bot. Automatic routing never shares a thread across different bots. Neither choice resets your active chat, deletes history or memories, or removes personality/profile information."}</p>
        </section>
        <details className="schedule-panel space-y-4">
          <summary className="min-h-11 cursor-pointer font-semibold">Advanced · memory & missed runs</summary>
          <label className="schedule-label">Missed-run policy<select value={form.missed_policy} onChange={(e) => update("missed_policy", e.target.value as "skip" | "run_latest")}><option value="run_latest">Run the latest eligible missed occurrence</option><option value="skip">Skip missed occurrences</option></select></label>
          <label className="schedule-label">Start deadline / grace (seconds)<input type="number" required min={60} max={604800} step={1} value={form.misfire_grace_seconds} onChange={(e) => update("misfire_grace_seconds", Number(e.target.value))} /><span className="text-body text-white/60">60 seconds–7 days. Default 3,600 seconds (1 hour); no unlimited catch-up.</span></label>
          <label className={`schedule-check${chatBot ? " opacity-50" : ""}`}><input type="checkbox" disabled={!!chatBot} checked={!!chatBot || form.augment_memory} onChange={(e) => update("augment_memory", e.target.checked)} />Include relevant memories in context</label>
        </details>
      </div>
      <TimingFields value={timing} onChange={setTiming} preview={preview} />
    </fieldset>
    {error && <div className="schedule-error" role="alert" tabIndex={-1} ref={(element) => element?.focus()}>{error}<p className="mt-2">Your draft is still here.</p></div>}
    </div>
    <div className="schedule-editor-footer flex flex-wrap items-center gap-3">
      <label className="schedule-check flex-1"><input disabled={busy} type="checkbox" checked={form.enabled} onChange={(e) => update("enabled", e.target.checked)} />Enable automatic runs after saving</label>
      <button type="button" className="schedule-button" disabled={!canSave} onClick={(event) => { if (event.currentTarget.form?.reportValidity()) void save(false); }}>Save paused</button>
      <button type="submit" className="schedule-button schedule-primary" disabled={!canSave}>{busy ? "Saving…" : form.enabled ? "Save schedule" : "Save paused schedule"}</button>
    </div>
  </form></ScheduleOverlay>;
}
