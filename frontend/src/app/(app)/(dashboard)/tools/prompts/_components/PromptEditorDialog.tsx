import { ChevronDown, Eye, Loader2, RotateCcw, Save, ShieldCheck } from "lucide-react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Textarea, Notice } from "@/lib/ui";
import StatusBadge from "@/app/(app)/(dashboard)/tools/_components/StatusBadge";
import { formatShortTimestamp } from "@/lib/dates";
import { ADMIN_ONLY_NOTE } from "@/lib/useIsAdmin";
import type {
  PromptRecord,
  PromptScopeType,
  PromptTemplateValidateResponse,
  PromptVersionsResponse,
} from "@/app/tools/api";
import {
  FORMAT_HINTS,
  createEditorState,
  inputClass,
  isRetiredPrompt,
  retiredPromptMessage,
  promptMonoClass,
  promptSourceLabel,
  promptSourceTone,
  promptSyncClass,
  promptSyncLocked,
  withPromptSyncClass,
  readonlyInputClass,
  validationTone,
  type EditorState,
  type EditorTab,
  type PromptNoticeState,
} from "../_lib/promptEditor";
import { Btn, VersionCard } from "./PromptControls";
import PromptModal from "./PromptModal";
import RetryButton from "../../../tasks/_components/RetryButton";

export type PromptEditorDialogProps = {
  /** The text and its history, for someone who isn't an admin. */
  readOnly?: boolean;
  promptKey: string;
  scopeType?: PromptScopeType;
  scopeId?: string;
  scopeDetails?: ReactNode;
  selectedPrompt: PromptRecord | null;
  editor: EditorState | null;
  setEditor: Dispatch<SetStateAction<EditorState | null>>;
  hasUnsavedChanges: boolean;
  detailLoading: boolean;
  detailError: string | null;
  retryDetail: () => void;
  notice: PromptNoticeState | null;
  setNotice: Dispatch<SetStateAction<PromptNoticeState | null>>;
  showAdvanced: boolean;
  setShowAdvanced: Dispatch<SetStateAction<boolean>>;
  updatedBy: string;
  setUpdatedBy: Dispatch<SetStateAction<string>>;
  activeTab: EditorTab;
  setActiveTab: Dispatch<SetStateAction<EditorTab>>;
  validation: PromptTemplateValidateResponse | null;
  validationLoading: boolean;
  validateDraft: () => Promise<void>;
  variablesText: string;
  setVariablesText: Dispatch<SetStateAction<string>>;
  preview: PromptTemplateValidateResponse | null;
  previewLoading: boolean;
  previewDraft: () => Promise<void>;
  versions: PromptVersionsResponse | null;
  versionsLoading: boolean;
  versionsError: string | null;
  retryVersions: () => void;
  saveDraft: () => Promise<void>;
  saveLoading: boolean;
  resetOverride: () => Promise<void>;
  resetLoading: boolean;
  closeEditor: () => void;
};

/** Shared prompt editor popup; the scoped controller owns state and writes. */
export default function PromptEditorDialog({
  readOnly = false,
  promptKey,
  scopeType = "global",
  scopeId,
  scopeDetails,
  selectedPrompt,
  editor,
  setEditor,
  hasUnsavedChanges,
  detailLoading,
  detailError,
  retryDetail,
  notice,
  setNotice,
  showAdvanced,
  setShowAdvanced,
  updatedBy,
  setUpdatedBy,
  activeTab,
  setActiveTab,
  validation,
  validationLoading,
  validateDraft,
  variablesText,
  setVariablesText,
  preview,
  previewLoading,
  previewDraft,
  versions,
  versionsLoading,
  versionsError,
  retryVersions,
  saveDraft,
  saveLoading,
  resetOverride,
  resetLoading,
  closeEditor,
}: PromptEditorDialogProps) {
  const retired = isRetiredPrompt(selectedPrompt);
  const ownsOverride = selectedPrompt?.source === "db_override"
    && selectedPrompt.provenance !== "product_default"
    && selectedPrompt.scope_type === scopeType
    && (scopeType !== "bot" || selectedPrompt.scope_id === scopeId);
  const working = saveLoading || resetLoading;
  const history = (
    <div className="grid gap-2">
      {versionsLoading ? (
        <div className="flex items-center gap-2 py-8 text-body text-white/40">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading history…
        </div>
      ) : versionsError ? (
        <Notice tone="error" action={<RetryButton onRetry={retryVersions} label="Retry loading history" />}>
          {versionsError}
        </Notice>
      ) : versions?.versions.length ? (
        versions.versions.map((version) => (
          <VersionCard
            key={version.version}
            version={version}
            onRestore={readOnly ? undefined : () => {
              setEditor((current) => (current
                ? { ...current, body: version.body, changeNote: `Restored v${version.version}` }
                : null));
              setNotice({ tone: "success", message: `Loaded v${version.version} into the editor. Save to apply it.` });
            }}
          />
        ))
      ) : (
        <p className="py-8 text-center text-body text-white/35">No versions yet.</p>
      )}
    </div>
  );
  return (
    <PromptModal
      title={selectedPrompt?.title || promptKey}
      description={promptKey}
      onClose={closeEditor}
      footer={
        editor && selectedPrompt && !readOnly ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-[auto_auto_1fr_auto]">
            <Btn
              onClick={() => {
                setEditor(createEditorState(selectedPrompt));
                setNotice(null);
              }}
              disabled={!hasUnsavedChanges || working}
            >
              <RotateCcw className="h-4 w-4" /> <span className="hidden min-[360px]:inline">Discard</span>
            </Btn>
            <Btn
              onClick={() => void resetOverride()}
              disabled={retired || !ownsOverride || working}
              busy={resetLoading}
              tone="danger"
            >
              <RotateCcw className="h-4 w-4" /> <span className="hidden min-[360px]:inline sm:hidden">{scopeType === "bot" ? "Remove" : "Reset"}</span><span className="hidden sm:inline">{scopeType === "bot" ? "Remove override" : "Reset override"}</span>
            </Btn>
            <div className="hidden sm:block" />
            <Btn onClick={() => void saveDraft()} busy={saveLoading} disabled={retired || working} tone="accent">
              <Save className="h-4 w-4" /> <span className="hidden min-[360px]:inline sm:hidden">Save</span><span className="hidden sm:inline">Save changes</span>
            </Btn>
          </div>
        ) : null
      }
    >
      {detailLoading ? (
        <div className="flex min-h-72 items-center justify-center gap-2 text-body text-white/50">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading prompt…
        </div>
      ) : detailError ? (
        <Notice tone="error" action={<RetryButton onRetry={retryDetail} label="Retry loading this prompt" />}>
          {detailError}
        </Notice>
      ) : editor && selectedPrompt ? (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={promptSourceTone(selectedPrompt.source, selectedPrompt.provenance)}>
              {promptSourceLabel(selectedPrompt)}
            </StatusBadge>
            {selectedPrompt.effective_version ? <span className="text-caption text-white/60" title={selectedPrompt.effective_version}>
              Version {selectedPrompt.effective_version.slice(0, 8)}
            </span> : null}
            {selectedPrompt.default_outdated ? <StatusBadge tone="warn">Default update pending</StatusBadge> : null}
            {retired ? <StatusBadge tone="warn">Retired</StatusBadge> : null}
            {hasUnsavedChanges ? <StatusBadge tone="warn">Unsaved changes</StatusBadge> : null}
            <span className="text-caption text-white/35">
              Updated {formatShortTimestamp(selectedPrompt.updated_at)}
            </span>
          </div>
          <p className="text-body text-white/60">
            {readOnly ? ADMIN_ONLY_NOTE : <>
              Saving any change creates a tenant override, even if the text is unchanged.{" "}
              {scopeType === "bot" ? "Remove override returns to the global prompt." : "Reset follows the current and future product defaults."}
              {selectedPrompt.default_version ? ` Current product version: ${selectedPrompt.default_version.slice(0, 8)}.` : ""}
            </>}
          </p>

          {retired ? (
            <Notice tone="warning">{retiredPromptMessage(selectedPrompt)}</Notice>
          ) : null}

          {!readOnly && <label className="flex items-start gap-2 rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-body text-white/70">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0"
              checked={promptSyncClass(editor.metadataText, editor.category, promptKey, scopeType === "global") === "product"}
              disabled={retired || promptSyncLocked(editor.category, promptKey, scopeType === "global")}
              onChange={(event) => {
                const next = withPromptSyncClass(editor.metadataText, event.target.checked ? "product" : "install");
                if (next === null) {
                  setNotice({ tone: "error", message: "Fix the metadata JSON before changing this." });
                  return;
                }
                setEditor((current) => (current ? { ...current, metadataText: next } : current));
              }}
            />
            <span className="grid gap-0.5">
              <span>Eligible for approved product export</span>
              <span className="text-caption text-white/40">
                {scopeType !== "global"
                  ? "Bot-scoped prompts stay on this install only."
                  : "Saving does not publish this text or remove your override. Export requires explicit key selection and approval."}
              </span>
            </span>
          </label>}

          {notice ? (
            <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.message}</Notice>
          ) : null}

          {working ? <p role="status" className="text-body text-cyan-100">Saving prompt changes. Wait before closing this editor.</p> : null}
          {scopeDetails}

          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(18rem,0.75fr)]">
            {readOnly ? <>
              <pre className={`min-w-0 self-start whitespace-pre-wrap break-words rounded-2xl border border-white/[0.08] bg-slate-950/70 p-4 ${promptMonoClass} text-body leading-relaxed text-white/85`}>{selectedPrompt.body || "This prompt is empty."}</pre>
              <section aria-label="History" className="grid min-w-0 content-start gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
                <h3 className="text-body font-medium text-white/80">History</h3>
                {history}
              </section>
            </> : <>
            <div className="grid min-w-0 gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3 sm:p-4">
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-body text-white/50">
                  Key
                  <input value={selectedPrompt.key} readOnly className={readonlyInputClass} />
                </label>
                <label className="grid gap-1.5 text-body text-white/50">
                  Title
                  <input
                    value={editor.title}
                    onChange={(event) =>
                      setEditor((current) =>
                        current ? { ...current, title: event.target.value } : current,
                      )
                    }
                    className={inputClass}
                  />
                </label>
              </div>

              <label className="grid gap-1.5 text-body text-white/50">
                <span className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                  <span>Body</span>
                  <span className="text-caption text-white/30">
                    {editor.body.length.toLocaleString()} chars
                    {selectedPrompt.placeholders?.length
                      ? ` · ${selectedPrompt.placeholders.join(", ")}`
                      : ""}
                  </span>
                </span>
                <Textarea
                  autoGrow
                  minRows={12}
                  maxRows={28}
                  value={editor.body}
                  onChange={(event) =>
                    setEditor((current) =>
                      current ? { ...current, body: event.target.value } : current,
                    )
                  }
                  className={`!rounded-xl !border-white/10 !bg-slate-950/70 ${promptMonoClass} !text-body !leading-relaxed focus:!border-cyan-300/35`}
                />
              </label>

              <div className="rounded-xl border border-white/[0.07] bg-black/10">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((current) => !current)}
                  aria-expanded={showAdvanced}
                  className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-body text-white/55 transition hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300/60"
                >
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${showAdvanced ? "rotate-180" : ""}`}
                  />
                  Advanced fields
                </button>
                {showAdvanced ? (
                  <div className="grid gap-3 border-t border-white/[0.07] p-3">
                    <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                      <label className="grid gap-1.5 text-body text-white/50">
                        Category
                        <input
                          list="prompt-category-hints"
                          value={editor.category}
                          onChange={(event) =>
                            setEditor((current) =>
                              current ? { ...current, category: event.target.value } : current,
                            )
                          }
                          className={inputClass}
                        />
                      </label>
                      <label className="grid gap-1.5 text-body text-white/50">
                        Format
                        <input
                          list="prompt-format-hints"
                          value={editor.format}
                          onChange={(event) =>
                            setEditor((current) =>
                              current ? { ...current, format: event.target.value } : current,
                            )
                          }
                          className={inputClass}
                        />
                        <datalist id="prompt-format-hints">
                          {FORMAT_HINTS.map((format) => (
                            <option key={format} value={format} />
                          ))}
                        </datalist>
                      </label>
                      <label className="grid gap-1.5 text-body text-white/50">
                        Required vars
                        <input
                          value={editor.requiredVarsText}
                          onChange={(event) =>
                            setEditor((current) =>
                              current
                                ? { ...current, requiredVarsText: event.target.value }
                                : current,
                            )
                          }
                          placeholder="sessions_blob, conversation"
                          className={inputClass}
                        />
                      </label>
                    </div>
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                      <label className="grid gap-1.5 text-body text-white/50">
                        Metadata JSON
                        <Textarea
                          autoGrow
                          minRows={4}
                          maxRows={8}
                          value={editor.metadataText}
                          onChange={(event) =>
                            setEditor((current) =>
                              current
                                ? { ...current, metadataText: event.target.value }
                                : current,
                            )
                          }
                          className={`${inputClass} ${promptMonoClass}`}
                        />
                      </label>
                      <label className="grid gap-1.5 text-body text-white/50">
                        Change note
                        <Textarea
                          autoGrow
                          minRows={4}
                          maxRows={8}
                          value={editor.changeNote}
                          onChange={(event) =>
                            setEditor((current) =>
                              current ? { ...current, changeNote: event.target.value } : current,
                            )
                          }
                          placeholder="What changed?"
                          className={inputClass}
                        />
                      </label>
                    </div>
                    <label className="grid gap-1.5 text-body text-white/50 sm:max-w-sm">
                      Updated by
                      <input
                        value={updatedBy}
                        onChange={(event) => setUpdatedBy(event.target.value)}
                        className={inputClass}
                      />
                    </label>
                  </div>
                ) : null}
              </div>
            </div>

            <aside className="min-w-0 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3 sm:p-4">
              <div className="tab-menu-track grid grid-cols-3 gap-1 rounded-xl border border-white/[0.07] p-1">
                {(["validate", "preview", "history"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`min-h-11 rounded-lg px-2 text-caption font-medium capitalize transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 ${
                      activeTab === tab
                        ? "bg-white/[0.09] text-white"
                        : "text-white/40 hover:bg-white/[0.04] hover:text-white/70"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="mt-4">
                {activeTab === "validate" ? (
                  <div className="grid gap-3">
                    <div className="rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2.5">
                      <div className="text-caption uppercase tracking-wider text-white/35">Required</div>
                      <div className="mt-1 break-words text-body text-white/80">
                        {validation?.required_vars.join(", ") ||
                          selectedPrompt.required_vars.join(", ") ||
                          "none"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2.5">
                      <div className="text-caption uppercase tracking-wider text-white/35">Found</div>
                      <div className="mt-1 break-words text-body text-white/80">
                        {validation?.placeholders.join(", ") ||
                          selectedPrompt.placeholders.join(", ") ||
                          "none"}
                      </div>
                    </div>
                    {validation ? (
                      <div className="grid gap-2">
                        <StatusBadge tone={validationTone(validation)}>
                          {validation.valid ? "Valid" : "Issues found"}
                        </StatusBadge>
                        {validation.errors.length ? (
                          <span className="break-words text-body text-red-300/80">
                            {validation.errors.join("; ")}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-body text-white/35">Check this draft before saving.</p>
                    )}
                    <Btn
                      onClick={() => void validateDraft()}
                      busy={validationLoading}
                      className="w-full"
                    >
                      <ShieldCheck className="h-4 w-4" /> Validate draft
                    </Btn>
                  </div>
                ) : null}

                {activeTab === "preview" ? (
                  <div className="grid gap-3">
                    <label className="grid gap-1.5 text-body text-white/50">
                      Variables JSON
                      <Textarea
                        autoGrow
                        minRows={6}
                        maxRows={12}
                        value={variablesText}
                        onChange={(event) => setVariablesText(event.target.value)}
                        className={`${inputClass} ${promptMonoClass}`}
                      />
                    </label>
                    <Btn
                      onClick={() => void previewDraft()}
                      busy={previewLoading}
                      className="w-full"
                    >
                      <Eye className="h-4 w-4" /> Render preview
                    </Btn>
                    {preview?.rendered_preview ? (
                      <pre
                        className={`max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-white/8 bg-slate-950/70 p-3 ${promptMonoClass} text-caption text-white/80`}
                      >
                        {preview.rendered_preview}
                      </pre>
                    ) : (
                      <p className="text-body text-white/35">Render with sample variables to preview.</p>
                    )}
                    {preview && !preview.valid ? (
                      <div className="break-words text-body text-red-300/80">
                        {preview.errors.join("; ")}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {activeTab === "history" ? (
                  history
                ) : null}
              </div>
            </aside>
            </>}
          </div>
        </div>
      ) : null}
    </PromptModal>
  );
}
