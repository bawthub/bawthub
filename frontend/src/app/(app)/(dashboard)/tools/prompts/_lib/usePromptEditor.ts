"use client";

import { confirmAction, mayDiscard } from "@/lib/ui/confirmAction";
import { useCallback, useEffect, useRef, useState } from "react";
import { promptChanged, toolsApi, type PromptRecord, type PromptScopeType, type PromptTemplateValidateResponse, type PromptVersionsResponse } from "@/app/tools/api";
import {
  createEditorState, DEFAULT_UPDATED_BY, getErrorMessage,
  isRetiredPrompt, parseDelimitedList, parseMetadataInput, parseVariablesInput,
  type EditorState, type EditorTab, type PromptNoticeState,
} from "./promptEditor";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { keepLaterEdits } from "@/lib/keepLaterEdits";
import { useSaveSection } from "@/lib/ui/SaveBar";

export type PromptEditorScope = { scopeType: PromptScopeType; scopeId?: string };

/** One controller for the registry and bot editor; every read and write carries its scope. */
export function usePromptEditor({
  promptKey, scopeType, scopeId, onChanged, onClose, initialTab = "validate",
}: PromptEditorScope & {
  promptKey: string;
  onChanged?: () => void | Promise<void>;
  onClose: () => void;
  initialTab?: EditorTab;
}) {
  const [selectedPrompt, setSelectedPrompt] = useState<PromptRecord | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState<string | null>(null);
  /** Counts Retry presses on a prompt that didn't load. */
  const [attempt, setAttempt] = useState(0);
  const [versions, setVersions] = useState<PromptVersionsResponse | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(true);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [updatedBy, setUpdatedBy] = useState(DEFAULT_UPDATED_BY);
  const [variablesText, setVariablesText] = useState('{\n  "messages": "User: hi\\nAssistant: hello"\n}');
  const [validation, setValidation] = useState<PromptTemplateValidateResponse | null>(null);
  const [validationLoading, setValidationLoading] = useState(false);
  const [preview, setPreview] = useState<PromptTemplateValidateResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saveLoading, setSaveLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [notice, setNotice] = useState<PromptNoticeState | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [activeTab, setActiveTab] = useState<EditorTab>(initialTab);
  const generation = useRef(0);
  const mutation = useRef(false);
  /** The stored text this edit began from, so a save can't overwrite a newer one unseen. */
  const openedBody = useRef<string | undefined>(undefined);

  const loadVersions = useCallback(async () => {
    const current = generation.current;
    setVersionsLoading(true);
    setVersionsError(null);
    try {
      const data = await toolsApi.getPromptVersions(promptKey, { scopeType, scopeId });
      if (current === generation.current) {
        setVersions({ ...data, versions: [...data.versions].sort((a, b) => b.version - a.version) });
      }
    } catch (error) {
      if (current === generation.current) setVersionsError(getErrorMessage(error, "Failed to load prompt history."));
    } finally {
      if (current === generation.current) setVersionsLoading(false);
    }
  }, [promptKey, scopeType, scopeId]);

  useEffect(() => {
    const current = ++generation.current;
    queueMicrotask(() => {
      if (current !== generation.current) return;
      setDetailLoading(true);
      setDetailError(null);
      setSelectedPrompt(null);
      setEditor(null);
      if (scopeType === "bot" && !scopeId?.trim()) {
        setDetailError("A bot is required to edit a bot-scoped prompt.");
        setDetailLoading(false);
        setVersionsLoading(false);
        return;
      }
      void toolsApi.getPrompt(promptKey, { scopeType, scopeId }, failureShownByCaller()).then((data) => {
        if (current !== generation.current) return;
        openedBody.current = data.body;
        setSelectedPrompt(data);
        setEditor(createEditorState(data));
      }).catch((error) => {
        if (current === generation.current) setDetailError(getErrorMessage(error, "Failed to load prompt."));
      }).finally(() => {
        if (current === generation.current) setDetailLoading(false);
      });
      void loadVersions();
    });
    return () => { generation.current += 1; };
  }, [promptKey, scopeType, scopeId, loadVersions, attempt]);

  useEffect(() => {
    const stored = readDevicePreference(DEVICE_PREF_KEYS.promptsUpdatedBy);
    if (stored?.trim()) queueMicrotask(() => setUpdatedBy(stored.trim()));
  }, []);
  useEffect(() => {
    if (updatedBy.trim()) writeDevicePreference(DEVICE_PREF_KEYS.promptsUpdatedBy, updatedBy.trim());
  }, [updatedBy]);

  const hasUnsavedChanges = Boolean(selectedPrompt && editor &&
    JSON.stringify({ ...editor, changeNote: "" }) !==
    JSON.stringify({ ...createEditorState(selectedPrompt), changeNote: "" }));

  // Saved from this dialog; leaving the page with an edit open asks first.
  useSaveSection({
    dirty: hasUnsavedChanges,
    discard: () => { if (selectedPrompt) setEditor(createEditorState(selectedPrompt)); },
  });

  const closeEditor = async () => {
    if (mutation.current) return;
    if (!(await mayDiscard(hasUnsavedChanges, { title: "Discard your changes to this prompt?" }))) return;
    onClose();
  };

  async function checkDraft(previewOnly: boolean) {
    if (!editor) return;
    const parsed = parseVariablesInput(variablesText);
    if (parsed.error) { setNotice({ tone: "error", message: parsed.error }); return; }
    const loading = previewOnly ? setPreviewLoading : setValidationLoading;
    loading(true);
    setNotice(null);
    try {
      const payload = { body: editor.body, required_vars: parseDelimitedList(editor.requiredVarsText), variables: parsed.variables };
      const result = previewOnly
        ? await toolsApi.previewPrompt(promptKey, payload, { scopeType, scopeId })
        : await toolsApi.validatePrompt(promptKey, payload);
      if (previewOnly) setPreview(result);
      else { setValidation(result); if (result.rendered_preview) setPreview(result); }
    } catch (error) {
      setNotice({ tone: "error", message: getErrorMessage(error, previewOnly ? "Preview failed." : "Validation failed.") });
    } finally { loading(false); }
  }

  async function saveDraft() {
    if (!editor || mutation.current || isRetiredPrompt(selectedPrompt) || (scopeType === "bot" && !scopeId?.trim())) return;
    const metadata = parseMetadataInput(editor.metadataText);
    if (metadata.error) { setNotice({ tone: "error", message: metadata.error }); return; }
    mutation.current = true;
    setSaveLoading(true);
    setNotice(null);
    try {
      let saved = await toolsApi.savePrompt(promptKey, {
        body: editor.body, title: editor.title.trim() || selectedPrompt?.title || promptKey,
        category: editor.category.trim() || null, format: editor.format.trim() || "plain_text",
        scope_type: scopeType, scope_id: scopeType === "bot" ? scopeId : null,
        required_vars: parseDelimitedList(editor.requiredVarsText), metadata: metadata.metadata,
        updated_by: updatedBy.trim() || undefined, change_note: editor.changeNote.trim() || undefined,
        expected_body: openedBody.current,
      });
      openedBody.current = saved.body;
      const draftClass = metadata.metadata?.sync;
      const storedClass = selectedPrompt?.metadata?.sync;
      const wanted = draftClass === "product" || draftClass === "install" ? draftClass : null;
      const previous = storedClass === "product" || storedClass === "install" ? storedClass : null;
      let classificationError = false;
      if (scopeType === "global" && wanted !== previous) {
        try {
          const result = await toolsApi.setPromptSyncClass(promptKey, wanted, { scopeType, scopeId });
          const nextMetadata = { ...saved.metadata };
          if (result.explicit === null) delete nextMetadata.sync;
          else nextMetadata.sync = result.explicit;
          saved = { ...saved, metadata: nextMetadata };
        } catch {
          // Body save has already succeeded. Do not pretend it rolled back or
          // silently report complete success for a failed second operation.
          classificationError = true;
        }
      }
      setSelectedPrompt(saved);
      const stored = createEditorState(saved);
      setEditor((current) => current && keepLaterEdits(current, editor, stored));
      setValidation(null); setPreview(null);
      setNotice(classificationError
        ? { tone: "error", message: "Prompt saved as a tenant override, but the export eligibility update could not be confirmed. Reload to check it before retrying." }
        : { tone: "success", message: "Prompt saved as a tenant override." });
      await Promise.all([loadVersions(), onChanged?.()]);
    } catch (error) {
      const changed = promptChanged(error);
      // The next save starts from their text, so it replaces it on purpose.
      if (changed) { openedBody.current = changed.currentBody; void loadVersions(); }
      setNotice({ tone: "error", message: changed?.message ?? getErrorMessage(error, "Failed to save prompt.") });
    } finally { mutation.current = false; setSaveLoading(false); }
  }

  async function resetOverride() {
    const ownsRow = selectedPrompt?.source === "db_override" && selectedPrompt.provenance !== "product_default" && selectedPrompt.scope_type === scopeType &&
      (scopeType !== "bot" || selectedPrompt.scope_id === scopeId);
    if (!ownsRow || mutation.current || isRetiredPrompt(selectedPrompt)) return;
    const fallback = scopeType === "bot" ? "the global prompt" : "the current product default";
    if (!(await confirmAction({
      title: "Remove this override?",
      description: `The prompt goes back to ${fallback}.`,
      confirmLabel: "Remove override",
    })) || mutation.current) return;
    mutation.current = true;
    setResetLoading(true);
    setNotice(null);
    try {
      const reset = await toolsApi.resetPrompt(promptKey, { scopeType, scopeId });
      openedBody.current = reset.body;
      const stored = createEditorState(reset);
      setSelectedPrompt(reset);
      setEditor((current) => (current && editor ? keepLaterEdits(current, editor, stored) : stored));
      setValidation(null); setPreview(null);
      setNotice({ tone: "success", message: `Override removed. Using ${fallback}.` });
      await Promise.all([loadVersions(), onChanged?.()]);
    } catch (error) {
      setNotice({ tone: "error", message: getErrorMessage(error, "Failed to remove override.") });
    } finally { mutation.current = false; setResetLoading(false); }
  }

  return {
    selectedPrompt, editor, setEditor, hasUnsavedChanges, detailLoading, detailError,
    notice, setNotice, showAdvanced, setShowAdvanced, updatedBy, setUpdatedBy, activeTab, setActiveTab,
    validation, validationLoading, validateDraft: () => checkDraft(false),
    variablesText, setVariablesText, preview, previewLoading, previewDraft: () => checkDraft(true),
    retryDetail: () => setAttempt((n) => n + 1), retryVersions: () => void loadVersions(),
    versions, versionsLoading, versionsError, saveDraft, saveLoading, resetOverride, resetLoading, closeEditor,
  };
}
