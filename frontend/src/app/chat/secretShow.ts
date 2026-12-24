/**
 * TASK-3871: a `secret_show` tool call shown as a password card in chat.
 * React-free: recognize the call, read its receipt, and name what went wrong.
 * The receipt carries a name and a date only. The value is fetched on a tap
 * (`revealBotSecret`) and lives in the card's memory, nowhere else.
 */
import type { ToolActivityCall } from "./activity/agentActivity";
import { asRecord, finishedResult, mcpTool, str, toolArgs, unwrapToolResult } from "./toolResults/parse";
import { normalizeToolName } from "./toolPresentation";
import { BOT_SECRET_NAME } from "@/lib/botSecrets";
import { RequestError } from "@/lib/requestError";

export const isSecretShowName = mcpTool("secret_show");

/** How long a shown value stays on screen. */
export const SHOWN_MS = 30_000;

export type SecretShow = {
  name: string;
  label: string;
  username: string;
  expiresAt: string | null;
  /** False when nothing was stored under the name the bot gave. */
  stored: boolean;
};

/** The card a finished call puts up; null when the generic body should show. */
export function secretShow(call: ToolActivityCall): SecretShow | null {
  if (!isSecretShowName(call.name)) return null;
  const args = toolArgs(call.arguments);
  return finishedResult(call, (raw) => unwrapToolResult(raw, (value) => {
    const row = asRecord(value);
    const name = str(row?.name);
    const status = str(row?.status);
    if (!row || !name || !BOT_SECRET_NAME.test(name) || (status !== "shown" && status !== "not_stored")) return null;
    return {
      name,
      label: str(args.label) ?? name,
      username: str(args.username) ?? "",
      expiresAt: str(row.expires_at) ?? null,
      stored: status === "shown",
    };
  }));
}

/**
 * TASK-3928: `… | bawt-secret --show LABEL [USERNAME]` puts up the same card
 * from a command. It prints the `secret_show` receipt plus the label and
 * username on one line, so the finished command is drawn as that tool call.
 * Bots chain other commands to it, so other output lines don't matter. Several
 * receipts, or one from a command without `--show`, stay text.
 */
const commandReceipt = (value: unknown) => {
  const row = asRecord(value);
  return row?.card === "secret_show" && str(row.label) ? row : null;
};

function receiptLine(output: string): ReturnType<typeof commandReceipt> {
  const found = output.split("\n").map((line) => {
    if (!line.trimStart().startsWith("{")) return null;
    try {
      return commandReceipt(JSON.parse(line));
    } catch {
      return null;
    }
  }).filter((row) => row !== null);
  return found.length === 1 ? found[0] : null;
}

export function asSecretShowCall(call: ToolActivityCall): ToolActivityCall {
  if (call.status !== "completed" || normalizeToolName(call.name) !== "Bash") return call;
  const { command } = toolArgs(call.arguments);
  const typed = Array.isArray(command) ? command.join(" ") : str(command);
  if (!typed || !/\s--show\s/.test(typed)) return call;
  const receipt = finishedResult(call, (raw) => unwrapToolResult(raw, (value) =>
    typeof value === "string" ? receiptLine(value) : commandReceipt(value)));
  if (!receipt) return call;
  const { name, label, username } = receipt;
  const shown = { ...call, name: "mcp__bawthub__secret_show", arguments: { name, label, username }, result: JSON.stringify(receipt) };
  return secretShow(shown) ? shown : call;
}

export type SecretIssue = "expired" | "missing" | "signedOut" | "signInOff" | "notAdmin";

/** The issue that replaces the rows; null for a failure worth another tap. */
export function secretIssue(error: unknown, expiresAt: string | null): SecretIssue | null {
  if (!(error instanceof RequestError)) return null;
  if (error.status === 401) return "signedOut";
  // The server answers a refusal with its code as the message.
  if (error.message === "sign_in_required") return "signInOff";
  if (error.message === "admin_required" || error.message === "operator_required") return "notAdmin";
  if (error.status === 404) return expiresAt ? "expired" : "missing";
  return null;
}

/** Whether the store has already dropped the value. */
export function secretExpired(expiresAt: string | null, now = Date.now()): boolean {
  const at = expiresAt ? Date.parse(expiresAt) : NaN;
  return Number.isFinite(at) && at <= now;
}

/** The chat message "Ask again" sends. Names only. */
export function askAgainMessage(label: string): string {
  return `The password card for ${label} expired. Please show it again.`;
}
