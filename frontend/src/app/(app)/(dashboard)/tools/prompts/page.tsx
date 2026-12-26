"use client";

import { Pencil, Plus, RefreshCw, Sparkles } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "@/lib/routing";
import { useToolsOption, useToolsPageControls } from "@/app/tools/toolsPageControls";
import { toolsApi, type PromptListResponse } from "@/app/tools/api";
import DataPanel from "@/app/(app)/(dashboard)/tools/_components/DataPanel";
import PageHeader from "@/app/(app)/(dashboard)/tools/_components/PageHeader";
import ToolsPageShell from "@/app/(app)/(dashboard)/tools/_components/ToolsPageShell";
import StatusBadge from "@/app/(app)/(dashboard)/tools/_components/StatusBadge";
import {
  DEFAULT_UPDATED_BY, getErrorMessage, inputClass,
  isRetiredPrompt, matchesPrompt, newPromptKeyError, panelClass, promptSourceLabel, promptSourceTone, sortPrompts,
  type EditorTab, type PromptNoticeState,
} from "./_lib/promptEditor";
import { Btn } from "./_components/PromptControls";
import { Notice } from "@/lib/ui/Notice";
import ScopedPromptEditor from "./_components/ScopedPromptEditor";
import PromptModal from "./_components/PromptModal";
import { readDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

export default function ToolsPromptsPage() {
  return <Suspense fallback={<div className="p-4 text-body text-white/55">Loading…</div>}>
    <ToolsPromptsPageInner />
  </Suspense>;
}

function ToolsPromptsPageInner() {
  const catalogRequestRef = useRef(0);
  const [searchTerm, setSearchTerm] = useToolsOption<string>("/bots/prompts", "query", "");
  const [catalog, setCatalog] = useState<PromptListResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const linkedKey = searchParams.get("key") ?? "";
  const [selectedKey, setSelectedKey] = useState(linkedKey);
  const [initialTab, setInitialTab] = useState<EditorTab>(linkedKey ? "history" : "validate");
  const [seedLoading, setSeedLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  const [notice, setNotice] = useState<PromptNoticeState | null>(null);
  const [showCreateNew, setShowCreateNew] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [createLoading, setCreateLoading] = useState(false);
  const promptList = sortPrompts(catalog?.prompts || []);
  const filteredPrompts = promptList.filter((item) => matchesPrompt(item, searchTerm.trim().toLowerCase()));
  const categorySuggestions = Array.from(new Set(promptList.map((item) => (item.category || "").trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b));

  const loadCatalog = useCallback(async () => {
    const requestId = ++catalogRequestRef.current;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const data = await toolsApi.listPrompts({ scopeType: "global", includeDefaults: true });
      if (requestId !== catalogRequestRef.current) return;
      setCatalog({ ...data, prompts: sortPrompts(data.prompts || []) });
      setLastRefresh(Date.now());
    } catch (error) {
      if (requestId !== catalogRequestRef.current) return;
      setCatalog(null);
      setCatalogError(getErrorMessage(error, "Failed to load prompts"));
    } finally {
      if (requestId === catalogRequestRef.current) setCatalogLoading(false);
    }
  }, []);

  useEffect(() => { queueMicrotask(() => void loadCatalog()); }, [loadCatalog]);
  const scrolledToLinkRef = useRef(false);
  useEffect(() => {
    if (!linkedKey || scrolledToLinkRef.current || !catalog) return;
    const row = document.querySelector(`[data-prompt-key="${CSS.escape(linkedKey)}"]`);
    if (!row) return;
    scrolledToLinkRef.current = true;
    row.scrollIntoView({ block: "center" });
  }, [linkedKey, catalog]);

  async function refreshPage() {
    setRefreshing(true);
    setNotice(null);
    try { await loadCatalog(); } finally { setRefreshing(false); }
  }
  async function seedDefaults() {
    setSeedLoading(true);
    setNotice(null);
    try {
      const result = await toolsApi.seedPromptDefaults();
      setNotice({ tone: "success", message: `Seeded ${result.created} prompts. ${result.skipped} already existed.` });
      await loadCatalog();
    } catch (error) {
      setNotice({ tone: "error", message: getErrorMessage(error, "Failed to seed prompt defaults.") });
    } finally { setSeedLoading(false); }
  }
  async function createNewPrompt() {
    const key = newKey.trim();
    const title = newTitle.trim() || key;
    const keyError = newPromptKeyError(key, catalog?.prompts);
    if (keyError) { setNotice({ tone: "error", message: keyError }); return; }
    if (createLoading) return;
    setCreateLoading(true);
    setNotice(null);
    try {
      await toolsApi.savePrompt(key, {
        body: `# ${title}\n\nEdit this prompt body.`, title, scope_type: "global", scope_id: null,
        metadata: {}, updated_by: readDevicePreference(DEVICE_PREF_KEYS.promptsUpdatedBy)?.trim() || DEFAULT_UPDATED_BY,
        change_note: "Created from UI",
      }, "PUT");
      setShowCreateNew(false); setNewKey(""); setNewTitle("");
      setNotice({ tone: "success", message: `Created prompt "${key}".` });
      await loadCatalog();
      setInitialTab("validate");
      setSelectedKey(key);
    } catch (error) {
      setNotice({ tone: "error", message: getErrorMessage(error, "Failed to create prompt.") });
    } finally { setCreateLoading(false); }
  }

  useToolsPageControls("/bots/prompts", {
    search: { label: "Search prompts", value: searchTerm, onChange: setSearchTerm },
    count: `${catalog?.total_count ?? promptList.length} prompts`,
    actions: [
      { label: "Refresh prompts", Icon: RefreshCw, onClick: () => void refreshPage(), busy: refreshing, disabled: refreshing },
      { label: "Seed Defaults", Icon: Sparkles, onClick: () => void seedDefaults(), busy: seedLoading, disabled: seedLoading },
      { label: "New prompt", Icon: Plus, onClick: () => { setShowCreateNew(true); setNotice(null); } },
    ],
  });

  return <ToolsPageShell header={<PageHeader title="Prompt Registry"
    description="Choose a prompt, then edit it in a focused workspace." lastUpdated={lastRefresh} hasError={Boolean(catalogError)} />} kpis={null}>
    <DataPanel title="Choose a prompt" description="Search the registry first. Editing opens only after you make a choice."
      loading={catalogLoading} error={catalogError} className={panelClass} bodyClassName="mt-3 sm:mt-4">
      <div className="grid gap-3">
        {notice && !selectedKey && !showCreateNew ? <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.message}</Notice> : null}
        <datalist id="prompt-category-hints">{categorySuggestions.map((category) => <option key={category} value={category} />)}</datalist>
        <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-slate-950/25">
          {filteredPrompts.length === 0 ? <div className="px-4 py-12 text-center">
            <p className="text-reading font-medium text-white/70">No prompts found</p>
            <p className="mt-1 text-body text-white/35">{searchTerm ? "Try a different search." : "Seed defaults or create a prompt."}</p>
          </div> : <div className="divide-y divide-white/[0.07]">{filteredPrompts.map((item) => (
            <button key={item.key} type="button" data-prompt-key={item.key}
              aria-current={item.key === selectedKey ? "true" : undefined}
              onClick={() => { setSelectedKey(item.key); setNotice(null); setInitialTab("validate"); }}
              className="group flex min-h-16 w-full items-center gap-3 px-3 py-3 text-left transition hover:bg-cyan-400/[0.055] aria-[current=true]:bg-cyan-400/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300/60 sm:px-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white/45 transition group-hover:border-cyan-300/20 group-hover:text-cyan-100"><Pencil className="h-4 w-4" /></span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate text-reading font-medium text-white/90">{item.title || item.key}</span>
                  {isRetiredPrompt(item) ? <span className="shrink-0 rounded-full bg-amber-400/12 px-2 py-0.5 text-caption font-medium text-amber-200">Retired</span>
                    : <StatusBadge tone={promptSourceTone(item.source, item.provenance)}>{promptSourceLabel(item)}</StatusBadge>}
                </span>
                <span className="mt-1 flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 text-caption text-white/35">
                  <code className="truncate">{item.key}</code>{item.category ? <span>· {item.category}</span> : null}
                </span>
              </span>
              <span className="hidden shrink-0 items-center gap-1.5 text-body text-cyan-100/60 group-hover:text-cyan-100 sm:flex">Edit <Pencil className="h-3.5 w-3.5" /></span>
            </button>
          ))}</div>}
        </div>
        {filteredPrompts.length > 0 ? <p className="px-1 text-caption text-white/35">Showing {filteredPrompts.length} of {promptList.length} prompts</p> : null}
      </div>
    </DataPanel>
    {showCreateNew ? <PromptModal title="Create prompt" description="Add a new prompt to the registry." onClose={() => {
      if (createLoading) return;
      setShowCreateNew(false); setNewKey(""); setNewTitle(""); setNotice(null);
    }}>
      <div className="mx-auto grid max-w-xl gap-4">
        {notice ? <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.message}</Notice> : null}
        <label className="grid gap-1.5 text-body text-white/55">Prompt key
          <input value={newKey} onChange={(event) => setNewKey(event.target.value.replace(/\s+/g, "-").toLowerCase())}
            placeholder="e.g. agents.review-summary" className={inputClass} autoFocus
            onKeyDown={(event) => { if (event.key === "Enter") void createNewPrompt(); }} />
        </label>
        <label className="grid gap-1.5 text-body text-white/55">Title
          <input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} placeholder="Optional friendly name"
            className={inputClass} onKeyDown={(event) => { if (event.key === "Enter") void createNewPrompt(); }} />
        </label>
        <div className="grid grid-cols-2 gap-2 pt-2">
          <Btn onClick={() => { setShowCreateNew(false); setNewKey(""); setNewTitle(""); setNotice(null); }} disabled={createLoading}>Cancel</Btn>
          <Btn onClick={() => void createNewPrompt()} busy={createLoading} tone="accent"><Plus className="h-4 w-4" /> Create</Btn>
        </div>
      </div>
    </PromptModal> : null}
    {selectedKey ? <ScopedPromptEditor key={selectedKey} promptKey={selectedKey} scopeType="global"
      initialTab={initialTab} onChanged={loadCatalog} onClose={() => { setSelectedKey(""); setNotice(null); }} /> : null}
  </ToolsPageShell>;
}
