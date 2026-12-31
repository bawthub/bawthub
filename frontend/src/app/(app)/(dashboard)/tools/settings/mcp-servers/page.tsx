"use client";

import { SecretField } from "@/lib/ui/SecretField";
import { failureInWords } from "@/lib/requestError";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { confirmAction } from "@/lib/ui/confirmAction";
import { Check, Loader2, Lock, LogIn, LogOut, Plus, Server, Trash2, Wrench, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import { toolsApi } from "@/app/tools/api";
import { useBots } from "@/lib/useBots";
import LoadError from "../../_components/LoadError";
import SectionHeader from "../_components/SectionHeader";
import { serverStatus } from "./serverStatus";
import { bridgesLabel, TRANSPORT, type BuiltInServer } from "./builtInServers";

/**
 * Settings > MCP servers (TASK-2610): add any remote MCP server by URL, sign
 * in with its OAuth (or a bearer token), choose which bots or tags may use
 * it, and test it. llm-bawt owns the records and secrets
 * (/v1/integrations/mcp-servers); bots see its tools as `<slug>__<tool>`.
 */

type Grant = { scope_type: "bot" | "tag"; scope_id: string };
type McpServer = {
  slug: string; name: string; url: string; transport: "streamable_http" | "sse";
  auth_kind: "oauth" | "bearer" | "none"; enabled: boolean; connected: boolean;
  connected_at?: string | null; grants: Grant[];
  /** Signed in, but the sign-in can't be renewed, so calls will fail. */
  needs_reauth?: boolean;
};
type Tool = { name: string; description: string };

const BASE = "/api/chat/proxy/v1/integrations/mcp-servers";
const MCP_SETTINGS_PATH = "/settings/mcp-servers";

const ERRORS: Record<string, string> = {
  invalid_slug: "Start the short name with a letter; use up to 31 lowercase letters, digits, hyphens or single underscores.",
  reserved_slug: "That short name belongs to a built-in tool set. Pick another.",
  slug_taken: "A server with that short name already exists.",
  invalid_url: "Use the server's full https:// MCP address.",
  invalid_field: "Check the form and try again.",
  bearer_token_required: "Enter the server's bearer token.",
  invalid_bearer_token: "That bearer token can't be used.",
  not_found: "That server was removed.",
  storage_unavailable: "Secure storage is unavailable, so nothing was saved.",
  https_required: "Use an https:// address for a server that needs sign-in, and open BawtHub over HTTPS.",
  destination_not_allowed: "The server's sign-in points at a private or unknown address, so it was refused.",
  not_mcp_server: "That address is a website, not an MCP server. For another BawtHub, use its MCP address, shown under Profile › Personal tokens (it ends in /mcp).",
  oauth_metadata_not_found: "The server doesn't publish OAuth sign-in details. Check that this is the server's MCP address (often ending in /mcp).",
  oauth_metadata_invalid: "The server's OAuth sign-in details are invalid.",
  pkce_unsupported: "The server's sign-in doesn't support PKCE (S256), so it was refused.",
  registration_unsupported: "The server doesn't allow automatic client registration.",
  registration_failed: "The server refused to register BawtHub as a client.",
  client_not_registered: "Sign in again to register BawtHub with the server.",
  invalid_state: "This sign-in expired or belongs to another browser. Start again.",
  issuer_mismatch: "The sign-in answer came from an unexpected issuer. Nothing was saved.",
  authorization_denied: "Sign-in was cancelled or denied. Nothing changed.",
  missing_code: "The server didn't return a sign-in code. Start again.",
  token_exchange_failed: "The server wouldn't issue a token. Nothing was saved.",
  not_connected: "Sign in first.",
  reauthorization_required: "The sign-in expired. Sign in again.",
  server_unreachable: "Couldn't connect to the server (DNS, network or TLS).",
  server_rejected_sign_in: "The server rejected the sign-in. Sign out and sign in again.",
  server_not_found: "The server URL wasn't found (HTTP 404). Check the URL.",
  server_timeout: "The server didn't answer in time.",
  server_protocol_error: "The server answered, but not as an MCP server.",
};

/** `sentence` is the app server's own, for a refusal this list doesn't word. */
function describeError(detail: unknown, fallback: string, sentence?: unknown): string {
  const code = typeof detail === "string" ? detail
    : detail && typeof detail === "object" && typeof (detail as { code?: unknown }).code === "string"
      ? (detail as { code: string }).code : "";
  const http = /^server_http_(\d{3})$/.exec(code);
  if (http) return `The server answered HTTP ${http[1]}.`;
  return ERRORS[code] ?? (typeof sentence === "string" && sentence ? sentence : code || fallback);
}

async function call<T>(path = "", method = "GET", body?: unknown, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init, method, cache: "no-store",
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = await response.json().catch(() => ({})) as { detail?: unknown; code?: unknown; error?: unknown };
  if (!response.ok) throw failureInWords(response, new Error(describeError(json.code ?? json.detail, `HTTP ${response.status}`, json.error)));
  return json as T;
}

const at = (slug: string, rest = "") => `/${encodeURIComponent(slug)}${rest}`;
const api = {
  list: async () => {
    const data = await call<{ servers: McpServer[]; built_in?: BuiltInServer[] | null }>("", "GET", undefined, failureShownByCaller());
    return { servers: data.servers, builtIn: data.built_in ?? null };
  },
  create: (body: Record<string, string>) => call<McpServer>("", "POST", body),
  update: (slug: string, body: { enabled?: boolean; name?: string }) => call<McpServer>(at(slug), "PATCH", body),
  remove: (slug: string) => call(at(slug), "DELETE"),
  setGrants: (slug: string, grants: Grant[]) => call<McpServer>(at(slug, "/grants"), "PUT", { grants }),
  tools: async (slug: string) => (await call<{ tools: Tool[] }>(at(slug, "/tools"), "POST")).tools,
  connect: (slug: string) => call<{ authorization_url: string }>(at(slug, "/connect"), "POST", { return_to: MCP_SETTINGS_PATH }),
  signOut: (slug: string) => call(at(slug, "/connection"), "DELETE"),
};

const BUTTON = "inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/10 px-3 text-body text-white/80 disabled:opacity-50";
const CARD = "rounded-xl border border-white/10 bg-white/[0.03] p-3";
const INPUT = "min-h-[44px] w-full rounded-lg border border-white/10 bg-black/20 px-3 text-body text-white/90 placeholder:text-white/30";
const CHIP = "inline-flex min-h-[36px] items-center gap-1 rounded-full border px-3 text-caption pointer-coarse:min-h-11";
const QUERY_KEY = ["mcp-servers"];
type ServerList = Awaited<ReturnType<typeof api.list>>;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Why an action failed, beside the button that was pressed. */
function ActionError({ text }: { text: string | null }) {
  return text && <p role="alert" className="mt-3 flex items-start gap-2 rounded-lg bg-red-500/10 p-2 text-caption text-red-300"><X className="mt-0.5 h-4 w-4 shrink-0" /> {text}</p>;
}

const NO_SERVER = { slug: "", name: "", url: "", bearer_token: "" };

function AddServer({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ ...NO_SERVER, transport: "streamable_http", auth_kind: "oauth" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useSaveSection({
    dirty: [form.slug, form.name, form.url, form.bearer_token].some((text) => text.trim()),
    discard: () => setForm((f) => ({ ...f, ...NO_SERVER })),
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { bearer_token, ...rest } = form;
      await api.create(form.auth_kind === "bearer" ? { ...rest, bearer_token } : rest);
      setForm((f) => ({ ...f, ...NO_SERVER }));
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className={`${CARD} grid gap-2`} aria-label="Add MCP server">
      <h2 className="flex items-center gap-2 text-body font-medium text-[var(--text-primary)]"><Plus className="h-4 w-4" /> Add a server</h2>
      <div className="grid gap-2 @[40rem]:grid-cols-2">
        <label className="grid gap-1 text-caption text-white/60">Short name
          <input required value={form.slug} onChange={set("slug")} placeholder="docs" pattern="[a-z][a-z0-9_\-]{0,30}" className={INPUT} autoCapitalize="off" />
        </label>
        <label className="grid gap-1 text-caption text-white/60">Display name
          <input value={form.name} onChange={set("name")} placeholder="Docs search" className={INPUT} />
        </label>
      </div>
      <label className="grid gap-1 text-caption text-white/60">Server URL
        <input required type="url" value={form.url} onChange={set("url")} placeholder="https://mcp.example.com/mcp" className={INPUT} autoCapitalize="off" />
      </label>
      <div className="grid gap-2 @[40rem]:grid-cols-2">
        <label className="grid gap-1 text-caption text-white/60">Transport
          <select value={form.transport} onChange={set("transport")} className={INPUT}>
            <option value="streamable_http">Streamable HTTP</option>
            <option value="sse">SSE (older servers)</option>
          </select>
        </label>
        <label className="grid gap-1 text-caption text-white/60">Sign-in
          <select value={form.auth_kind} onChange={set("auth_kind")} className={INPUT}>
            <option value="oauth">OAuth sign-in</option>
            <option value="bearer">Bearer token</option>
            <option value="none">None</option>
          </select>
        </label>
      </div>
      {form.auth_kind === "bearer" && (
        <label className="grid gap-1 text-caption text-white/60">Bearer token
          <SecretField required value={form.bearer_token} onChange={set("bearer_token")} className={INPUT} />
        </label>
      )}
      <p className="text-caption text-white/40">Bots see this server's tools as <span className="font-mono">{form.slug || "name"}__tool</span>. To change the URL, remove the server and add it again.</p>
      <div><button type="submit" disabled={busy} className={BUTTON}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Add server</button><ActionError text={error} /></div>
    </form>
  );
}

function Grants({ server, canManage, onChange }: { server: McpServer; canManage: boolean; onChange: () => void }) {
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const tags = useQuery({ queryKey: ["bot-tags"], queryFn: toolsApi.listBotTags, staleTime: 5 * 60_000 });
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const has = (g: Grant) => server.grants.some((x) => x.scope_type === g.scope_type && x.scope_id === g.scope_id);
  const toggle = async (g: Grant) => {
    setBusy(true);
    setError(null);
    try {
      const saved = await api.setGrants(server.slug, has(g)
        ? server.grants.filter((x) => !(x.scope_type === g.scope_type && x.scope_id === g.scope_id))
        : [...server.grants, g]);
      // The PUT replaces the whole list, so the next tap must build on what was saved, not a stale copy.
      qc.setQueryData<ServerList>(QUERY_KEY, (list) => list && {
        ...list, servers: list.servers.map((s) => (s.slug === saved.slug ? saved : s)),
      });
      onChange();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const chip = (g: Grant, label: string) => {
    const on = has(g);
    if (!canManage) {
      return on ? <span key={`${g.scope_type}:${g.scope_id}`} className={`${CHIP} border-white/10 text-white/70`}>{g.scope_type === "bot" && botIcon(g.scope_id)}{label}</span> : null;
    }
    return (
      <button key={`${g.scope_type}:${g.scope_id}`} type="button" disabled={busy} aria-pressed={on} onClick={() => void toggle(g)}
        className={`${CHIP} ${on ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200" : "border-white/10 text-white/60"}`}>
        {on && <Check className="h-3 w-3" />}{g.scope_type === "bot" && botIcon(g.scope_id)}{label}
      </button>
    );
  };
  return (
    <div className="mt-3 grid gap-2">
      <p className="text-caption text-white/50">{canManage || server.grants.length ? "Who can use it" : "No bot can use it yet"}</p>
      <div className="flex flex-wrap gap-1.5" aria-label="Bots">{bots.map((b) => chip({ scope_type: "bot", scope_id: b.slug }, b.name || b.slug))}</div>
      {(tags.data?.length ?? 0) > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Tags">{tags.data!.map((t) => chip({ scope_type: "tag", scope_id: t.slug }, `#${t.slug}`))}</div>
      )}
      <ActionError text={error} />
    </div>
  );
}

function ServerCard({ server, canManage, onChange }: { server: McpServer; canManage: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [tools, setTools] = useState<Tool[] | null>(null);
  // Results show on this card, where the tap was: a passed test with its tool list, any failure with why.
  const [error, setError] = useState<string | null>(null);
  const run = (label: string, fn: () => Promise<unknown>) => async () => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(label === "test" ? `Test failed: ${errorText(e)}` : errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const signIn = run("signin", async () => { window.location.assign((await api.connect(server.slug)).authorization_url); });
  const test = run("test", async () => {
    setTools(null);
    setTools(await api.tools(server.slug));
  });
  const toggle = run("enable", async () => { await api.update(server.slug, { enabled: !server.enabled }); onChange(); });
  const signOut = run("signout", async () => { await api.signOut(server.slug); onChange(); });
  const removeServer = run("remove", async () => { await api.remove(server.slug); onChange(); });
  const remove = async () => {
    if (await confirmAction({
      title: `Remove ${server.name}?`,
      description: "Its sign-in and grants are deleted.",
      confirmLabel: "Remove server",
    })) await removeServer();
  };
  const spin = (label: string) => busy === label && <Loader2 className="h-4 w-4 animate-spin" />;
  const state = serverStatus(server);
  return (
    <li className={CARD} data-mcp-server={server.slug}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-body font-medium text-[var(--text-primary)]"><Server className="h-4 w-4 shrink-0" /> <span className="truncate">{server.name}</span></h3>
          <p className="break-all font-mono text-caption text-white/50">{server.slug} · {server.url}</p>
        </div>
        <span className={`rounded-full px-2 py-0.5 text-caption ${state.tone}`}>{state.label}</span>
      </div>
      {canManage && <div className="mt-3 flex flex-wrap gap-2">
        {state.signIn && (
          <button onClick={signIn} disabled={!!busy} className={BUTTON}>{spin("signin") || <LogIn className="h-4 w-4" />} {state.signIn}</button>
        )}
        <button onClick={test} disabled={!!busy || !state.usable} className={BUTTON}>{spin("test") || <Wrench className="h-4 w-4" />} Test</button>
        <button onClick={toggle} disabled={!!busy} className={BUTTON}>{spin("enable")} {server.enabled ? "Turn off" : "Turn on"}</button>
        {server.auth_kind === "oauth" && server.connected && (
          <button onClick={signOut} disabled={!!busy} className={BUTTON}>{spin("signout") || <LogOut className="h-4 w-4" />} Sign out</button>
        )}
        <button onClick={remove} disabled={!!busy} className={`${BUTTON} text-red-300`}>{spin("remove") || <Trash2 className="h-4 w-4" />} Remove</button>
      </div>}
      <ActionError text={error} />
      {tools && (
        <div className="mt-3 rounded-lg bg-black/20 p-2" aria-label="Tools">
          <p role="status" className="mb-1 flex items-center gap-1 text-caption text-emerald-300"><Check className="h-4 w-4" /> Connected · {tools.length} tool{tools.length === 1 ? "" : "s"}</p>
          <ul className="grid gap-1">
            {tools.map((t) => (
              <li key={t.name} className="text-caption [overflow-wrap:anywhere]"><span className="break-all font-mono text-white/80">{t.name}</span>{t.description && <span className="text-white/50"> — {t.description}</span>}</li>
            ))}
          </ul>
        </div>
      )}
      <Grants server={server} canManage={canManage} onChange={onChange} />
    </li>
  );
}

/** A server a bridge loads directly: shown for visibility, changed only in that bridge's config. */
function BuiltInCard({ server }: { server: BuiltInServer }) {
  return (
    <li className={CARD} data-mcp-built-in={server.name}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-body font-medium text-[var(--text-primary)]"><Lock className="h-4 w-4 shrink-0 text-white/40" /> <span className="truncate">{server.name}</span></h3>
          <p className="break-all font-mono text-caption text-white/50">{TRANSPORT[server.transport] ?? server.transport} · {server.target}</p>
        </div>
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-caption text-white/60">{server.hand_added ? "Added by hand" : "Built in"}</span>
      </div>
      <p className="mt-2 text-caption text-white/50">{bridgesLabel(server.bridges)}</p>
    </li>
  );
}

export default function McpServersPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const canManage = useIsAdmin();
  // The OAuth callback lands here with its result in the query string.
  const slug = params.get("mcp_server");
  const failure = params.get("mcp_error");
  const [signInError, setSignInError] = useState<string | null>(() => (slug && failure ? describeError(failure, "Sign-in failed.") : null));
  const [notice, setNotice] = useState<string | null>(() => (slug && params.get("mcp_result") ? `Signed in to ${slug}.` : null));
  const servers = useQuery({ queryKey: QUERY_KEY, queryFn: api.list });
  const refresh = () => { void qc.invalidateQueries({ queryKey: QUERY_KEY }); };
  // A failed sign-in renewal arrives as an mcp_server_auth event; resync covers the rest.
  useLiveRefresh(refresh, { systemKinds: ["mcp_server_auth"] });

  useEffect(() => {
    if (!params.has("mcp_server")) return;
    setParams((p) => { p.delete("mcp_server"); p.delete("mcp_result"); p.delete("mcp_error"); return p; }, { replace: true });
  }, [params, setParams]);

  return (
    <div className="grid gap-3">
      <SectionHeader title="MCP servers" description={canManage
        ? "Give bots tools from any MCP server. Sign in once; choose which bots or tags may use it."
        : `The MCP servers bots get tools from, and which bots or tags may use each. ${ADMIN_ONLY_NOTE}`} />
      {signInError && <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{signInError}</p>}
      {notice && <p role="status" className="rounded-lg bg-emerald-500/10 p-2 text-caption text-emerald-300">{notice}</p>}
      {canManage && <AddServer onDone={() => { setSignInError(null); setNotice(null); refresh(); }} />}
      <LoadError what="MCP servers" load={servers} />
      {servers.isLoading ? (
        <p className="flex items-center gap-2 text-caption text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      ) : !servers.data ? null : servers.data.servers.length ? (
        <ul className="grid gap-2">{servers.data.servers.map((s) => <ServerCard key={s.slug} server={s} canManage={canManage} onChange={refresh} />)}</ul>
      ) : (
        <p className="text-caption text-white/50">No servers added yet.</p>
      )}
      {servers.data && (
        <section className="grid gap-2" aria-label="Built-in MCP servers">
          <div>
            <h2 className="text-body font-medium text-[var(--text-primary)]">Built in</h2>
            <p className="text-caption text-white/40">What each agent bridge connects to directly. Read-only here; they change in the bridge's own config.</p>
          </div>
          {servers.data.builtIn === null ? (
            <p className="text-caption text-white/50">Couldn't read the bridges' reports right now.</p>
          ) : servers.data.builtIn.length ? (
            <ul className="grid gap-2">{servers.data.builtIn.map((s) => <BuiltInCard key={`${s.name}:${s.target}`} server={s} />)}</ul>
          ) : (
            <p className="text-caption text-white/50">No bridge has reported yet.</p>
          )}
        </section>
      )}
    </div>
  );
}
