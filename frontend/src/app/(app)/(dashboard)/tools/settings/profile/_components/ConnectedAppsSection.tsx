"use client";

import { useState } from "react";
import { Copy, Loader2, PlugZap, Terminal, Unplug } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/lib/ui";
import { claudeCodeConnectCommand, codexConnectCommand, createClaudeCodeClient, disconnectApp, listConnectedApps } from "@/lib/auth/authClient";
import { formatRelativeTime } from "@/app/(app)/(dashboard)/tools/_lib/dates";

/**
 * TASK-2426: apps (MCP clients such as Claude Code) the user has allowed to
 * connect through BawtHub sign-in. Disconnect removes the consent and the
 * app's tokens, so it must ask again.
 */

const APPS_KEY = ["auth", "connected-apps"] as const;

export default function ConnectedAppsSection() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: listConnectedApps, retry: 1 });
  const resource = apps.data?.claudeCodeResource;
  const connect = useMutation({ mutationFn: createClaudeCodeClient });
  const [copyStatus, setCopyStatus] = useState("");
  const [copiedWhich, setCopiedWhich] = useState<"claude" | "codex" | null>(null);
  const command = resource && connect.data ? claudeCodeConnectCommand(connect.data, resource) : null;
  const codexCommand = resource ? codexConnectCommand(resource) : null;

  async function copyCommand(value: string, which: "claude" | "codex" = "claude") {
    setCopiedWhich(which);
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus("Command copied.");
    } catch {
      setCopyStatus("Couldn't copy automatically. Select and copy the command.");
    }
  }

  const remove = useMutation({
    mutationFn: disconnectApp,
    onMutate: () => setError(null),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: APPS_KEY }),
    onError: (err) => setError(err.message),
  });

  return (
    <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4 sm:p-5" aria-labelledby="connected-apps-title">
      <h2 id="connected-apps-title" className="text-reading font-semibold text-[var(--text-primary)]">
        Connected apps
      </h2>
      <p className="mt-0.5 text-caption text-[var(--text-secondary)]">
        Apps you&apos;ve allowed to use BawtHub as you. After you disconnect an app, access can take up to a minute to end.
      </p>

      {resource ? (
        <div className="mt-4 min-w-0 space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-1)] p-3">
          {command ? (
            <>
              <p className="text-body text-[var(--text-primary)]">
                Run this in the project where you use Claude Code{resource.startsWith("http://localhost:") || resource.startsWith("http://localhost/") ? ", on the machine running the BawtHub MCP server" : ""}. Then open <code>/mcp</code> in Claude Code, select <code>bawthub-oauth</code>, and approve access in your browser.
              </p>
              <p className="break-all text-caption text-[var(--text-secondary)]">Client ID: <code>{connect.data}</code></p>
              <pre className="min-w-0 select-all whitespace-pre-wrap break-all rounded-lg border border-[var(--border-default)] p-3 text-caption text-[var(--text-primary)]"><code>{command}</code></pre>
              <Button variant="ghost" className="min-h-11" onClick={() => void copyCommand(command)}>
                <Copy aria-hidden className="h-4 w-4" /> Copy command
              </Button>
              <p role="status" className="text-caption text-[var(--text-secondary)]">{copiedWhich === "claude" ? copyStatus : ""}</p>
            </>
          ) : (
            <>
              <Button variant="ghost" className="min-h-11" disabled={connect.isPending} onClick={() => connect.mutate()}>
                <Terminal aria-hidden className="h-4 w-4" /> {connect.isPending ? "Creating client…" : "Connect Claude Code"}
              </Button>
              {connect.isError ? <p role="alert" className="text-body text-rose-200">{connect.error.message}</p> : null}
            </>
          )}
        </div>
      ) : null}

      {codexCommand ? (
        <div className="mt-3 min-w-0 space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-1)] p-3">
          <p className="text-body text-[var(--text-primary)]">
            For Codex, run this and approve access in your browser. On a machine without a browser, run <code>codex mcp login bawthub --no-browser</code> afterwards and paste the address your browser ends on.
          </p>
          <pre className="min-w-0 select-all whitespace-pre-wrap break-all rounded-lg border border-[var(--border-default)] p-3 text-caption text-[var(--text-primary)]"><code>{codexCommand}</code></pre>
          <Button variant="ghost" className="min-h-11" onClick={() => void copyCommand(codexCommand, "codex")}>
            <Copy aria-hidden className="h-4 w-4" /> Copy Codex command
          </Button>
          <p role="status" className="text-caption text-[var(--text-secondary)]">{copiedWhich === "codex" ? copyStatus : ""}</p>
        </div>
      ) : null}

      <div className="mt-4 space-y-2">
        {apps.isPending ? (
          <p className="inline-flex items-center gap-2 text-body text-white/60">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading connected apps…
          </p>
        ) : apps.isError ? (
          <p role="alert" className="text-body text-rose-200">{apps.error.message}</p>
        ) : apps.data.apps.length === 0 ? (
          <p className="text-body text-white/60">No apps connected.</p>
        ) : (
          <ul className="space-y-2">
            {apps.data.apps.map((app) => (
              <li key={app.clientId} className="flex items-center gap-3 rounded-xl border border-white/10 px-3 py-2">
                <PlugZap aria-hidden className="h-4 w-4 shrink-0 text-white/60" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-white/90">{app.name || "Unnamed app"}</span>
                  {app.connectedAt ? (
                    <span className="block truncate text-caption text-white/60">Connected {formatRelativeTime(app.connectedAt)}</span>
                  ) : null}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Disconnect ${app.name || "app"}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(app.clientId)}
                >
                  <Unplug aria-hidden className="h-4 w-4" /> Disconnect
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-body text-rose-200">
          {error}
        </p>
      ) : null}
    </section>
  );
}
