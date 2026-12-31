import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toolsApi, type BotProfileDetail } from "@/app/tools/api";
import { useToolsContext } from "@/app/tools/useToolsContext";
import {
  GLOBAL_SETTINGS, clearRuntimeSetting, fetchRuntimeSettings, saveRuntimeSetting, useRuntimeSettings, type SettingsScope,
} from "@/app/tools/runtimeSettings";
import { BOTS_QUERY_KEY, useBots, type BotRecord } from "@/lib/useBots";
import type { PurgeReceipt } from "./purgePreview";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { BEHAVIOR_TAG, withTag } from "@/lib/botTags";
import { tagSetChanged } from "@/app/tools/botTagAssignment";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import type { BotEditorForm, PromptRevision } from "./types";
import { COMPACT_SIZE_KEY, compactSizeField, compactSizeSetting, useCompactSize, withSavedCompactSize } from "./compactSize";
import { TIMEOUT_KEY, timeoutSetting, toForm } from "./botForm";
import { liveVoiceConnected } from "./liveVoice";
import { checksNarratorModel, narratorDefault, narratorProblem } from "@/app/tools/narratorModel";
import { runtimeFields, withRemoteRuntime } from "./runtimeSwitch";
import { profilePayload } from "./botPayload";
import { PROMPT_CACHE_TTL_KEY, storedRow, type StoredSettingRow } from "./promptCacheTtl";
import { missingModel } from "./modelRule";
import { persistRevisions, readRevisions } from "./revisions";
import { isSelectionCurrent } from "./selectionGuard";
import { emitAppEvent, onAppEvent } from "@/lib/appEvents";
import { usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { botAliasTarget, currentBotId } from "@/app/(app)/(fullscreen)/_botShell/botRouteState";
import { keepLaterEdits } from "@/lib/keepLaterEdits";
import { asSentence } from "@/lib/asSentence";

/** `bot_profile_changed`: `runtime` is present when a profile save sent it, `renamed_from` when its ID changed. */
interface BotRuntimeChanged {
  bot_id: string;
  renamed_from?: string;
  identity?: { name: string; default_voice?: string | null };
  runtime?: Pick<BotProfileDetail, "agent_backend" | "agent_backend_config" | "harness" | "default_model"
    | "endpoint_id" | "secondary_endpoint_id" | "uses_tools" | "last_choice_by_runtime">;
}

const NO_AGENT = { agent_backend: "default", endpoint_id: null, agent_compact_size: "" };

/** The bot being edited: which one, its form against what the server has, and saving, reactivating or deleting it. */
export function useBotEditor() {
  const queryClient = useQueryClient();
  const { setEntry } = usePreferences();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const requestedSlug = searchParams.get("bot")?.trim() || "";
  const { selectedBot: navbarSelectedBot, selectedUser } = useToolsContext();
  const sharedSelectedSlug = navbarSelectedBot.trim();
  const { bots, error: botsError } = useBots({ includeInactive: true });
  const [selectedSlug, setSelectedSlug] = useState("");
  const [activeProfile, setActiveProfile] = useState<BotProfileDetail | null>(null);
  const [editorForm, setForm] = useState<BotEditorForm | null>(null);
  // The form belongs to the bot it was loaded from. While another bot is
  // selected and still loading (or failed to load), there is nothing to edit.
  // A bot whose ID changed (TASK-4564) is still the one loaded.
  const loadedSlug = activeProfile?.slug ?? "";
  const renamed = !!loadedSlug && loadedSlug !== selectedSlug && botAliasTarget(loadedSlug, bots) === selectedSlug;
  const form = loadedSlug === selectedSlug || renamed ? editorForm : null;
  const { endpoint: chosenEndpoint } = useCompactSize(form ?? NO_AGENT);
  const [revisions, setRevisions] = useState<PromptRevision[]>([]);
  // Slug the `revisions` list was loaded for; guards the persist effect.
  const [revisionsSlug, setRevisionsSlug] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Global prompt_cache_ttl, so the per-bot field can show what Inherit resolves to.
  const [globalPromptCacheTtl, setGlobalPromptCacheTtl] = useState<StoredSettingRow>(null);
  // Baseline snapshot of the last server-synced form, for dirty detection.
  // Recomputing the baseline via toForm(activeProfile) dropped the bot's
  // runtime settings (history_scope, max_context, prompt_cache_ttl),
  // so any bot with a non-default runtime setting mis-flagged as "Unsaved" on
  // load. Snapshot the exact loaded/saved form instead.
  const [baselineForm, setBaselineForm] = useState<BotEditorForm | null>(null);
  /** Goes up each time the form is put back to the saved bot: loaded, saved or discarded. */
  const [settled, setSettled] = useState(0);
  // The chat menu can save this size while the editor is open beside it.
  const liveSettings = useRuntimeSettings(form ? { type: "bot", slug: loadedSlug } : null).data;
  const savedCompactSize = liveSettings && compactSizeField(liveSettings.settings);
  if (form && baselineForm && savedCompactSize !== undefined && baselineForm.agent_compact_size !== savedCompactSize) {
    const next = withSavedCompactSize(form, baselineForm, savedCompactSize);
    setForm(next.form);
    setBaselineForm(next.baseline);
  }
  const latestProfileRequestRef = useRef(0);
  /** The ID the open bot was followed to without loading it again. */
  const followedRef = useRef("");
  const { invalidate: invalidateTagCatalog } = useBotTagCatalog();
  const [reactivating, setReactivating] = useState(false);

  const loadSelectedBotFromServer = useCallback(
    async (slug: string, options?: { showReloadMessage?: boolean }) => {
      if (!slug) return;
      const requestId = latestProfileRequestRef.current + 1;
      latestProfileRequestRef.current = requestId;
      setError(null);
      setLoadFailed(false);

      try {
        const [detail, botSettings, globalSettings] = await Promise.all([
          toolsApi.getBotProfile(slug, failureShownByCaller()), // The page shows it, with Retry.
          fetchRuntimeSettings(queryClient, { type: "bot", slug }),
          fetchRuntimeSettings(queryClient, GLOBAL_SETTINGS),
        ]);
        if (requestId !== latestProfileRequestRef.current) return;

        const defaultVoice = detail.default_voice || "";
        setGlobalPromptCacheTtl(
          storedRow(globalSettings.settings, PROMPT_CACHE_TTL_KEY)
        );
        setActiveProfile(detail);
        const loadedForm = toForm(detail, defaultVoice, botSettings.settings);
        setForm(loadedForm);
        setBaselineForm(loadedForm);
        setSettled((count) => count + 1);
        setRevisions(readRevisions(slug));
        setRevisionsSlug(slug);

        if (options?.showReloadMessage) {
          notify.success("Reloaded profile from server.");
        }
      } catch (err) {
        if (requestId !== latestProfileRequestRef.current) return;
        setLoadFailed(true);
        setError(err instanceof Error ? err.message : "Failed to load bot profile");
      }
    },
    [queryClient]
  );

  // Single resolver for which bot is being edited. Resolution order:
  //   1. A genuine ?bot= change (explicit navigation) always wins.
  //   2. Otherwise keep the current pick — a manual roster click is never
  //      overridden by a re-run of this effect (this is the bug fix).
  //   3. First load only: ?bot= -> navbar/global selection -> first bot.
  // Tracking the previous requestedSlug is what distinguishes "user navigated
  // to a new bot" from "this effect merely re-ran because some dep changed".
  const prevRequestedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    if (!bots.length) return;
    // An old ID still names its bot after a rename.
    const live = (slug: string) => {
      const id = slug && currentBotId(slug, bots);
      return bots.some((bot) => bot.slug === id) ? id : "";
    };

    const requestedChanged = requestedSlug !== prevRequestedSlugRef.current;
    prevRequestedSlugRef.current = requestedSlug;

    setSelectedSlug((prev) => {
      return (requestedChanged && live(requestedSlug)) || live(prev) || live(requestedSlug) || live(sharedSelectedSlug) || bots[0].slug;
    });
  }, [bots, requestedSlug, sharedSelectedSlug]);

  // An address that names a bot follows the one opened here (picked, created, or left
  // after a delete), so a reload, a shared link and the tabs' links keep that bot.
  const addressedSlugRef = useRef("");
  useEffect(() => {
    if (addressedSlugRef.current === selectedSlug) return;
    addressedSlugRef.current = selectedSlug;
    if (!selectedSlug || !requestedSlug || requestedSlug === selectedSlug) return;
    const next = new URLSearchParams(searchParams);
    next.set("bot", selectedSlug);
    router.replace(`${pathname}?${next}${window.location.hash}`);
  }, [selectedSlug, requestedSlug, searchParams, pathname, router]);

  useEffect(() => {
    if (!selectedSlug) return;
    if (renamed) {
      // Everything loaded and typed goes on under the new ID; nothing is read again.
      followedRef.current = selectedSlug;
      queueMicrotask(() => {
        setActiveProfile((profile) => profile && { ...profile, slug: selectedSlug });
        setRevisions(readRevisions(selectedSlug));
        setRevisionsSlug(selectedSlug);
      });
      return;
    }
    if (followedRef.current === selectedSlug) return;
    followedRef.current = "";
    // queueMicrotask wraps the loadSelectedBotFromServer call (which calls
    // setState internally) so it lives in a callback (react-hooks rule).
    queueMicrotask(() => void loadSelectedBotFromServer(selectedSlug));
  }, [loadSelectedBotFromServer, renamed, selectedSlug]);

  useEffect(() => {
    persistRevisions(selectedSlug, revisionsSlug, revisions);
  }, [revisions, revisionsSlug, selectedSlug]);

  const selectedSlugRef = useRef(selectedSlug);
  useEffect(() => {
    selectedSlugRef.current = selectedSlug;
  }, [selectedSlug]);

  const formsRef = useRef({ form, baselineForm });
  useEffect(() => { formsRef.current = { form, baselineForm }; }, [form, baselineForm]);
  // The chat menu, another window or a bot changed how this bot runs or its voice. The event
  // carries the new values, so an open editor follows without a reload.
  useEffect(() => {
    return onAppEvent("app:bot-profile-changed", (detail) => {
      const { bot_id: slug, runtime, renamed_from: from, identity } = (detail ?? {}) as Partial<BotRuntimeChanged>;
      if (identity) setActiveProfile((profile) => profile?.slug === (from ?? slug) ? { ...profile!, name: identity.name } : profile);
      let { form: current, baselineForm: baseline } = formsRef.current;
      if (slug !== selectedSlugRef.current || !current || !baseline) return;
      if (identity?.default_voice !== undefined) {
        const saved = { default_voice: identity.default_voice ?? "" };
        setActiveProfile((profile) => profile && { ...profile, ...saved });
        // An unsaved pick here stays; otherwise the menu follows.
        if (current.default_voice === baseline.default_voice) current = { ...current, ...saved };
        baseline = { ...baseline, ...saved };
      }
      if (runtime) {
        setActiveProfile((profile) => profile && { ...profile, ...runtime });
        const remote = runtimeFields(toForm({ slug, name: "", system_prompt: "", ...runtime }));
        ({ form: current, baseline } = withRemoteRuntime(current, baseline, remote));
      }
      setForm(current);
      setBaselineForm(baseline);
    });
  }, []);

  // A tag renamed from this page is the same tag, so neither the form nor what it's compared with changed.
  const onTagRenamed = (from: string, to: string) => {
    const renamed = <T extends { tags?: string[] | null }>(record: T | null): T | null =>
      record?.tags?.includes(from) ? { ...record, tags: record.tags.map((tag) => (tag === from ? to : tag)) } : record;
    setActiveProfile(renamed);
    setForm(renamed);
    setBaselineForm(renamed);
  };

  const onSaveRevision = (label: string, prompt: string) => {
    if (!selectedSlug || !prompt.trim()) return;
    const item: PromptRevision = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      timestamp: Date.now(),
      prompt,
      label,
    };
    setRevisions((prev) => [item, ...prev].slice(0, 30));
  };

  const onSave = async (): Promise<boolean | "refused"> => {
    if (!selectedSlug || !form) return false;
    const slug = selectedSlug;
    const scope: SettingsScope = { type: "bot", slug };
    // Every runtime runs a catalog endpoint; a runtime change that the bot's
    // endpoint can't follow leaves it without one until a new pick.
    const noModel = missingModel(form);
    if (noModel) {
      notify.error(noModel);
      return "refused";
    }
    // Chat has no Timeout or Compact size field, so an edit left behind by a runtime switch isn't saved.
    const compactEdited = form.agent_backend !== "default" && form.agent_compact_size !== baselineForm?.agent_compact_size;
    let compactSize: number | null = null;
    const timeoutEdited = form.agent_backend !== "default" && form.agent_timeout !== baselineForm?.agent_timeout;
    let timeout: number | null = null;
    try {
      if (timeoutEdited) timeout = timeoutSetting(form.agent_timeout);
      // Also when only the model changed: the size may be more than the new one holds.
      if (form.agent_backend !== "default" && (compactEdited || form.endpoint_id !== baselineForm?.endpoint_id)) {
        compactSize = compactSizeSetting(form.agent_compact_size, chosenEndpoint);
      }
    } catch (err) {
      notify.error((err as Error).message);
      return "refused";
    }
    setSaving(true);
    setError(null);
    try {
      // Only switching to it needs the connection: a bot already on it saves its other edits without one.
      if (form.live_voice_model && !baselineForm?.live_voice_model && !(await liveVoiceConnected())) {
        notify.error("Connect the OpenAI API before saving, or set Live calls back to the normal voice.");
        return "refused";
      }
      const narratorBlock = checksNarratorModel(form, baselineForm) && narratorProblem(form, await narratorDefault(slug, form.narrator_model));
      if (narratorBlock) {
        notify.error(narratorBlock);
        return "refused";
      }
      // Only edited fields are sent, merged onto the bot as it is now. Identity
      // changes are saved only by the shared Profile editor.
      const payload = profilePayload(form, await toolsApi.getBotProfile(slug), baselineForm, selectedUser || null);
      const tags = payload.tags;
      if (Object.keys(payload).length > 0) await toolsApi.patchBotProfile(slug, payload);
      // Whoever sets the bot's voice hears it, not one they picked for themselves before (TASK-4666).
      if ("default_voice" in payload) setEntry(ACCOUNT_PREF_KEYS.voiceOverrides, slug, null);
      // The profile is saved even if a settings write below fails: a retry must
      // not send it again, or its own tags would come back as a conflict.
      if (isSelectionCurrent(slug, selectedSlugRef.current)) setBaselineForm((current) => current && {
        ...form,
        live_voice_model: current.live_voice_model,
        narrates_calls: current.narrates_calls,
        narrator_model: current.narrator_model,
        live_voice_name: current.live_voice_name,
        live_voice_answers: current.live_voice_answers,
        pronoun: current.pronoun,
        agent_timeout: current.agent_timeout,
        agent_compact_size: current.agent_compact_size,
        agent_prompt_cache_ttl: current.agent_prompt_cache_ttl,
        job_model_source: current.job_model_source,
        history_scope: current.history_scope,
        history_scope_override: current.history_scope_override,
      });
      // The model last, so it never answers a call with a voice or choice being replaced.
      for (const key of ["narrator_model", "narrates_calls", "live_voice_name", "live_voice_answers", "pronoun", "live_voice_model"] as const) {
        if (form[key] === (baselineForm?.[key] ?? (key === "narrates_calls" ? false : ""))) continue;
        if (form[key]) await saveRuntimeSetting(queryClient, scope, key, form[key]);
        else await clearRuntimeSetting(queryClient, scope, key);
      }
      if (timeoutEdited) {
        if (timeout === null) await clearRuntimeSetting(queryClient, scope, TIMEOUT_KEY);
        else await saveRuntimeSetting(queryClient, scope, TIMEOUT_KEY, timeout);
      }
      if (compactEdited) {
        if (compactSize === null) await clearRuntimeSetting(queryClient, scope, COMPACT_SIZE_KEY);
        else await saveRuntimeSetting(queryClient, scope, COMPACT_SIZE_KEY, compactSize);
      }
      // prompt_cache_ttl (TASK-1636): null (explicit Inherit) deletes the bot row;
      // a present row is written with its value as is.
      const ttlOverride = form.agent_prompt_cache_ttl;
      if (JSON.stringify(ttlOverride) !== JSON.stringify(baselineForm?.agent_prompt_cache_ttl ?? null)) {
        if (ttlOverride === null) await clearRuntimeSetting(queryClient, scope, PROMPT_CACHE_TTL_KEY);
        else await saveRuntimeSetting(queryClient, scope, PROMPT_CACHE_TTL_KEY, ttlOverride.value);
      }
      // No row is the shared model. After the profile, so the server checks the model just saved.
      if (form.job_model_source !== baselineForm?.job_model_source) {
        if (form.job_model_source === "own") await saveRuntimeSetting(queryClient, scope, "job_model_source", "own");
        else await clearRuntimeSetting(queryClient, scope, "job_model_source");
      }
      // Session-memory continuity family (applies to chat AND agent), the same
      // runtime_settings the chat composer writes. continuity is a MIRROR of
      // scope (TASK-518): true iff scope carries anything. Derive it here so the
      // two can't drift. Without an override (TASK-2092) the bot inherits.
      const hadOverride = Boolean(baselineForm?.history_scope_override);
      if (form.history_scope_override && (!hadOverride || form.history_scope !== baselineForm?.history_scope)) {
        await saveRuntimeSetting(queryClient, scope, "session_memory_continuity", form.history_scope !== "none");
        await saveRuntimeSetting(queryClient, scope, "history_scope", form.history_scope);
      } else if (!form.history_scope_override && hadOverride) {
        await clearRuntimeSetting(queryClient, scope, "session_memory_continuity");
        await clearRuntimeSetting(queryClient, scope, "history_scope");
      }
      const [refreshed, savedSettings] = await Promise.all([
        toolsApi.getBotProfile(slug),
        fetchRuntimeSettings(queryClient, scope),
      ]);
      // The user picked another bot mid-save: don't load A's data into B's editor.
      if (!isSelectionCurrent(slug, selectedSlugRef.current)) return false;

      setActiveProfile(refreshed);
      const savedForm = toForm(refreshed, refreshed.default_voice || "", savedSettings.settings);
      setForm((current) => current && keepLaterEdits(current, form, savedForm));
      setBaselineForm(savedForm);
      setSettled((count) => count + 1);
      onSaveRevision("Saved to server", refreshed.system_prompt ?? "");
      if (tags) void invalidateTagCatalog();
      // NOTE: No need to call /v1/admin/reload-bots here — the profile PATCH
      // endpoint already reloads the bot registry and invalidates the cached
      // instance for this specific bot. Calling reload-bots would nuke ALL
      // cached bot instances (including other bots mid-conversation).
      notify.success(`Saved ${refreshed.slug} settings.`);

      emitAppEvent("app:bots-updated");

      return true;
    } catch (err) {
      if (!isSelectionCurrent(slug, selectedSlugRef.current)) return false;
      // A tags_changed 409 saved nothing; the form keeps every unsaved edit.
      const changed = tagSetChanged(err);
      if (!serverErrorAlreadyShown(err)) notify.error(changed
        ? `${asSentence(changed.message)} Your edits are still here. Current tags: ${changed.currentTags.join(", ") || "none"}; reload this bot, then reapply your tag change.`
        : err instanceof Error ? err.message : "Failed to save profile");
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Opens a bot that was just created, without waiting for it to load. */
  const openCreated = (created: BotProfileDetail, runtimeSettings: Record<string, unknown>) => {
    setActiveProfile(created);
    const loaded = toForm(created, created.default_voice || "", Object.entries(runtimeSettings).map(([key, value]) => ({ key, value })));
    setForm(loaded);
    setBaselineForm(loaded);
    setRevisions([]);
    setRevisionsSlug(created.slug);
    setSelectedSlug(created.slug);
    setError(null);
  };

  // Reactivate saves at once, apart from Save: it sends only the saved tag set
  // minus `inactive`, and keeps any other unsaved edits in the form.
  const onReactivate = async () => {
    const savedTags = activeProfile?.tags;
    if (!selectedSlug || !Array.isArray(savedTags) || !savedTags.includes(BEHAVIOR_TAG.inactive)) return;
    const slug = selectedSlug;
    setReactivating(true);
    setError(null);
    try {
      const refreshed = await toolsApi.patchBotProfile(slug, {
        tags: withTag(savedTags, BEHAVIOR_TAG.inactive, false),
        expected_tags: savedTags,
        ...(selectedUser ? { updated_by: selectedUser } : {}),
      });
      const nextTags = Array.isArray(refreshed.tags) ? [...refreshed.tags].sort() : null;
      const stillSelected = isSelectionCurrent(slug, selectedSlugRef.current);
      if (stillSelected) setActiveProfile(refreshed);
      // Unsaved picker edits survive; only `inactive` leaves the edited set.
      if (stillSelected) setForm((prev) => (prev ? { ...prev, tags: prev.tags && nextTags ? withTag(prev.tags, BEHAVIOR_TAG.inactive, false) : nextTags } : prev));
      if (stillSelected) setBaselineForm((prev) => (prev ? { ...prev, tags: nextTags } : prev));
      void invalidateTagCatalog();
      emitAppEvent("app:bots-updated");
      notify.success(`Reactivated ${refreshed.slug}.`);
    } catch (err) {
      if (!isSelectionCurrent(slug, selectedSlugRef.current)) return;
      const changed = tagSetChanged(err);
      if (!serverErrorAlreadyShown(err)) notify.error(changed
        ? `${asSentence(changed.message)} Reload this bot to see its current tags.`
        : err instanceof Error ? err.message : "Failed to reactivate bot");
    } finally {
      setReactivating(false);
    }
  };

  const afterBotDeleted = (deletedSlug: string, notice: string) => {
    const remaining = bots.filter((bot) => bot.slug !== deletedSlug);
    queryClient.setQueryData<BotRecord[]>(BOTS_QUERY_KEY, remaining);
    setSelectedSlug(remaining[0]?.slug ?? "");
    setActiveProfile(null);
    setForm(null);
    setBaselineForm(null);
    setConfirmDelete(false);
    emitAppEvent("app:bots-updated");
    setError(null);
    notify.success(notice);
  };

  const onPurged = (receipt: PurgeReceipt) => {
    const rows = Object.values(receipt.deleted_rows).reduce((sum, n) => sum + n, 0);
    afterBotDeleted(receipt.slug, `Deleted ${receipt.slug} and ${rows.toLocaleString()} data rows. Audit history and cross-bot records were kept.`);
    if (receipt.bawthub_cleanup?.status === "failed") {
      const retry = receipt.bawthub_cleanup.retry;
      notify.warning(`BawtHub couldn't clear its own records for ${receipt.slug} (notifications, task chat links).`
        + (retry ? ` To retry, call llm-bawt: ${retry}` : ""));
    }
  };

  const onDelete = async () => {
    if (!selectedSlug) return;
    setDeleting(true);
    setError(null);
    try {
      await toolsApi.deleteBotProfile(selectedSlug);
      afterBotDeleted(selectedSlug, `Deleted ${selectedSlug}.`);
    } catch (err) {
      notifyRequestFailure(err, "Failed to delete bot");
    } finally {
      setDeleting(false);
    }
  };

  const hasChanges = useMemo(() => {
    if (!form || !baselineForm) return false;
    return JSON.stringify(form) !== JSON.stringify(baselineForm);
  }, [form, baselineForm]);

  return {
    selectedSlug, setSelectedSlug, activeProfile, form, setForm, baselineForm, settled, onTagRenamed, hasChanges,
    discard: () => { setForm(baselineForm); setSettled((count) => count + 1); },
    error: error ?? (botsError ? `Couldn't load your bots (${botsError.message}).` : null), loadFailed, reload: loadSelectedBotFromServer,
    revisions, setRevisions, onSaveRevision, globalPromptCacheTtl,
    saving, onSave, reactivating, onReactivate, openCreated,
    deleting, confirmDelete, setConfirmDelete, onDelete, onPurged,
  };
}
