"use client";

import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import {
  ApiError,
  toolsApi,
  parseOrphanPreview,
  parseOrphanExecution,
  formatOrphanExecutionNotice,
  type BotProfileDetail,
  type BotCreateRequest,
  type BotProfileResponse,
  type BotSettingsConfig,
  type ConfigSchemaResponse,
  type ModelEndpoint,
  type ModelsResponse,
  type OrphanCleanupResult,
} from "@/app/tools/api";
import EffectiveConfigDrawer from "./_components/EffectiveConfigDrawer";
import BotContextPanel from "../settings/context/BotContextPanel";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { settingAppliesTo } from "@/app/tools/configSchema";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { useBotColors } from "@/app/chat/useBotColors";
import { type BotColorRecord } from "@/lib/botColorUtils";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import { proxyProviderPrefix } from "@/lib/agentHarness";
import ToolsPageShell from "../_components/ToolsPageShell";
import PageHeader from "../_components/PageHeader";
import Link from "@/lib/AppLink";
import { BotEditorHeader } from "./_components/BotEditorHeader";
import { NewBotEditor } from "./_components/NewBotEditor";
import { blankBotDraft } from "./_lib/createDraft";
import type { PurgeReceipt } from "./_lib/purgePreview";
import { notify } from "@/app/notifications";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { clearSubmittedBotDraft, loadBotDraft, sameBotDraft, saveBotDraft } from "./_lib/draftStorage";
import { createFailureMessage, mergeCreatedBot, submitBotDraft } from "./_lib/createResult";
import { BotEditorTags } from "./_components/BotIdentityHeader";
import ProfileEditor from "../profile/ProfileEditor";
import { BOT_EDITOR_VIEWS_ID, BotEditorTabPanel, botEditorViewOptions } from "./_components/BotEditorTabs";
import { ViewTabPanel } from "@/lib/ui/ViewTabs";
import { ConfigurationSection } from "./_components/ConfigurationSection";
import { ChatToolFlags, GlobalPromptControl, SessionContinuityControls, VoiceOutputFlags } from "./_components/FeatureFlagsSection";
import { ToggleButton } from "./_components/ToggleButton";
import { parseBotEditorTab, searchWithTab, type BotEditorTab } from "./_lib/editorTabs";
import { SystemPromptSection } from "./_components/SystemPromptSection";
import { PromptFullscreenModal } from "./_components/PromptFullscreenModal";
import { MaintenancePanel } from "./_components/MaintenancePanel";
import { SettingsGroup } from "./_components/SettingsGroup";
import { WorkingMemorySection } from "./_components/WorkingMemorySection";
import { BotSkillsSection } from "./_components/BotSkillsSection";
import { BotPromptOverridesSection } from "./_components/BotPromptOverridesSection";
import { InactiveBotBanner } from "./_components/InactiveBotBanner";
import DesktopColumns from "../_components/DesktopColumns";
import { BEHAVIOR_TAG, hasBotTag, withTag } from "@/lib/botTags";
import { tagSetChanged } from "@/app/tools/botTagAssignment";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import type { BotEditorForm, PromptRevision, PromptSnippet } from "./_lib/types";
import { settingValue, toForm } from "./_lib/botForm";
import { profilePayload } from "./_lib/botPayload";
import { buildVoiceSelectOptions } from "./_lib/voiceOptions";
import { PROMPT_CACHE_TTL_KEY, storedRow, type StoredSettingRow } from "./_lib/promptCacheTtl";
import { missingModel } from "./_lib/modelRule";
import { persistRevisions, readRevisions } from "./_lib/revisions";
import { isSelectionCurrent } from "./_lib/selectionGuard";

export default function ToolsBotsPage() {
  return (
    <Suspense fallback={<div className="p-4 text-body text-white/55">Loading...</div>}>
      <ToolsBotsPageInner />
    </Suspense>
  );
}

/** llm-bawt's maximum `/v1/bots/profiles` page size (TASK-2228). */
const BOT_ROSTER_LIMIT = 1000;

/** Session continuity keys edited by the Context tab's toggles, hidden from its context list. */
const CONTINUITY_KEYS = ["history_scope", "session_memory_continuity"] as const;

function EditorCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border border-white/10 bg-black/20 p-2">
      <p className="text-caption uppercase tracking-[0.14em] text-white/35">{title}</p>
      {children}
    </div>
  );
}

function ToolsBotsPageInner() {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  // Legacy #skills links (no ?tab=) open Context, which holds Skills.
  const legacyHash = typeof window === "undefined" ? "" : window.location.hash;
  const activeTab = parseBotEditorTab(searchParams.get("tab"), legacyHash);
  const setActiveTab = (tab: BotEditorTab) => router.replace(`${pathname}${searchWithTab(searchParams, tab)}`);
  const setSelectedBot = useSetSelectedBot();
  const { selectedBot: navbarSelectedBot, selectedUser } = useToolsContext();
  const requestedSlug = searchParams.get("bot")?.trim() || "";
  const sharedSelectedSlug = navbarSelectedBot.trim();
  const backendServerUrl = useBackendServerUrl();
  const colorMap = useBotColors();
  const [botColorOptions, setBotColorOptions] = useState<BotColorRecord[]>([]);
  const [profiles, setProfiles] = useState<BotProfileResponse | null>(null);
  const [voices, setVoices] = useState<MultiProviderVoice[]>([]);
  const [selectedSlug, setSelectedSlug] = useState("");
  const [activeProfile, setActiveProfile] = useState<BotProfileDetail | null>(null);
  const [form, setForm] = useState<BotEditorForm | null>(null);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [routeEndpoints, setRouteEndpoints] = useState<ModelEndpoint[]>([]);
  const [revisions, setRevisions] = useState<PromptRevision[]>([]);
  // Slug the `revisions` list was loaded for; guards the persist effect.
  const [revisionsSlug, setRevisionsSlug] = useState("");
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [promptFullscreen, setPromptFullscreen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [promptPreview, setPromptPreview] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [newBotSlug, setNewBotSlug] = useState("");
  // Keep the new-bot draft separate from the selected bot and across close/reopen.
  const [newBotDraft, setNewBotDraft] = useState<BotEditorForm | null>(blankBotDraft);
  const [draftOwner, setDraftOwner] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const createInFlight = useRef(false);
  const latestDraftRef = useRef({ slug: newBotSlug, form: newBotDraft });
  useEffect(() => { latestDraftRef.current = { slug: newBotSlug, form: newBotDraft }; }, [newBotSlug, newBotDraft]);
  const createOwnerRef = useRef({ user: selectedUser || "" });
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    createOwnerRef.current = { user: selectedUser || "" };
  }, [selectedUser]);
  const [orphanScan, setOrphanScan] = useState<OrphanCleanupResult | null>(null);
  const [orphanScanning, setOrphanScanning] = useState(false);
  const [orphanCleaning, setOrphanCleaning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Page-load notices (side-load failures, roster truncation). Kept apart from
  // `error` because selecting a bot clears that, which hid these immediately.
  const [loadNotices, setLoadNotices] = useState<string[]>([]);
  const addLoadNotice = useCallback((notice: string) => {
    setLoadNotices((current) => (current.includes(notice) ? current : [...current, notice]));
  }, []);
  // Global default for agent_global_prompt_enabled — drives the effective
  // toggle state so a bot with no per-bot row reflects the global setting
  // instead of always rendering OFF.
  const [globalAgentGlobalPromptEnabled, setGlobalAgentGlobalPromptEnabled] = useState(false);
  // Global prompt_cache_ttl, so the per-bot field can show what Inherit resolves to.
  const [globalPromptCacheTtl, setGlobalPromptCacheTtl] = useState<StoredSettingRow>(null);
  // Baseline snapshot of the last server-synced form, for dirty detection.
  // Recomputing the baseline via toForm(activeProfile) dropped the bot's
  // runtime settings (history_scope, max_context, agent_global_prompt_enabled),
  // so any bot with a non-default runtime setting mis-flagged as "Unsaved" on
  // load. Snapshot the exact loaded/saved form instead.
  const [baselineForm, setBaselineForm] = useState<BotEditorForm | null>(null);
  const [configSchema, setConfigSchema] = useState<ConfigSchemaResponse["settings"] | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const latestProfileRequestRef = useRef(0);
  const rosterRevisionRef = useRef(0);
  const { invalidate: invalidateTagCatalog } = useBotTagCatalog();
  const [reactivating, setReactivating] = useState(false);

  // A draft survives route navigation and close/reopen in this browser session.
  // The owner key prevents one selected user's draft appearing under another.
  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    const owner = selectedUser || "";
    const saved = loadBotDraft(window.sessionStorage, owner);
    queueMicrotask(() => {
      if (cancelled) return;
      setNewBotSlug(saved.slug);
      setNewBotDraft(saved.form);
      setCreateError(null);
      setDraftOwner(owner);
      setDraftReady(true);
    });
    return () => { cancelled = true; };
  }, [selectedUser]);
  useEffect(() => {
    if (!draftReady || draftOwner !== (selectedUser || "") || !newBotDraft || typeof window === "undefined") return;
    saveBotDraft(window.sessionStorage, draftOwner, { slug: newBotSlug, form: newBotDraft });
  }, [draftReady, draftOwner, selectedUser, newBotSlug, newBotDraft]);

  // Typed setting registry (TASK-491/507) — the source of truth for which
  // controls apply to a given bot_type. Fetched once; drives applies_to gating
  // so we never render a switch the backend ignores for the selected bot.
  useEffect(() => {
    let cancelled = false;
    toolsApi
      .getConfigSchema()
      .then((res) => {
        if (!cancelled) setConfigSchema(res.settings);
      })
      .catch(() => {
        // Non-fatal: without the schema we fall back to showing the control.
        if (!cancelled) setConfigSchema(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Chat vs agent is determined by the agent backend: "default" == chat.
  const editorRuntime = newBotOpen ? newBotDraft : form;
  const botType: "chat" | "agent" = editorRuntime && editorRuntime.agent_backend !== "default" ? "agent" : "chat";

  // Whether a registry-declared setting applies to the selected bot's type.
  // Shared with chat's actions popover (settingAppliesTo).
  const settingApplies = useCallback(
    (key: string): boolean => settingAppliesTo(configSchema, key, botType),
    [configSchema, botType]
  );

  const loadSelectedBotFromServer = useCallback(
    async (slug: string, options?: { showReloadMessage?: boolean }) => {
      if (!slug) return;
      const requestId = latestProfileRequestRef.current + 1;
      latestProfileRequestRef.current = requestId;
      setError(null);

      try {
        const [detail, botSettings, globalSettings] = await Promise.all([
          toolsApi.getBotProfile(slug),
          toolsApi.getRuntimeSettings("bot", slug),
          toolsApi.getRuntimeSettings("global"),
        ]);
        if (requestId !== latestProfileRequestRef.current) return;

        const defaultVoice = detail.default_voice || "";
        setGlobalAgentGlobalPromptEnabled(
          Boolean(settingValue(globalSettings.settings, "agent_global_prompt_enabled"))
        );
        setGlobalPromptCacheTtl(
          storedRow(globalSettings.settings, PROMPT_CACHE_TTL_KEY)
        );
        setActiveProfile(detail);
        const loadedForm = toForm(detail, defaultVoice, botSettings.settings);
        setForm(loadedForm);
        setBaselineForm(loadedForm);
        setRevisions(readRevisions(slug));
        setRevisionsSlug(slug);

        if (options?.showReloadMessage) {
          notify.success("Reloaded profile from server.");
        }
      } catch (err) {
        if (requestId !== latestProfileRequestRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to load bot profile");
      }
    },
    []
  );

  useEffect(() => {
    if (!backendServerUrl) return;
    const run = async () => {
      try {
        // Multi-provider catalog (TASK-1762).
        const response = await fetch(`${backendServerUrl}/v1/tts/voices`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as MultiProviderVoice[] | { voices?: MultiProviderVoice[] };
        setVoices(Array.isArray(data) ? data : (data.voices ?? []));
      } catch (err) {
        // Non-fatal: the editor still works, but say why the voice list is empty.
        const reason = err instanceof Error ? err.message : "request failed";
        addLoadNotice(`Couldn't load the voice list (${reason}).`);
      }
    };
    void run();
  }, [backendServerUrl, addLoadNotice]);

  // Load profiles/models ONCE on mount. This must not depend on
  // the selected bot: re-fetching on every selection change replaced `profiles`
  // with a new reference, which re-fired the selection-sync effects below and
  // yanked the pick back to the URL's ?bot= value (TASK-461).
  useEffect(() => {
    const run = async () => {
      setError(null);
      try {
        const rosterRevision = rosterRevisionRef.current;
        const [profileData, modelData] = await Promise.all([
          // The server's maximum page; past it, say so instead of silently
          // dropping bots from the roster.
          toolsApi.getBotProfiles(BOT_ROSTER_LIMIT),
          toolsApi.getModels(),
        ]);

        if (rosterRevisionRef.current === rosterRevision) setProfiles(profileData);
        if (profileData.total_count > profileData.profiles.length) {
          addLoadNotice(`Showing ${profileData.profiles.length} of ${profileData.total_count} bots.`);
        }
        setModels(modelData);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load bot/model data");
      }
    };

    void run();
    // addLoadNotice is stable (useCallback with no deps), so this still runs once.
  }, [addLoadNotice]);

  useEffect(() => {
    fetch("/api/bot-colors")
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((data) => setBotColorOptions(data.colors || []))
      .catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : "request failed";
        addLoadNotice(`Couldn't load bot colours (${reason}).`);
      });
  }, [addLoadNotice]);

  // Single resolver for which bot is being edited. Resolution order:
  //   1. A genuine ?bot= change (explicit navigation) always wins.
  //   2. Otherwise keep the current pick — a manual roster click is never
  //      overridden by a re-run of this effect (this is the bug fix).
  //   3. First load only: ?bot= -> navbar/global selection -> first bot.
  // Tracking the previous requestedSlug is what distinguishes "user navigated
  // to a new bot" from "this effect merely re-ran because some dep changed".
  const prevRequestedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    const list = profiles?.profiles;
    if (!list?.length) return;
    const has = (slug: string) => list.some((profile) => profile.slug === slug);

    const requestedChanged = requestedSlug !== prevRequestedSlugRef.current;
    prevRequestedSlugRef.current = requestedSlug;

    setSelectedSlug((prev) => {
      if (requestedSlug && requestedChanged && has(requestedSlug)) return requestedSlug;
      if (prev && has(prev)) return prev;
      if (requestedSlug && has(requestedSlug)) return requestedSlug;
      if (sharedSelectedSlug && has(sharedSelectedSlug)) return sharedSelectedSlug;
      return list[0].slug;
    });
  }, [profiles?.profiles, requestedSlug, sharedSelectedSlug]);

  useEffect(() => {
    if (!selectedSlug) return;
    // queueMicrotask wraps the loadSelectedBotFromServer call (which calls
    // setState internally) so it lives in a callback (react-hooks rule).
    queueMicrotask(() => void loadSelectedBotFromServer(selectedSlug));
  }, [loadSelectedBotFromServer, selectedSlug]);

  useEffect(() => {
    persistRevisions(selectedSlug, revisionsSlug, revisions);
  }, [revisions, revisionsSlug, selectedSlug]);

  const selectedSlugRef = useRef(selectedSlug);
  useEffect(() => {
    selectedSlugRef.current = selectedSlug;
  }, [selectedSlug]);

  const onToggle = (field: keyof BotEditorForm) => {
    if (!form || typeof form[field] !== "boolean") return;
    setForm({ ...form, [field]: !form[field] });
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

  const onSave = async () => {
    if (!selectedSlug || !form) return;
    const slug = selectedSlug;
    // Every runtime runs a catalog endpoint; a runtime change that the bot's
    // endpoint can't follow leaves it without one until a new pick.
    const noModel = missingModel(form);
    if (noModel) {
      setError(noModel);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // PATCH preserves backend-owned fields such as persona and bridge state;
      // Identity changes are saved only by the shared Profile editor.
      const payload = profilePayload(form, activeProfile, baselineForm, selectedUser || null);
      const tags = payload.tags;
      const defaultVoiceValue = form.default_voice.trim();
      const updated = await toolsApi.patchBotProfile(slug, payload);
      // agent_global_prompt_enabled tri-state: null = inherit global (delete the
      // per-bot row); true/false = explicit per-bot override (write it). An
      // explicit OFF override sticks under a global=true default; Inherit removes
      // the row so the bot tracks whatever global becomes.
      const agpOverride = form.agent_global_prompt_enabled;
      if (agpOverride === null) {
        await toolsApi.deleteRuntimeSetting("bot", "agent_global_prompt_enabled", slug);
      } else {
        await toolsApi.setRuntimeSetting("bot", "agent_global_prompt_enabled", agpOverride, slug);
      }
      // prompt_cache_ttl (TASK-1636): null (explicit Inherit or no row) deletes the
      // bot row; a present row is written back with its value as is (even null,
      // "" or something outside 5m|1h), so an unrelated Save never changes it.
      const ttlOverride = form.agent_prompt_cache_ttl;
      if (ttlOverride === null) {
        await toolsApi.deleteRuntimeSetting("bot", PROMPT_CACHE_TTL_KEY, slug);
      } else {
        await toolsApi.setRuntimeSetting("bot", PROMPT_CACHE_TTL_KEY, ttlOverride.value, slug);
      }
      // Session-memory continuity family (applies to chat AND agent). Persist
      // explicitly — these are deliberate per-bot intents, same runtime_settings
      // store the chat composer writes. continuity is a MIRROR of scope (TASK-518):
      // true iff scope carries anything. Derive it here so the two can't drift.
      // Without an override (TASK-2092) the bot inherits: delete both rows.
      const continuityMirror = form.history_scope !== "none";
      const continuityOverride = Boolean(form.history_scope_override);
      if (continuityOverride) {
        await toolsApi.setRuntimeSetting("bot", "session_memory_continuity", continuityMirror, slug);
        await toolsApi.setRuntimeSetting("bot", "history_scope", form.history_scope, slug);
      } else if (baselineForm?.history_scope_override) {
        await toolsApi.deleteRuntimeSetting("bot", "session_memory_continuity", slug);
        await toolsApi.deleteRuntimeSetting("bot", "history_scope", slug);
      }
      const refreshed = await toolsApi.getBotProfile(slug);
      // The user picked another bot mid-save: don't load A's data into B's editor.
      if (!isSelectionCurrent(slug, selectedSlugRef.current)) return;

      const savedRuntimeSettings: Array<{ key: string; value: unknown }> = [];
      // Only reflect a persisted per-bot row when an explicit override was written;
      // an inherited (null) value must stay absent so toForm re-derives null.
      if (agpOverride !== null) savedRuntimeSettings.push({ key: "agent_global_prompt_enabled", value: agpOverride });
      if (ttlOverride !== null) savedRuntimeSettings.push({ key: PROMPT_CACHE_TTL_KEY, value: ttlOverride.value });
      if (continuityOverride) {
        savedRuntimeSettings.push({ key: "session_memory_continuity", value: continuityMirror });
        savedRuntimeSettings.push({ key: "history_scope", value: form.history_scope });
      }

      setActiveProfile(refreshed);
      const savedForm = toForm(refreshed, defaultVoiceValue, savedRuntimeSettings);
      setForm(savedForm);
      setBaselineForm(savedForm);
      onSaveRevision("Saved to server", refreshed.system_prompt);
      if (tags) void invalidateTagCatalog();
      // NOTE: No need to call /v1/admin/reload-bots here — the profile PATCH
      // endpoint already reloads the bot registry and invalidates the cached
      // instance for this specific bot. Calling reload-bots would nuke ALL
      // cached bot instances (including other bots mid-conversation).
      notify.success(`Saved ${refreshed.slug} settings.`);

      window.dispatchEvent(new CustomEvent("app:bots-updated"));

      setProfiles((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          profiles: prev.profiles.map((profile) =>
            profile.slug === updated.slug
              ? { ...profile, ...refreshed }
              : profile
          ),
        };
      });
    } catch (err) {
      if (!isSelectionCurrent(slug, selectedSlugRef.current)) return;
      // A tags_changed 409 saved nothing; the form keeps every unsaved edit.
      const changed = tagSetChanged(err);
      if (!serverErrorAlreadyShown(err)) notify.error(changed
        ? `${changed.message}. Your edits are still here. Current tags: ${changed.currentTags.join(", ") || "none"}; reload this bot, then reapply your tag change.`
        : err instanceof Error ? err.message : "Failed to save profile");
    } finally {
      setSaving(false);
    }
  };

  const onCreate = async (payload: BotCreateRequest) => {
    if (createInFlight.current || !draftReady || !newBotDraft || draftOwner !== (selectedUser || "")) return;
    const owner = createOwnerRef.current;
    const submittedDraft = newBotDraft;
    const submittedSlug = newBotSlug;
    createInFlight.current = true;
    setCreating(true);
    setCreateError(null);
    let created: BotProfileDetail;
    try {
      created = await submitBotDraft(payload);
    } catch (err) {
      if (mountedRef.current && createOwnerRef.current === owner) {
        const message = createFailureMessage(err);
        // Server-side field validation stays with the draft; transport/server
        // action failures use the same transient feedback as other writes.
        if (err instanceof ApiError && [400, 409, 422].includes(err.status)) setCreateError(message);
        else if (!serverErrorAlreadyShown(err)) notify.error(message);
      }
      return;
    } finally {
      createInFlight.current = false;
      if (mountedRef.current) setCreating(false);
    }
    // The POST is committed. Refresh/selection failures must never be reported
    // as a failed create, retried automatically, or compensated with a delete.
    window.dispatchEvent(new CustomEvent("app:bots-updated"));
    void invalidateTagCatalog();
    try {
      clearSubmittedBotDraft(window.sessionStorage, owner.user, { slug: submittedSlug, form: submittedDraft });
    } catch { /* Browser storage access can be denied; the POST is still committed. */ }
    if (!mountedRef.current || createOwnerRef.current.user !== owner.user) return;
    rosterRevisionRef.current++;
    setProfiles((prev) => mergeCreatedBot(prev, created));
    setActiveProfile(created);
    const loaded = toForm(created, created.default_voice || "", Object.entries(payload.runtime_settings ?? {}).map(([key, value]) => ({ key, value })));
    setForm(loaded);
    setBaselineForm(loaded);
    setRevisions([]);
    setRevisionsSlug(created.slug);
    setSelectedSlug(created.slug);
    setSelectedBot(created.slug);
    // An already-running model/runtime lookup may finish despite the disabled
    // fieldset. Never discard a newer draft that arrived while POST was pending.
    if (latestDraftRef.current.form && sameBotDraft(
      { slug: latestDraftRef.current.slug, form: latestDraftRef.current.form },
      { slug: submittedSlug, form: submittedDraft },
    )) {
      setNewBotSlug("");
      setNewBotDraft(blankBotDraft());
      setNewBotOpen(false);
    }
    setError(null);
    notify.success(`Created ${created.slug}. Profile, tags and explicit settings were saved together.`);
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
      setProfiles((prev) => prev && {
        ...prev,
        profiles: prev.profiles.map((profile) => (profile.slug === refreshed.slug ? { ...profile, tags: refreshed.tags } : profile)),
      });
      void invalidateTagCatalog();
      window.dispatchEvent(new CustomEvent("app:bots-updated"));
      notify.success(`Reactivated ${refreshed.slug}.`);
    } catch (err) {
      if (!isSelectionCurrent(slug, selectedSlugRef.current)) return;
      const changed = tagSetChanged(err);
      if (!serverErrorAlreadyShown(err)) notify.error(changed
        ? `${changed.message}. Reload this bot to see its current tags.`
        : err instanceof Error ? err.message : "Failed to reactivate bot");
    } finally {
      setReactivating(false);
    }
  };

  const afterBotDeleted = (deletedSlug: string, notice: string) => {
    setProfiles((prev) => {
      if (!prev) return prev;
      return { ...prev, profiles: prev.profiles.filter((p) => p.slug !== deletedSlug) };
    });
    const remaining = profiles?.profiles.filter((p) => p.slug !== deletedSlug) ?? [];
    setSelectedSlug(remaining[0]?.slug ?? "");
    setActiveProfile(null);
    setForm(null);
    setBaselineForm(null);
    setConfirmDelete(false);
    window.dispatchEvent(new CustomEvent("app:bots-updated"));
    setError(null);
    notify.success(notice);
  };

  const onPurged = (receipt: PurgeReceipt) => {
    const rows = Object.values(receipt.deleted_rows).reduce((sum, n) => sum + n, 0);
    afterBotDeleted(receipt.slug, `Deleted ${receipt.slug} and ${rows.toLocaleString()} data rows. Audit history and cross-bot records were kept.`);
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

  const onScanOrphans = async () => {
    setOrphanScanning(true);
    setOrphanScan(null);
    setError(null);
    try {
      setOrphanScan(parseOrphanPreview(await toolsApi.cleanupOrphans(true)));
    } catch (err) {
      notifyRequestFailure(err, "Scan failed");
    } finally {
      setOrphanScanning(false);
    }
  };

  const onCleanOrphans = async () => {
    if (!orphanScan || orphanScan.manifest.counts.proposed === 0) return;
    setOrphanCleaning(true);
    setError(null);
    try {
      // Re-preview before the destructive request so a rolled-back/legacy API
      // cannot be used with a stale digest or digestless response.
      const current = parseOrphanPreview(await toolsApi.cleanupOrphans(true));
      if (current.manifest.sha256 !== orphanScan.manifest.sha256) {
        throw new Error("Cleanup preview changed; inspect and confirm again.");
      }
      const result = parseOrphanExecution(await toolsApi.cleanupOrphans(false, current.manifest.sha256));
      setOrphanScan(null);
      const notice = formatOrphanExecutionNotice(result);
      notify[notice.tone](notice.message);
    } catch (err) {
      setOrphanScan(null);
      if (serverErrorAlreadyShown(err)) {
        // A global transport/server toast cannot say whether execution committed.
        notify.warning("If cleanup execution was sent, inspect the server journal before retrying.");
      } else {
        notify.error(`${err instanceof Error ? err.message : "Cleanup failed."} If execution was sent, inspect the server journal before retrying.`);
      }
    } finally {
      setOrphanCleaning(false);
    }
  };

  const onInsertSnippet = (snippet: PromptSnippet) => {
    if (!form) return;
    const textarea = promptRef.current;
    const text = form.system_prompt;

    if (!textarea) {
      setForm({ ...form, system_prompt: `${text}${snippet.body}` });
      return;
    }

    const start = textarea.selectionStart ?? text.length;
    const end = textarea.selectionEnd ?? text.length;
    const next = `${text.slice(0, start)}${snippet.body}${text.slice(end)}`;
    setForm({ ...form, system_prompt: next });

    requestAnimationFrame(() => {
      const pos = start + snippet.body.length;
      textarea.focus();
      textarea.setSelectionRange(pos, pos);
    });
  };

  const hasChanges = useMemo(() => {
    if (!form || !baselineForm) return false;
    return JSON.stringify(form) !== JSON.stringify(baselineForm);
  }, [form, baselineForm]);

  // Model picking lives in the shared <ModelSelect> (endpoint mode, inside
  // ConfigurationSection) so the bot editor, chat menu and setup wizard never
  // drift. The subagent model choices are the main route's endpoints.
  const modelsData = models?.data;
  const subagentModels = useMemo(() => {
    if (routeEndpoints.length === 0) return [];
    const modelsByAlias = new Map((modelsData ?? []).map((model) => [model.id, model]));
    return routeEndpoints.map((endpoint) => {
      const legacy = modelsByAlias.get(endpoint.model_key);
      const providerPrefix = proxyProviderPrefix(endpoint);
      const runtimeModel = providerPrefix && endpoint.upstream_model_id
        ? `${providerPrefix}/${endpoint.upstream_model_id}`
        : endpoint.upstream_model_id || legacy?.model_id || endpoint.model_key;
      return {
        ...legacy,
        id: runtimeModel,
        type: "claude-code",
        model_id: runtimeModel,
        description: endpoint.display_name || legacy?.description || null,
        provider_hint: endpoint.access_vendor,
      };
    });
  }, [modelsData, routeEndpoints]);

  const formDefaultVoice = form?.default_voice;
  const voiceSelectOptions = useMemo(
    () => buildVoiceSelectOptions(voices, formDefaultVoice),
    [voices, formDefaultVoice],
  );

  const settingsGroups = useMemo(() => {
    const s = activeProfile?.settings as BotSettingsConfig | undefined;
    if (!s) return [];

    const context: Array<{ key: string; value: unknown }> = [];
    const history: Array<{ key: string; value: unknown }> = [];
    const summarization: Array<{ key: string; value: unknown }> = [];
    const memory: Array<{ key: string; value: unknown }> = [];

    if (s.max_context_tokens != null) context.push({ key: "max_context_tokens", value: s.max_context_tokens });
    if (s.max_output_tokens != null) context.push({ key: "max_output_tokens", value: s.max_output_tokens });

    if (s.history_duration_seconds != null) history.push({ key: "history_duration_seconds", value: s.history_duration_seconds });
    if (s.history_bridge_messages != null) history.push({ key: "history_bridge_messages", value: s.history_bridge_messages });

    if (s.summarization_session_gap_seconds != null) summarization.push({ key: "summarization_session_gap_seconds", value: s.summarization_session_gap_seconds });
    if (s.summarization_min_messages != null) summarization.push({ key: "summarization_min_messages", value: s.summarization_min_messages });
    if (s.summarization_max_in_context != null) summarization.push({ key: "summarization_max_in_context", value: s.summarization_max_in_context });
    if (s.summarization_compact_context != null) summarization.push({ key: "summarization_compact_context", value: s.summarization_compact_context });

    if (s.memory_n_results != null) memory.push({ key: "memory_n_results", value: s.memory_n_results });
    if (s.memory_protected_recent_turns != null) memory.push({ key: "memory_protected_recent_turns", value: s.memory_protected_recent_turns });
    if (s.memory_min_relevance != null) memory.push({ key: "memory_min_relevance", value: s.memory_min_relevance });
    if (s.memory_dedup_similarity != null) memory.push({ key: "memory_dedup_similarity", value: s.memory_dedup_similarity });

    return [
      { title: "Context", entries: context },
      { title: "History", entries: history },
      { title: "Summarization", entries: summarization },
      { title: "Memory", entries: memory },
    ].filter((g) => g.entries.length > 0);
  }, [activeProfile?.settings]);


  const selectBot = (slug: string) => {
    if (createInFlight.current) return;
    setNewBotOpen(false);
    setSelectedSlug(slug);
    setSelectedBot(slug);
  };

  // TASK-2168: the bot picker and the editor's views live in the page header
  // row, replacing the roster strip and the in-page tab row.
  useToolsPageControls("/bots", {
    bot: { value: selectedSlug, onChange: selectBot, includeInactive: true },
    choices: form && !newBotOpen ? [{
      label: "Bot settings", value: activeTab, view: true, panelIdBase: BOT_EDITOR_VIEWS_ID,
      options: botEditorViewOptions, onChange: (tab) => setActiveTab(parseBotEditorTab(tab)),
    }] : undefined,
    actions: [{
      label: "New Bot", Icon: Plus, disabled: creating || !draftReady || draftOwner !== (selectedUser || ""),
      pressed: newBotOpen,
      onClick: () => { setNewBotOpen((prev) => !prev); setConfirmDelete(false); },
    }],
  });

  return (
    <ToolsPageShell
      header={
        <PageHeader
          title="Bots"
          description="Bot profiles and runtime settings"
          statusBar={<Link href="/users" className="inline-flex min-h-11 items-center rounded-lg px-3 text-body text-cyan-200 hover:bg-white/10">Users</Link>}
        />
      }
      contentClassName="block"
      mainClassName="@container space-y-3"
    >
      {/* Persistent load and field-validation feedback stays inline. */}
      {error && <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-caption text-red-200">{error}</div>}
      {loadNotices.length > 0 && (
        <div role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-caption text-amber-200">
          {loadNotices.map((notice) => <div key={notice}>{notice}</div>)}
        </div>
      )}

      {newBotOpen && newBotDraft && draftReady && draftOwner === (selectedUser || "") && (
        <NewBotEditor
          slug={newBotSlug} setSlug={setNewBotSlug} draft={newBotDraft} setDraft={setNewBotDraft}
          onClose={() => setNewBotOpen(false)}
          onDiscard={() => { setNewBotSlug(""); setNewBotDraft(blankBotDraft()); setNewBotOpen(false); }}
          colorMap={colorMap} botColorOptions={botColorOptions} voices={voices}
          routeEndpoints={routeEndpoints} onVisibleEndpointsChange={setRouteEndpoints}
          subagentModels={subagentModels} globalPromptCacheTtl={globalPromptCacheTtl}
          globalAgentGlobalPromptEnabled={globalAgentGlobalPromptEnabled}
          settingApplies={settingApplies}
          creating={creating} createError={createError} onCreate={(payload) => void onCreate(payload)}
        />
      )}

      {!newBotOpen && <section className="min-w-0 space-y-3">
          {form && (
            <BotEditorHeader
              activeProfile={activeProfile}
              selectedSlug={selectedSlug}
              hasChanges={hasChanges}
              onReload={() => {
                if (!selectedSlug) return;
                void loadSelectedBotFromServer(selectedSlug, { showReloadMessage: true });
              }}
              confirmDelete={confirmDelete}
              onRequestDelete={() => { setConfirmDelete(true); setNewBotOpen(false); }}
              onCancelDelete={() => setConfirmDelete(false)}
              onDelete={() => void onDelete()}
              deleting={deleting}
              onPurged={onPurged}
              onInspect={() => setInspectorOpen(true)}
              onSave={onSave}
              saving={saving}
            />
          )}

          {form && hasBotTag(activeProfile, BEHAVIOR_TAG.inactive) && (
            <InactiveBotBanner onReactivate={() => void onReactivate()} reactivating={reactivating} />
          )}

          <EffectiveConfigDrawer
            slug={selectedSlug}
            open={inspectorOpen}
            onClose={() => setInspectorOpen(false)}
          />

          {/* Main Editor */}
          {form ? (
        <>
        {/* Every view stays mounted (hidden when inactive) so unsaved item
            drafts, e.g. working-memory edits, survive switching views. */}
        <ViewTabPanel idBase={BOT_EDITOR_VIEWS_ID} value={activeTab}><div className="space-y-3">
          {/* TASK-2800 Profile: who the bot is. Desktop puts the long prompt in the
              wide column and the short identity fields beside it. */}
          <BotEditorTabPanel tab="profile" active={activeTab}>
            <DesktopColumns split="main">
            <div className="min-w-0 space-y-3">
              {/* Agents only — injected into the agent system prompt */}
              {form.agent_backend !== "default" && (
                <EditorCard title="Global system prompt">
                  <GlobalPromptControl form={form} setForm={setForm} globalAgentGlobalPromptEnabled={globalAgentGlobalPromptEnabled} />
                </EditorCard>
              )}
              <SystemPromptSection
                form={form}
                setForm={setForm}
                promptPreview={promptPreview}
                setPromptPreview={setPromptPreview}
                setPromptFullscreen={setPromptFullscreen}
                promptRef={promptRef}
                onInsertSnippet={onInsertSnippet}
                onSaveRevision={onSaveRevision}
                revisions={revisions}
                setRevisions={setRevisions}
                revisionsOpen={revisionsOpen}
                setRevisionsOpen={setRevisionsOpen}
              />
              <BotPromptOverridesSection key={selectedSlug} slug={selectedSlug} />
            </div>
            <ProfileEditor target={{ type: "bot", id: selectedSlug }} />
            </DesktopColumns>
          </BotEditorTabPanel>

          {/* TASK-2800 Context: what the bot gets. Tags lead (they decide context),
              then toggles in the narrow column and the long lists in the wide one. */}
          <BotEditorTabPanel tab="context" active={activeTab}>
              <BotEditorTags key={selectedSlug} form={form} setForm={setForm} />
              <DesktopColumns split="aside">
              <div className="min-w-0 space-y-3">
              {/* History/summaries carry-bits live only here; the context list omits its
                  duplicate rows. Unchecking the override returns the bot to inherited settings. */}
              <EditorCard title="Memory & continuity">
                {settingApplies("session_memory_continuity") && (
                  <SessionContinuityControls form={form} setForm={setForm} botType={botType} inheritable />
                )}
                <div className="space-y-1">
                  <p className="text-caption uppercase tracking-[0.12em] text-white/25">Long-term memory</p>
                  <div className="flex flex-wrap gap-1">
                    <ToggleButton label="Memory" active={form.requires_memory} onClick={() => onToggle("requires_memory")} />
                  </div>
                </div>
              </EditorCard>
              <EditorCard title="Chat bots only">
                <ChatToolFlags form={form} onToggle={onToggle} />
              </EditorCard>
              {/* TASK-1281: working memory saves on its own, outside Save. */}
              {settingApplies("working_memory_enabled") && <WorkingMemorySection key={selectedSlug} botId={selectedSlug} user={selectedUser} />}
              </div>
              <div className="min-w-0 space-y-3">
              {/* TASK-620: per-bot context surface; its rows save on their own. */}
              <BotContextPanel
                slug={selectedSlug}
                hideKeys={settingApplies("session_memory_continuity") ? CONTINUITY_KEYS : undefined}
              />
              {/* Skills (TASK-1309): saves immediately, outside the page's Save */}
              <BotSkillsSection key={selectedSlug} slug={selectedSlug} actor={selectedUser || null} />
              </div>
              </DesktopColumns>
          </BotEditorTabPanel>

          {/* TASK-2800 Model: how the bot runs. Model/runtime on the left; voice output
              and read-only settings stacked on the right; maintenance below. */}
          <BotEditorTabPanel tab="model" active={activeTab}>
              <DesktopColumns>
              <ConfigurationSection
                form={form}
                setForm={setForm}
                onVisibleEndpointsChange={setRouteEndpoints}
                subagentModels={subagentModels}
                routeEndpoints={routeEndpoints}
                voiceSelectOptions={voiceSelectOptions}
                globalPromptCacheTtl={globalPromptCacheTtl}
              />
              {/* Right column: what the bot sounds like, then its read-only
                  config values, so the column carries weight beside the form. */}
              <div className="flex min-w-0 flex-col gap-4">
                <EditorCard title="Voice output">
                  <VoiceOutputFlags form={form} onToggle={onToggle} />
                </EditorCard>
                {settingsGroups.length > 0 && (
                  <EditorCard title="Bot settings">
                    <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                      {settingsGroups.map((group) => (
                        <SettingsGroup key={group.title} title={group.title} entries={group.entries} />
                      ))}
                    </div>
                  </EditorCard>
                )}
              </div>
              </DesktopColumns>
          </BotEditorTabPanel>
        </div></ViewTabPanel>
        </>
      ) : (
        <div className="p-4 text-body text-white/55">Select a bot to edit.</div>
      )}
      </section>}

      {!newBotOpen && (activeTab === "model" || !form) && (
        <details className="group min-w-0">
          <summary className="inline-flex min-h-11 cursor-pointer items-center px-1 text-caption uppercase tracking-[0.14em] text-white/45 hover:text-white/70">Maintenance</summary>
          <MaintenancePanel
            onScanOrphans={() => void onScanOrphans()}
            orphanScanning={orphanScanning}
            orphanScan={orphanScan}
            onCleanOrphans={() => void onCleanOrphans()}
            orphanCleaning={orphanCleaning}
          />
        </details>
      )}

      {/* Fullscreen system prompt modal */}
      {!newBotOpen && promptFullscreen && form && (
        <PromptFullscreenModal
          form={form}
          setForm={setForm}
          promptPreview={promptPreview}
          setPromptPreview={setPromptPreview}
          setPromptFullscreen={setPromptFullscreen}
          onInsertSnippet={onInsertSnippet}
          onSave={onSave}
          hasChanges={hasChanges}
          saving={saving}
          promptRef={promptRef}
        />
      )}
    </ToolsPageShell>
  );
}
