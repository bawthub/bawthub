import type { TurnEgressRequest, TurnLogDetailResponse } from "@/app/tools/api";
import { RawRow, RawSection } from "./RawRow";

const LIMITS =
  "Only bots that go through the llm-bawt proxy are captured. Native Anthropic bots call the provider directly, so they have nothing here. Any hidden preamble the provider adds on its own side is never visible.";

function bodyNote(item: TurnEgressRequest): string {
  if (item.body !== undefined && item.body !== null) return "full body kept";
  if (item.body_state === "over_cap") return "too large to keep, size only";
  if (item.body_state === "expired") return "body deleted after its keep time, size only";
  return "body not kept (only the turn's first and latest calls keep it)";
}

export default function TurnEgressRequests({ detail }: { detail: TurnLogDetailResponse }) {
  const items = detail.egress_requests ?? [];
  return <RawSection title="Sent to provider" count={items.length} note={<p className="mt-2 text-caption text-white/65">{LIMITS}</p>}>
    {!items.length ? <p className="mt-2 text-body text-white/70">No provider request was captured for this turn.</p>
      : items.map((item) => <RawRow key={`${item.seq}-${item.attempt}`}
        label={<>Call {item.seq}{item.attempt > 1 ? `, retry ${item.attempt}` : ""} · {item.provider || "provider"}{item.transport ? ` / ${item.transport}` : ""} · {item.body_bytes.toLocaleString()} bytes · {bodyNote(item)}</>}>
        {item.body !== undefined && item.body !== null
          ? <pre className="mt-2 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words border-t border-white/10 pt-2 font-mono text-caption leading-relaxed text-white/80">{typeof item.body === "string" ? item.body : JSON.stringify(item.body, null, 2)}</pre>
          : <p className="mt-2 border-t border-white/10 pt-2 text-caption text-white/65">Model {item.model || "unknown"} · SHA-256 {item.body_sha256.slice(0, 16)}…</p>}
      </RawRow>)}
  </RawSection>;
}
