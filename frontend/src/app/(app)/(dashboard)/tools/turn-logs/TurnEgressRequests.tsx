import type { TurnEgressRequest, TurnLogDetailResponse } from "@/app/tools/api";

const LIMITS =
  "Only bots that go through the llm-bawt proxy are captured. Native Anthropic bots call the provider directly, so they have nothing here. Any hidden preamble the provider adds on its own side is never visible.";

function bodyNote(item: TurnEgressRequest): string {
  if (item.body !== undefined && item.body !== null) return "full body kept";
  if (item.body_state === "over_cap") return "too large to keep, size only";
  return "body not kept (only the turn's first and latest calls keep it)";
}

export default function TurnEgressRequests({ detail }: { detail: TurnLogDetailResponse }) {
  const items = detail.egress_requests ?? [];
  return <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
    <h3 className="text-caption uppercase tracking-[0.16em] text-white/45">Sent to provider ({items.length})</h3>
    <p className="mt-2 text-caption text-white/55">{LIMITS}</p>
    {!items.length ? <p className="mt-2 text-body text-white/70">No provider request was captured for this turn.</p> : (
      <ol className="mt-2 space-y-2">
        {items.map((item) => <li key={`${item.seq}-${item.attempt}`}>
          <details className="rounded-lg border border-white/10 bg-black/10 p-2">
            <summary className="min-h-11 cursor-pointer rounded-md py-2 text-body text-white/85 focus-visible:outline-2 focus-visible:outline-cyan-300">
              Call {item.seq}{item.attempt > 1 ? `, retry ${item.attempt}` : ""} · {item.provider || "provider"}{item.transport ? ` / ${item.transport}` : ""} · {item.body_bytes.toLocaleString()} bytes · {bodyNote(item)}
            </summary>
            {item.body !== undefined && item.body !== null
              ? <pre className="mt-2 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words border-t border-white/10 pt-2 font-mono text-caption leading-relaxed text-white/80">{typeof item.body === "string" ? item.body : JSON.stringify(item.body, null, 2)}</pre>
              : <p className="mt-2 border-t border-white/10 pt-2 text-caption text-white/55">Model {item.model || "unknown"} · SHA-256 {item.body_sha256.slice(0, 16)}…</p>}
          </details>
        </li>)}
      </ol>
    )}
  </section>;
}
