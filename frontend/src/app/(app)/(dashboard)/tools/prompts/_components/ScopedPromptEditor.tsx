"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "@/lib/AppLink";
import DiffView from "@/app/diffs/DiffView";
import { toolsApi, type PromptRecord, type PromptSummary } from "@/app/tools/api";
import { busyClick } from "@/lib/pressFeedback";
import { getErrorMessage, type EditorTab } from "../_lib/promptEditor";
import { usePromptEditor, type PromptEditorScope } from "../_lib/usePromptEditor";
import PromptEditorDialog from "./PromptEditorDialog";

export type ScopedPromptEditorProps = PromptEditorScope & {
  promptKey: string;
  readOnly?: boolean;
  onClose: () => void;
  onChanged?: () => void | Promise<void>;
  initialTab?: EditorTab;
};

/** The same editor, history and write controller serve global and per-bot prompts. */
export default function ScopedPromptEditor(props: ScopedPromptEditorProps) {
  const { promptKey, scopeType, scopeId, onChanged, readOnly = false } = props;
  const [globalPrompt, setGlobalPrompt] = useState<PromptRecord | null>(null);
  const [overrides, setOverrides] = useState<PromptSummary[]>([]);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextLoading, setContextLoading] = useState(true);

  const loadContext = useCallback(async () => {
    setContextLoading(true);
    setContextError(null);
    try {
      if (scopeType === "bot") setGlobalPrompt(await toolsApi.getPrompt(promptKey, { scopeType: "global" }));
      else setOverrides((await toolsApi.getPromptOverrides(promptKey)).prompts);
    } catch (error) {
      setContextError(getErrorMessage(error, "Failed to load prompt scope details."));
    } finally { setContextLoading(false); }
  }, [promptKey, scopeType]);

  useEffect(() => { queueMicrotask(() => void loadContext()); }, [loadContext]);
  const editor = usePromptEditor({
    ...props,
    onChanged: async () => { await Promise.all([loadContext(), onChanged?.()]); },
  });

  return <PromptEditorDialog
    {...editor}
    readOnly={readOnly}
    promptKey={promptKey}
    scopeType={scopeType}
    scopeId={scopeId}
    scopeDetails={
      <div className="grid min-w-0 gap-3 rounded-xl border border-white/10 bg-white/[0.025] p-3 text-body text-white/70">
        <p>{scopeType === "bot"
          ? <>Override for <strong className="break-all text-white">{scopeId}</strong> only.{!readOnly && " Removing it restores this bot’s global fallback."}</>
          : "Global prompt. Bots without an override inherit this text."}</p>
        {contextLoading ? <p className="text-white/50">Loading scope details…</p> : contextError ? (
          <div role="alert" className="text-red-200">
            {contextError}{" "}
            <button type="button" onClick={(event) => busyClick(event, () => loadContext())} className="min-h-11 underline focus-visible:ring-2 focus-visible:ring-cyan-300">Retry</button>
          </div>
        ) : scopeType === "bot" && globalPrompt ? (
          <details className="min-w-0">
            <summary className="min-h-11 cursor-pointer py-3 font-medium text-cyan-100 focus-visible:ring-2 focus-visible:ring-cyan-300">
              Diff against global prompt
            </summary>
            <p className="mb-2 text-caption text-white/50">Removed lines are global; added lines are this bot&apos;s {readOnly ? "own" : "draft"}.</p>
            <DiffView oldValue={globalPrompt.body} newValue={editor.editor?.body ?? ""} />
          </details>
        ) : scopeType === "global" ? (
          overrides.length ? <div className="grid gap-2">
            <p className="font-medium text-white/80">Overridden by</p>
            <ul className="flex flex-wrap gap-2">
              {overrides.map((row) => <li key={row.scope_id}>
                <Link href={`/bots?bot=${encodeURIComponent(row.scope_id || "")}&tab=prompt`}
                  className="inline-flex min-h-11 items-center rounded-lg border border-cyan-300/20 px-3 text-cyan-100 hover:bg-cyan-400/10 focus-visible:ring-2 focus-visible:ring-cyan-300">
                  {row.scope_id}
                </Link>
              </li>)}
            </ul>
          </div> : <p className="text-white/50">No bot overrides.</p>
        ) : null}
      </div>
    }
  />;
}
