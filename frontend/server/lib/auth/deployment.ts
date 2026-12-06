/**
 * Whether this deployment uses BawtHub sign-in sessions (TASK-1467 slice 2).
 *
 *   BAWTHUB_AUTH_SESSIONS=on | enroll | off   (unset → off: today's behavior)
 *
 * enroll is the transition before on: the sign-in service runs (so the owner
 * can add passkeys through a one-use enroll link, ownerEnroll.ts), but request
 * identity stays exactly as with off. It needs everything on needs.
 *
 * When on:
 *   BAWTHUB_AUTH_URL  the public origin users sign in at (http/https, no
 *                     path). Cookies, redirects and the CSRF origin check
 *                     are bound to it.
 *   a service token   (serviceToken.ts) — bots must prove themselves, and the
 *                     session secret is read from llm-bawt with it.
 *   BAWTHUB_MCP_RESOURCES  optional comma-separated public MCP resource URLs.
 *                     When set, BawtHub is their OAuth authorization server
 *                     (discovery, dynamic client registration, consent).
 *
 * A bad value fails at startup, never per request.
 */

import { parse as parseDomain } from "tldts";
import { readServiceToken } from "./serviceToken";

export type AuthDeployment =
  | { sessions: false }
  | { sessions: true; baseURL: string; mcpResources?: string[]; enroll?: true; passkey?: PasskeyScope };

function parseResource(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`BAWTHUB_MCP_RESOURCES entries must be http(s) URLs (got ${JSON.stringify(raw)})`);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.search || url.hash || url.username || url.password) {
    throw new Error(`BAWTHUB_MCP_RESOURCES entries must be plain http(s) URLs (got ${JSON.stringify(raw)})`);
  }
  return url.href.replace(/\/$/, "");
}

export function mcpResources(env: NodeJS.ProcessEnv = process.env): string[] {
  return [...new Set((env.BAWTHUB_MCP_RESOURCES ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(parseResource))];
}

function parseOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`BAWTHUB_AUTH_URL must be an http(s) origin (got ${JSON.stringify(raw)})`);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error(`BAWTHUB_AUTH_URL must be a bare http(s) origin such as https://example.com (got ${JSON.stringify(raw)})`);
  }
  return url.origin;
}

export function authDeployment(env: NodeJS.ProcessEnv = process.env): AuthDeployment {
  const raw = env.BAWTHUB_AUTH_SESSIONS?.trim();
  if (!raw || raw === "off") return { sessions: false };
  if (raw !== "on" && raw !== "enroll") throw new Error(`BAWTHUB_AUTH_SESSIONS must be "on", "enroll" or "off" (got ${JSON.stringify(raw)})`);

  const url = env.BAWTHUB_AUTH_URL?.trim();
  if (!url) throw new Error("BAWTHUB_AUTH_SESSIONS=on requires BAWTHUB_AUTH_URL");
  const baseURL = parseOrigin(url);
  if (!readServiceToken(env)) {
    throw new Error("BAWTHUB_AUTH_SESSIONS=on requires BAWTHUB_SERVICE_TOKEN or BAWTHUB_SERVICE_TOKEN_FILE");
  }
  const deployment = { sessions: true as const, baseURL, mcpResources: mcpResources(env), passkey: passkeyScope(baseURL, env) };
  return raw === "enroll" ? { ...deployment, enroll: true } : deployment;
}

/**
 * Where passkeys work. Default: BAWTHUB_AUTH_URL's hostname is the relying
 * party id, exactly as before. An install served on sibling hosts (each its
 * own frontend with its own BAWTHUB_AUTH_URL) can share one passkey across
 * them by giving each the same parent domain:
 *
 *   BAWTHUB_AUTH_PASSKEY_DOMAIN   relying party id, e.g. example.com: the
 *                                 sign-in host or a registrable parent of it,
 *                                 never a public suffix (co.uk, com).
 *
 * Each frontend still accepts passkey ceremonies only from its own origin.
 * Changing the domain orphans existing passkeys: they stay bound to the old
 * relying party id and must be added again.
 */
export interface PasskeyScope {
  rpID: string;
  /** Origins this frontend accepts passkey ceremonies from: its own. */
  origins: string[];
}

const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export function passkeyScope(baseURL: string, env: NodeJS.ProcessEnv = process.env): PasskeyScope {
  const host = new URL(baseURL).hostname;
  const configured = env.BAWTHUB_AUTH_PASSKEY_DOMAIN?.trim().toLowerCase().replace(/\.$/, "");
  if (!configured || configured === host) return { rpID: host, origins: [baseURL] };
  if (!configured.split(".").every((label) => HOST_LABEL.test(label))) {
    throw new Error(`BAWTHUB_AUTH_PASSKEY_DOMAIN must be a domain name such as example.com (got ${JSON.stringify(configured)})`);
  }
  if (!host.endsWith(`.${configured}`)) {
    throw new Error(`BAWTHUB_AUTH_PASSKEY_DOMAIN ${JSON.stringify(configured)} must be ${host} or a parent domain of it`);
  }
  // A parent must still be a registrable domain: browsers refuse a public
  // suffix (com, co.uk, github.io) as a relying party id.
  const registrable = parseDomain(host, { allowPrivateDomains: true }).domain;
  if (!registrable || !(configured === registrable || configured.endsWith(`.${registrable}`))) {
    throw new Error(`BAWTHUB_AUTH_PASSKEY_DOMAIN ${JSON.stringify(configured)} is a public suffix; use a registrable domain such as ${registrable ?? "example.com"}`);
  }
  return { rpID: configured, origins: [baseURL] };
}

/** Sessions are the request identity: on, and not the enroll transition. */
export function sessionsEnforced(d: AuthDeployment): boolean {
  return d.sessions && !d.enroll;
}

/** The page where people manage system controls (freeze/thaw). */
const MANAGE_PATH = "/ops/approvals?tab=operations";

/**
 * Where a person who isn't verified here can become one, for system controls
 * such as lifting a freeze (TASK-2854):
 *
 *   "here"  passkey sign-in on this frontend makes them a verified person
 *           (sessions on).
 *   a URL   this frontend can't verify anyone itself (sessions off or the
 *           enroll transition, no trusted proxy), so open the manage page on
 *           the frontend that can:
 *             BAWTHUB_MANAGE_URL  that frontend's origin, e.g. https://example.com
 *   null    neither: nothing on this frontend can get them verified.
 *
 * In enroll mode a passkey sign-in doesn't change request identity, so it is
 * never "here" then. A bad BAWTHUB_MANAGE_URL fails at startup.
 */
export function manageSignInAt(d: AuthDeployment, env: NodeJS.ProcessEnv = process.env): "here" | string | null {
  if (sessionsEnforced(d)) return "here";
  const raw = env.BAWTHUB_MANAGE_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`BAWTHUB_MANAGE_URL must be an https origin (got ${JSON.stringify(raw)})`);
  }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error(`BAWTHUB_MANAGE_URL must be a bare https origin such as https://example.com (got ${JSON.stringify(raw)})`);
  }
  if (d.sessions && url.origin === d.baseURL) return null; // this frontend: it can't verify anyone either
  return `${url.origin}${MANAGE_PATH}`;
}
