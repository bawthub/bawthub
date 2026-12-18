import type { TurnLogDetailResponse } from "@/app/tools/api";
import { decodeLogText, messagePreview, requestMessages } from "./turnLogMessages";

export default function TurnRequestMessages({ detail }: { detail: TurnLogDetailResponse }) {
  const messages = requestMessages(detail.request);
  if (!messages.length) return <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
    <h3 className="text-caption uppercase tracking-[0.16em] text-white/45">User prompt</h3>
    <pre className="mt-2 whitespace-pre-wrap break-words text-body text-white/85">{decodeLogText(detail.user_prompt || "-")}</pre>
  </section>;

  return <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
    <h3 className="text-caption uppercase tracking-[0.16em] text-white/45">Request messages ({messages.length})</h3>
    <ol className="mt-2 space-y-2">
      {messages.map((message, index) => <li key={index}>
        <details className="rounded-lg border border-white/10 bg-black/10 p-2">
          <summary className="min-h-11 cursor-pointer rounded-md py-2 text-body text-white/85 focus-visible:outline-2 focus-visible:outline-cyan-300">
            <strong>{index + 1}. {message.role}</strong>
            {message.date && <span> · {message.date}</span>}
            <span className="inline-block text-caption text-white/65"> · {message.content.length.toLocaleString()} characters</span>
            <span className="block truncate text-white/75">{messagePreview(message)}</span>
          </summary>
          <pre className="mt-2 whitespace-pre-wrap break-words border-t border-white/10 pt-2 text-body leading-relaxed text-white/85">{message.content}</pre>
        </details>
      </li>)}
    </ol>
  </section>;
}
