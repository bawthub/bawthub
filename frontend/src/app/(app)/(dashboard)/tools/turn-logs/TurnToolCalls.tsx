import { normalizeRawToolCalls } from "@/app/chat/normalizeRawToolCalls";
import type { TurnLogDetailResponse } from "@/app/tools/api";
import { RawRow, RawSection, RawText } from "./RawRow";
import { turnState } from "./turnLogMessages";

const text = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
const STATUS = { pending: "running", interrupted: "no result", completed: "" };

export default function TurnToolCalls({ detail }: { detail: TurnLogDetailResponse }) {
  const calls = normalizeRawToolCalls({
    turnId: detail.id, messageId: detail.id, createdAt: detail.created_at, model: detail.model,
    turnEndedAt: turnState(detail.status) === "running" ? null : detail.created_at,
    calls: detail.tool_calls ?? [],
  });
  if (!calls.length) return null;
  return <RawSection title="Tool calls" count={calls.length}>
    {calls.map((call, index) => {
      const shown = call.result ?? call.arguments;
      return <RawRow key={call.key}
        preview={shown == null ? "" : text(shown).slice(0, 200).replace(/\s+/g, " ")}
        label={<><strong>{index + 1}. {call.name}</strong>{STATUS[call.status] ? ` · ${STATUS[call.status]}` : ""}</>}
        render={() => <>
          {call.arguments != null ? <><h4 className="mt-2 text-caption text-white/65">Sent</h4><RawText>{text(call.arguments)}</RawText></> : null}
          <h4 className="mt-2 text-caption text-white/65">Result</h4>
          <RawText>{call.result != null ? text(call.result) : call.status === "pending" ? "Still running." : "No result was saved."}</RawText>
        </>} />;
    })}
  </RawSection>;
}
