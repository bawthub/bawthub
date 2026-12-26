import { useEffect, useState } from "react";
import type { GatePolicy, ToolInput } from "../../_lib/gatePolicy";
import { api } from "@/lib/opsApi";

export type PolicyPreview = {
  action: string;
  severity: string | null;
  policy_id: string | null;
  subject: string;
  reason?: string;
  prompt?: string;
};
export type PreviewInput = { backend: string; tool_name: string; tool_input: ToolInput; policies?: GatePolicy[] };

export function previewPolicy(input: PreviewInput, signal?: AbortSignal) {
  if (!input.backend || input.backend === "*") throw new Error("Select a concrete backend for the preview.");
  return api<PolicyPreview>("/tool-approval-policies/preview", {
    method: "POST", body: JSON.stringify(input), signal,
  }).then((result) => {
    if (!["allow", "deny", "require_approval"].includes(result.action) || typeof result.subject !== "string" || !("policy_id" in result)) {
      throw new Error("Server returned an invalid preview response");
    }
    return result;
  });
}

/** Input key guards rendering as well as completion: never display an old verdict during debounce. */
export function usePolicyPreview(input: PreviewInput, enabled = true) {
  const key = JSON.stringify(input);
  const [state, setState] = useState<{ key: string; result?: PolicyPreview; error?: string }>({ key: "" });
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void previewPolicy(JSON.parse(key) as PreviewInput, controller.signal).then(
        (result) => { if (current) setState({ key, result }); },
        (e: unknown) => { if (current) setState({ key, error: e instanceof Error ? e.message : "Preview unavailable" }); },
      );
    }, 300);
    return () => { current = false; clearTimeout(timer); controller.abort(); };
  }, [key, enabled]);
  return enabled && state.key === key ? state : { key, result: undefined, error: undefined };
}
