"use client";

import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { type ReactNode, Suspense, useMemo, useRef, useState } from "react";
import { Plus, Users } from "lucide-react";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import EffectiveConfigDrawer from "./_components/EffectiveConfigDrawer";
import BotContextPanel from "../settings/context/BotContextPanel";
import SeedPreviewModal from "../settings/context/_components/SeedPreviewModal";
import { ContextFold } from "../settings/context/_components/ContextSection";
import { Button, Notice } from "@/lib/ui";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { useBotEditor } from "./_lib/useBotEditor";
import { useEditorLookups } from "./_lib/useEditorLookups";
import { useNewBotDraft } from "./_lib/useNewBotDraft";
import { settingsGroups } from "./_lib/settingsGroups";
import { getPalette } from "@/lib/botColorUtils";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import BotRosterStrip from "@/app/_components/BotRosterStrip";
import ToolsPageShell from "../_components/ToolsPageShell";
import { BotEditorHeader } from "./_components/BotEditorHeader";
import { NewBotEditor } from "./_components/NewBotEditor";
import { BotEditorTags } from "./_components/BotIdentityHeader";
import ProfileEditor from "../profile/ProfileEditor";
import { BOT_EDITOR_VIEWS_ID, BotEditorTabPanel, botEditorViewOptions } from "./_components/BotEditorTabs";
import { ViewTabPanel } from "@/lib/ui/ViewTabs";
import { SaveBarScope, useSaveSection, useUnsavedChanges } from "@/lib/ui/SaveBar";
import { ConfigurationSection } from "./_components/ConfigurationSection";
import { liveVoiceAccount } from "./_lib/liveVoice";
import { ConfigurationValues } from "./_components/ConfigurationValues";
import { CHAT_TOOL_NAMES, ChatToolFlags } from "./_components/FeatureFlagsSection";
import { checksNarratorModel, narratorProblem, useNarratorDefault } from "@/app/tools/narratorModel";
import { AvatarPinSection } from "./_components/AvatarPinSection";
import { VoiceOutputSection } from "./_components/VoiceOutputSection";
import { ContextIncludedRows } from "./_components/ContextIncludedRows";
import { parseBotEditorTab, searchWithTab, type BotEditorTab } from "./_lib/editorTabs";
import { SystemPromptSection } from "./_components/SystemPromptSection";
import { PromptFullscreenModal } from "@/app/botForm/PromptFullscreenModal";
import { insertSnippet } from "@/app/botForm/promptSnippets";
import { MaintenancePanel } from "./_components/MaintenancePanel";
import { useOrphanCleanup } from "./_lib/useOrphanCleanup";
import { SettingsGroup } from "./_components/SettingsGroup";
import { WorkingMemorySection } from "./_components/WorkingMemorySection";
import { ReadyToolsSection } from "./_components/ReadyToolsSection";
import { BotSkillsSection } from "./_components/BotSkillsSection";
import { BotPromptOverridesSection } from "./_components/BotPromptOverridesSection";
import { InactiveBotBanner } from "./_components/InactiveBotBanner";
import DesktopColumns from "../_components/DesktopColumns";
import { BEHAVIOR_TAG, hasBotTag } from "@/lib/botTags";
import type { BotEditorForm } from "./_lib/types";
import { useProviders } from "@/app/providers/useProviders";
import RetryButton from "../../tasks/_components/RetryButton";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";

export default function ToolsBotsPage() {
  return (
    <Suspense fallback={<div className="p-4 text-body text-white/55">Loading...</div>}>
      {/* The page opens the save bar scope itself so switching bots can ask first. */}
      <SaveBarScope><ToolsBotsPageInner /></SaveBarScope>
    </Suspense>
  );
}

/** Part of the bot form, so the /new preview must not save them behind it. */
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
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  // Legacy #skills links (no ?tab=) open Context, which holds Skills.
  const legacyHash = typeof window === "undefined" ? "" : window.location.hash;
  const activeTab = parseBotEditorTab(searchParams.get("tab"), legacyHash);
  const setActiveTab = (tab: BotEditorTab) => router.replace(`${pathname}${searchWithTab(searchParams, tab)}`);
  const setSelectedBot = useSetSelectedBot();
  const { selectedUser } = useToolsContext();
  const isAdmin = useIsAdmin();
  const editor = useBotEditor();
  const {
    selectedSlug, setSelectedSlug, activeProfile, form, setForm, baselineForm, settled, onTagRenamed, hasChanges, error, loadFailed, reload,
    revisions, setRevisions, onSaveRevision, globalPromptCacheTtl,
    saving, onSave, reactivating, onReactivate,
    deleting, confirmDelete, setConfirmDelete, onDelete, onPurged,
  } = editor;
  // Withheld instructions mean "not an admin" too, for when the admin check itself fails.
  const readOnly = !isAdmin || activeProfile?.system_prompt === null;
  const draft = useNewBotDraft({
    selectedUser: selectedUser || "",
    onCreated: (created, runtimeSettings) => {
      editor.openCreated(created, runtimeSettings);
      setSelectedBot(created.slug);
    },
  });
  const { newBotOpen, setNewBotOpen, newBotSlug, setNewBotSlug, newBotDraft, setNewBotDraft, creating, createError, onCreate } = draft;
  // Chat vs agent is determined by the agent backend: "default" == chat.
  const editorRuntime = newBotOpen ? newBotDraft : form;
  const botType: "chat" | "agent" = editorRuntime && editorRuntime.agent_backend !== "default" ? "agent" : "chat";
  const {
    colorMap, voices, loadNotices, routeEndpoints, setRouteEndpoints, subagentModels, settingApplies,
  } = useEditorLookups(botType);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [promptFullscreen, setPromptFullscreen] = useState(false);
  const [promptPreview, setPromptPreview] = useState(false);
  const orphans = useOrphanCleanup();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [seedPreviewOpen, setSeedPreviewOpen] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);

  const onToggle = (field: keyof BotEditorForm) => {
    if (!form || typeof form[field] !== "boolean") return;
    setForm({ ...form, [field]: !form[field] });
  };

  const setPrompt = (system_prompt: string) => setForm((prev) => prev && { ...prev, system_prompt });

  const settingRows = useMemo(() => settingsGroups(activeProfile?.settings), [activeProfile?.settings]);

  const accounts = useProviders();
  const liveVoice = liveVoiceAccount(accounts.providers);
  // Only switching to live calls needs the connection; a bot already on them saves without it.
  const needsConnection = !!form?.live_voice_model && !baselineForm?.live_voice_model && !!liveVoice && !liveVoice.connection.connected;

  const checksNarrator = !!form && checksNarratorModel(form, baselineForm);
  const narrator = useNarratorDefault(selectedSlug, baselineForm, checksNarrator, form?.narrator_model).data;
  const narratorBlock = checksNarrator && narrator ? narratorProblem(form, narrator) ?? undefined : undefined;

  // The bot form (prompt, context, model views) is one section of the page's save bar.
  useSaveSection({
    dirty: hasChanges, save: onSave, discard: editor.discard, blocked: needsConnection ? "Connect before saving." : narratorBlock,
    leavesOn: (params) => { const bot = params.get("bot"); return !!bot && bot !== selectedSlug; },
  });
  const unsaved = useUnsavedChanges();

  const selectBot = async (slug: string) => {
    if (draft.isCreating()) return;
    if (slug !== selectedSlug && !(await unsaved.confirmLeave())) return;
    setNewBotOpen(false);
    setSelectedSlug(slug);
    setSelectedBot(slug);
  };

  // TASK-2168: the editor's views live in the page header row. The bot picker
  // is the strip of faces that leads the page (TASK-4966).
  useToolsPageControls("/bots", {
    choices: selectedSlug && !newBotOpen ? [{
      label: "Bot settings", value: activeTab, view: true, panelIdBase: BOT_EDITOR_VIEWS_ID,
      options: botEditorViewOptions, onChange: (tab) => setActiveTab(parseBotEditorTab(tab)),
    }] : undefined,
    // TASK-3231: the hero card is gone; Users stays one tap away in the header row.
    actions: [{ label: "Users", Icon: Users, href: "/users" }, ...(!readOnly ? [{
      label: "New Bot", Icon: Plus, disabled: creating || !draft.ready,
      pressed: newBotOpen,
      // The bot's editors close behind the new bot, and their edits with them.
      onClick: () => void (newBotOpen ? Promise.resolve(true) : unsaved.confirmLeave()).then((ok) => {
        if (!ok) return;
        setNewBotOpen((prev) => !prev);
        setConfirmDelete(false);
      }),
    }] : [])],
  });

  // Folds under the Context tab's five sections, numbered on from them.
  const contextFolds: Array<(number: number) => ReactNode> = form ? [
    ...(settingApplies("working_memory_enabled")
      ? [(number: number) => <WorkingMemorySection key="memory" number={number} botId={selectedSlug} user={selectedUser} />] : []),
    (number) => (
      <ContextFold key="chat" number={number} title="Chat bots only" end={CHAT_TOOL_NAMES}>
        <ChatToolFlags form={form} onToggle={onToggle} readOnly={readOnly} />
      </ContextFold>
    ),
    (number) => (
      <ReadyToolsSection key="ready-tools" number={number} slug={selectedSlug} name={activeProfile?.name || selectedSlug}
        active={activeTab === "context"} user={selectedUser} onTagRenamed={onTagRenamed} />
    ),
    (number) => <BotSkillsSection key="skills" number={number} slug={selectedSlug} actor={selectedUser || null} />,
  ] : [];

  return (
    <ToolsPageShell
      header={null}
      contentClassName="block"
      mainClassName="@container space-y-3"
    >
      <BotRosterStrip selected={newBotOpen ? null : selectedSlug || null} onSelect={(slug) => void selectBot(slug)} includeInactive />

      {/* Persistent load and field-validation feedback stays inline. */}
      {error && <Notice tone="error" size="sm">{error}</Notice>}
      {loadNotices.length > 0 && (
        <Notice tone="warning" size="sm">
          {loadNotices.map((notice) => <div key={notice}>{notice}</div>)}
        </Notice>
      )}

      {newBotOpen && newBotDraft && draft.ready && (
        <NewBotEditor
          key={draft.version}
          typedSlug={newBotSlug} setTypedSlug={setNewBotSlug} draft={newBotDraft} setDraft={setNewBotDraft}
          onClose={() => setNewBotOpen(false)}
          onStartOver={draft.startOver} voices={voices}
          routeEndpoints={routeEndpoints} onVisibleEndpointsChange={setRouteEndpoints}
          subagentModels={subagentModels} globalPromptCacheTtl={globalPromptCacheTtl}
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
                void unsaved.confirmLeave("Reload").then((ok) => {
                  if (ok) void reload(selectedSlug, { showReloadMessage: true });
                });
              }}
              confirmDelete={confirmDelete}
              onRequestDelete={() => { setConfirmDelete(true); setNewBotOpen(false); }}
              onCancelDelete={() => setConfirmDelete(false)}
              onDelete={() => void onDelete()}
              readOnly={readOnly}
              deleting={deleting}
              onPurged={onPurged}
              onInspect={() => setInspectorOpen(true)}
              resolvePalette={(color) => getPalette(colorMap, color)}
              tags={activeTab === "context" ? <BotEditorTags key={selectedSlug} form={form} setForm={setForm} readOnly={readOnly} /> : undefined}
              action={activeTab === "context"
                ? <Button variant="accent" size="sm" className="min-h-11 shrink-0" onClick={() => setSeedPreviewOpen(true)}>Preview /new</Button>
                : undefined}
            />
          )}

          {form && hasBotTag(activeProfile, BEHAVIOR_TAG.inactive) && (
            <InactiveBotBanner onReactivate={readOnly ? undefined : () => void onReactivate()} reactivating={reactivating} />
          )}

          <EffectiveConfigDrawer
            slug={selectedSlug}
            open={inspectorOpen}
            onClose={() => setInspectorOpen(false)}
          />

          <SeedPreviewModal slug={selectedSlug} open={seedPreviewOpen} hideKeys={CONTINUITY_KEYS}
            onClose={() => {
              setSeedPreviewOpen(false);
              // The preview edits this bot's overrides too.
              void queryClient.invalidateQueries({ queryKey: ["bot-context", selectedSlug] });
            }} />

          {/* Main Editor */}
          {form ? (
        <>
        {/* Every view stays mounted (hidden when inactive) so unsaved item
            drafts, e.g. working-memory edits, survive switching views. */}
        <ViewTabPanel idBase={BOT_EDITOR_VIEWS_ID} value={activeTab}><div className="space-y-3">
          {/* TASK-2800 Profile: who the bot is. Desktop puts the long prompt in the
              wide column and the short identity fields beside it. */}
          <BotEditorTabPanel tab="profile" active={activeTab}>
            {/* TASK-3231: identity left, prompt right on wide panes; one column
                (identity → prompt → summary & attributes) when narrow. */}
            {readOnly && <p className="mb-3 text-body text-white/60">{ADMIN_ONLY_NOTE}</p>}
            <ProfileEditor target={{ type: "bot", id: selectedSlug }} aside={
              <SystemPromptSection
                key={selectedSlug}
                slug={selectedSlug}
                form={form}
                setForm={setForm}
                saved={baselineForm && { prompt: baselineForm.system_prompt, settled }}
                promptPreview={promptPreview}
                setPromptPreview={setPromptPreview}
                setPromptFullscreen={setPromptFullscreen}
                promptRef={promptRef}
                onInsertSnippet={(snippet) => insertSnippet(promptRef.current, form.system_prompt, snippet, setPrompt)}
                onSaveRevision={onSaveRevision}
                revisions={revisions}
                setRevisions={setRevisions}
                revisionsOpen={revisionsOpen}
                setRevisionsOpen={setRevisionsOpen}
                readOnly={readOnly}
                footer={readOnly
                  ? <p className="mt-2 border-t border-white/10 px-1 pb-1 pt-3 text-caption text-white/55">Prompt overrides — only an admin can see these</p>
                  : <BotPromptOverridesSection key={selectedSlug} slug={selectedSlug} row />}
              />
            } />
            <div className="mt-3">
              <EditorCard title="Avatar">
                <AvatarPinSection key={selectedSlug} slug={selectedSlug} name={activeProfile?.name || selectedSlug} />
              </EditorCard>
            </div>
          </BotEditorTabPanel>

          {/* TASK-3963 Context: what the bot gets. Scope and the chat
              tools are part of the form (Save); every other control saves at once. */}
          <BotEditorTabPanel tab="context" active={activeTab}>
            <BotContextPanel
              key={selectedSlug}
              slug={selectedSlug}
              name={activeProfile?.name || selectedSlug}
              adminOnlyNote={settingApplies("working_memory_enabled")
                ? "Only an admin can change these settings. You can still edit working memory items." : undefined}
              included={<ContextIncludedRows slug={selectedSlug} form={form} setForm={setForm} botName={activeProfile?.name || selectedSlug} isAgent={botType === "agent"} readOnly={readOnly} />}
            >
              {contextFolds.map((fold, index) => fold(index + 6))}
            </BotContextPanel>
          </BotEditorTabPanel>

          {/* TASK-2800 Model: how the bot runs. Model/runtime on the left; voice output
              and read-only settings stacked on the right; maintenance below. */}
          <BotEditorTabPanel tab="model" active={activeTab}>
              {readOnly && <p className="mb-3 text-body text-white/60">{ADMIN_ONLY_NOTE}</p>}
              <DesktopColumns>
              {readOnly ? (
                <ConfigurationValues form={form} />
              ) : <ConfigurationSection
                slug={selectedSlug}
                form={form}
                setForm={setForm}
                onVisibleEndpointsChange={setRouteEndpoints}
                subagentModels={subagentModels}
                routeEndpoints={routeEndpoints}
                globalPromptCacheTtl={globalPromptCacheTtl}
                saved={baselineForm}
                lastUsed={activeProfile?.last_choice_by_runtime}
              />}
              {/* Right column: what the bot sounds like, then its read-only
                  config values, so the column carries weight beside the form. */}
              <div className="flex min-w-0 flex-col gap-4">
                <EditorCard title="Voice output">
                  <VoiceOutputSection key={selectedSlug} slug={selectedSlug} form={form} setForm={setForm} saved={baselineForm} voices={voices} accounts={accounts} onToggle={onToggle} readOnly={readOnly} />
                </EditorCard>
                {settingRows.length > 0 && (
                  <EditorCard title="Bot settings">
                    <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                      {settingRows.map((group) => (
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
        <div className="p-4 text-body text-white/55">
          {!selectedSlug ? "Select a bot to edit." : loadFailed
            ? <RetryButton onRetry={() => void reload(selectedSlug)} label={`Retry loading ${selectedSlug}`} />
            : "Loading…"}
        </div>
      )}
      </section>}

      {!readOnly && !newBotOpen && (activeTab === "model" || !form) && (
        <details className="group min-w-0">
          <summary className="inline-flex min-h-11 cursor-pointer items-center px-1 text-caption uppercase tracking-[0.14em] text-white/45 hover:text-white/70">Maintenance</summary>
          <MaintenancePanel cleanup={orphans} />
        </details>
      )}

      {/* Fullscreen system prompt modal */}
      {!newBotOpen && !readOnly && promptFullscreen && form && (
        <PromptFullscreenModal
          name={form.name}
          text={form.system_prompt}
          onText={setPrompt}
          preview={promptPreview}
          onPreview={setPromptPreview}
          onClose={() => setPromptFullscreen(false)}
          save={{ onSave, hasChanges, saving }}
        />
      )}
    </ToolsPageShell>
  );
}