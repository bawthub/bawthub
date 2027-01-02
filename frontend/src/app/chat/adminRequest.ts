import { closeJson, unwrapToolResult } from "./toolResults/parse";

export const isAdminRequest = (name: string) => /^(?:mcp__bawthub__)?admin_change$/.test(name);

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function requestData(args: unknown) {
  if (!record(args) || typeof args.method !== "string" || typeof args.path !== "string" || !args.path.startsWith("/") ||
      (args.body != null && !record(args.body))) return null;
  const [path, query] = args.path.split("?");
  const fields: [string, unknown][] = [...new URLSearchParams(query), ...Object.entries(args.body ?? {})];
  for (const [key, value] of Object.entries(args)) {
    if (!["path", "method", "body"].includes(key)) fields.push([key, value]);
  }
  return { path, fields, update: path === "/api/system/updates/upgrade" };
}

export function requestEffect(value: unknown) {
  if (!record(value)) return null;
  const { kind, action, target, consequence } = value;
  if (kind === "read" || kind === "change") return { kind } as const;
  if (kind === "irreversible" && typeof action === "string" && action.trim() && typeof target === "string" && target.trim() &&
      typeof consequence === "string" && consequence.trim()) return { kind, action, target, consequence } as const;
  return null;
}

export const noAnswer = "The change may have gone through. Check before trying again.";

const noRead = "BawtHub didn’t answer. The bot hasn’t received the requested information.";

export function visible(text: string) {
  return text.replace(/[\p{C}\p{Z}]/gu, ch => ch === " " || ch === "\n" ? ch : JSON.stringify(ch).slice(1, -1) === ch
    ? ch.split("").map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")
    : JSON.stringify(ch).slice(1, -1));
}

export function fieldText(value: unknown) {
  if (typeof value === "string" && value && value.trim() === value && !/^(?:null|true|false|-?\d|["[{])/.test(value) && !value.includes("\\")) return visible(value);
  return visible(JSON.stringify(value, null, 2) ?? "");
}

export function decisionError(decision: string, error: unknown, effect: unknown) {
  const status = record(error) ? error.status : undefined;
  const refusal = typeof status === "number" && status >= 400 && status < 500 && status !== 408;
  if (refusal && error instanceof Error) return visible(error.message);
  if (decision === "deny") return "Couldn’t confirm your decline. Check whether the request is still waiting.";
  return requestEffect(effect)?.kind === "read" ? noRead : noAnswer;
}

export function adminOutcome(result: unknown, decision?: string | null, args?: unknown) {
  if (decision === "cancelled" || decision === "superseded") return "No longer needed";
  if (decision === "denied") return "Declined";
  const unknown = record(args) && (args.method === "GET" || args.method === "HEAD") ? noRead : noAnswer;
  const accept = (v: unknown) => record(v) && ("http_status" in v || "status" in v) ? v : null;
  // History sorts keys before clipping. A cut anywhere in the body (even
  // mid-key or mid-literal) still leaves the envelope's first field intact.
  let reply = unwrapToolResult(result, accept);
  if (!reply && typeof result === "string") {
    const leading = /^\s*\{\s*"http_status"\s*:\s*([1-5]\d{2})\s*,/.exec(result);
    reply = leading ? { http_status: Number(leading[1]) } : accept(closeJson(result, "cut"));
  }
  if (!reply) return unknown;
  const code = reply.http_status;
  if (reply.status === "denied") return "Declined";
  if (typeof code === "number" && (code === 408 || code >= 500)) return unknown;
  if (reply.status === "done" || (reply.status == null && typeof code === "number" && code >= 200 && code < 300)) return "Done";
  if (typeof code !== "number" || code < 400) return unknown;
  const body = record(reply.result) ? reply.result : reply;
  const reason = body.detail ?? body.error ?? reply.result;
  return `That didn’t work (HTTP ${code}).` + (typeof reason === "string" && reason.length <= 240 ? ` ${visible(reason)}` : "");
}
