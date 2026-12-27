import type { PreviewInput } from "../_lib/usePolicyPreview";
import { usePolicyPreview } from "../_lib/usePolicyPreview";
import { asSentence } from "@/lib/asSentence";

/** Only the Python evaluator may describe an authoritative enforcement result. */
export default function PolicyPreview({ input, enabled = true }: { input: PreviewInput; enabled?: boolean }) {
  const { result, error } = usePolicyPreview(input, enabled);
  const catalog = input.tool_name.split("__").pop() === "ops_run";
  return <div className="space-y-1 text-caption text-white/60" aria-live="polite">
    <div>Server {catalog ? "catalog" : "policy"} preview · {input.backend}</div>
    <p>Evaluation only; runtime enforcement depends on backend coverage.</p>
    {!enabled ? <p>Enter a sample to preview.</p> : error ? <p className="text-amber-300">Preview unavailable: {asSentence(error)} No enforcement verdict is available.</p> : !result ? <p>Checking with server…</p> : <>
      <p className="text-white/90">{result.action} {result.severity && `· ${result.severity}`} · {catalog ? "operation catalog" : result.policy_id ? `rule ${result.policy_id}` : "server default"}</p>
      {result.reason && <p>{result.reason}</p>}
      {catalog && result.prompt && <p>{result.prompt}</p>}
      <pre className="whitespace-pre-wrap break-all">{result.subject}</pre>
    </>}
  </div>;
}
