import { GateRefusedError, refusalFromHttp } from "@/lib/systemGate";
import { refusalFromWarnings } from "@/lib/systemGate";
import { isSideRefusalCode, SIDE_REFUSAL_TEXT, type SideRefusalCode } from "../sideChat/lanes";

export interface StreamFailure {
  aborted: boolean;
  message: string;
}

const ABORTED_STREAM_MESSAGE = "Response stream interrupted";
export const SELECTED_SESSION_UNAVAILABLE = "This conversation is no longer available. Open a conversation you can access before sending again.";

export class SelectedSessionUnavailableError extends Error {
  constructor() { super(SELECTED_SESSION_UNAVAILABLE); }
}

/** TASK-3888: llm-bawt refused before running anything, because of the side chat. */
export class SideChatRefusedError extends Error {
  constructor(readonly code: SideRefusalCode) {
    super(SIDE_REFUSAL_TEXT[code]);
    this.name = "SideChatRefusedError";
  }
}

/**
 * TASK-3888: a refusal llm-bawt sends inside an accepted (HTTP 200) stream,
 * before it saves or runs anything. A freeze or hold counts only with `gates`;
 * Main's open chat shows its own notice for those.
 */
export function inStreamRefusal(warnings: readonly string[], gates: boolean): Error | null {
  for (const warning of warnings) {
    const code = /^request_failed: (\w+)/.exec(warning)?.[1];
    if (isSideRefusalCode(code)) return new SideChatRefusedError(code);
  }
  const gate = gates ? refusalFromWarnings(warnings) : null;
  return gate ? new GateRefusedError(gate) : null;
}

export function describeStreamFailure(error: unknown): StreamFailure {
  const aborted = error instanceof DOMException && error.name === "AbortError";
  return {
    aborted,
    message: aborted
      ? ABORTED_STREAM_MESSAGE
      : error instanceof Error
        ? error.message
        : "Unknown streaming error",
  };
}

/**
 * The error for a non-ok chat response. A system freeze or hold (TASK-1233)
 * becomes a {@link GateRefusedError}, whose message is the refusal text, so
 * the stream's `error` still reads as a refusal downstream.
 */
export async function responseFailure(response: Response): Promise<Error> {
  const generic = new Error(`HTTP ${response.status}: ${response.statusText}`);
  if (response.status === 404 || response.status === 410) {
    // The chat proxy prefixes llm-bawt's pre-admission ownership/lifecycle refusal.
    // A bare 404/410 (such as a proxy error) does not prove the send was refused.
    const body = await response.text().catch(() => "");
    const prefix = "LLM Error: ";
    if (body.startsWith(prefix)) {
      try {
        const detail = JSON.parse(body.slice(prefix.length))?.detail;
        if (detail === (response.status === 404 ? "Session not found" : "Session deleted")) {
          return new SelectedSessionUnavailableError();
        }
      } catch { /* Non-canonical response; leave the outcome unconfirmed. */ }
    }
  }
  if (response.status === 502 || response.status === 504) {
    // With the proxy's prefix llm-bawt itself answered; without it, a gateway did.
    const body = await response.text().catch(() => "");
    return body.startsWith("LLM Error: ") ? generic : new SendUnconfirmedError(generic.message);
  }
  if (response.status !== 503 && response.status !== 409) return generic;
  const body = await response.text().catch(() => "");
  if (response.status === 503 && isAppUnreachableBody(body)) return new AppUnreachableError();
  if (response.status === 409) {
    const detail = refusalDetail(body);
    if (isSideRefusalCode(detail)) return new SideChatRefusedError(detail);
  }
  const refusal = refusalFromHttp(response.status, body);
  return refusal ? new GateRefusedError(refusal) : generic;
}

/**
 * TASK-3316: the chat request never reached llm-bawt (the web server could
 * not connect to it), so it is safe to hold and re-send.
 */
export class AppUnreachableError extends Error {
  constructor() { super("The app is restarting"); this.name = "AppUnreachableError"; }
}

/**
 * TASK-4160: the chat request got no answer from llm-bawt (connection dropped,
 * or a gateway in between gave up), so it may or may not have arrived.
 */
export class SendUnconfirmedError extends Error {
  constructor(message: string) { super(message); this.name = "SendUnconfirmedError"; }
}

function refusalDetail(body: string): unknown {
  const prefix = "LLM Error: ";
  try { return (JSON.parse(body.startsWith(prefix) ? body.slice(prefix.length) : body) as { detail?: unknown })?.detail; } catch { return null; }
}

function isAppUnreachableBody(body: string): boolean {
  try { return (JSON.parse(body) as { error?: unknown })?.error === "app_unreachable"; } catch { return false; }
}
