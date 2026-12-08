/**
 * TASK-2942: a `secret_request` tool call shown as a secret form in chat.
 * React-free: recognize the call and read its arguments and receipt. The
 * receipt carries a name and dates only, never a value.
 */
import type { ToolActivityCall } from "./activity/agentActivity";
import { asRecord, finishedResult, mcpTool, str, toolArgs, unwrapToolResult } from "./toolResults/parse";
import { BOT_SECRET_NAME, expiryChoice, type ExpiryChoice } from "@/lib/botSecrets";

export const isSecretRequestName = mcpTool("secret_request");

export type SecretRequest = {
  name: string;
  purpose: string;
  expiry: ExpiryChoice;
  alreadyStored: boolean;
};

/** The form a completed, accepted request asks for; null otherwise. */
export function secretRequest(call: ToolActivityCall): SecretRequest | null {
  if (!isSecretRequestName(call.name)) return null;
  const args = toolArgs(call.arguments);
  return finishedResult(call, (raw) => unwrapToolResult(raw, (value) => {
    const row = asRecord(value);
    const name = str(row?.name);
    if (!row || str(row.status) !== "requested" || !name || !BOT_SECRET_NAME.test(name)) return null;
    return {
      name,
      purpose: str(args.purpose) ?? "",
      expiry: expiryChoice(args.expires),
      alreadyStored: row.already_stored === true,
    };
  }));
}

/** The chat message that tells the bot the secret is ready. Never a value. */
export function savedSecretMessage(name: string): string {
  return `Saved secret \`${name}\`.`;
}
