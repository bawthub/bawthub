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
  /** Set when the form connects a provider's API key instead of storing a secret for the bot (TASK-4695). */
  providerKey: ProviderKeyRequest | null;
  /** Set when the form connects a mailbox (TASK-4795). */
  email: EmailRequest | null;
};

export type EmailRequest = {
  address: string;
  imapUrl: string;
  smtpUrl: string;
  /** Empty when it's the address. */
  username: string;
  /** The mailbox bots used when the bot asked; `since` is null for one signed in with Google. */
  replaces: { address: string; since: string | null } | null;
};

function emailRequest(row: Record<string, unknown> | null): EmailRequest | null {
  const address = str(row?.address);
  const imapUrl = str(row?.imap_url);
  const smtpUrl = str(row?.smtp_url);
  if (!row || !address || !imapUrl || !smtpUrl) return null;
  const replaced = str(row.replaces);
  return {
    address, imapUrl, smtpUrl,
    username: str(row.username) ?? "",
    replaces: replaced ? { address: replaced, since: str(row.replaces_since) ?? null } : null,
  };
}

export type ProviderKeyRequest = {
  providerId: string;
  /** "Anthropic API" */
  provider: string;
  keyName: string;
  /** The key saving replaces, as it was when the bot asked. */
  replaces: { last4: string | null; since: string } | null;
};

function providerKeyRequest(row: Record<string, unknown>): ProviderKeyRequest | null {
  const providerId = str(row.provider_id);
  const provider = str(row.provider);
  if (!providerId || !provider) return null;
  const since = str(row.replaces_since);
  return {
    providerId, provider,
    keyName: str(row.key_name) ?? provider,
    replaces: since ? { last4: str(row.replaces_last4) ?? null, since } : null,
  };
}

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
      providerKey: providerKeyRequest(row),
      email: emailRequest(asRecord(row.email)),
    };
  }));
}

/** The chat message that tells the bot the secret is ready. Never a value. */
export function savedSecretMessage(name: string): string {
  return `Saved secret \`${name}\`.`;
}

/** `Anthropic API key "Account 1"`, or `Tavily key` for a provider with only one. */
export function keyTitle({ provider, keyName }: ProviderKeyRequest): string {
  return keyName === provider ? `${provider} key` : `${provider} key "${keyName}"`;
}

/** In backticks, so nothing a name or a provider's error says reads as the user's own request. */
const quoted = (text: string) => `\`${text.replace(/[`\s]+/g, " ").trim()}\``;

const quotedTitle = ({ provider, keyName }: ProviderKeyRequest) =>
  keyName === provider ? `${provider} key` : `${provider} key ${quoted(keyName)}`;

/** Tells the bot the key works. Never the key. */
export function keySavedMessage(request: ProviderKeyRequest, last4: string | null): string {
  return `The ${quotedTitle(request)} is connected${last4 ? `. It ends in ${last4}` : ""}.`;
}

/** Tells the bot why it doesn't. */
export function keyRefusedMessage(request: ProviderKeyRequest, why: string): string {
  return `The ${quotedTitle(request)} is not connected: ${quoted(why)}`;
}

/** Tells the bot the mailbox works. Never the password. */
export function emailConnectedMessage({ address }: EmailRequest): string {
  return `The email account ${quoted(address)} is connected.`;
}

export function emailRefusedMessage({ address }: EmailRequest, why: string): string {
  return `The email account ${quoted(address)} is not connected: ${quoted(why)}`;
}
